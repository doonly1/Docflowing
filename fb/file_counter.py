"""
本地文件库「文件数」后台扫描与缓存
=================================

历史问题：/api/fb/list 与 /sync-status 在拿不到文件数缓存时，会在 HTTP 请求线程里
同步 os.walk 整棵树统计文件数 —— 文件很多的本地库会让接口卡住数秒~数十秒，
前端文件库首页一直停在「刷新中...」。

本模块把磁盘扫描全部移到后台线程：
  * get_file_count()  —— 只读缓存，命中返回数字；未命中返回 None（表示「未知/扫描中」）；
  * ensure_scan()     —— 未命中且没有进行中的扫描时，投递一个后台扫描任务（幂等去重）；
  * 扫描完成后回写 sync_state.file_count / file_count_ts（不污染 last_sync），
    并写入进程内缓存，之后请求直接命中。

调用方约定：get_file_count() 返回 None 时，接口对前端输出 total_files: null，
前端显示「扫描中…」占位，随后轮询 /sync-status，扫描完成后自动变为真实数字。

缓存新鲜度：文件增删路径（kb/sync_worker.adjust_file_count）与同步完成路径
都会同步刷新 file_count / 进程内缓存；这里的内存与持久化缓存仅设一个
保守 TTL，超时后下次读取触发一次后台重扫作为对「库外改动」的兜底校正。
"""

import logging
import os
import threading
import time
from typing import Dict, Optional, Tuple

logger = logging.getLogger(__name__)

# 内存/持久化文件数缓存的保守有效期。超过后读取会触发后台重扫，
# 以便校正应用之外对目录的增删（资源管理器删除等）。
COUNT_CACHE_TTL = 300  # 秒

# 进行中的扫描任务：filebase_id -> {'owner_id': ..., 'ts': ...}
_scan_tasks: Dict[str, dict] = {}
_scan_lock = threading.Lock()

# 进程内文件数缓存：filebase_id -> (total, ts)
_mem_cache: Dict[str, Tuple[int, float]] = {}
_mem_lock = threading.Lock()


# ────────────────────────────────────────────────────────────────────────
# 公开接口
# ────────────────────────────────────────────────────────────────────────

def get_file_count(filebase_id: str, owner_id: str) -> Optional[int]:
    """返回已缓存的本地文件库文件总数；无任何可用缓存时返回 None。

    只读，绝不扫描磁盘、绝不做耗时的文件系统操作，可安全在请求线程调用。
    """
    # 1) 进程内缓存（新鲜）
    with _mem_lock:
        item = _mem_cache.get(filebase_id)
        if item and time.time() - item[1] < COUNT_CACHE_TTL:
            return item[0]

    # 2) worker 实时扫描统计（库正在同步/刚同步完时最准）
    try:
        from kb.sync_worker import get_sync_worker
        stats = get_sync_worker().get_filebase_stats(filebase_id)
        if stats and stats.get('total_files') is not None:
            _remember(filebase_id, stats['total_files'])
            return stats['total_files']
    except Exception:
        logger.debug('sync_worker stats unavailable', exc_info=True)

    # 3) sync_state 持久化缓存
    try:
        from kb.sync_state import get_sync_state_manager
        state = get_sync_state_manager().load_state(owner_id, filebase_id)
        cached = _pick_cached_count(state)
        if cached is not None:
            _remember(filebase_id, cached)
            return cached
    except Exception:
        logger.debug('sync_state unavailable', exc_info=True)

    return None


def ensure_scan(filebase_id: str, owner_id: str) -> None:
    """确保有一个（且只有一个）后台扫描任务在统计该库文件数（幂等）。"""
    with _scan_lock:
        if filebase_id in _scan_tasks:
            return
        _scan_tasks[filebase_id] = {'owner_id': owner_id, 'ts': time.time()}
    try:
        t = threading.Thread(
            target=_do_scan,
            args=(filebase_id, owner_id),
            daemon=True,
            name=f'fb-count-{filebase_id[:8]}'
        )
        t.start()
    except Exception:
        logger.exception('failed to start file-count scan thread')
        with _scan_lock:
            _scan_tasks.pop(filebase_id, None)


def is_scanning(filebase_id: str) -> bool:
    """该库当前是否有后台扫描在进行中（供接口返回 scanning 标记）。"""
    with _scan_lock:
        return filebase_id in _scan_tasks


def remember(filebase_id: str, total: int) -> None:
    """外部（文件增删增量校正 / 同步完成）拿到新总数时刷新缓存，避免陈旧。"""
    _remember(filebase_id, total)


def invalidate(filebase_id: str) -> None:
    """强制丢弃该库缓存（删除文件库等场景），下次读取重新统计。"""
    with _mem_lock:
        _mem_cache.pop(filebase_id, None)


# ────────────────────────────────────────────────────────────────────────
# 内部实现
# ────────────────────────────────────────────────────────────────────────

def _pick_cached_count(state) -> Optional[int]:
    """从 SyncState 中挑选可用文件数缓存，兼顾新旧两种数据来源：
    file_count 缓存优先；没有的话，total_files > 0（说明曾同步或曾增量维护过）
    也可信。陈旧（超 TTL）的 file_count 视为未知，交给后台重扫。
    """
    if state.file_count is not None:
        if state.file_count_ts is not None and time.time() - state.file_count_ts < COUNT_CACHE_TTL:
            return state.file_count
        return None  # 有值但已过期 → 需要重扫
    if state.total_files > 0:
        return state.total_files
    return None


def _remember(filebase_id: str, total: int) -> None:
    with _mem_lock:
        _mem_cache[filebase_id] = (max(total, 0), time.time())


def _do_scan(filebase_id: str, owner_id: str) -> None:
    """后台线程体：扫描磁盘统计文件数 → 写进程缓存 → 持久化到 sync_state。"""
    try:
        local_path = ''
        try:
            from fb.database import get_db
            row = get_db().execute(
                "SELECT local_path FROM filebases WHERE id = ?", (filebase_id,)
            ).fetchone()
            if row:
                local_path = row['local_path'] or ''
        except Exception:
            logger.exception('failed to resolve filebase path')

        total = 0
        if local_path and os.path.isdir(local_path):
            try:
                total = _count_files_scandir(local_path)
            except Exception:
                logger.exception('disk scan failed for %s', filebase_id)

        _remember(filebase_id, total)

        try:
            from kb.sync_state import get_sync_state_manager
            mgr = get_sync_state_manager()
            state = mgr.load_state(owner_id, filebase_id)
            state.file_count = total
            state.file_count_ts = time.time()
            # update_last_sync=False：文件数回写不应覆盖「上次同步时间」
            mgr.save_state(owner_id, filebase_id, state, update_last_sync=False)
        except Exception:
            logger.exception('failed to persist file count for %s', filebase_id)

        # 失效该用户文件库列表的接口缓存（TTL 5s），
        # 使扫描完成后手动刷新列表立即返回新文件数，而不是旧「扫描中(null)」
        try:
            from fb.routes_base import _invalidate_list_cache
            _invalidate_list_cache(owner_id)
        except Exception:
            logger.debug('list cache invalidate failed', exc_info=True)

        logger.info('File count scan done: fb=%s total=%d', filebase_id, total)
    except Exception:
        logger.exception('file count background scan failed for %s', filebase_id)
    finally:
        with _scan_lock:
            _scan_tasks.pop(filebase_id, None)


def _count_files_scandir(root: str) -> int:
    """用 os.scandir 手写递归统计文件数（比 os.walk 快），
    跳过隐藏目录/文件与 Office 临时文件，与旧 _count_files_on_disk 语义一致。"""
    total = 0
    try:
        stack = [root]
        while stack:
            path = stack.pop()
            try:
                with os.scandir(path) as it:
                    for entry in it:
                        name = entry.name
                        if name.startswith('.') or name.startswith('~') or name.startswith('~$'):
                            continue
                        try:
                            if entry.is_dir(follow_symlinks=False):
                                stack.append(entry.path)
                            elif entry.is_file(follow_symlinks=False):
                                total += 1
                        except OSError:
                            continue
            except PermissionError:
                continue
            except OSError:
                continue
    except Exception:
        logger.exception('unexpected error while counting %s', root)
    return total

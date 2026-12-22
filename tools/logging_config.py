import logging
import os
import sys
import io
from contextvars import ContextVar

_request_id_var: ContextVar = ContextVar('request_id', default='-')

_log_initialized = False


def set_request_id(request_id: str):
    _request_id_var.set(request_id)


def get_request_id() -> str:
    return _request_id_var.get('-')


class RequestIDFilter(logging.Filter):
    def filter(self, record):
        record.request_id = _request_id_var.get('-')
        return True


def setup_logging(level=None):
    global _log_initialized
    if _log_initialized:
        return
    _log_initialized = True

    if level is None:
        level = os.environ.get('LOG_LEVEL', 'INFO')

    req_id = os.environ.get('REQUEST_ID')
    if req_id:
        _request_id_var.set(req_id)

    root_logger = logging.getLogger()
    root_logger.setLevel(getattr(logging, level.upper(), logging.INFO))

    for h in root_logger.handlers[:]:
        root_logger.removeHandler(h)

    # 强制 stdout 使用 UTF-8 编码，避免 Windows 默认 cp936 导致中文乱码
    if hasattr(sys.stdout, 'buffer') and not isinstance(sys.stdout, io.TextIOWrapper):
        # stdout 已被替换为非 TextIOWrapper，重建
        sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
    elif hasattr(sys.stdout, 'reconfigure'):
        try:
            sys.stdout.reconfigure(encoding='utf-8')
        except Exception:
            pass

    handler = logging.StreamHandler(sys.stdout)
    handler.setLevel(logging.DEBUG)
    handler.addFilter(RequestIDFilter())

    formatter = logging.Formatter(
        '[%(asctime)s] [%(levelname)-7s] [%(request_id)s] %(message)s',
        datefmt='%Y-%m-%d %H:%M:%S'
    )
    handler.setFormatter(formatter)
    root_logger.addHandler(handler)

    # 压制 zeroconf 库的冗余 WARNING 日志（WinError 59 等已被内部捕获）
    _suppress_noisy_loggers()


def _suppress_noisy_loggers():
    """将已知的嘈杂日志器降级（zeroconf WinError 59 已被内部捕获；werkzeug 访问日志噪音太大）"""
    for logger_name in ('zeroconf', 'asyncio', 'werkzeug'):
        logging.getLogger(logger_name).setLevel(logging.WARNING)


_file_logging_attached = False


def attach_file_logging():
    """额外把日志写入 <运行时目录>/logs/app.log（按 20MB 切分，保留 7 份，磁盘上限约 140MB）。

    桌面端多以 pythonw 启动，没有控制台，stdout 日志拿不到；
    落盘后「请求中断/生成异常」这类问题才有据可查。
    """
    global _file_logging_attached
    if _file_logging_attached:
        return
    try:
        from server.workspace import _get_workspace_dir
        log_dir = os.path.join(_get_workspace_dir(), 'logs')
        os.makedirs(log_dir, exist_ok=True)
        from logging.handlers import RotatingFileHandler
        handler = RotatingFileHandler(
            os.path.join(log_dir, 'app.log'),
            maxBytes=20 * 1024 * 1024, backupCount=7, encoding='utf-8',
        )
        handler.setLevel(logging.DEBUG)
        handler.addFilter(RequestIDFilter())
        handler.setFormatter(logging.Formatter(
            '[%(asctime)s] [%(levelname)-7s] [%(request_id)s] %(name)s: %(message)s',
            datefmt='%Y-%m-%d %H:%M:%S'
        ))
        logging.getLogger().addHandler(handler)
        _file_logging_attached = True
    except Exception:
        # 日志落盘失败绝不能影响主流程
        pass


def get_logger(name):
    return logging.getLogger(name)

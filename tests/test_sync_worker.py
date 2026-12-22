# -*- coding: utf-8 -*-
"""sync_worker 触发队列回归测试

重点防回归：文件库正在同步时再次触发，不能把任务放回队列并立刻 set event
（那样主循环 wait(1) 立即返回 → 忙等死循环 + 日志暴涨）。
"""

import os
import sys
import threading
from queue import Queue
from unittest.mock import patch

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))

from kb.sync_worker import SyncWorker


def _bare_worker():
    """绕过单例/启动线程，手工构造一个只含触发队列状态的 worker"""
    w = SyncWorker.__new__(SyncWorker)
    w._processing_filebases = set()
    w._trigger_queue = Queue()
    w._trigger_event = threading.Event()
    w._deferred_triggers = {}
    w._defer_logged = set()
    return w


class TestTriggerDeferral:

    def test_processing_filebase_deferred_not_requeued(self):
        w = _bare_worker()
        w._processing_filebases.add('fb1')
        w._trigger_queue.put(('u1', 'fb1'))

        with patch('kb.sync_worker.threading.Thread') as thread_cls:
            w._process_triggered_syncs()

        assert w._trigger_queue.empty(), '处理中的任务不应被放回队列（否则忙等）'
        assert 'fb1' in w._deferred_triggers
        assert not w._trigger_event.is_set(), '挂起后不能 set event，否则主循环立刻空转'
        thread_cls.assert_not_called()

        # 重复触发只记一次 defer 日志
        w._trigger_queue.put(('u1', 'fb1'))
        with patch('kb.sync_worker.threading.Thread'):
            w._process_triggered_syncs()
        assert w._trigger_queue.empty()
        assert 'fb1' in w._deferred_triggers

    def test_promote_only_when_finished(self):
        w = _bare_worker()
        w._deferred_triggers['fb1'] = ('u1', 'fb1')

        # 仍在处理中：保持挂起
        w._processing_filebases.add('fb1')
        w._promote_deferred_triggers()
        assert w._trigger_queue.empty()
        assert 'fb1' in w._deferred_triggers

        # 处理完成：放回队列，等待 _process_triggered_syncs 起线程
        w._processing_filebases.discard('fb1')
        w._promote_deferred_triggers()
        assert 'fb1' not in w._deferred_triggers
        assert w._trigger_queue.qsize() == 1
        user_id, fb_id = w._trigger_queue.get_nowait()
        assert (user_id, fb_id) == ('u1', 'fb1')

    def test_idle_filebase_starts_sync_thread(self):
        w = _bare_worker()
        w._trigger_queue.put(('u1', 'fb2'))
        with patch('kb.sync_worker.threading.Thread') as thread_cls:
            w._process_triggered_syncs()
        thread_cls.assert_called_once()
        assert thread_cls.call_args.kwargs.get('args') == ('u1', 'fb2')
        assert w._trigger_queue.empty()
        assert not w._deferred_triggers

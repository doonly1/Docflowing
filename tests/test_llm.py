"""测试 LLM 调用模块的指数退避重试机制"""

import sys
import os
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))

from unittest.mock import patch, Mock

import pytest
from kb.llm import _request_with_retry, _RETRYABLE_STATUSES


class TestRequestWithRetry:
    """测试 _request_with_retry 重试和退避逻辑"""

    def test_success_on_first_try(self):
        """正常情况：第一次请求即成功，不应重试"""
        mock_resp = Mock()
        mock_resp.status_code = 200
        mock_resp.raise_for_status.return_value = None

        with patch('kb.llm.requests.request', return_value=mock_resp) as mock_request:
            result = _request_with_retry('GET', 'http://test.local/api')
            assert result is mock_resp
            assert mock_request.call_count == 1

    def test_retry_on_timeout(self):
        """超时异常：应重试最多 3 次后抛出"""
        mock_resp = Mock()
        mock_resp.status_code = 200
        mock_resp.raise_for_status.return_value = None

        with patch('kb.llm.requests.request', side_effect=[
            TimeoutError('timeout'),  # 第1次：超时
            TimeoutError('timeout'),  # 第2次：超时
            mock_resp,                # 第3次：成功
        ]) as mock_request:
            from requests.exceptions import Timeout
            mock_request.side_effect = [Timeout('timeout'), Timeout('timeout'), mock_resp]
            result = _request_with_retry('GET', 'http://test.local/api', max_retries=3)
            assert result is mock_resp
            assert mock_request.call_count == 3

    def test_retry_on_429(self):
        """HTTP 429：应重试后成功"""
        mock_429 = Mock()
        mock_429.status_code = 429
        mock_429.raise_for_status.side_effect = Exception('rate limit')

        mock_200 = Mock()
        mock_200.status_code = 200
        mock_200.raise_for_status.return_value = None

        with patch('kb.llm.requests.request', side_effect=[mock_429, mock_200]) as mock_request:
            result = _request_with_retry('GET', 'http://test.local/api', max_retries=2)
            assert result is mock_200
            assert mock_request.call_count == 2

    def test_retry_on_503(self):
        """HTTP 503：应重试后成功"""
        mock_503 = Mock()
        mock_503.status_code = 503
        mock_503.raise_for_status.side_effect = Exception('service unavailable')

        mock_200 = Mock()
        mock_200.status_code = 200
        mock_200.raise_for_status.return_value = None

        with patch('kb.llm.requests.request', side_effect=[mock_503, mock_200]) as mock_request:
            result = _request_with_retry('GET', 'http://test.local/api', max_retries=2)
            assert result is mock_200
            assert mock_request.call_count == 2

    def test_give_up_after_max_retries(self):
        """重试耗尽：所有重试均失败，应抛出原始异常"""
        from requests.exceptions import Timeout
        with patch('kb.llm.requests.request', side_effect=Timeout('always timeout')) as mock_request:
            with pytest.raises(Timeout, match='always timeout'):
                _request_with_retry('GET', 'http://test.local/api', max_retries=2)
            assert mock_request.call_count == 2

    def test_give_up_on_non_retryable_status(self):
        """非可重试状态码（如 400）：不重试，直接抛出"""
        mock_400 = Mock()
        mock_400.status_code = 400
        mock_400.raise_for_status.side_effect = Exception('bad request')

        with patch('kb.llm.requests.request', return_value=mock_400) as mock_request:
            with pytest.raises(Exception):
                _request_with_retry('GET', 'http://test.local/api', max_retries=3)
            assert mock_request.call_count == 1  # 只请求一次

    def test_retryable_statuses_exist(self):
        """验证 _RETRYABLE_STATUSES 包含预期的状态码"""
        assert 429 in _RETRYABLE_STATUSES
        assert 500 in _RETRYABLE_STATUSES
        assert 502 in _RETRYABLE_STATUSES
        assert 503 in _RETRYABLE_STATUSES
        assert 504 in _RETRYABLE_STATUSES
        assert len(_RETRYABLE_STATUSES) == 5


class TestLLMFunctions:
    """测试 LLM 调用入口函数的正常路径"""

    def test_is_llm_available_returns_false_without_config(self):
        """未配置 LLM 时返回 False"""
        from kb.llm import is_llm_available

        with patch('kb.llm._get_llm_config', return_value={}):
            assert is_llm_available() is False

    def test_is_llm_available_returns_true_with_config(self):
        """完整配置时返回 True"""
        from kb.llm import is_llm_available

        full_config = {
            'enabled': True,
            'api_key': 'sk-test',
            'base_url': 'https://api.openai.com',
            'model': 'gpt-4',
        }
        with patch('kb.llm._get_llm_config', return_value=full_config):
            assert is_llm_available() is True


_FULL_CFG = {
    'enabled': True,
    'api_key': 'sk-test',
    'base_url': 'https://api.example.com/v1',
    'model': 'test-model',
    'provider': 'openai',
    'temperature': 0.7,
    'max_tokens': 100,
}


class _FakeResp:
    """模拟 requests 的流式响应，iter_lines 返回 SSE 行"""

    def __init__(self, chunks):
        self._chunks = chunks

    def iter_lines(self):
        import json
        for c in self._chunks:
            yield ("data: " + json.dumps(c, ensure_ascii=False)).encode('utf-8')
        yield b"data: [DONE]"

    def close(self):
        pass


def _sse(content=None, finish=None, tool_calls=None):
    delta = {}
    if content is not None:
        delta['content'] = content
    if tool_calls:
        delta['tool_calls'] = tool_calls
    return {'model': 'test-model', 'choices': [{'delta': delta, 'finish_reason': finish}]}


class TestCallLLMWithToolsStream:
    """流式生成器：每个 delta 都必须被处理（防止处理块被误移到循环外）"""

    def _run(self, responses, tools=None, executor=None, max_rounds=5):
        """responses: 每轮一次的 SSE chunk 列表"""
        from kb.llm import call_llm_with_tools_stream
        it = iter(responses)
        with patch('kb.llm._get_llm_config', return_value=_FULL_CFG), \
                patch('kb.llm._validate_base_url', return_value=None), \
                patch('kb.llm._request_with_retry', side_effect=lambda *a, **kw: _FakeResp(next(it))):
            return list(call_llm_with_tools_stream(
                'sys', 'hi', tools=tools, tool_executor=executor, user_id=None,
                max_tool_rounds=max_rounds,
            ))

    def test_all_deltas_emitted_as_tokens(self):
        """多个 delta 应逐个产出 token，且 done 汇总完整内容"""
        events = self._run([[_sse('你'), _sse('好'), _sse(None, 'stop')]])
        tokens = [e['content'] for e in events if e['type'] == 'token']
        assert tokens == ['你', '好']
        done = [e for e in events if e['type'] == 'done'][0]
        assert done['content'] == '你好'

    def test_tool_call_round_then_answer(self):
        """第一轮工具调用（参数分片），第二轮返回文本"""
        executed = []

        def executor(name, args):
            executed.append((name, args))
            return '{"success": true, "results": []}'

        responses = [
            [
                _sse(tool_calls=[{'index': 0, 'id': 'c1', 'function': {'name': 'wiki_search', 'arguments': ''}}]),
                _sse(tool_calls=[{'index': 0, 'function': {'arguments': '{"query": "测试"}'}}]),
                _sse(None, 'tool_calls'),
            ],
            [_sse('答案'), _sse(None, 'stop')],
        ]
        events = self._run(responses, tools=[{'type': 'function'}], executor=executor)
        assert executed == [('wiki_search', {'query': '测试'})]
        assert any(e['type'] == 'tool_call' for e in events)
        done = [e for e in events if e['type'] == 'done'][0]
        assert done['content'] == '答案'
        assert done['tool_calls'] == 1

    def test_model_override(self):
        """对话窗口传入的 model 应覆盖配置里的默认模型；不传则用默认"""
        from kb.llm import call_llm_with_tools_stream
        seen = []

        def fake_req(method, url, **kw):
            seen.append(kw.get('json', {}).get('model'))
            return _FakeResp([_sse('ok'), _sse(None, 'stop')])

        with patch('kb.llm._get_llm_config', return_value=_FULL_CFG), \
                patch('kb.llm._validate_base_url', return_value=None), \
                patch('kb.llm._request_with_retry', side_effect=fake_req):
            list(call_llm_with_tools_stream('sys', 'hi', user_id=None, model='Qwen/Qwen3-8B'))
            list(call_llm_with_tools_stream('sys', 'hi', user_id=None))
        assert seen == ['Qwen/Qwen3-8B', 'test-model']

    def test_thinking_events_and_enable_thinking_false(self):
        """思考模型：reasoning_content 产出 thinking 进度事件（不计入正文）；enable_thinking=False 会进 payload"""
        from kb.llm import call_llm_with_tools_stream
        captured = {}

        def fake_req(method, url, **kw):
            captured['payload'] = kw.get('json', {})
            return _FakeResp([
                {'model': 'test-model', 'choices': [{'delta': {'reasoning_content': '思考' * 20}, 'finish_reason': None}]},
                {'model': 'test-model', 'choices': [{'delta': {'content': '答'}, 'finish_reason': None}]},
                {'model': 'test-model', 'choices': [{'delta': {}, 'finish_reason': 'stop'}]},
            ])

        cfg = dict(_FULL_CFG, enable_thinking=False)
        with patch('kb.llm._get_llm_config', return_value=cfg), \
                patch('kb.llm._validate_base_url', return_value=None), \
                patch('kb.llm._request_with_retry', side_effect=fake_req):
            events = list(call_llm_with_tools_stream('sys', 'hi', user_id=None))

        assert captured['payload'].get('enable_thinking') is False
        thinking = [e for e in events if e['type'] == 'thinking']
        assert thinking and thinking[0]['chars'] == 40
        done = [e for e in events if e['type'] == 'done'][0]
        assert done['content'] == '答'
        assert all('思考' not in e.get('content', '') for e in events if e['type'] == 'token')

    def test_tool_rounds_exhausted_returns_fallback(self):
        """轮次用尽仍无正文：必须给出兜底文案，不能返回空回复"""
        executor = lambda name, args: '{"success": true}'
        responses = [[
            _sse(tool_calls=[{'index': 0, 'id': 'c1', 'function': {'name': 'fb_browse', 'arguments': '{"fb_id": "x"}'}}]),
            _sse(None, 'tool_calls'),
        ]]
        events = self._run(responses, tools=[{'type': 'function'}], executor=executor, max_rounds=0)
        done = [e for e in events if e['type'] == 'done'][0]
        assert done['content'].strip(), '轮次用尽不能返回空内容'
        assert done.get('fallback') is True
        assert done['tool_calls'] == 1

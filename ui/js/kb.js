var WikiKnowledge = {
    messages: [],
    isLoading: false,
    sessionId: null,
    memoryUsage: null,
    _messageHistory: [],
    _historyIndex: -1,
    _historyTempInput: '',

    init: function() {
        if (!document.getElementById('kb-messages')) {
            this._renderView();
            // 初始状态添加 initial class 以便居中
            var container = document.querySelector('.kb-chat-container');
            if (container) container.classList.add('initial');
            // 从 sessionStorage 恢复会话
            var savedId = sessionStorage.getItem('kb_session_id');
            if (savedId) {
                this._restoreSession(savedId);
            }
        }
        this._loadMemoryUsage();
    },
    // ==================== 参考来源右键菜单 ====================
    showSourceContextMenu: function(event, srcIdx) {
        event.preventDefault();
        event.stopPropagation();
        WikiKnowledge._hideSourceContextMenu();

        var src = WikiKnowledge._allSources[srcIdx];
        if (!src) return;

        var isWeb = src._type === 'web';
        var isFile = src.fb_id && src.fb_path;

        var menu = document.createElement('div');
        menu.className = 'kb-context-menu';
        menu.id = 'kb-source-context-menu';

        var html = '';
        html += '<div class="kb-context-menu-item" onclick="WikiKnowledge._contextOpen(' + srcIdx + ')">打开</div>';

        if (isFile) {
            html += '<div class="kb-context-menu-item" onclick="WikiKnowledge._contextSaveAs(' + srcIdx + ')">另存为</div>';
            html += '<div class="kb-context-menu-divider"></div>';
            html += '<div class="kb-context-menu-item" onclick="WikiKnowledge._contextLocate(' + srcIdx + ')">定位到文件库</div>';
        }

        menu.innerHTML = html;

        var menuW = 160, menuH = isFile ? 130 : 42;
        menu.style.left = Math.min(event.clientX, window.innerWidth - menuW) + 'px';
        menu.style.top = Math.min(event.clientY, window.innerHeight - menuH) + 'px';
        document.body.appendChild(menu);

        setTimeout(function() {
            document.addEventListener('click', WikiKnowledge._onContextClickOutside);
            document.addEventListener('contextmenu', WikiKnowledge._onContextClickOutside);
        }, 0);
    },
    _hideSourceContextMenu: function() {
        var menu = document.getElementById('kb-source-context-menu');
        if (menu) menu.remove();
        document.removeEventListener('click', WikiKnowledge._onContextClickOutside);
        document.removeEventListener('contextmenu', WikiKnowledge._onContextClickOutside);
    },
    _onContextClickOutside: function(e) {
        var menu = document.getElementById('kb-source-context-menu');
        if (menu && !menu.contains(e.target)) {
            WikiKnowledge._hideSourceContextMenu();
        }
    },
    _openSource: function(srcIdx) {
        WikiKnowledge._hideSourceContextMenu();
        var src = WikiKnowledge._allSources[srcIdx];
        if (!src) return;

        if (src._type === 'web') {
            window.open(src.path, '_blank');
            return;
        }

        if (src.fb_id && src.fb_path) {
            var url = '/api/fb/' + src.fb_id + '/local-files/open-with-app?path=' + encodeURIComponent(src.fb_path);
            fetch(url, { credentials: 'same-origin' }).then(function(r) { return r.json(); }).then(function(data) {
                if (!data.success) {
                    WikiKnowledge.viewSource(srcIdx);
                }
            }).catch(function() {
                WikiKnowledge.viewSource(srcIdx);
            });
        }
    },
    _contextOpen: function(srcIdx) {
        WikiKnowledge._openSource(srcIdx);
    },
    _contextSaveAs: function(srcIdx) {
        WikiKnowledge._hideSourceContextMenu();
        var src = WikiKnowledge._allSources[srcIdx];
        if (!src || !src.fb_id || !src.fb_path) return;

        var fileName = src.fb_path.split('/').pop();

        if (typeof window.electronAPI !== 'undefined' && window.electronAPI.saveFileAs) {
            window.electronAPI.saveFileAs(fileName).then(function(savePath) {
                if (!savePath) return;
                apiFetch('/api/fb/' + src.fb_id + '/local-files/save-as', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ path: src.fb_path, save_path: savePath })
                }).then(function(r) { return r.json(); }).then(function(data) {
                    if (data.success) {
                        if (typeof showToast === 'function') showToast('文件已保存', 'success');
                    } else {
                        if (typeof showToast === 'function') showToast(data.message || '保存失败', 'error');
                    }
                }).catch(function(err) {
                    if (typeof showToast === 'function') showToast('保存失败: ' + err.message, 'error');
                });
            }).catch(function(err) {
                if (typeof showToast === 'function') showToast('保存失败: ' + err.message, 'error');
            });
        }
    },
    _contextLocate: function(srcIdx) {
        WikiKnowledge._hideSourceContextMenu();
        var src = WikiKnowledge._allSources[srcIdx];
        if (!src || !src.fb_id || !src.fb_path) {
            console.warn('[KB Locate] Invalid source for locate:', src);
            return;
        }

        var fbPath = src.fb_path;
        var dirPath = fbPath.substring(0, fbPath.lastIndexOf('/'));

        console.log('[KB Locate] Storing: fb_id=' + src.fb_id + ', dirPath=' + dirPath + ', targetPath=' + fbPath);

        localStorage.setItem('docflow_current_fb_id', src.fb_id);
        localStorage.setItem('docflow_current_subdir', dirPath);
        localStorage.setItem('docflow_target_file_path', fbPath);

        if (typeof navigateTo === 'function') {
            navigateTo('fb');
        }
    },

    _restoreSession: function(sessionId) {
        var self = this;
        self.sessionId = sessionId;
        apiFetch('/api/kb/session/' + sessionId, { method: 'GET' }).then(function(resp) {
            return resp.json();
        }).then(function(data) {
            if (data.success && data.messages) {
                self.messages = [];  // 清空后重新加载，避免重复
                for (var i = 0; i < data.messages.length; i++) {
                    var m = data.messages[i];
                    var d = new Date(m.timestamp * 1000);
                    var sources;
                if (m.role === 'assistant' && m.sources) {
                    try { sources = JSON.parse(m.sources); } catch(e) { sources = undefined; }
                }
                    self.messages.push({
                        role: m.role,
                        content: m.content,
                        sources: sources,
                        msg_id: m.id,
                        time: d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
                    });
                }
                self._switchToActive();
                self._renderMessages();
            } else {
                // 会话已失效，清除存储
                sessionStorage.removeItem('kb_session_id');
                self.sessionId = null;
            }
        }).catch(function(e) {
            console.error('恢复会话失败:', e);
            sessionStorage.removeItem('kb_session_id');
            self.sessionId = null;
        });
    },

    _saveSessionId: function() {
        if (this.sessionId) {
            sessionStorage.setItem('kb_session_id', this.sessionId);
        } else {
            sessionStorage.removeItem('kb_session_id');
        }
    },

    _loadMemoryUsage: function() {
        var self = this;
        apiFetch('/api/kb/memory/prompt', { method: 'GET' }).then(function(resp) {
            return resp.json();
        }).then(function(data) {
            if (data.success && data.usage_info) {
                self.memoryUsage = data.usage_info;
            }
        }).catch(function(e) {
            console.error('加载记忆使用情况失败:', e);
        });
    },

    sendMessage: function() {
        var inputEl = document.getElementById('kb-input');
        if (!inputEl) return;

        var content = inputEl.value.trim();
        if (!content || this.isLoading) return;

        var self = this;
        if (!this.sessionId) {
            this._createSession(function() {
                self._sendMessageInternal(content);
            });
            return;
        }
        this._sendMessageInternal(content);
    },

    _sendMessageInternal: function(content) {
        this._switchToActive();

        // 首页标签→会话标签：首次发送后转换
        if (this.sessionId && typeof tabManager !== 'undefined') {
            var activeTab = tabManager._findById(tabManager.activeTabId);
            if (activeTab && activeTab.type === 'home') {
                tabManager.convertHomeToChat(this.sessionId, content);
            }
        }

        this.messages.push({
            role: 'user',
            content: content,
            time: new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
        });

        this._messageHistory.push(content);
        if (this._messageHistory.length > 50) this._messageHistory.shift();
        this._historyIndex = -1;
        this._historyTempInput = '';

        var inputEl = document.getElementById('kb-input');
        if (inputEl) {
            inputEl.value = '';
            inputEl.style.height = 'auto';
        }

        this._renderMessages();
        this._recordMessage('user', content);
        this._getAIResponse(content);
    },

    _createSession: function(callback) {
        var self = this;
        apiFetch('/api/kb/session/create', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({})
        }).then(function(resp) {
            return resp.json();
        }).then(function(data) {
            if (data.success) {
                self.sessionId = data.session_id;
                self._saveSessionId();
            }
            if (callback) callback();
        }).catch(function(e) {
            console.error('创建会话失败:', e);
        });
    },

    _renderView: function() {
        var viewEl = document.getElementById('content-view');
        if (!viewEl) return;

        viewEl.innerHTML =
            '<div class="kb-chat-container" id="kb-container">' +
                // 顶栏：右上按钮统一 pane-header-btn
                '<div class="kb-chat-topbar">' +
                    '<div class="kb-header-more-wrapper">' +
                        '<button onclick="WikiKnowledge.toggleMoreMenu(event)" title="更多" class="pane-header-btn">' +
                            '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="5" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="12" cy="19" r="1.5"/></svg>' +
                        '</button>' +
                        '<div class="kb-header-more-dropdown" id="kb-header-more-dropdown" style="display:none">' +
                            '<div class="kb-header-more-item" onclick="WikiKnowledge.showMemory();WikiKnowledge.toggleMoreMenu(event)">记忆</div>' +
                            '<div class="kb-header-more-item" onclick="WikiKnowledge.showSkills();WikiKnowledge.toggleMoreMenu(event)">技能</div>' +
                        '</div>' +
                    '</div>' +
                    '<button onclick="WikiKnowledge.showLLMSettings()" title="LLM 设置" class="pane-header-btn">' +
                        '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>' +
                    '</button>' +
                '</div>' +
                // 头部（初始隐藏，对话后显示）
                '<div class="kb-chat-header" id="kb-header" style="display:none">' +
                '</div>' +
                // 消息区（初始隐藏）
                '<div class="kb-chat-messages" id="kb-messages" style="display:none">' +
                    '<div class="kb-chat-empty" id="kb-empty-state">' +
                        '<div class="icon">💬</div>' +
                        '<div class="title">开始对话</div>' +
                        '<div class="desc">与AI助手对话，它将基于记忆与技能持续进化</div>' +
                    '</div>' +
                    '<div class="kb-chat-messages-inner" id="kb-messages-inner"></div>' +
                '</div>' +
                // 初始居中区（移除快捷按钮）
                '<div class="kb-chat-initial-area" id="kb-initial-area">' +
                    '<div class="kb-chat-greeting-title">知识库</div>' +
                '</div>' +
                // 输入区（始终在底部）
                '<div class="kb-chat-input-area">' +
                    '<div class="kb-chat-input-wrapper">' +
                        '<textarea id="kb-input" rows="1" placeholder="输入消息，检索与会话..." onkeydown="WikiKnowledge.handleKeyDown(event)" oninput="WikiKnowledge.autoResize(this)"></textarea>' +
                        '<div class="kb-chat-input-actions">' +
                            '<select id="kb-chat-model-select" class="kb-chat-model-select" title="选择模型" onchange="WikiKnowledge._onChatModelChange()">' +
                                '<option value="">默认模型</option>' +
                            '</select>' +
                            '<button class="kb-chat-send-btn" onclick="WikiKnowledge.sendMessage()" title="发送">' +
                                '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 2L11 13M22 2L15 22L11 13L2 9L22 2Z"/></svg>' +
                            '</button>' +
                        '</div>' +
                    '</div>' +
                '</div>' +
            '</div>' +
            '<div class="kb-sidebar-overlay" id="kb-sidebar-overlay" onclick="WikiKnowledge.closeSidebar()"></div>' +
            '<div class="kb-sidebar" id="kb-sidebar">' +
                '<div class="kb-sidebar-header">' +
                    '<h4 id="kb-sidebar-title">面板</h4>' +
                    '<button onclick="WikiKnowledge.closeSidebar()">&times;</button>' +
                '</div>' +
                '<div class="kb-sidebar-content" id="kb-sidebar-content"></div>' +
            '</div>';

        // 点击页面其他地方关闭更多下拉菜单
        if (!window._kbHeaderClickHandler) {
            window._kbHeaderClickHandler = true;
            document.addEventListener('click', function(e) {
                var dropdown = document.getElementById('kb-header-more-dropdown');
                if (!dropdown || dropdown.style.display === 'none') return;
                var wrapper = dropdown.closest('.kb-header-more-wrapper');
                if (wrapper && !wrapper.contains(e.target)) {
                    dropdown.style.display = 'none';
                }
            });
        }

        // 初始化输入框旁的模型选择器
        this._initChatModelSelector();
    },

    // ==================== 对话窗口模型选择器 ====================

    _chatDefaultModel: '',

    _initChatModelSelector: function() {
        var self = this;
        var sel = document.getElementById('kb-chat-model-select');
        if (!sel) return;
        var saved = self._getSavedChatModel();
        apiFetch('/api/kb/llm-config', { method: 'GET', showError: false, timeout: 10000 })
            .then(function(r) { return r.json(); })
            .then(function(data) {
                var cfg = (data && data.success && data.config) || {};
                var defaultModel = cfg.model || '';
                self._chatDefaultModel = defaultModel;
                self._renderChatModelOptions([], defaultModel, saved);
                // 用服务端已保存的 Key 拉可用模型列表；拉不到就只留「默认」一项
                apiFetch('/api/kb/llm-models', { method: 'POST', body: JSON.stringify({}), showError: false, timeout: 15000 })
                    .then(function(r) { return r.json(); })
                    .then(function(md) {
                        if (md && md.success && md.models && md.models.length) {
                            self._renderChatModelOptions(md.models, defaultModel, self._getSavedChatModel());
                        }
                    }).catch(function() {});
            }).catch(function() {});
    },

    _getSavedChatModel: function() {
        try { return localStorage.getItem('kb_chat_model') || ''; } catch (e) { return ''; }
    },

    _getSelectedChatModel: function() {
        var sel = document.getElementById('kb-chat-model-select');
        if (sel) return sel.value || '';
        return this._getSavedChatModel();
    },

    _renderChatModelOptions: function(models, defaultModel, selected) {
        var sel = document.getElementById('kb-chat-model-select');
        if (!sel) return;
        var list = (models || []).slice();
        if (defaultModel && list.indexOf(defaultModel) === -1) list.unshift(defaultModel);
        if (selected && list.indexOf(selected) === -1) selected = '';
        var html = '<option value="">默认（' + this._escapeHtml(defaultModel || '跟随设置') + '）</option>';
        for (var i = 0; i < list.length; i++) {
            var m = list[i];
            html += '<option value="' + this._escapeHtml(m) + '"' + (m === selected ? ' selected' : '') + '>' +
                this._escapeHtml(m) + '</option>';
        }
        sel.innerHTML = html;
        sel.value = selected || '';
        sel.title = selected ? ('当前模型：' + selected) : ('默认模型：' + (defaultModel || '跟随设置'));
    },

    _onChatModelChange: function() {
        var sel = document.getElementById('kb-chat-model-select');
        if (!sel) return;
        try {
            if (sel.value) localStorage.setItem('kb_chat_model', sel.value);
            else localStorage.removeItem('kb_chat_model');
        } catch (e) {}
        sel.title = sel.value ? ('当前模型：' + sel.value) : ('默认模型：' + (this._chatDefaultModel || '跟随设置'));
    },

    _switchToActive: function() {
        var initialArea = document.getElementById('kb-initial-area');
        var header = document.getElementById('kb-header');
        var messages = document.getElementById('kb-messages');
        if (!initialArea) return;
        initialArea.style.display = 'none';
        if (header) header.style.display = '';
        if (messages) messages.style.display = 'flex';
        var container = document.querySelector('.kb-chat-container');
        if (container) container.classList.remove('initial');
    },

    _switchToInitial: function() {
        var initialArea = document.getElementById('kb-initial-area');
        var header = document.getElementById('kb-header');
        var messages = document.getElementById('kb-messages');
        if (!initialArea) return;
        initialArea.style.display = 'flex';
        if (header) header.style.display = 'none';
        if (messages) messages.style.display = 'none';
        var container = document.querySelector('.kb-chat-container');
        if (container) container.classList.add('initial');
    },

    handleKeyDown: function(event) {
        if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            this.sendMessage();
            return;
        }
        if (event.key === 'ArrowUp') {
            event.preventDefault();
            this._navigateHistory(-1);
        } else if (event.key === 'ArrowDown') {
            event.preventDefault();
            this._navigateHistory(1);
        }
    },

    autoResize: function(textarea) {
        textarea.style.height = 'auto';
        textarea.style.height = Math.min(textarea.scrollHeight, 200) + 'px';
    },

    _navigateHistory: function(direction) {
        var inputEl = document.getElementById('kb-input');
        if (!inputEl || this._messageHistory.length === 0) return;

        if (direction === -1) {
            if (this._historyIndex === -1) {
                this._historyTempInput = inputEl.value;
                this._historyIndex = this._messageHistory.length - 1;
            } else if (this._historyIndex > 0) {
                this._historyIndex--;
            } else {
                return;
            }
            inputEl.value = this._messageHistory[this._historyIndex];
        } else {
            if (this._historyIndex === -1) return;
            if (this._historyIndex < this._messageHistory.length - 1) {
                this._historyIndex++;
                inputEl.value = this._messageHistory[this._historyIndex];
            } else {
                this._historyIndex = -1;
                inputEl.value = this._historyTempInput;
                this._historyTempInput = '';
            }
        }
        this.autoResize(inputEl);
        inputEl.selectionStart = inputEl.selectionEnd = inputEl.value.length;
    },

    _getAIResponse: function(query) {
        var self = this;
        this.isLoading = true;

        // 递增 nonce，使旧流回调失效（同一标签重新请求时）
        this._streamNonce = (this._streamNonce || 0) + 1;
        var currentNonce = this._streamNonce;

        var typingHtml =
            '<div class="kb-chat-message assistant" id="kb-typing">' +
                '<div class="kb-chat-message-content">' +
                    '<div class="kb-chat-message-bubble">' +
                        '<div class="kb-chat-typing">' +
                            '<span>正在思考</span>' +
                            '<div class="kb-chat-typing-dots">' +
                                '<span></span><span></span><span></span>' +
                            '</div>' +
                        '</div>' +
                        '<div class="kb-chat-stop-btn-wrapper" style="margin-top:8px;text-align:center;">' +
                            '<button class="kb-chat-stop-btn" onclick="WikiKnowledge.stopResponse()" title="停止响应">' +
                                '<svg viewBox="0 0 24 24" fill="currentColor" width="14" height="14"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>' +
                                ' 停止' +
                            '</button>' +
                        '</div>' +
                    '</div>' +
                '</div>' +
            '</div>';

        var innerEl = document.getElementById('kb-messages-inner');
        if (innerEl) {
            innerEl.insertAdjacentHTML('beforeend', typingHtml);
            self._scrollToBottom();
        }

        var bodyData = { query: query, max_chars: 4000, stream: true };
        if (self.sessionId) {
            bodyData.session_id = self.sessionId;
        }
        // 输入框旁选中的模型（为空则不传，后端沿用设置里的默认模型）
        var chosenModel = self._getSelectedChatModel();
        if (chosenModel) {
            bodyData.model = chosenModel;
        }

        apiFetch('/api/kb/agent/context', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(bodyData),
            // 流式对话可能包含多轮工具调用，耗时远超 30s；不设超时，中断交给「停止」按钮
            timeout: 0
        }).then(function(resp) {
            if (!resp.ok) {
                throw new Error('服务器错误: ' + resp.status);
            }
            var contentType = resp.headers.get('content-type');
            // SSE 流式响应
            if (contentType && contentType.indexOf('text/event-stream') !== -1) {
                return self._handleStreamResponse(resp, query);
            }
            // 非流式 JSON 降级
            return resp.json().then(function(data) {
                self._handleJsonResponse(data, query);
            });
        }).catch(function(e) {
            // nonce 不匹配 → 已发起新流，忽略旧错误
            if (self._streamNonce !== currentNonce) return;

            var typingEl = document.getElementById('kb-typing');
            if (typingEl) typingEl.remove();

            var msg = (e && e.message) || '';
            var displayMsg = '';
            if (msg.indexOf('abort') !== -1 || msg.indexOf('BodyStreamBuffer') !== -1) {
                displayMsg = '连接已断开，请重新发送。';
            } else if (/[\u4e00-\u9fff]/.test(msg)) {
                displayMsg = msg;
            } else {
                displayMsg = '抱歉，发生了错误: ' + msg + '。请稍后重试。';
            }

            self.messages.push({
                role: 'assistant',
                content: displayMsg,
                time: new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
            });

            self._renderMessages();
            self.isLoading = false;
        });
    },

    // ==================== 流式 SSE 处理 ====================

    _handleStreamResponse: function(response, query) {
        var self = this;
        var streamSession = self.sessionId;  // 捕获发起流时的会话 ID
        var reader = response.body.getReader();
        var decoder = new TextDecoder();
        var buffer = '';
        var fullContent = '';
        var sources = [];
        var doneContent = '';
        var hasFirstToken = false;
        var tokenCount = 0;          // 累计 token 数，用于批量更新
        var renderPending = false;    // 防止重复调度 rAF
        var isAborted = false;        // 标记是否非正常中断

        // 检查当前标签的会话是否还是当初发起流的那个
        function isStreamValid() {
            return self.sessionId === streamSession;
        }

        // 批量渲染：只在新 token 到达足够多或收到 done 时才刷新 DOM
        function scheduleRender() {
            if (renderPending) return;
            renderPending = true;
            requestAnimationFrame(function() {
                renderPending = false;
                var streamEl = document.getElementById('kb-streaming');
                var bubble = streamEl ? streamEl.querySelector('.kb-chat-message-bubble') : null;
                if (bubble && fullContent) {
                    bubble.innerHTML = self._formatContent(fullContent);
                    self._scrollToBottom();
                }
            });
        }

        function processSSELine(line) {
            if (!line.startsWith('data: ')) return;
            var jsonStr = line.substring(6);
            var event;
            try {
                event = JSON.parse(jsonStr);
            } catch (e) {
                return;
            }

            switch (event.type) {
                case 'source':
                    sources = event.sources || [];
                    break;

                case 'thinking':
                    (function(evt) {
                        var span = document.querySelector('#kb-typing .kb-chat-typing > span');
                        if (span) span.textContent = '深度思考中，已输出 ' + (evt.chars || 0) + ' 字';
                    })(event);
                    break;

                case 'token':
                    if (!hasFirstToken) {
                        hasFirstToken = true;
                        self._replaceTypingWithStreaming(event.content);
                    }
                    fullContent += event.content;
                    tokenCount++;
                    // 每 3 个 token 或首次 token 时刷新 DOM
                    if (tokenCount % 3 === 1 || tokenCount <= 2) {
                        scheduleRender();
                    }
                    break;

                case 'tool_call':
                    (function(evt) {
                        var typingEl = document.getElementById('kb-typing');
                        if (!typingEl) return;
                        var typingDiv = typingEl.querySelector('.kb-chat-typing');
                        if (!typingDiv) return;
                        var label = evt.name === 'wiki_search' ? '知识库' :
                                    evt.name === 'wiki_read' ? '读取文档' :
                                    (evt.name || '工具');
                        var queryText = '';
                        if (evt.arguments && evt.arguments.query) {
                            queryText = '「' + String(evt.arguments.query).substring(0, 60) + '」';
                        } else if (evt.arguments && evt.arguments.path) {
                            queryText = '「' + String(evt.arguments.path).substring(0, 60) + '」';
                        }
                        typingDiv.innerHTML =
                            '<div style="color:#888;font-size:13px;margin-bottom:4px;">🔍 正在' + label + queryText + '</div>' +
                            '<div class="kb-chat-typing-dots"><span></span><span></span><span></span></div>';
                    })(event);
                    break;

                case 'tool_result':
                    (function(evt) {
                        var typingEl = document.getElementById('kb-typing');
                        if (!typingEl) return;
                        var typingDiv = typingEl.querySelector('.kb-chat-typing');
                        if (!typingDiv) return;
                        if (evt.tool_name === 'wiki_search') {
                            try {
                                var resultData = JSON.parse(evt.result);
                                if (resultData.success) {
                                    var count = resultData.count || 0;
                                    typingDiv.innerHTML =
                                        '<div style="color:#888;font-size:13px;margin-bottom:4px;">📄 已找到 <strong>' + count + '</strong> 篇相关文档</div>' +
                                        '<div class="kb-chat-typing-dots"><span></span><span></span><span></span></div>';
                                }
                            } catch(e) {
                                // JSON 解析失败，忽略
                            }
                        } else if (evt.tool_name === 'wiki_read') {
                            typingDiv.innerHTML =
                                '<div style="color:#888;font-size:13px;margin-bottom:4px;">📖 文档内容已获取</div>' +
                                '<div class="kb-chat-typing-dots"><span></span><span></span><span></span></div>';
                        }
                    })(event);
                    break;

                case 'done':
                    if (!isStreamValid()) return;
                    doneContent = event.content || fullContent;
                    self._finalizeStream(doneContent, sources, query, event);
                    break;

                case 'interrupted':
                    if (!isStreamValid()) return;
                    self._finalizeStream(fullContent || '(已中断)', sources, query, {interrupted: true});
                    break;

                case 'error':
                    if (!isStreamValid()) return;
                    self._finalizeStreamError(event.message || '未知错误');
                    break;
            }
        }

        function pump() {
            reader.read().then(function(result) {
                if (result.done) {
                    // 处理 buffer 中剩余的内容
                    var remaining = buffer;
                    buffer = '';
                    var lines = remaining.split('\n');
                    for (var i = 0; i < lines.length; i++) {
                        var l = lines[i].trim();
                        if (l) processSSELine(l);
                    }
                    // 流结束但未收到 done 事件（降级）
                    if (!doneContent && fullContent) {
                        if (!isStreamValid()) return;
                        self._finalizeStream(fullContent, sources, query, {});
                    }
                    return;
                }

                buffer += decoder.decode(result.value, {stream: true});
                var lines = buffer.split('\n');
                buffer = lines.pop() || '';

                for (var i = 0; i < lines.length; i++) {
                    var l = lines[i].trim();
                    if (l) processSSELine(l);
                }

                pump();
            }).catch(function(e) {
                var msg = (e && e.message) || '';
                var isAbort = (
                    msg.indexOf('abort') !== -1 ||
                    msg.indexOf('BodyStreamBuffer') !== -1 ||
                    msg.indexOf('network error') !== -1
                );

                if (isAbort) {
                    // 流被中止（如切换标签页导致 WebView2 终止 ReadableStream）
                    isAborted = true;
                    if (!isStreamValid()) {
                        self.isLoading = false;
                        return;
                    }
                    // 如果已经有返回内容，保留已收到的部分
                    if (fullContent) {
                        self._finalizeStream(fullContent, sources, query, {interrupted: true});
                    } else {
                        // 完全没有内容，显示友好的断开提示
                        self._finalizeStreamError('连接已断开，请重新发送');
                    }
                } else {
                    if (!isStreamValid()) {
                        self.isLoading = false;
                        return;
                    }
                    self._finalizeStreamError(msg);
                }
            });
        }

        pump();
    },

    _replaceTypingWithStreaming: function(firstContent) {
        var typingEl = document.getElementById('kb-typing');
        if (!typingEl) return;
        typingEl.id = 'kb-streaming';
        var bubble = typingEl.querySelector('.kb-chat-message-bubble');
        if (bubble) {
            bubble.innerHTML = this._formatContent(firstContent);
            this._scrollToBottom();
        }
    },

    _appendStreamContent: function(content) {
        var streamEl = document.getElementById('kb-streaming');
        if (!streamEl) {
            // 兜底：如果流式消息元素不存在，使用 typing 元素
            streamEl = document.getElementById('kb-typing');
            if (streamEl) streamEl.id = 'kb-streaming';
        }
        if (!streamEl) return;
        var bubble = streamEl.querySelector('.kb-chat-message-bubble');
        if (bubble) {
            // 获取当前文本内容 + 追加新 token，重新渲染
            var currentText = bubble.textContent || '';
            bubble.innerHTML = this._formatContent(currentText + content);
            this._scrollToBottom();
        }
    },

    _finalizeStream: function(content, sources, query, event) {
        var self = this;
        var streamEl = document.getElementById('kb-streaming');
        var typingEl = document.getElementById('kb-typing');
        var el = streamEl || typingEl;
        if (el) el.remove();

        var interrupted = event.interrupted || false;
        var responseModel = event.model || null;

        self.messages.push({
            role: 'assistant',
            content: content || '',
            sources: sources || [],
            interrupted: interrupted,
            model: responseModel,
            time: new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
        });

        self._recordMessage('assistant', content || '', sources);
        self.isLoading = false;

        // 只在 KB 聊天标签可见时才渲染，否则切回来后 _restoreSession 会从服务端加载
        if (document.getElementById('kb-messages-inner')) {
            self._renderMessages();
        }
    },

    _finalizeStreamError: function(message) {
        var self = this;
        var streamEl = document.getElementById('kb-streaming');
        var typingEl = document.getElementById('kb-typing');
        var el = streamEl || typingEl;
        if (el) el.remove();

        // 已经是友好的中文错误信息，直接使用；否则添加通用前缀
        var displayMsg = (/[\u4e00-\u9fff]/.test(message)) ? message : '抱歉，发生了错误: ' + message + '。请稍后重试。';

        self.messages.push({
            role: 'assistant',
            content: displayMsg,
            time: new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
        });

        self.isLoading = false;
        if (document.getElementById('kb-messages-inner')) {
            self._renderMessages();
        }
    },

    _handleJsonResponse: function(data, query) {
        var self = this;
        var typingEl = document.getElementById('kb-typing');
        if (typingEl) typingEl.remove();

        var answer = '';
        var interrupted = data.interrupted || false;
        if (data.success && data.context) {
            answer = self._generateAnswer(query, data.context, data.sources || [], data.llm_used);
        } else if (interrupted) {
            answer = data.context || '(已中断)';
        } else {
            answer = data.message || '';
        }

        if (data.session_id) {
            self.sessionId = data.session_id;
        }
        if (data.memory_usage) {
            self.memoryUsage = data.memory_usage;
        }

        self.messages.push({
            role: 'assistant',
            content: answer,
            sources: data.sources || [],
            interrupted: interrupted,
            time: new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
        });

        self._recordMessage('assistant', answer, data.sources);
        self.isLoading = false;
        if (document.getElementById('kb-messages-inner')) {
            self._renderMessages();
        }
    },

    stopResponse: function() {
        var self = this;
        if (!self.sessionId) return;
        apiFetch('/api/kb/agent/stop', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ session_id: self.sessionId })
        }).then(function(data) {
            console.log('停止信号已发送:', data);
        }).catch(function(e) {
            console.error('停止请求失败:', e);
        });
    },

    _recordMessage: function(role, content, sources) {
        if (!this.sessionId) return;
        var self = this;
        var idx = this.messages.length - 1;
        var body = { role: role, content: content };
        if (sources && sources.length > 0) {
            body.sources = JSON.stringify(sources);
        }
        apiFetch('/api/kb/session/' + this.sessionId + '/message', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        }).then(function(resp) {
            return resp.json();
        }).then(function(data) {
            if (data.success && data.message_id && self.messages[idx]) {
                self.messages[idx].msg_id = data.message_id;
            }
        }).catch(function(e) {
            console.error('记录消息失败:', e);
        });
    },

    _generateAnswer: function(query, context, sources, llmUsed) {
        return context;
    },

    copyMessage: function(index) {
        var msg = this.messages[index];
        if (!msg) return;
        var text = msg.content;
        var btn = document.querySelector('button[onclick="WikiKnowledge.copyMessage(' + index + ')"]');
        var restoreBtn = function() {
            if (!btn) return;
            btn.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
            btn.style.color = '#999';
            btn.title = '复制';
        };

        var doCopy = function() {
            if (btn) {
                btn.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="#52c41a" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';
                btn.style.color = '#52c41a';
                btn.title = '已复制';
            }
            setTimeout(restoreBtn, 1500);
        };

        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(doCopy).catch(function() {
                var ta = document.createElement('textarea');
                ta.value = text;
                ta.style.position = 'fixed';
                ta.style.opacity = '0';
                document.body.appendChild(ta);
                ta.select();
                document.execCommand('copy');
                document.body.removeChild(ta);
                doCopy();
            });
        } else {
            var ta = document.createElement('textarea');
            ta.value = text;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            document.body.removeChild(ta);
            doCopy();
        }
    },

    deleteMessage: function(index) {
        var msg = this.messages[index];
        if (!msg) return;
        var self = this;
        showConfirm('确定要删除这条消息吗？').then(function(ok) {
            if (!ok) return;
            var idsToDelete = [];
            var deleteCount = 0;

            if (msg.role === 'assistant' && index > 0 && self.messages[index - 1].role === 'user') {
                if (self.messages[index].msg_id) idsToDelete.push(self.messages[index].msg_id);
                if (self.messages[index - 1].msg_id) idsToDelete.push(self.messages[index - 1].msg_id);
                deleteCount = 2;
            } else if (msg.role === 'user' && index + 1 < self.messages.length && self.messages[index + 1].role === 'assistant') {
                if (self.messages[index].msg_id) idsToDelete.push(self.messages[index].msg_id);
                if (self.messages[index + 1].msg_id) idsToDelete.push(self.messages[index + 1].msg_id);
                deleteCount = 2;
            } else {
                if (msg.msg_id) idsToDelete.push(msg.msg_id);
                deleteCount = 1;
            }

            var doLocalDelete = function() {
                if (msg.role === 'assistant' && index > 0 && self.messages[index - 1].role === 'user') {
                    self.messages.splice(index - 1, 2);
                } else if (msg.role === 'user' && index + 1 < self.messages.length && self.messages[index + 1].role === 'assistant') {
                    self.messages.splice(index, 2);
                } else {
                    self.messages.splice(index, 1);
                }
                self._renderMessages();
            };

            if (idsToDelete.length > 0 && self.sessionId) {
                apiFetch('/api/kb/session/' + self.sessionId + '/messages', {
                    method: 'DELETE',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ message_ids: idsToDelete })
                }).catch(function(e) {
                    console.error('删除消息失败:', e);
                }).then(function() {
                    doLocalDelete();
                });
            } else {
                doLocalDelete();
            }
        });
    },

    retryMessage: function(index) {
        var msg = this.messages[index];
        if (!msg || msg.role !== 'user') return;

        // 删除这条消息及之后的所有消息
        this.messages.splice(index);
        this._renderMessages();

        // 重新发送
        this._getAIResponse(msg.content);
    },

    _renderMessages: function() {
        var messagesEl = document.getElementById('kb-messages');
        var emptyEl = document.getElementById('kb-empty-state');
        var innerEl = document.getElementById('kb-messages-inner');
        if (!messagesEl || !innerEl) return;

        this._allSources = [];

        if (this.messages.length === 0) {
            if (emptyEl) emptyEl.style.display = 'flex';
            innerEl.innerHTML = '';
            return;
        }

        if (emptyEl) emptyEl.style.display = 'none';

        var html = '';
        for (var i = 0; i < this.messages.length; i++) {
            var msg = this.messages[i];
            var roleClass = msg.role;

            html +=
                '<div class="kb-chat-message ' + roleClass + '">' +
                    '<div class="kb-chat-message-content">' +
                        '<div class="kb-chat-message-bubble' + (msg.interrupted ? ' interrupted' : '') + '">' +
                            this._formatContent(msg.content) +
                            (msg.interrupted ? '<div class="kb-chat-interrupted-badge">⏹ 已中断</div>' : '') +
                        '</div>';

            var actionsHtml = '';
            if (!this.isLoading) {
                actionsHtml = '<span class="kb-chat-msg-actions">' +
                    '<button class="kb-chat-msg-btn" title="复制" onclick="WikiKnowledge.copyMessage(' + i + ')"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg></button>' +
                    '<button class="kb-chat-msg-btn" title="删除" onclick="WikiKnowledge.deleteMessage(' + i + ')"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg></button>';
                if (msg.role === 'user') {
                    actionsHtml += '<button class="kb-chat-msg-btn" title="重试" onclick="WikiKnowledge.retryMessage(' + i + ')"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M23 4v6h-6"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg></button>';
                }
                actionsHtml += '</span>';
            }

            html += '<div class="kb-chat-message-time">' +
                        '<span>' + msg.time + '</span>' +
                        (msg.model ? '<span style="margin-left:8px;font-size:10px;color:#aaa;">' + this._escapeHtml(msg.model) + '</span>' : '') +
                        actionsHtml +
                    '</div>';

            if (msg.sources && msg.role === 'assistant' && msg.sources.length > 0) {
                var maxVisible = 3;
                html += '<div class="kb-chat-sources" id="kb-src-' + i + '">' +
                    '<div class="kb-chat-sources-title">参考来源</div>';
                for (var j = 0; j < msg.sources.length; j++) {
                    var src = msg.sources[j];
                    var srcIdx = this._allSources.length;
                    this._allSources.push(src);
                    var detectPath = src.fb_path || src.path;
                    var pathName = detectPath ? detectPath.split('/').pop() : '';
                    var displayName = pathName || src.title || src.path || '';
                    html += '<div class="kb-chat-source-item"' + (j >= maxVisible ? ' style="display:none"' : '') + '>' +
                        '<span class="icon">' + (src._type === 'web' ? '&#x1F310;' : '&#x1F4C4;') + '</span>' +
                        '<a href="javascript:void(0)" onclick="WikiKnowledge._openSource(' + srcIdx + ');return false;" oncontextmenu="WikiKnowledge.showSourceContextMenu(event,' + srcIdx + ');return false;">' + this._escapeHtml(displayName) + '</a>' +
                    '</div>';
                }
                if (msg.sources.length > maxVisible) {
                    html += '<div class="kb-chat-source-toggle" onclick="WikiKnowledge.toggleSources(' + i + ')">&#x1F4D6; 更多 ' + (msg.sources.length - maxVisible) + ' 条</div>';
                }
                html += '</div>';
            }

            html += '</div>' +
                '</div>';
        }

        innerEl.innerHTML = html;
        this._scrollToBottom();
    },

    _formatContent: function(content) {
        if (!content) return '';
        var escaped = content
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');

        // 代码块（保持原样）
        escaped = escaped.replace(/```(\w*)\n([\s\S]*?)```/g, '<pre><code class="language-$1">$2</code></pre>');

        // 连续引用块 > text
        escaped = escaped.replace(/((?:^&gt;\s?.*\n?)+)/gm, function(m) {
            var lines = m.split('\n').filter(function(l) { return l.trim(); });
            return '<blockquote>' + lines.map(function(l) { return l.replace(/^&gt;\s?/, ''); }).join('<br>') + '</blockquote>';
        });

        // 无序列表（支持嵌套和任务列表）
        escaped = escaped.replace(/((?:^[ \t]*[\*\-]\s+.*\n?)+)/gm, function(m) {
            var lines = m.split('\n').filter(function(l) { return l.trim(); });
            var items = lines.map(function(l) {
                var indent = l.search(/\S/);
                var raw = l.trim().replace(/^[\*\-]\s+/, '');
                var task = raw.match(/^\[([ x])\]\s*/);
                return {
                    indent: indent,
                    content: task ? raw.replace(/^\[[ x]\]\s*/, '') : raw,
                    isTask: !!task,
                    checked: task && task[1] === 'x'
                };
            });

            function build(start, parentIndent) {
                var html = '<ul>';
                var i = start;
                while (i < items.length) {
                    if (items[i].indent <= parentIndent && i > start) break;
                    var it = items[i];
                    var label = it.isTask
                        ? '<input type="checkbox" class="kb-task-checkbox"' + (it.checked ? ' checked' : '') + ' disabled>' + it.content
                        : it.content;
                    if (i + 1 < items.length && items[i + 1].indent > it.indent) {
                        var sub = build(i + 1, it.indent);
                        html += '<li>' + label + sub + '</li>';
                        i = sub.nextIdx;
                    } else {
                        html += '<li>' + label + '</li>';
                        i++;
                    }
                }
                html += '</ul>';
                return { html: html, nextIdx: i };
            }

            return build(0, -1).html;
        });

        // 有序列表 1. item（连续行）
        escaped = escaped.replace(/((?:^\d+\.\s+.*\n?)+)/gm, function(m) {
            var items = m.split('\n').filter(function(l) { return l.trim(); });
            return '<ol>' + items.map(function(l) { return '<li>' + l.replace(/^\d+\.\s+/, '') + '</li>'; }).join('') + '</ol>';
        });

        // 水平分割线
        escaped = escaped.replace(/^[-*_]{3,}\s*$/gm, '<hr>');

        // 图片（在链接之前处理）
        escaped = escaped.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, '<img src="$2" alt="$1" class="kb-inline-img">');

        // 内联格式
        escaped = escaped.replace(/`([^`]+)`/g, '<code>$1</code>');
        escaped = escaped.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
        escaped = escaped.replace(/\*([^*]+)\*/g, '<em>$1</em>');
        escaped = escaped.replace(/~~([^~]+)~~/g, '<del>$1</del>');
        escaped = escaped.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');

        // 标题（在 \n→<br> 之前处理，同时消耗标题后的空行避免多余间距）
        escaped = escaped.replace(/^###\s+(.+)\n*/gm, '<h3>$1</h3>');
        escaped = escaped.replace(/^##\s+(.+)\n*/gm, '<h2>$1</h2>');
        escaped = escaped.replace(/^#\s+(.+)\n*/gm, '<h1>$1</h1>');

        // 表格（在 \n→<br> 之前处理）
        escaped = escaped.replace(/((?:^\|.*(?:\n|$))+)/gm, function(m) {
            var lines = m.split('\n').filter(function(l) { return l.trim(); });
            if (lines.length < 2) return m;
            if (!/^\|[-:|\s]+\|$/.test(lines[1].trim())) return m;

            var parseRow = function(line) {
                var row = line.trim();
                if (row.charAt(0) === '|') row = row.substring(1);
                if (row.charAt(row.length - 1) === '|') row = row.substring(0, row.length - 1);
                return row.split('|').map(function(c) { return c.trim(); });
            };

            var headerCells = parseRow(lines[0]);
            var html = '<table><thead><tr>';
            headerCells.forEach(function(c) { html += '<th>' + c + '</th>'; });
            html += '</tr></thead><tbody>';

            for (var i = 2; i < lines.length; i++) {
                var rowCells = parseRow(lines[i]);
                if (rowCells.length > 0) {
                    html += '<tr>';
                    rowCells.forEach(function(c) { html += '<td>' + c + '</td>'; });
                    html += '</tr>';
                }
            }

            html += '</tbody></table>';
            return html;
        });

        // 换行
        escaped = escaped.replace(/\n/g, '<br>');

        // 恢复高亮标签
        escaped = escaped.replace(/&lt;mark&gt;/g, '<mark>').replace(/&lt;\/mark&gt;/g, '</mark>');

        return escaped;
    },

    _scrollToBottom: function() {
        var messagesEl = document.getElementById('kb-messages');
        if (messagesEl) {
            setTimeout(function() {
                messagesEl.scrollTop = messagesEl.scrollHeight;
            }, 50);
        }
    },

    clearChat: function() {
        if (this.messages.length === 0) return;
        var self = this;
        showConfirm('确定要清空当前对话吗？').then(function(ok) {
            if (!ok) return;

            if (self.sessionId) {
                apiFetch('/api/kb/session/' + self.sessionId, { method: 'DELETE' })
                    .catch(function(e) { console.error('删除会话失败:', e); });
                self.sessionId = null;
                self._saveSessionId();
            }

            self.messages = [];
            self._renderMessages();

            var emptyEl = document.getElementById('kb-empty-state');
            if (emptyEl) emptyEl.style.display = 'flex';
        });
    },

    newSession: function() {
        var self = this;
        this.closeSidebar();
        apiFetch('/api/kb/session/create', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({})
        }).then(function(resp) {
            return resp.json();
        }).then(function(data) {
            if (data.success) {
                self.sessionId = data.session_id;
                self._saveSessionId();
            }
        }).catch(function(e) {
            console.error('创建会话失败:', e);
        });

        this.messages = [];
        this._switchToInitial();
    },

    toggleSources: function(msgIdx) {
        var container = document.getElementById('kb-src-' + msgIdx);
        if (!container) return;
        var toggle = container.querySelector('.kb-chat-source-toggle');
        if (!toggle) return;
        var items = container.querySelectorAll('.kb-chat-source-item');
        if (items.length <= 3) return;
        var expanded = toggle.getAttribute('data-expanded') === '1';
        for (var k = 3; k < items.length; k++) {
            items[k].style.display = expanded ? 'none' : '';
        }
        toggle.textContent = expanded ? '📖 更多 ' + (items.length - 3) + ' 条' : '📖 收起';
        toggle.setAttribute('data-expanded', expanded ? '0' : '1');
    },

    viewSource: function(index) {
        var src = this._allSources[index];
        if (!src || !src.path) return;
        // 网页搜索结果
        if (src._type === 'web') {
            window.open(src.path, '_blank');
            return;
        }
        // 文件库文件：直接用 fb_id + fb_path 调预览
        if (src.fb_id && src.fb_path) {
            var ext = src.fb_path.split('.').pop().toLowerCase();
            if (['docx', 'pptx', 'ppt', 'xlsx', 'xls'].includes(ext)) {
                this._previewDocxFile(src);
            } else if (ext === 'pdf') {
                this._previewPdfFile(src);
            } else if (['jpg', 'jpeg', 'png', 'gif', 'bmp', 'webp', 'svg'].includes(ext)) {
                this._previewImageFile(src);
            } else {
                this._previewTextFile(src);
            }
            return;
        }
        // wiki 原生文件
        this._previewTextFile(src);
    },
    
    _previewDocxFile: async function(src) {
        var fileName = (src.fb_path || src.path).split('/').pop();
        var kbId = src.fb_id || (window.FileBase && FileBase.currentFbId) || 'default';
        var filePath = src.fb_path || src.path;
        var safeName = (typeof escapeHtmlText === 'function') ? escapeHtmlText(fileName) : this._escapeHtml(fileName);
        
        var overlay = document.createElement('div');
        overlay.className = 'fb-docx-preview-overlay';
        overlay.innerHTML = 
            '<div class="fb-docx-preview-container">' +
            '<div class="fb-docx-preview-header">' +
            '<span>📄 ' + safeName + '</span>' +
            '<button onclick="WikiKnowledge._closePreview()">✖</button>' +
            '</div>' +
            '<div class="fb-docx-preview-content" id="preview-content">' +
            '<div style="text-align: center; padding: 40px; color: #999;">' +
            '<div style="font-size: 48px; margin-bottom: 12px;">📄</div>' +
            '<div>正在加载预览...</div>' +
            '</div>' +
            '</div>' +
            '</div>';
        document.body.appendChild(overlay);
        
        try {
            var res = await apiFetch('/api/fb/' + kbId + '/local-files/preview?path=' + encodeURIComponent(filePath), { method: 'GET' });
            var data = await res.json();
            var contentEl = document.getElementById('preview-content');
            if (data.success) {
                var html = data.markdown || '';
                if (html) {
                    try {
                        await window._ensureMarked();
                        html = marked.parse(html);
                    } catch (e) {
                        html = '<pre style="white-space:pre-wrap;word-break:break-all">' + this._escapeHtml(html) + '</pre>';
                    }
                }
                contentEl.innerHTML = html || '<div style="text-align: center; padding: 40px; color: #999;">文件内容为空</div>';
            } else {
                contentEl.innerHTML = '<div style="text-align: center; padding: 40px; color: #999;">预览失败: ' + (data.message || '未知错误') + '</div>';
            }
        } catch (e) {
            var contentEl = document.getElementById('preview-content');
            contentEl.innerHTML = '<div style="text-align: center; padding: 40px; color: #999;">预览失败: ' + e.message + '</div>';
        }
    },
    
    _previewTextFile: async function(src) {
        var fileName = (src.fb_path || src.path).split('/').pop();
        var kbId = src.fb_id || (window.FileBase && FileBase.currentFbId) || 'default';
        var filePath = src.fb_path || src.path;
        
        var overlay = document.createElement('div');
        overlay.className = 'fb-docx-preview-overlay';
        overlay.innerHTML = 
            '<div class="fb-docx-preview-container">' +
            '<div class="fb-docx-preview-header">' +
            '<span>📄 ' + escapeHtmlText(fileName) + '</span>' +
            '<button onclick="WikiKnowledge._closePreview()">✖</button>' +
            '</div>' +
            '<div class="fb-docx-preview-content" id="preview-content">' +
            '<div style="text-align: center; padding: 40px; color: #999;">' +
            '<div style="font-size: 48px; margin-bottom: 12px;">📄</div>' +
            '<div>正在加载预览...</div>' +
            '</div>' +
            '</div>' +
            '</div>';
        document.body.appendChild(overlay);
        
        try {
            var apiUrl = src.fb_id
                ? '/api/fb/' + kbId + '/local-files/content?path=' + encodeURIComponent(filePath)
                : '/api/kb/files/' + encodeURIComponent(src.path);
            var res = await apiFetch(apiUrl, { method: 'GET' });
            var data = await res.json();
            var contentEl = document.getElementById('preview-content');
            if (data.success) {
                var content = escapeHtmlText(data.content || '');
                if (data.file_type === '.md') {
                    try {
                        await window._ensureMarked();
                        content = marked.parse(content);
                    } catch (e) {
                        content = '<pre style="white-space: pre-wrap; word-break: break-all; font-family: monospace; font-size: 13px;">' + content + '</pre>';
                    }
                } else {
                    content = '<pre style="white-space: pre-wrap; word-break: break-all; font-family: monospace; font-size: 13px;">' + content + '</pre>';
                }
                contentEl.innerHTML = content || '<div style="text-align: center; padding: 40px; color: #999;">文件内容为空</div>';
            } else {
                contentEl.innerHTML = '<div style="text-align: center; padding: 40px; color: #999;">预览失败: ' + (data.message || '未知错误') + '</div>';
            }
        } catch (e) {
            var contentEl = document.getElementById('preview-content');
            contentEl.innerHTML = '<div style="text-align: center; padding: 40px; color: #999;">预览失败: ' + e.message + '</div>';
        }
    },
    
    _closePreview: function() {
        var overlay = document.querySelector('.fb-docx-preview-overlay');
        if (overlay) {
            overlay.remove();
        }
    },
    
    _previewPdfFile: async function(src) {
        var self = this;
        var fileName = (src.fb_path || src.path).split('/').pop();
        var kbId = src.fb_id || (window.FileBase && FileBase.currentFbId) || 'default';
        var filePath = src.fb_path || src.path;
        var fileUrl = '/api/fb/' + kbId + '/local-files/open?path=' + encodeURIComponent(filePath);
        var safeName = (typeof escapeHtmlText === 'function') ? escapeHtmlText(fileName) : this._escapeHtml(fileName);
        
        var overlay = document.createElement('div');
        overlay.className = 'fb-docx-preview-overlay';
        overlay.innerHTML = 
            '<div class="fb-docx-preview-container">' +
            '<div class="fb-docx-preview-header">' +
            '<span>📄 ' + safeName + '</span>' +
            '<button onclick="WikiKnowledge._closePreview()">✖</button>' +
            '</div>' +
            '<div class="fb-docx-preview-content" style="padding:0;overflow:hidden;display:flex;flex-direction:column;">' +
            '<div style="text-align:center;padding:40px;color:#999;">正在加载PDF...</div>' +
            '</div>' +
            '</div>';
        overlay.addEventListener('click', function(e) {
            if (e.target === overlay) WikiKnowledge._closePreview();
        });
        document.body.appendChild(overlay);
        
        // 使用 PDF.js 渲染（兼容 Electron 33+，移除的内置PDF插件）
        var contentEl = overlay.querySelector('.fb-docx-preview-content');
        await window._renderPdfInContainer(fileUrl, contentEl);
    },
    
    _previewImageFile: async function(src) {
        var self = this;
        var fileName = (src.fb_path || src.path).split('/').pop();
        var kbId = src.fb_id || (window.FileBase && FileBase.currentFbId) || 'default';
        var filePath = src.fb_path || src.path;
        var fileUrl = '/api/fb/' + kbId + '/local-files/open?path=' + encodeURIComponent(filePath);
        var safeName = (typeof escapeHtmlText === 'function') ? escapeHtmlText(fileName) : this._escapeHtml(fileName);
        
        var overlay = document.createElement('div');
        overlay.className = 'fb-docx-preview-overlay';
        overlay.innerHTML = 
            '<div class="fb-docx-preview-container">' +
            '<div class="fb-docx-preview-header">' +
            '<span>🖼️ ' + safeName + '</span>' +
            '<button onclick="WikiKnowledge._closePreview()">✖</button>' +
            '</div>' +
            '<div class="fb-docx-preview-content" style="padding:16px;text-align:center;background:#f8f9fa;">' +
            '<div style="padding:40px;color:#999;">加载中...</div>' +
            '</div>' +
            '</div>';
        overlay.addEventListener('click', function(e) {
            if (e.target === overlay) WikiKnowledge._closePreview();
        });
        document.body.appendChild(overlay);
        
        try {
            var resp = await fetch(fileUrl);
            var blob = await resp.blob();
            var blobUrl = URL.createObjectURL(blob);
            var contentEl = overlay.querySelector('.fb-docx-preview-content');
            contentEl.innerHTML = '<img src="' + blobUrl + '" style="max-width:100%;max-height:70vh;object-fit:contain;border-radius:8px;box-shadow:0 2px 12px rgba(0,0,0,0.1);">';
        } catch(e) {
            var contentEl = overlay.querySelector('.fb-docx-preview-content');
            contentEl.innerHTML = '<div style="text-align:center;padding:40px;color:#999;">图片加载失败</div>';
        }
    },

    openSidebar: function(title, contentHtml) {
        var sidebar = document.getElementById('kb-sidebar');
        var overlay = document.getElementById('kb-sidebar-overlay');
        var titleEl = document.getElementById('kb-sidebar-title');
        var contentEl = document.getElementById('kb-sidebar-content');
        if (titleEl) titleEl.textContent = title;
        if (contentEl) contentEl.innerHTML = contentHtml;
        if (sidebar) sidebar.classList.add('open');
        if (overlay) overlay.classList.add('show');
    },

    closeSidebar: function() {
        var sidebar = document.getElementById('kb-sidebar');
        var overlay = document.getElementById('kb-sidebar-overlay');
        if (sidebar) sidebar.classList.remove('open');
        if (overlay) overlay.classList.remove('show');
    },

    toggleMoreMenu: function(e) {
        if (e) e.stopPropagation();
        var dropdown = document.getElementById('kb-header-more-dropdown');
        if (!dropdown) return;
        if (dropdown.style.display === 'none' || dropdown.style.display === '') {
            dropdown.style.display = 'block';
        } else {
            dropdown.style.display = 'none';
        }
    },

    showSessions: function() {
        var self = this;
        apiFetch('/api/kb/sessions?limit=50', { method: 'GET' }).then(function(resp) {
            return resp.json();
        }).then(function(data) {
            if (!data.success) {
                self.openSidebar('历史会话', '<div style="padding: 20px; text-align: center; color: #c00;">加载失败</div>');
                return;
            }

            var html = '<div style="padding: 12px 12px 0;">' +
            '</div>';

            if (!data.sessions || data.sessions.length === 0) {
                html += '<div style="padding: 40px 20px; text-align: center; color: #999;">暂无会话</div>';
            } else {
                for (var i = 0; i < data.sessions.length; i++) {
                    var s = data.sessions[i];
                    var isActive = s.id === self.sessionId;
                    var timeStr = '';
                    if (s.last_active) {
                        var d = new Date(s.last_active * 1000);
                        timeStr = d.toLocaleDateString('zh-CN') + ' ' + d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
                    }
                    html += '<div class="kb-session-item' + (isActive ? ' active' : '') + '" onclick="WikiKnowledge.switchSession(\'' + escapeJsForHtmlAttr(s.id) + '\')">' +
                        '<span class="icon">💬</span>' +
                        '<div style="flex: 1; min-width: 0;">' +
                            '<div class="title">' + self._escapeHtml(s.title || '新对话') + '</div>' +
                            '<div class="preview">' + self._escapeHtml(s.preview || '') + '</div>' +
                            '<div class="time">' + timeStr + '</div>' +
                        '</div>' +
                        '<button class="kb-session-delete-btn" onclick="event.stopPropagation(); WikiKnowledge.deleteSession(\'' + escapeJsForHtmlAttr(s.id) + '\')" title="删除会话">🗑️</button>' +
                    '</div>';
                }
                html += '<div style="padding: 12px; border-top: 1px solid #eee; margin-top: 8px;">' +
                    '<button onclick="WikiKnowledge.clearAllSessions()" style="width:100%;padding:8px;border:1px solid #e74c3c;border-radius:6px;background:#fff;color:#e74c3c;cursor:pointer;font-size:13px;">🗑️ 清除所有会话</button>' +
                '</div>';
            }
            self.openSidebar('历史会话', html);
        }).catch(function(e) {
            self.openSidebar('历史会话', '<div style="padding: 20px; text-align: center; color: #c00;">加载失败: ' + self._escapeHtml(e.message) + '</div>');
        });
    },

    switchSession: function(sessionId) {
        this.sessionId = sessionId;
        this._saveSessionId();
        this.messages = [];
        this._switchToActive();
        var self = this;

        apiFetch('/api/kb/session/' + sessionId, { method: 'GET' }).then(function(resp) {
            return resp.json();
        }).then(function(data) {
            if (data.success && data.messages) {
                for (var i = 0; i < data.messages.length; i++) {
                    var m = data.messages[i];
                    var d = new Date(m.timestamp * 1000);
                    self.messages.push({
                        role: m.role,
                        content: m.content,
                        msg_id: m.id,
                        time: d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
                    });
                }
                self._renderMessages();
            }
        }).catch(function(e) {
            console.error('加载会话失败:', e);
        });

        this.closeSidebar();
    },

    deleteSession: function(sessionId) {

        var self = this;
        apiFetch('/api/kb/session/' + sessionId, { method: 'DELETE' }).then(function(resp) {
            return resp.json();
        }).then(function(data) {
            if (data.success) {
                if (self.sessionId === sessionId) {
                    self.sessionId = null;
                    self._saveSessionId();
                    self.messages = [];
                    self._switchToInitial();
                    self._renderMessages();
                }
                self.showSessions();
            } else {
                showToast('删除失败: ' + (data.error || '未知错误'), 'error');
            }
        }).catch(function(e) {
            showToast('删除失败: ' + e.message, 'error');
        });
    },

    clearAllSessions: function() {
        var self = this;
        showConfirm('确定要清除所有会话吗？此操作不可恢复！').then(function(ok) {
            if (!ok) return;
            apiFetch('/api/kb/sessions', { method: 'DELETE' }).then(function(resp) {
                return resp.json();
            }).then(function(data) {
                if (data.success) {
                    self.sessionId = null;
                    self._saveSessionId();
                    self.messages = [];
                    self._switchToInitial();
                    self._renderMessages();
                    self.closeSidebar();
                } else {
                    showToast('清除失败: ' + (data.error || '未知错误'), 'error');
                }
            }).catch(function(e) {
                showToast('清除失败: ' + e.message, 'error');
            });
        });
    },

    showMemory: function() {
        var self = this;
        apiFetch('/api/kb/memory', { method: 'GET' }).then(function(resp) {
            return resp.json();
        }).then(function(data) {
            if (!data.success) {
                self.openSidebar('记忆', '<div style="padding: 20px; text-align: center; color: #c00;">加载失败</div>');
                return;
            }

            var usage = data.usage_info || {};
            var memUsage = usage.memory || {};
            var userUsage = usage.user || {};

            var html = '<div class="kb-memory-usage">' +
                '<div class="kb-memory-usage-item">' +
                    '<div class="label">持久记忆 (MEMORY)</div>' +
                    '<div class="bar"><div class="bar-fill" style="width: ' + memUsage.pct + '%"></div></div>' +
                    '<div class="value">' + memUsage.current + ' / ' + memUsage.limit + ' 字符</div>' +
                '</div>' +
                '<div class="kb-memory-usage-item">' +
                    '<div class="label">用户偏好 (USER)</div>' +
                    '<div class="bar"><div class="bar-fill" style="width: ' + userUsage.pct + '%"></div></div>' +
                    '<div class="value">' + userUsage.current + ' / ' + userUsage.limit + ' 字符</div>' +
                '</div>' +
            '</div>';

            html += '<h5 style="margin: 12px 0 8px; color: #666;">持久记忆</h5>';
            if (data.memory && data.memory.memory && data.memory.memory.entries.length > 0) {
                for (var i = 0; i < data.memory.memory.entries.length; i++) {
                    html += '<div class="kb-memory-entry">' +
                        '<div class="target">MEMORY</div>' +
                        self._escapeHtml(data.memory.memory.entries[i]) +
                    '</div>';
                }
            } else {
                html += '<div style="padding: 12px; color: #999; font-size: 13px;">暂无笔记</div>';
            }

            html += '<h5 style="margin: 16px 0 8px; color: #666;">用户偏好</h5>';
            if (data.memory && data.memory.user && data.memory.user.entries.length > 0) {
                for (var i = 0; i < data.memory.user.entries.length; i++) {
                    html += '<div class="kb-memory-entry">' +
                        '<div class="target">USER</div>' +
                        self._escapeHtml(data.memory.user.entries[i]) +
                    '</div>';
                }
            } else {
                html += '<div style="padding: 12px; color: #999; font-size: 13px;">暂无画像</div>';
            }

            html += '<div class="kb-sidebar-input-area">' +
                '<select id="kb-memory-target" style="width: 100%; padding: 8px; border: 1px solid #e8e8e8; border-radius: 8px; margin-bottom: 8px; font-size: 13px;">' +
                    '<option value="memory">添加到持久记忆</option>' +
                    '<option value="user">添加到用户偏好</option>' +
                '</select>' +
                '<textarea id="kb-memory-input" rows="3" placeholder="输入新的记忆条目..."></textarea>' +
                '<button onclick="WikiKnowledge.addMemory()">添加记忆</button>' +
            '</div>';

            self.openSidebar('记忆', html);
        }).catch(function(e) {
            self.openSidebar('记忆', '<div style="padding: 20px; text-align: center; color: #c00;">加载失败: ' + self._escapeHtml(e.message) + '</div>');
        });
    },

    addMemory: function() {
        var targetEl = document.getElementById('kb-memory-target');
        var inputEl = document.getElementById('kb-memory-input');
        if (!inputEl || !targetEl) return;

        var content = inputEl.value.trim();
        var target = targetEl.value;
        if (!content) return;

        var self = this;
        apiFetch('/api/kb/memory/add', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ target: target, content: content })
        }).then(function(resp) {
            return resp.json();
        }).then(function(data) {
            if (data.success) {
                inputEl.value = '';
                self._loadMemoryUsage();
                self.showMemory();
            } else {
                showToast(data.error || '添加失败', 'error');
            }
        }).catch(function(e) {
            showToast('添加失败: ' + e.message, 'error');
        });
    },

    showSkills: function() {
        var self = this;
        apiFetch('/api/kb/skills', { method: 'GET' }).then(function(resp) {
            return resp.json();
        }).then(function(data) {
            if (!data.success) {
                self.openSidebar('技能库', '<div style="padding: 20px; text-align: center; color: #c00;">加载失败</div>');
                return;
            }

            var html = '';
            if (!data.skills || data.skills.length === 0) {
                html = '<div style="padding: 40px 20px; text-align: center; color: #999;">暂无技能</div>';
            } else {
                for (var i = 0; i < data.skills.length; i++) {
                    var skill = data.skills[i];
                    var fm = skill.frontmatter || {};
                    var usage = skill.usage || {};
                    var stateClass = (usage.state || 'active');
                    var stateLabel = stateClass === 'active' ? '活跃' : stateClass === 'stale' ? '过期' : '已归档';
                    var isUserSkill = skill.source === 'user';

                    html += '<div class="kb-skill-item">' +
                        '<div class="kb-skill-item-header">' +
                            '<div class="name">' + self._escapeHtml(fm.name || skill.name) + '</div>' +
                            (isUserSkill
                                ? '<div class="kb-skill-actions">' +
                                    '<button class="kb-skill-btn" onclick="WikiKnowledge.editSkill(\'' + escapeJsForHtmlAttr(skill.name) + '\')" title="编辑">✏️</button>' +
                                    '<button class="kb-skill-btn kb-skill-btn-del" onclick="WikiKnowledge.deleteSkill(\'' + escapeJsForHtmlAttr(skill.name) + '\')" title="删除">🗑️</button>' +
                                  '</div>'
                                : '<span class="kb-skill-system-badge">内置</span>') +
                        '</div>' +
                        '<div class="meta-row">' +
                            (fm.category ? '<span class="category">' + self._escapeHtml(fm.category) + '</span>' : '') +
                            '<span class="state ' + stateClass + '">' + stateLabel + '</span>' +
                            '<span class="stats">使用 ' + (usage.use_count || 0) + ' · 查看 ' + (usage.view_count || 0) + '</span>' +
                        '</div>' +
                    '</div>';
                }
            }

            html += '<div class="kb-sidebar-input-area">' +
                '<div style="display:flex;gap:6px;margin-bottom:6px">' +
                    '<input id="kb-skill-name" placeholder="技能名称（必填）" style="flex:1;padding:8px 10px;border:1px solid #e8e8e8;border-radius:6px;font-size:13px;outline:none">' +
                    '<input id="kb-skill-category" placeholder="分类（可选）" style="flex:1;padding:8px 10px;border:1px solid #e8e8e8;border-radius:6px;font-size:13px;outline:none">' +
                '</div>' +
                '<textarea id="kb-skill-input" rows="4" placeholder="描述这个技能的规则，以及 AI 应该在什么情况下使用..."></textarea>' +
                '<button onclick="WikiKnowledge.createSkill()">创建技能</button>' +
            '</div>';

            self.openSidebar('技能库', html);
        }).catch(function(e) {
            self.openSidebar('技能库', '<div style="padding: 20px; text-align: center; color: #c00;">加载失败: ' + self._escapeHtml(e.message) + '</div>');
        });
    },

    createSkill: function() {
        var nameEl = document.getElementById('kb-skill-name');
        var catEl = document.getElementById('kb-skill-category');
        var inputEl = document.getElementById('kb-skill-input');
        if (!nameEl || !inputEl) return;

        var rawName = nameEl.value.trim();
        var category = catEl ? catEl.value.trim() : '';
        var description = inputEl.value.trim();

        if (!rawName) {
            showToast('请输入技能名称', 'error');
            nameEl.focus();
            return;
        }
        if (!description) {
            showToast('请输入技能描述', 'error');
            inputEl.focus();
            return;
        }

        // 自动转成小写 slug，中文和特殊字符去掉
        var name = rawName.toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
        if (!name || name === '-') name = 'skill-' + Date.now();

        var content = '---\nname: ' + name + '\n';
        if (category) content += 'category: ' + category + '\n';
        content += '---\n\n# ' + rawName + '\n\n' + description;

        var self = this;
        apiFetch('/api/kb/skills/create', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: name, content: content, category: category || null, created_by: 'user' })
        }).then(function(resp) {
            return resp.json();
        }).then(function(data) {
            if (data.success) {
                nameEl.value = '';
                if (catEl) catEl.value = '';
                inputEl.value = '';
                self.showSkills();
            } else {
                showToast(data.error || '创建失败', 'error');
            }
        }).catch(function(e) {
            showToast('创建失败: ' + e.message, 'error');
        });
    },

    editSkill: function(skillName) {
        var self = this;
        apiFetch('/api/kb/skills/' + skillName, { method: 'GET' }).then(function(resp) {
            return resp.json();
        }).then(function(data) {
            if (!data.success) { showToast(data.error || '加载失败', 'error'); return; }
            var fm = data.frontmatter || {};
            var cat = fm.category || '';
            // 从 content 中去掉 frontmatter 得到描述
            var desc = data.content || '';
            desc = desc.replace(/^---[\s\S]*?---\n*/m, '').replace(/^#\s+.*\n*/m, '').trim();

            var html = '<div class="kb-sidebar-input-area">' +
                '<div style="display:flex;gap:6px;margin-bottom:6px">' +
                    '<input id="kb-skill-name" value="' + self._escapeHtml(fm.name || skillName) + '" style="flex:1;padding:8px 10px;border:1px solid #e8e8e8;border-radius:6px;font-size:13px;outline:none" readonly>' +
                    '<input id="kb-skill-category" value="' + self._escapeHtml(cat) + '" placeholder="分类（可选）" style="flex:1;padding:8px 10px;border:1px solid #e8e8e8;border-radius:6px;font-size:13px;outline:none">' +
                '</div>' +
                '<textarea id="kb-skill-input" rows="8">' + self._escapeHtml(desc) + '</textarea>' +
                '<div style="display:flex;gap:6px">' +
                    '<button onclick="WikiKnowledge.saveSkill(\'' + escapeJsForHtmlAttr(skillName) + '\')" style="flex:1">保存修改</button>' +
                    '<button onclick="WikiKnowledge.showSkills()" style="flex:1;background:#999">取消</button>' +
                '</div>' +
            '</div>';
            self.openSidebar('📝 编辑技能', html);
        }).catch(function(e) {
            showToast('加载失败: ' + e.message, 'error');
        });
    },

    saveSkill: function(skillName) {
        var catEl = document.getElementById('kb-skill-category');
        var inputEl = document.getElementById('kb-skill-input');
        var nameEl = document.getElementById('kb-skill-name');
        if (!inputEl) return;
        var category = catEl ? catEl.value.trim() : '';
        var description = inputEl.value.trim();
        if (!description) { showToast('请输入技能描述', 'error'); return; }
        var name = nameEl ? nameEl.value.trim() : skillName;
        var content = '---\nname: ' + name + '\n';
        if (category) content += 'category: ' + category + '\n';
        content += '---\n\n# ' + name + '\n\n' + description;

        var self = this;
        apiFetch('/api/kb/skills/' + skillName + '/edit', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ content: content })
        }).then(function(resp) {
            return resp.json();
        }).then(function(data) {
            if (data.success) {
                self.showSkills();
            } else {
                showToast(data.error || '保存失败', 'error');
            }
        }).catch(function(e) {
            showToast('保存失败: ' + e.message, 'error');
        });
    },

    deleteSkill: function(skillName) {
        var self = this;
        showConfirm('确定要删除技能 "' + skillName + '" 吗？').then(function(ok) {
            if (!ok) return;
            apiFetch('/api/kb/skills/' + skillName, {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: '{}'
        }).then(function(resp) {
            return resp.json();
        }).then(function(data) {
            if (data.success) {
                self.showSkills();
            } else {
                showToast(data.error || '删除失败', 'error');
            }
        }).catch(function(e) {
            showToast('删除失败: ' + e.message, 'error');
        });
        });
    },

    _escapeHtml: function(str) {
        if (!str) return '';
        return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    },

    // ==================== LLM 设置 ====================

    LLM_PROVIDERS: [
        { name: 'OpenAI', base_url: 'https://api.openai.com/v1', models: [] },
        { name: 'DeepSeek', base_url: 'https://api.deepseek.com/v1', models: [] },
        { name: 'OpenRouter', base_url: 'https://openrouter.ai/api/v1', models: [] },
        { name: '硅基流动', base_url: 'https://api.siliconflow.cn/v1', models: [] },
        { name: '阿里百炼', base_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1', models: [] },
        { name: 'Moonshot', base_url: 'https://api.moonshot.cn/v1', models: [] },
        { name: 'Groq', base_url: 'https://api.groq.com/openai/v1', models: [] },
        { name: '智谱', base_url: 'https://open.bigmodel.cn/api/paas/v4', models: [] },
        { name: '自定义', base_url: '', models: [] },
    ],

    showLLMSettings: function() {
        var self = this;
        // 只先拉配置（很快），面板立刻出来；CC Switch 状态检测放后台补
        // （代理未运行时 Windows 下 connect 被拒要约 2s，Promise.all 会拖住整个面板）
        apiFetch('/api/kb/llm-config', { method: 'GET' }).then(function(r) { return r.json(); }).then(function(data) {
            if (!data.success) {
                self.openSidebar('LLM 设置', '<div style="padding: 20px; text-align: center; color: #c00;">加载配置失败</div>');
                return;
            }
            var cfg = data.config || {};
            self._renderLLMSettings(cfg, null);
            if ((cfg.provider || 'openai') === 'cc_switch') {
                self._loadCCSwitchStatus();
            }
        }).catch(function(e) {
            self.openSidebar('LLM 设置', '<div style="padding: 20px; text-align: center; color: #c00;">加载失败: ' + self._escapeHtml(e.message) + '</div>');
        });
    },

    _ccStatusBannerHtml: function(ccStatus) {
        var isRunning = ccStatus.reachable;
        return '<div style="margin-bottom:12px;padding:8px 12px;border-radius:6px;font-size:12px;' +
            (isRunning ? 'background:#f6ffed;border:1px solid #b7eb8f;color:#52c41a;' : 'background:#fff2f0;border:1px solid #ffccc7;color:#ff4d4f;') + '">' +
            '<strong>CC Switch:</strong> ' + (isRunning ? '✅ 运行中' : '❌ 未运行') +
            (ccStatus.base_url ? ' <code style="font-size:11px;">' + this._escapeHtml(ccStatus.base_url) + '</code>' : '') +
            (ccStatus.error ? ' (' + this._escapeHtml(ccStatus.error) + ')' : '') +
            '</div>';
    },

    _loadCCSwitchStatus: function() {
        var self = this;
        apiFetch('/api/kb/cc-switch-status', { method: 'GET', showError: false }).then(function(r) {
            return r.json();
        }).then(function(ccData) {
            var el = document.getElementById('kb-llm-cc-status');
            if (el && ccData && ccData.success && ccData.status) {
                el.innerHTML = self._ccStatusBannerHtml(ccData.status);
            }
        }).catch(function() {});
    },

    _renderLLMSettings: function(config, ccStatus) {
        var self = this;
        var enabled = config.enabled ? 'checked' : '';
        var provider = config.provider || 'openai';
        var apiKey = config.api_key || '';
        var baseUrl = config.base_url || '';
        var model = config.model || '';
        var temperature = config.temperature !== undefined ? config.temperature : 0.7;
        var maxTokens = config.max_tokens !== undefined ? config.max_tokens : 4096;
        var enableThinking = config.enable_thinking !== false;
        var ccProxyUrl = (config.cc_switch && config.cc_switch.proxy_url) || 'http://127.0.0.1:15721';
        var ccRoute = (config.cc_switch && config.cc_switch.route) || 'codex';

        // 根据 base_url 匹配提供商
        var matchedProvider = '';
        for (var i = 0; i < this.LLM_PROVIDERS.length; i++) {
            var p = this.LLM_PROVIDERS[i];
            if (p.base_url && baseUrl.indexOf(p.base_url) >= 0) {
                matchedProvider = p.name;
                break;
            }
        }

        var providerOptions = '';
        for (var i = 0; i < this.LLM_PROVIDERS.length; i++) {
            var p = this.LLM_PROVIDERS[i];
            var selected = (p.name === matchedProvider) ? 'selected' : '';
            providerOptions += '<option value="' + self._escapeHtml(p.name) + '" data-base_url="' + self._escapeHtml(p.base_url) + '" ' + selected + '>' + self._escapeHtml(p.name) + '</option>';
        }

        // 生成模型选项
        var modelOptions = '';
        if (matchedProvider) {
            // 注意：不要用 provider 作变量名，会覆盖上面的引擎选择变量（var 函数级作用域）
            var matchedProviderInfo = null;
            for (var i = 0; i < this.LLM_PROVIDERS.length; i++) {
                if (this.LLM_PROVIDERS[i].name === matchedProvider) {
                    matchedProviderInfo = this.LLM_PROVIDERS[i];
                    break;
                }
            }
            if (matchedProviderInfo && matchedProviderInfo.models.length > 0) {
                modelOptions += '<option value="">-- 选择模型 --</option>';
                for (var i = 0; i < matchedProviderInfo.models.length; i++) {
                    var m = matchedProviderInfo.models[i];
                    var sel = (m === model) ? 'selected' : '';
                    modelOptions += '<option value="' + self._escapeHtml(m) + '" ' + sel + '>' + self._escapeHtml(m) + '</option>';
                }
            }
        }
        if (!modelOptions) {
            modelOptions = '<option value="">-- 手动输入 --</option>';
        }

        // CC Switch 状态（仅 CC Switch 模式展示；检测结果未到时先占位）
        var ccStatusHtml = '';
        if (provider === 'cc_switch') {
            ccStatusHtml = '<div id="kb-llm-cc-status">' +
                (ccStatus ? self._ccStatusBannerHtml(ccStatus)
                          : '<div style="margin-bottom:12px;padding:8px 12px;border-radius:6px;font-size:12px;background:#fafafa;border:1px solid #eee;color:#999;">正在检测 CC Switch 状态…</div>') +
                '</div>';
        }

        // 引擎选择
        var engineOptions = [
            { value: 'openai', label: 'OpenAI 兼容模式' },
            { value: 'cc_switch', label: 'CC Switch 模式' },
        ];
        var engineHtml = '';
        for (var i = 0; i < engineOptions.length; i++) {
            var eo = engineOptions[i];
            var sel = (eo.value === provider) ? ' checked' : '';
            engineHtml += '<label style="display:flex;align-items:center;gap:6px;margin-bottom:4px;cursor:pointer;font-size:13px;">' +
                '<input type="radio" name="kb-llm-engine" value="' + eo.value + '"' + sel + ' onchange="WikiKnowledge._onEngineChange()">' +
                self._escapeHtml(eo.label) +
                '</label>';
        }

        // OpenAI 字段区域
        var openaiVisible = (provider === 'openai') ? '' : ' style="display:none"';
        // CC Switch 字段区域
        var ccVisible = (provider === 'cc_switch') ? '' : ' style="display:none"';

        var html =
            '<div style="padding: 16px;">' +
                // 引擎选择
                '<div class="kb-settings-section">' +
                    '<label class="kb-settings-label">AI 引擎</label>' +
                    engineHtml +
                '</div>' +

                // 启用开关
                '<div class="kb-settings-section">' +
                    '<label class="kb-settings-label">启用 LLM</label>' +
                    '<label class="kb-settings-toggle">' +
                        '<input type="checkbox" id="kb-llm-enabled" ' + enabled + '>' +
                        '<span class="kb-settings-toggle-slider"></span>' +
                    '</label>' +
                '</div>' +

                // ====== OpenAI 模式字段 ======
                '<div id="kb-llm-openai-fields"' + openaiVisible + '>' +
                    '<div class="kb-settings-section">' +
                        '<label class="kb-settings-label">模型提供商</label>' +
                        '<select id="kb-llm-provider" onchange="WikiKnowledge._onProviderChange()" style="width:100%;padding:8px;border:1px solid #d9d9d9;border-radius:6px;font-size:13px;">' +
                            providerOptions +
                        '</select>' +
                    '</div>' +

                    '<div class="kb-settings-section">' +
                        '<label class="kb-settings-label">API 地址</label>' +
                        '<input id="kb-llm-base-url" type="text" value="' + self._escapeHtml(baseUrl) + '" placeholder="https://api.openai.com/v1" style="width:100%;padding:8px;border:1px solid #d9d9d9;border-radius:6px;font-size:13px;box-sizing:border-box;">' +
                    '</div>' +

                    '<div class="kb-settings-section">' +
                        '<label class="kb-settings-label">API Key</label>' +
                        '<div style="display:flex;gap:8px;">' +
                            '<input id="kb-llm-api-key" type="text" value="' + self._escapeHtml(apiKey) + '" placeholder="sk-..." style="flex:1;padding:8px;border:1px solid #d9d9d9;border-radius:6px;font-size:13px;font-family:monospace;">' +
                            '<button onclick="WikiKnowledge._toggleApiKeyVisibility()" style="padding:8px 10px;border:1px solid #d9d9d9;border-radius:6px;background:#fff;cursor:pointer;font-size:14px;" title="切换可见性">👁</button>' +
                        '</div>' +
                    '</div>' +

                    '<div class="kb-settings-section">' +
                        '<label class="kb-settings-label">模型</label>' +
                        '<div style="display:flex;gap:8px;margin-bottom:8px;">' +
                            '<select id="kb-llm-model-select" onchange="WikiKnowledge._onModelSelectChange()" style="flex:1;padding:8px;border:1px solid #d9d9d9;border-radius:6px;font-size:13px;">' +
                                '<option value="">-- 手动输入 --</option>' +
                            '</select>' +
                            '<button onclick="WikiKnowledge._fetchModels()" id="kb-llm-fetch-models" style="padding:8px 12px;border:1px solid #4a90d9;border-radius:6px;background:white;color:#4a90d9;cursor:pointer;font-size:12px;white-space:nowrap;">🔄 获取列表</button>' +
                        '</div>' +
                        '<input id="kb-llm-model-input" type="text" value="' + self._escapeHtml(model) + '" placeholder="输入模型名称，如: gpt-4o-mini" style="width:100%;padding:8px;border:1px solid #d9d9d9;border-radius:6px;font-size:13px;box-sizing:border-box;">' +
                        '<div id="kb-llm-model-status" style="margin-top:4px;font-size:11px;color:#999;"></div>' +
                    '</div>' +

                    '<div class="kb-settings-section">' +
                        '<label class="kb-settings-label">温度: <span id="kb-llm-temp-value">' + temperature + '</span></label>' +
                        '<input id="kb-llm-temperature" type="range" min="0" max="2" step="0.1" value="' + temperature + '" oninput="WikiKnowledge._updateTempValue(this.value)" style="width:100%;">' +
                        '<div style="display:flex;justify-content:space-between;font-size:11px;color:#999;"><span>精确 (0)</span><span>创意 (2)</span></div>' +
                    '</div>' +

                    '<div class="kb-settings-section">' +
                        '<label class="kb-settings-label">最大 Token</label>' +
                        '<input id="kb-llm-max-tokens" type="number" value="' + maxTokens + '" min="1" max="131072" style="width:100%;padding:8px;border:1px solid #d9d9d9;border-radius:6px;font-size:13px;box-sizing:border-box;">' +
                    '</div>' +

                    '<div class="kb-settings-section">' +
                        '<label class="kb-settings-label">思考模式</label>' +
                        '<label style="display:flex;align-items:center;gap:6px;font-size:13px;cursor:pointer;">' +
                            '<input type="checkbox" id="kb-llm-enable-thinking"' + (enableThinking ? ' checked' : '') + '>' +
                            '<span>允许模型深度思考（Qwen3 等；关闭后出字更快，仅对支持的模型生效）</span>' +
                        '</label>' +
                    '</div>' +
                '</div>' +

                // ====== CC Switch 模式 ======
                '<div id="kb-llm-cc-fields"' + ccVisible + '>' +
                    ccStatusHtml +
                    '<div class="kb-settings-section">' +
                        '<label class="kb-settings-label">CC Switch 代理地址</label>' +
                        '<input id="kb-llm-cc-proxy" type="text" value="' + self._escapeHtml(ccProxyUrl) + '" placeholder="http://127.0.0.1:15721/v1" style="width:100%;padding:8px;border:1px solid #d9d9d9;border-radius:6px;font-size:13px;box-sizing:border-box;">' +
                    '</div>' +
                    '<div class="kb-settings-section">' +
                        '<label class="kb-settings-label">CC Switch 应用路由</label>' +
                        '<select id="kb-llm-cc-route" style="width:100%;padding:8px;border:1px solid #d9d9d9;border-radius:6px;font-size:13px;">' +
                            '<option value="codex" ' + (ccRoute === 'codex' ? 'selected' : '') + '>Codex（推荐）</option>' +
                            '<option value="claude" ' + (ccRoute === 'claude' ? 'selected' : '') + '>Claude</option>' +
                            '<option value="gemini" ' + (ccRoute === 'gemini' ? 'selected' : '') + '>Gemini</option>' +
                        '</select>' +
                        '<div style="color:#999;font-size:11px;margin-top:4px;">选择 CC Switch 中已启用的应用路由。Codex 和 Gemini 使用 OpenAI 兼容格式，Claude 使用 Anthropic Messages 格式。</div>' +
                    '</div>' +
                    '<div style="color:#999;font-size:12px;margin-bottom:12px;">请在 CC Switch 应用中开启"本地代理模式"并设置端口，然后将代理地址填到上方。</div>' +
                '</div>' +

                '<div style="display:flex;gap:8px;margin-top:20px;">' +
                    '<button onclick="WikiKnowledge.testLLMConnection()" id="kb-llm-test-btn" style="flex:1;padding:10px;border:1px solid #4a90d9;border-radius:8px;background:white;color:#4a90d9;cursor:pointer;font-size:13px;">🔌 测试连接</button>' +
                    '<button onclick="WikiKnowledge.saveLLMConfig()" id="kb-llm-save-btn" style="flex:1;padding:10px;border:none;border-radius:8px;background:#4a90d9;color:white;cursor:pointer;font-size:13px;">💾 保存设置</button>' +
                '</div>' +
                '<div id="kb-llm-status" style="margin-top:12px;font-size:13px;text-align:center;"></div>' +
            '</div>';

        self.openSidebar('⚙️ LLM 设置', html);
    },

    _onEngineChange: function() {
        var radios = document.getElementsByName('kb-llm-engine');
        var provider = 'openai';
        for (var i = 0; i < radios.length; i++) {
            if (radios[i].checked) {
                provider = radios[i].value;
                break;
            }
        }
        var openaiFields = document.getElementById('kb-llm-openai-fields');
        var ccFields = document.getElementById('kb-llm-cc-fields');
        if (openaiFields) openaiFields.style.display = (provider === 'openai') ? '' : 'none';
        if (ccFields) ccFields.style.display = (provider === 'cc_switch') ? '' : 'none';
    },

    _onProviderChange: function() {
        var providerSelect = document.getElementById('kb-llm-provider');
        var baseUrlInput = document.getElementById('kb-llm-base-url');
        var modelSelect = document.getElementById('kb-llm-model-select');
        var modelInput = document.getElementById('kb-llm-model-input');
        if (!providerSelect || !baseUrlInput) return;

        var name = providerSelect.value;
        for (var i = 0; i < this.LLM_PROVIDERS.length; i++) {
            var p = this.LLM_PROVIDERS[i];
            if (p.name === name) {
                baseUrlInput.value = p.base_url;
                // 清空模型下拉
                modelSelect.innerHTML = '<option value="">-- 手动输入 --</option>';
                modelSelect.style.display = '';
                modelInput.style.display = 'none';
                modelInput.value = '';

                // 自动获取模型列表
                if (p.base_url) {
                    this._fetchModels();
                }
                break;
            }
        }
    },

    _fetchModels: function() {
        var baseUrlInput = document.getElementById('kb-llm-base-url');
        var apiKeyInput = document.getElementById('kb-llm-api-key');
        var modelSelect = document.getElementById('kb-llm-model-select');
        var modelInput = document.getElementById('kb-llm-model-input');
        var statusDiv = document.getElementById('kb-llm-model-status');
        var fetchBtn = document.getElementById('kb-llm-fetch-models');

        if (!baseUrlInput || !baseUrlInput.value.trim()) {
            showToast('请先填写 API 地址', 'error');
            return;
        }

        var baseUrl = baseUrlInput.value.trim();
        var apiKey = apiKeyInput ? apiKeyInput.value.trim() : '';

        // 显示加载状态
        if (fetchBtn) {
            fetchBtn.disabled = true;
            fetchBtn.textContent = '⏳ 获取中...';
        }
        if (statusDiv) {
            statusDiv.style.color = '#999';
            statusDiv.textContent = '正在获取模型列表...';
        }

        var self = this;
        // 使用原生 fetch，不发送认证头，避免 401 触发退出登录
        var reqBody = JSON.stringify({ base_url: baseUrl, api_key: apiKey });
        console.log('[DEBUG] _fetchModels 请求:', reqBody);
        fetch('/api/kb/llm-models', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: reqBody
        }).then(function(resp) {
            console.log('[DEBUG] _fetchModels 响应状态:', resp.status);
            if (!resp.ok) {
                return resp.json().then(function(data) {
                    console.log('[DEBUG] _fetchModels 错误响应:', data);
                    throw new Error(data.message || 'HTTP ' + resp.status);
                }).catch(function(err) {
                    if (err.message && err.message.startsWith('[DEBUG]')) throw err;
                    throw new Error('HTTP ' + resp.status);
                });
            }
            return resp.json();
        }).then(function(data) {
            if (data.success && data.models && data.models.length > 0) {
                // 更新模型下拉列表
                var opts = '<option value="">-- 选择模型 --</option>';
                for (var i = 0; i < data.models.length; i++) {
                    opts += '<option value="' + self._escapeHtml(data.models[i]) + '">' + self._escapeHtml(data.models[i]) + '</option>';
                }
                modelSelect.innerHTML = opts;
                modelSelect.style.display = '';
                if (modelInput) modelInput.style.display = 'none';

                if (statusDiv) {
                    statusDiv.style.color = '#52c41a';
                    statusDiv.textContent = '✓ 成功获取 ' + data.models.length + ' 个模型';
                }
            } else {
                // 获取失败，允许手动输入
                modelSelect.style.display = 'none';
                if (modelInput) modelInput.style.display = '';
                if (statusDiv) {
                    statusDiv.style.color = '#faad14';
                    statusDiv.textContent = '获取失败: ' + (data.message || '未知错误') + '，请手动输入模型名称';
                }
            }
        }).catch(function(e) {
            // 获取失败，允许手动输入
            modelSelect.style.display = 'none';
            if (modelInput) modelInput.style.display = '';
            if (statusDiv) {
                statusDiv.style.color = '#f5222d';
                statusDiv.textContent = '获取失败: ' + e.message + '，请手动输入模型名称';
            }
        }).finally(function() {
            // 恢复按钮状态
            if (fetchBtn) {
                fetchBtn.disabled = false;
                fetchBtn.textContent = '🔄 获取列表';
            }
        });
    },

    _onModelSelectChange: function() {
        var select = document.getElementById('kb-llm-model-select');
        var input = document.getElementById('kb-llm-model-input');
        if (select && input) {
            input.value = select.value;
        }
    },

    _toggleApiKeyVisibility: function() {
        var input = document.getElementById('kb-llm-api-key');
        if (input) {
            input.type = (input.type === 'password') ? 'text' : 'password';
        }
    },

    _updateTempValue: function(val) {
        var span = document.getElementById('kb-llm-temp-value');
        if (span) span.textContent = val;
    },

    testLLMConnection: function() {
        var self = this;
        var btn = document.getElementById('kb-llm-test-btn');
        var statusEl = document.getElementById('kb-llm-status');
        if (!btn || !statusEl) return;

        btn.disabled = true;
        btn.textContent = '⏳ 测试中...';
        statusEl.innerHTML = '<span style="color:#999;">正在测试连接...</span>';

        var llm = self._collectLLMFormData();
        var provider = llm.provider || 'openai';
        // CC Switch 模式不需要 api_key/base_url/model（由 CC Switch 管理）
        if (provider !== 'cc_switch') {
            if (!llm.api_key || !llm.base_url || !llm.model) {
                statusEl.innerHTML = '<span style="color:#c00;">请先填写 API Key、API 地址和模型名称</span>';
                btn.disabled = false;
                btn.textContent = '🔌 测试连接';
                return;
            }
        }

        apiFetch('/api/kb/llm-test', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ llm: llm }),
            timeout: 60000
        }).then(function(resp) {
            return resp.json();
        }).then(function(data) {
            if (data.success) {
                statusEl.innerHTML = '<span style="color:#090;">✓ ' + self._escapeHtml(data.message) + '</span>';
            } else {
                statusEl.innerHTML = '<span style="color:#c00;">✗ ' + self._escapeHtml(data.message) + '</span>';
            }
        }).catch(function(e) {
            statusEl.innerHTML = '<span style="color:#c00;">请求失败: ' + self._escapeHtml(e.message) + '</span>';
        }).finally(function() {
            btn.disabled = false;
            btn.textContent = '🔌 测试连接';
        });
    },

    saveLLMConfig: function() {
        var self = this;
        var btn = document.getElementById('kb-llm-save-btn');
        var statusEl = document.getElementById('kb-llm-status');
        if (!btn || !statusEl) return;

        btn.disabled = true;
        btn.textContent = '⏳ 保存中...';
        statusEl.innerHTML = '';

        var llm = self._collectLLMFormData();

        apiFetch('/api/kb/llm-config', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ llm: llm })
        }).then(function(resp) {
            return resp.json();
        }).then(function(data) {
            if (data.success) {
                statusEl.innerHTML = '<span style="color:#090;">✓ 配置已保存！</span>';
                // 刷新 LLM 可用状态
                self._checkLLMStatus();
            } else {
                statusEl.innerHTML = '<span style="color:#c00;">✗ ' + self._escapeHtml(data.message) + '</span>';
            }
        }).catch(function(e) {
            statusEl.innerHTML = '<span style="color:#c00;">保存失败: ' + self._escapeHtml(e.message) + '</span>';
        }).finally(function() {
            btn.disabled = false;
            btn.textContent = '💾 保存设置';
        });
    },

    _collectLLMFormData: function() {
        // 获取选中的引擎
        var provider = 'openai';
        var radios = document.getElementsByName('kb-llm-engine');
        for (var i = 0; i < radios.length; i++) {
            if (radios[i].checked) {
                provider = radios[i].value;
                break;
            }
        }
        // 构建 cc_switch 子配置
        var ccProxyUrl = document.getElementById('kb-llm-cc-proxy') ? document.getElementById('kb-llm-cc-proxy').value.trim() : '';
        var ccRoute = document.getElementById('kb-llm-cc-route') ? document.getElementById('kb-llm-cc-route').value : 'codex';
        return {
            enabled: document.getElementById('kb-llm-enabled') ? document.getElementById('kb-llm-enabled').checked : false,
            provider: provider,
            base_url: document.getElementById('kb-llm-base-url') ? document.getElementById('kb-llm-base-url').value.trim() : '',
            api_key: document.getElementById('kb-llm-api-key') ? document.getElementById('kb-llm-api-key').value.trim() : '',
            model: document.getElementById('kb-llm-model-input') ? document.getElementById('kb-llm-model-input').value.trim() : '',
            temperature: document.getElementById('kb-llm-temperature') ? parseFloat(document.getElementById('kb-llm-temperature').value) : 0.7,
            max_tokens: document.getElementById('kb-llm-max-tokens') ? parseInt(document.getElementById('kb-llm-max-tokens').value) || 4096 : 4096,
            enable_thinking: document.getElementById('kb-llm-enable-thinking') ? document.getElementById('kb-llm-enable-thinking').checked : true,
            cc_switch: { proxy_url: ccProxyUrl, route: ccRoute },
        };
    },

    _checkLLMStatus: function() {
        // 刷新后重新检查 LLM 可用性（下次对话时会自动检查）
    }
};

function escapeHtmlForWiki(str) {
    if (!str) return '';
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeJsForHtmlAttr(str) {
    if (str === undefined || str === null) return '';
    return String(str)
        .replace(/\\/g, '\\\\')
        .replace(/'/g, "\\'")
        .replace(/\n/g, '\\n')
        .replace(/\r/g, '\\r')
        .replace(/\t/g, '\\t')
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

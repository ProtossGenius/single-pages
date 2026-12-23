(function () {
    "use strict";

    const STATUS_TEXT = {
        pending: "等待中",
        running: "进行中",
        pass: "成功",
        fail: "失败"
    };

    function wait(ms) {
        return new Promise((resolve) => {
            window.setTimeout(resolve, ms);
        });
    }

    function assert(condition, message) {
        if (!condition) {
            throw new Error(message || "断言失败");
        }
    }

    function assertEqual(actual, expected, message) {
        if (actual !== expected) {
            throw new Error(message || `断言失败：期望 ${String(expected)}，实际 ${String(actual)}`);
        }
    }

    function assertThrows(fn, messagePart) {
        let thrown = null;
        try {
            fn();
        } catch (error) {
            thrown = error;
        }
        if (!thrown) {
            throw new Error("断言失败：预期抛出异常，但没有抛出");
        }
        if (messagePart && !String(thrown.message || "").includes(messagePart)) {
            throw new Error(`断言失败：异常信息不包含 '${messagePart}'，实际 '${String(thrown.message || "")}'`);
        }
    }

    async function assertRejects(asyncFn, messagePart) {
        let thrown = null;
        try {
            await asyncFn();
        } catch (error) {
            thrown = error;
        }
        if (!thrown) {
            throw new Error("断言失败：预期 Promise reject，但未 reject");
        }
        if (messagePart && !String(thrown.message || "").includes(messagePart)) {
            throw new Error(`断言失败：异常信息不包含 '${messagePart}'，实际 '${String(thrown.message || "")}'`);
        }
    }

    async function copyText(text) {
        if (navigator.clipboard && window.isSecureContext) {
            await navigator.clipboard.writeText(text);
            return;
        }
        const textarea = document.createElement("textarea");
        textarea.value = text;
        textarea.setAttribute("readonly", "readonly");
        textarea.style.position = "fixed";
        textarea.style.top = "-1000px";
        document.body.appendChild(textarea);
        textarea.select();
        const ok = document.execCommand("copy");
        document.body.removeChild(textarea);
        if (!ok) {
            throw new Error("浏览器不支持复制到剪贴板");
        }
    }

    function nowText() {
        const date = new Date();
        const h = String(date.getHours()).padStart(2, "0");
        const m = String(date.getMinutes()).padStart(2, "0");
        const s = String(date.getSeconds()).padStart(2, "0");
        return `${h}:${m}:${s}`;
    }

    function createRunner(options) {
        const cfg = options || {};
        const listEl = cfg.listEl;
        const summaryEl = cfg.summaryEl;
        const logsEl = cfg.logsEl;
        const copyBtnEl = cfg.copyBtnEl;

        const state = {
            tests: [],
            logs: [],
            finished: false,
            copyBuilder: null,
            running: false
        };

        function appendLog(text) {
            const line = `[${nowText()}] ${String(text)}`;
            state.logs.push(line);
            if (logsEl) {
                logsEl.textContent = `${state.logs.join("\n")}\n`;
                logsEl.scrollTop = logsEl.scrollHeight;
            }
        }

        function countByStatus(status) {
            return state.tests.filter((item) => item.status === status).length;
        }

        function allFinished() {
            return state.tests.length > 0 && state.tests.every((item) => item.status === "pass" || item.status === "fail");
        }

        function hasRunningLike() {
            return state.tests.some((item) => item.status === "pending" || item.status === "running");
        }

        function hasFail() {
            return state.tests.some((item) => item.status === "fail");
        }

        function allPassed() {
            return state.tests.length > 0 && state.tests.every((item) => item.status === "pass");
        }

        function refreshCopyBtnColor() {
            if (!copyBtnEl) {
                return;
            }
            copyBtnEl.classList.remove("state-running", "state-pass", "state-fail");
            if (hasRunningLike()) {
                copyBtnEl.classList.add("state-running");
                return;
            }
            if (hasFail()) {
                copyBtnEl.classList.add("state-fail");
                return;
            }
            if (allPassed()) {
                copyBtnEl.classList.add("state-pass");
                return;
            }
            copyBtnEl.classList.add("state-running");
        }

        function refreshSummary() {
            if (!summaryEl) {
                return;
            }
            const passCount = countByStatus("pass");
            const failCount = countByStatus("fail");
            const runningCount = countByStatus("running");
            const pendingCount = countByStatus("pending");
            const total = state.tests.length;

            let stageText = "进行中";
            if (allFinished()) {
                stageText = failCount > 0 ? "已完成（有失败）" : "已完成（全部成功）";
            }
            summaryEl.textContent = `状态：${stageText} | 总计：${total} | 成功：${passCount} | 失败：${failCount} | 进行中：${runningCount} | 等待中：${pendingCount}`;
        }

        function renderTestItem(test) {
            if (!listEl) {
                return;
            }
            const li = document.createElement("li");
            li.className = "test-item";

            const name = document.createElement("span");
            name.className = "test-name";
            name.textContent = test.name;

            const status = document.createElement("span");
            status.className = "test-status status-pending";
            status.textContent = STATUS_TEXT.pending;

            li.appendChild(name);
            li.appendChild(status);
            listEl.appendChild(li);

            test._nodes = { li, status };
        }

        function updateTestVisual(test) {
            if (!test._nodes || !test._nodes.status) {
                return;
            }
            const statusNode = test._nodes.status;
            statusNode.className = `test-status status-${test.status}`;
            statusNode.textContent = STATUS_TEXT[test.status] || test.status;
            if (test.status === "fail" && test.error) {
                statusNode.title = test.error;
            }
        }

        function addTest(name, fn) {
            const test = {
                name: String(name || "未命名测试"),
                fn,
                status: "pending",
                error: ""
            };
            state.tests.push(test);
            renderTestItem(test);
            refreshSummary();
            refreshCopyBtnColor();
            return test;
        }

        function setCopyBuilder(builderFn) {
            state.copyBuilder = builderFn;
        }

        function buildReport(options) {
            const cfg = options || {};
            const title = cfg.title || "AirCopy 测试报告";
            const includeLogs = cfg.includeLogs !== false;
            const lines = [];
            lines.push(title);
            lines.push(`生成时间：${new Date().toLocaleString()}`);
            lines.push("");
            lines.push(`总计：${state.tests.length}`);
            lines.push(`成功：${countByStatus("pass")}`);
            lines.push(`失败：${countByStatus("fail")}`);
            lines.push("");
            for (let i = 0; i < state.tests.length; i += 1) {
                const t = state.tests[i];
                const head = `[${String(t.status || "pending").toUpperCase()}] ${t.name}`;
                lines.push(head);
                if (t.error) {
                    lines.push(`  ${t.error}`);
                }
            }
            if (includeLogs) {
                lines.push("");
                lines.push("日志：");
                if (state.logs.length === 0) {
                    lines.push("(无)");
                } else {
                    lines.push(state.logs.join("\n"));
                }
            }
            return lines.join("\n");
        }

        async function handleCopyClick() {
            if (!copyBtnEl) {
                return;
            }
            copyBtnEl.disabled = true;
            try {
                const text = state.copyBuilder
                    ? await state.copyBuilder()
                    : buildReport({ title: "AirCopy 本地测试报告" });
                await copyText(text);
                appendLog("测试日志已复制到剪贴板");
            } catch (error) {
                appendLog(`复制日志失败：${String(error && error.message ? error.message : error)}`);
            } finally {
                copyBtnEl.disabled = false;
            }
        }

        async function run() {
            if (state.running) {
                appendLog("测试正在执行，忽略重复触发");
                return;
            }
            state.running = true;
            appendLog("开始执行测试");
            for (let i = 0; i < state.tests.length; i += 1) {
                const test = state.tests[i];
                test.status = "running";
                test.error = "";
                updateTestVisual(test);
                refreshSummary();
                refreshCopyBtnColor();
                appendLog(`执行：${test.name}`);
                try {
                    await test.fn();
                    test.status = "pass";
                    appendLog(`成功：${test.name}`);
                } catch (error) {
                    test.status = "fail";
                    test.error = String(error && error.message ? error.message : error);
                    appendLog(`失败：${test.name} -> ${test.error}`);
                }
                updateTestVisual(test);
                refreshSummary();
                refreshCopyBtnColor();
            }
            state.running = false;
            state.finished = true;
            appendLog("测试执行结束");
            refreshSummary();
            refreshCopyBtnColor();
        }

        function getState() {
            return state;
        }

        if (copyBtnEl) {
            copyBtnEl.addEventListener("click", () => {
                handleCopyClick();
            });
        }

        return {
            addTest,
            run,
            appendLog,
            setCopyBuilder,
            buildReport,
            getState,
            refreshSummary,
            refreshCopyBtnColor
        };
    }

    function createMockConn(peerId, options) {
        const opts = options || {};
        const handlers = {};
        const conn = {
            peer: String(peerId || "peer-x"),
            open: opts.open !== false,
            metadata: opts.metadata || {},
            peerConnection: opts.peerConnection || null,
            dataChannel: opts.dataChannel || null,
            sent: [],
            closed: false,
            on(eventName, cb) {
                handlers[eventName] = cb;
            },
            emit(eventName, payload) {
                if (typeof handlers[eventName] === "function") {
                    handlers[eventName](payload);
                }
            },
            send(payload) {
                this.sent.push(payload);
            },
            close() {
                this.closed = true;
                this.open = false;
                if (typeof handlers.close === "function") {
                    handlers.close();
                }
            }
        };
        return conn;
    }

    function createMockEventTarget(initialState) {
        const state = initialState || {};
        const listeners = new Map();
        return {
            ...state,
            addEventListener(eventName, cb) {
                const list = listeners.get(eventName) || [];
                list.push(cb);
                listeners.set(eventName, list);
            },
            removeEventListener(eventName, cb) {
                const list = listeners.get(eventName) || [];
                const index = list.indexOf(cb);
                if (index >= 0) {
                    list.splice(index, 1);
                }
                listeners.set(eventName, list);
            },
            emit(eventName) {
                const list = listeners.get(eventName) || [];
                for (let i = 0; i < list.length; i += 1) {
                    list[i]();
                }
            }
        };
    }

    function setDocumentHiddenForTest(hidden) {
        const hadOwnDescriptor = Object.prototype.hasOwnProperty.call(document, "hidden");
        const ownDescriptor = hadOwnDescriptor ? Object.getOwnPropertyDescriptor(document, "hidden") : null;
        Object.defineProperty(document, "hidden", {
            configurable: true,
            value: Boolean(hidden)
        });
        return () => {
            if (hadOwnDescriptor && ownDescriptor) {
                Object.defineProperty(document, "hidden", ownDescriptor);
                return;
            }
            delete document.hidden;
        };
    }

    function createMockPeer(connectImpl) {
        return {
            connectCalls: [],
            connect(target, options) {
                this.connectCalls.push({ target, options });
                if (typeof connectImpl === "function") {
                    return connectImpl(target, options);
                }
                return createMockConn(target);
            },
            destroy() {
                this.destroyed = true;
            }
        };
    }

    function createMockCall(options) {
        const opts = options || {};
        const handlers = {};
        const call = {
            peer: String(opts.peer || "peer-x"),
            metadata: opts.metadata || {},
            closed: false,
            answeredStream: null,
            on(eventName, cb) {
                handlers[eventName] = cb;
            },
            emit(eventName, payload) {
                if (typeof handlers[eventName] === "function") {
                    handlers[eventName](payload);
                }
            },
            answer(stream) {
                this.answeredStream = stream || null;
            },
            close() {
                this.closed = true;
                if (typeof handlers.close === "function") {
                    handlers.close();
                }
            }
        };
        return call;
    }

    function addCoreTests(runner) {
        runner.addTest("PeerManager 可用", () => {
            assert(typeof PeerManager === "function", "PeerManager 未加载");
            assert(typeof encodePeerSignal === "function", "encodePeerSignal 未加载");
            assert(typeof decodePeerSignal === "function", "decodePeerSignal 未加载");
        });

        runner.addTest("UiChat/UiFileOffer 可用", () => {
            assert(typeof UiChat === "object", "UiChat 未加载");
            assert(typeof UiChat.bindFileDrop === "function", "UiChat.bindFileDrop 未加载");
            assert(typeof UiFileOffer === "object", "UiFileOffer 未加载");
            assert(typeof UiFileOffer.sendFiles === "function", "UiFileOffer.sendFiles 未加载");
        });

        runner.addTest("UiChat.appendMessage 遇到纯 URL 会渲染可点击链接", () => {
            const chatMessages = document.createElement("div");
            const elements = {
                chatMessages
            };
            const appState = {
                currentConversationId: "conv-1",
                conversations: {
                    "conv-1": {
                        peerId: "peer-1",
                        peerName: "",
                        unreadCount: 0,
                        messages: []
                    }
                },
                chatHistory: [],
                unreadCount: 0,
                peerName: "",
                remotePersistentId: "",
                localPersistentId: "local-1"
            };

            UiChat.appendMessage(appState, elements, "peer", "https://example.com/demo?a=1#frag", false);
            UiChat.appendMessage(appState, elements, "peer", "hello https://example.com", false);

            const messages = chatMessages.querySelectorAll(".message-body");
            const urlLink = messages[0].querySelector("a");
            const plainLink = messages[1].querySelector("a");

            assert(urlLink, "纯 URL 消息应渲染为链接");
            assertEqual(urlLink.href, "https://example.com/demo?a=1#frag", "链接地址不正确");
            assertEqual(urlLink.target, "_blank", "链接应在新窗口打开");
            assertEqual(urlLink.textContent, "https://example.com/demo?a=1#frag", "链接文案不正确");
            assertEqual(plainLink, null, "普通文本消息不应自动渲染链接");
        });

        runner.addTest("快捷码 peerId 生成与解析可往返", () => {
            const code = generateShortcutCode();
            assert(/^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/.test(code), "快捷码字符集不正确");
            const peerId = createPeerIdFromShortcutCode(code.toLowerCase());
            assertEqual(peerId, `AirCopy${code}`, "快捷码生成的 peerId 不正确");
            assertEqual(getShortcutCodeFromPeerId(peerId), code, "peerId 解析快捷码失败");
            assertEqual(getShortcutPeerPrefix(), "AirCopy", "快捷码前缀不正确");
        });

        runner.addTest("快捷码输入清洗会去掉易混淆字符", () => {
            assertEqual(sanitizeShortcutCodeInput("ab-0o1ilz2", 6), "ABZ2", "快捷码输入清洗结果错误");
            assertEqual(sanitizeShortcutCodeInput("AirCopyab2cd3", 6), "AB2CD3", "完整 peerId 应能提取为快捷码");
            assertEqual(normalizeShortcutCode("ab2cd3"), "AB2CD3", "快捷码标准化失败");
            assertEqual(normalizeShortcutCode("ab0cd3"), "", "包含禁用字符时不应通过标准化");
        });

        runner.addTest("encodePeerSignal/decodePeerSignal URL 往返", () => {
            const token = `peer-${Date.now()}`;
            const encoded = encodePeerSignal(token);
            const decoded = decodePeerSignal(encoded);
            assertEqual(decoded, token, "URL 编解码结果不一致");
            assert(encoded.includes("pairId="), "编码结果缺少 pairId 参数");
        });

        runner.addTest("decodePeerSignal 兼容前缀格式", () => {
            const decoded = decodePeerSignal("AIRCOPYP1:abc-123");
            assertEqual(decoded, "abc-123", "前缀格式解析失败");
        });

        runner.addTest("decodePeerSignal 对非法输入抛错", () => {
            assertThrows(() => decodePeerSignal("not-a-url"), "不是 AirCopy Peer 信令");
        });

        runner.addTest("PeerManager.connect 参数校验", () => {
            const pm = new PeerManager();
            assertThrows(() => pm.connect("xx"), "尚未初始化");
            pm.peer = createMockPeer();
            pm.localPeerId = "local";
            assertThrows(() => pm.connect(""), "为空");
            assertThrows(() => pm.connect("local"), "不能连接到自己");
        });

        runner.addTest("PeerManager.connect 重用已有连接", () => {
            const pm = new PeerManager();
            pm.peer = createMockPeer();
            pm.localPeerId = "local";
            const conn = createMockConn("remote-A", { open: true });
            const pc = pm._attachConnection(conn, false);
            conn.emit("open");
            pc.remoteDisplayName = "old-peer";
            pc.remotePersistentId = "pid-old";
            const reused = pm.connect("remote-A");
            assertEqual(Boolean(reused.reused), true, "应复用已有连接");
            assertEqual(reused.peerName, "old-peer", "复用时应返回已有对端名称");
            assertEqual(reused.peerPersistentId, "pid-old", "复用时应返回已有 persistentId");
            pm.destroy();
        });

        runner.addTest("PeerManager.connect 会携带 metadata", () => {
            let capturedOptions = null;
            const pm = new PeerManager();
            pm.setDisplayName("Tester");
            pm.setPersistentId("pid-1");
            pm.localPeerId = "local-1";
            pm.peer = createMockPeer((target, options) => {
                capturedOptions = options;
                return createMockConn(target);
            });
            const result = pm.connect("remote-1", { force: true });
            assertEqual(Boolean(result.reused), false, "force 连接时不应复用");
            assert(capturedOptions && capturedOptions.metadata, "连接参数缺少 metadata");
            assertEqual(capturedOptions.metadata.name, "Tester", "metadata.name 不正确");
            assertEqual(capturedOptions.metadata.pid, "pid-1", "metadata.pid 不正确");
            pm.destroy();
        });

        runner.addTest("PeerManager 忽略失活/被替换连接事件且支持多端并发", () => {
            const connectedPeerIds = [];
            const received = [];
            const pm = new PeerManager({
                onConnected(info) {
                    connectedPeerIds.push(String(info && info.peerId ? info.peerId : ""));
                },
                onMessage(message) {
                    received.push(message);
                }
            });
            pm.setDisplayName("Tester");
            pm.setPersistentId("pid-2");

            const staleConn = createMockConn("peer-same", { open: false });
            const activeConn = createMockConn("peer-same", { open: false });
            const otherConn = createMockConn("peer-other", { open: false });
            pm._attachConnection(staleConn, false);
            pm._attachConnection(activeConn, false);
            pm._attachConnection(otherConn, false);

            staleConn.open = true;
            staleConn.emit("open");
            staleConn.emit("data", { t: "text", b: "from-stale" });

            activeConn.open = true;
            activeConn.emit("open");
            activeConn.emit("data", { t: "text", b: "from-active" });

            otherConn.open = true;
            otherConn.emit("open");
            otherConn.emit("data", { t: "text", b: "from-other" });

            assertEqual(connectedPeerIds.length, 2, "仅有效连接应触发 connected");
            assertEqual(connectedPeerIds.join(","), "peer-same,peer-other", "应支持多节点并发且忽略失活连接");
            assertEqual(received.length, 2, "失活连接不应触发消息处理");
            assertEqual(received[0].body, "from-active", "应处理新连接的数据");
            assertEqual(received[1].body, "from-other", "应处理另一节点的数据");
            pm.destroy();
        });

        runner.addTest("PeerManager 心跳超时会关闭连接且不重复回调", () => {
            const closed = [];
            const pm = new PeerManager({
                onConnectionClosed(info) {
                    closed.push(info);
                }
            });
            const conn = createMockConn("remote-timeout", { open: true });
            const pc = pm._attachConnection(conn, false);
            conn.emit("open");
            pc.stopHeartbeat();

            pc.pendingHeartbeatId = "hb-old";
            pc.heartbeatMissCount = HEARTBEAT_OFFLINE_MISS_COUNT - 1;
            pc._sendHeartbeat();

            assertEqual(pm.getConnection("remote-timeout"), null, "心跳超时后应从 connections 移除");
            assertEqual(closed.length, 1, "心跳超时后应仅触发一次关闭回调");
            assert(String(closed[0].reason || "").includes("心跳超时"), "关闭原因应包含心跳超时");
            pm.destroy();
        });

        runner.addTest("PeerConnection 收到普通消息自动从 away 恢复为 online", () => {
            const statusChanges = [];
            const pm = new PeerManager({
                onHeartbeatStatus(payload) {
                    statusChanges.push(payload);
                }
            });
            const conn = createMockConn("remote-recover", { open: true });
            const pc = pm._attachConnection(conn, false);
            conn.emit("open");
            pc.stopHeartbeat();

            pc.heartbeatMissCount = 3;
            pc._setStatus("away");
            assertEqual(pm.getStatus("remote-recover"), "away", "应处于 away 状态");

            conn.emit("data", { t: "text", b: "ping-back", name: "PeerB", pid: "pid-b" });

            assertEqual(pm.getStatus("remote-recover"), "online", "收到消息后应自动恢复 online");
            assertEqual(pc.heartbeatMissCount, 0, "收到消息后应清零心跳丢失计数");
            assertEqual(statusChanges[statusChanges.length - 1].status, "online", "应上报状态恢复为 online");
            pm.destroy();
        });

        runner.addTest("PeerManager 页面恢复时不会因 RTC disconnected 立即断开", () => {
            const restoreHidden = setDocumentHiddenForTest(true);
            const closed = [];
            let pm = null;
            try {
                const peerConnection = createMockEventTarget({
                    connectionState: "connected",
                    iceConnectionState: "disconnected"
                });
                const dataChannel = createMockEventTarget({
                    readyState: "open"
                });
                pm = new PeerManager({
                    onConnectionClosed(info) {
                        closed.push(info);
                    }
                });
                const conn = createMockConn("remote-visibility", {
                    open: false,
                    peerConnection,
                    dataChannel
                });

                pm._attachConnection(conn, false);
                conn.open = true;
                conn.emit("open");

                restoreHidden();
                document.dispatchEvent(new Event("visibilitychange"));

                assert(pm.getConnection("remote-visibility") !== null, "切回前台时不应立即清空连接");
                assertEqual(closed.length, 0, "切回前台时不应立即触发关闭回调");
            } finally {
                if (pm) { pm.destroy(); }
                restoreHidden();
            }
        });

        runner.addTest("PeerManager 检测到底层 RTC failed 不会立刻关闭连接", () => {
            const errors = [];
            const closed = [];
            const peerConnection = createMockEventTarget({
                connectionState: "connected",
                iceConnectionState: "connected"
            });
            const dataChannel = createMockEventTarget({
                readyState: "open"
            });
            const pm = new PeerManager({
                onError(error) {
                    errors.push(error);
                },
                onConnectionClosed(info) {
                    closed.push(info);
                }
            });
            const conn = createMockConn("remote-rtc", {
                open: false,
                peerConnection,
                dataChannel
            });

            pm._attachConnection(conn, false);
            conn.open = true;
            conn.emit("open");
            peerConnection.connectionState = "failed";
            peerConnection.emit("connectionstatechange");

            assert(pm.getConnection("remote-rtc") !== null, "RTC failed 后不应立即清空当前连接");
            assertEqual(closed.length, 0, "RTC failed 后不应立即触发关闭回调");
            assertEqual(errors.length, 0, "RTC failed 后不应立即触发错误回调");
            pm.destroy();
        });

        runner.addTest("PeerManager 检测到底层 data closed 会关闭连接", () => {
            const closed = [];
            const peerConnection = createMockEventTarget({
                connectionState: "connected",
                iceConnectionState: "connected"
            });
            const dataChannel = createMockEventTarget({
                readyState: "open"
            });
            const pm = new PeerManager({
                onConnectionClosed(info) {
                    closed.push(info);
                }
            });
            const conn = createMockConn("remote-rtc", {
                open: false,
                peerConnection,
                dataChannel
            });

            pm._attachConnection(conn, false);
            conn.open = true;
            conn.emit("open");
            dataChannel.readyState = "closed";
            dataChannel.emit("close");

            assertEqual(pm.getConnection("remote-rtc"), null, "data closed 后应清空当前连接");
            assertEqual(closed.length, 1, "data closed 后应触发关闭回调");
            assert(String(closed[0].reason || "").includes("data:closed"), "关闭原因应包含 data:closed");
            pm.destroy();
        });

        runner.addTest("PeerManager.sendText 封包正确", () => {
            const pm = new PeerManager();
            pm.setDisplayName("Tester");
            pm.setPersistentId("pid-t");
            const conn = createMockConn("remote-send", { open: true });
            pm._attachConnection(conn, false);
            pm.sendText("remote-send", "hello");
            assertEqual(conn.sent.length, 1, "未发送消息");
            const payload = conn.sent[0];
            assertEqual(payload.t, "text", "消息类型错误");
            assertEqual(payload.b, "hello", "消息内容错误");
            assertEqual(payload.name, "Tester", "name 未写入");
            assertEqual(payload.pid, "pid-t", "pid 未写入");
            pm.destroy();
        });

        runner.addTest("PeerManager 发送失败会统一错误并关闭连接", () => {
            const errors = [];
            const closed = [];
            const pm = new PeerManager({
                onError(error) {
                    errors.push(error);
                },
                onConnectionClosed(info) {
                    closed.push(info);
                }
            });
            const conn = createMockConn("remote-send-fail", { open: true });
            const pc = pm._attachConnection(conn, false);
            conn.send = () => {
                throw new Error("send failed");
            };

            const ok = pc.sendIfConnected({ t: "text", b: "hello" });

            assertEqual(ok, false, "发送失败应返回 false");
            assertEqual(errors.length, 1, "发送失败应上报一次错误");
            assertEqual(Boolean(errors[0].handledByConnectionClose), true, "错误应标记为由断链回调接管");
            assertEqual(errors[0].source, "data", "错误来源应标记为 data");
            assertEqual(closed.length, 1, "发送失败后应触发关闭回调");
            assertEqual(closed[0].error, errors[0], "关闭回调应复用同一个错误对象");
            assert(String(closed[0].reason || "").includes("发送失败"), "关闭原因应包含发送失败");
            pm.destroy();
        });

        runner.addTest("PeerManager 收到 call-hangup 会同步结束通话且隔离无关节点", () => {
            const states = [];
            const pm = new PeerManager({
                onCallState(state) {
                    states.push(state);
                }
            });
            const callConn = createMockConn("remote-call", { open: true });
            const otherConn = createMockConn("remote-other", { open: true });
            pm._attachConnection(callConn, false);
            pm._attachConnection(otherConn, false);

            const activeCall = createMockCall({ peer: "remote-call" });
            const incomingCall = createMockCall({ peer: "remote-call" });
            pm.mediaCallManager.mediaCall = activeCall;
            pm.mediaCallManager.pendingIncomingCall = incomingCall;
            pm.mediaCallManager.activePeerId = "remote-call";

            // Other peer sending call-hangup must not kill remote-call
            otherConn.emit("data", { t: "call-hangup" });
            assertEqual(pm.mediaCallManager.mediaCall, activeCall, "无关节点的 call-hangup 不应中断当前通话");

            callConn.emit("data", { t: "call-hangup" });

            assertEqual(callConn.sent.length, 0, "收到 call-hangup 后不应回发挂断消息");
            assertEqual(pm.mediaCallManager.mediaCall, null, "mediaCall 应被清理");
            assertEqual(pm.mediaCallManager.pendingIncomingCall, null, "pendingIncomingCall 应被清理");
            assertEqual(activeCall.closed, true, "进行中的通话应被关闭");
            assertEqual(incomingCall.closed, true, "待接听通话应被关闭");
            assert(states.length >= 1, "应触发 onCallState");
            assertEqual(states[states.length - 1].state, "idle", "最终状态应为 idle");
            pm.destroy();
        });

        runner.addTest("PeerManager 来电未接听时对端取消会回到 idle", () => {
            const states = [];
            const pm = new PeerManager({
                onCallState(state) {
                    states.push(state);
                }
            });
            const incoming = createMockCall({ peer: "remote-call" });

            pm._onIncomingCall(incoming);
            incoming.close();

            assertEqual(pm.mediaCallManager.pendingIncomingCall, null, "挂起来电应被清理");
            assert(states.length >= 1, "应触发 onCallState");
            assertEqual(states[states.length - 1].state, "idle", "对端取消后应回到 idle");
            pm.destroy();
        });

        runner.addTest("PeerManager.sendFile 输入校验", async () => {
            const pm = new PeerManager();
            const conn = createMockConn("remote-file", { open: true });
            pm._attachConnection(conn, false);
            await assertRejects(async () => {
                await pm.sendFile("remote-file", { notBlob: true });
            }, "文件对象无效");
            pm.destroy();
        });

        runner.addTest("FileTransferManager._toArrayBuffer 支持 TypedArray", () => {
            const pm = new PeerManager();
            const bytes = new Uint8Array([10, 11, 12]);
            const buffer = pm.fileTransfer._toArrayBuffer(bytes);
            assert(buffer instanceof ArrayBuffer, "返回值不是 ArrayBuffer");
            const read = Array.from(new Uint8Array(buffer));
            assertEqual(read.join(","), "10,11,12", "TypedArray 转换结果不正确");
            pm.destroy();
        });

        runner.addTest("PeerManager 文件接收组包与进度含 peerId", async () => {
            let receivedPayload = null;
            const progressList = [];
            const pm = new PeerManager({
                onFileReceived(payload) {
                    receivedPayload = payload;
                },
                onTransferProgress(progress) {
                    progressList.push(progress);
                }
            });
            const conn = createMockConn("remote-file", { open: true });
            pm._attachConnection(conn, false);

            conn.emit("data", {
                t: "file-start",
                id: "t1",
                kind: "file",
                name: "demo.txt",
                mime: "text/plain",
                size: 3,
                totalChunks: 2
            });
            conn.emit("data", { t: "file-chunk", id: "t1", seq: 0, d: new Uint8Array([97, 98]).buffer });
            conn.emit("data", { t: "file-chunk", id: "t1", seq: 1, d: new Uint8Array([99]).buffer });
            conn.emit("data", { t: "file-end", id: "t1" });

            await wait(0);

            assertEqual(conn.sent.length > 0, true, "未发送文件 ACK");
            assert(receivedPayload !== null, "未触发 onFileReceived");
            assertEqual(receivedPayload.peerId, "remote-file", "接收结果应附带 peerId");
            assert(receivedPayload.blob instanceof Blob, "接收结果缺少 Blob");
            const text = await receivedPayload.blob.text();
            assertEqual(text, "abc", "组包内容错误");
            assert(progressList.length >= 1, "未上报接收进度");
            assertEqual(progressList[0].peerId, "remote-file", "进度回调应附带 peerId");
            pm.destroy();
        });

        runner.addTest("FileTransferManager.onPeerDisconnected 仅清理对应节点的待确认传输", async () => {
            const ft = new FileTransferManager();
            let peerARejected = false;
            let peerBRejected = false;
            const pA = ft._waitTransferAck("tx-a", "peer-A").catch(() => { peerARejected = true; });
            const pB = ft._waitTransferAck("tx-b", "peer-B").catch(() => { peerBRejected = true; });

            ft.onPeerDisconnected("peer-B");
            await pB;

            assertEqual(peerBRejected, true, "断开节点 peer-B 的待确认传输应被取消");
            assertEqual(peerARejected, false, "在线节点 peer-A 的待确认传输不应被误取消");
            assert(ft.outgoingTransferAcks.has("tx-a"), "peer-A 的 ACK 等待器应保留");

            ft.resetAll();
            await pA;
        });

        runner.addTest("UiFileOffer.sendFiles 会顺序发送拖拽文件", async () => {
            const originalCreateObjectURL = URL.createObjectURL;
            const originalRevokeObjectURL = URL.revokeObjectURL;
            const createdUrls = [];
            URL.createObjectURL = (blob) => {
                const url = `blob:test-${createdUrls.length}`;
                createdUrls.push({ url, blob });
                return url;
            };
            URL.revokeObjectURL = () => {};
            try {
                const sentCalls = [];
                const messages = [];
                const statuses = [];
                const appState = {
                    currentConversationId: "conv-1",
                    conversations: {
                        "conv-1": { peerId: "peer-drop" }
                    },
                    transferViews: {},
                    objectUrls: []
                };
                const elements = {
                    chatMessages: document.createElement("div")
                };
                const helpers = {
                    setStatus(text) {
                        statuses.push(String(text || ""));
                    },
                    appendMessage(from, text, isSystem, options) {
                        messages.push({ from, text, isSystem, options });
                    },
                    isCurrentConversationConnected() {
                        return true;
                    }
                };
                const peerManager = {
                    sendFile(peerId, file, options) {
                        sentCalls.push({ peerId, file, options });
                        return Promise.resolve({
                            transferId: `tx-${sentCalls.length}`,
                            fileName: file.name,
                            mimeType: file.type,
                            size: file.size
                        });
                    }
                };
                const files = [
                    new File(["abc"], "demo-a.txt", { type: "text/plain" }),
                    new File(["xyz"], "demo-b.txt", { type: "text/plain" })
                ];

                await UiFileOffer.sendFiles(files, appState, elements, peerManager, helpers);

                assertEqual(sentCalls.length, 2, "应顺序发送两个文件");
                assertEqual(sentCalls[0].peerId, "peer-drop", "应使用当前会话 peerId");
                assertEqual(sentCalls[1].file.name, "demo-b.txt", "第二个文件未继续发送");
                assertEqual(messages.length, 2, "每个文件都应追加附件消息");
                assert(String(statuses[statuses.length - 1] || "").includes("demo-b.txt"), "最终状态应包含最后一个文件名");
            } finally {
                URL.createObjectURL = originalCreateObjectURL;
                URL.revokeObjectURL = originalRevokeObjectURL;
            }
        });

        runner.addTest("UiChat.bindFileDrop 会接收文件拖拽", () => {
            const dropZone = document.createElement("div");
            const appState = {
                currentConversationId: "conv-1",
                conversations: {
                    "conv-1": { peerId: "peer-drop" }
                },
                connected: true
            };
            const elements = {
                chatInputArea: dropZone
            };
            const droppedFiles = [];
            UiChat.bindFileDrop(appState, elements, {
                onDropFiles(files) {
                    droppedFiles.push.apply(droppedFiles, files);
                }
            });

            const file = new File(["drag-demo"], "drag-demo.txt", { type: "text/plain" });
            const dragEnterEvent = new Event("dragenter", { bubbles: true, cancelable: true });
            Object.defineProperty(dragEnterEvent, "dataTransfer", {
                configurable: true,
                value: { types: ["Files"], files: [file] }
            });
            dropZone.dispatchEvent(dragEnterEvent);
            assert(dropZone.classList.contains("file-drop-active"), "拖入文件时应高亮聊天框");

            const dropEvent = new Event("drop", { bubbles: true, cancelable: true });
            Object.defineProperty(dropEvent, "dataTransfer", {
                configurable: true,
                value: { types: ["Files"], files: [file] }
            });
            dropZone.dispatchEvent(dropEvent);

            assertEqual(droppedFiles.length, 1, "拖拽文件后应触发发送回调");
            assertEqual(droppedFiles[0].name, "drag-demo.txt", "拖拽得到的文件名不正确");
            assert(!dropZone.classList.contains("file-drop-active"), "放下文件后应取消高亮");
        });

        runner.addTest("UiConnector.connectByShortcutCode 会补 AirCopy 前缀连接", async () => {
            const statuses = [];
            let connectedPeerId = "";
            const elements = {
                statusText: document.createElement("p"),
                shortcutCodeText: document.createElement("strong"),
                shortcutCodeInput: document.createElement("input")
            };
            const appState = {
                scannerTask: Promise.resolve(),
                scannerRunning: false,
                peerManager: {
                    connect(peerId) {
                        connectedPeerId = peerId;
                        return { reused: false, peerId };
                    }
                },
                ensurePeerReady() {
                    return Promise.resolve("AirCopyZXCVBN");
                },
                clearRefreshReconnectPending() {},
                setSessionPanelOpen() {},
                setStatus(text) {
                    statuses.push(String(text || ""));
                }
            };

            const ok = await UiConnector.connectByShortcutCode(appState, elements, "ab2cd3");

            assertEqual(ok, true, "快捷码连接应成功发起");
            assertEqual(connectedPeerId, "AirCopyAB2CD3", "快捷码应补全 AirCopy 前缀");
            assertEqual(elements.shortcutCodeText.textContent, "ZXCVBN", "应同步展示本端快捷码");
            assertEqual(elements.shortcutCodeInput.value, "", "发起连接后应清空输入框");
            assert(String(statuses[statuses.length - 1] || "").includes("AB2CD3"), "状态提示应包含快捷码");
        });

        runner.addTest("UiConnector.setMode 切到扫码模式时会先初始化快捷码", async () => {
            const statuses = [];
            let ensureCalls = 0;
            const elements = {
                qrContainer: document.createElement("div"),
                scannerContainer: document.createElement("div"),
                scanTrigger: document.createElement("button"),
                regenOffer: document.createElement("button"),
                enlargeQr: document.createElement("button"),
                toggleMethod: document.createElement("button"),
                statusText: document.createElement("p"),
                shortcutCodeText: document.createElement("strong"),
                scannerShell: document.createElement("div")
            };
            const appState = {
                mode: "qr",
                modeTask: Promise.resolve(),
                scannerTask: Promise.resolve(),
                scannerRunning: false,
                setStatus(text) {
                    statuses.push(String(text || ""));
                },
                ensurePeerReady() {
                    ensureCalls += 1;
                    return Promise.resolve("AirCopyAB2CD3");
                }
            };

            await UiConnector.setMode(appState, elements, "scanner", { force: true });

            assertEqual(ensureCalls, 1, "扫码模式应先初始化 peer/快捷码");
            assertEqual(elements.shortcutCodeText.textContent, "AB2CD3", "扫码模式应展示真实快捷码");
            assert(String(statuses[statuses.length - 1] || "").includes("AB2CD3"), "扫码模式提示应包含快捷码");
        });

        runner.addTest("UiChat.toggleEmojiPanel 在已连接与断开状态均可安全切换", () => {
            const statuses = [];
            const emojiPanel = document.createElement("div");
            emojiPanel.className = "emoji-panel hidden";
            const elements = { emojiPanel };
            const appState = {
                currentConversationId: "conv-1",
                conversations: { "conv-1": { id: "conv-1", peerId: "peer-1", messages: [], unreadCount: 0 } },
                connected: false,
                setStatus(text) { statuses.push(String(text || "")); }
            };

            UiChat.toggleEmojiPanel(appState, elements);
            assert(emojiPanel.classList.contains("hidden"), "未连接时不应打开表情面板");
            assert(statuses.length === 1 && statuses[0].includes("未连接"), "未连接时应提示状态");

            appState.connected = true;
            UiChat.toggleEmojiPanel(appState, elements);
            assert(!emojiPanel.classList.contains("hidden"), "已连接时点击应打开表情面板");
            UiChat.toggleEmojiPanel(appState, elements);
            assert(emojiPanel.classList.contains("hidden"), "再次点击应关闭表情面板");
        });

        runner.addTest("多会话隔离：后台会话写入消息不劫持当前会话并累加未读", () => {
            const chatMessages = document.createElement("div");
            const sessionList = document.createElement("ul");
            const elements = { chatMessages, sessionList };
            const appState = {
                currentConversationId: "pid:A",
                conversations: {
                    "pid:A": { id: "pid:A", peerName: "Alice", peerId: "AirCopyAAAAAA", unreadCount: 0, messages: [] },
                    "pid:B": { id: "pid:B", peerName: "Bob", peerId: "AirCopyBBBBBB", unreadCount: 0, messages: [] }
                },
                chatHistory: [],
                unreadCount: 0,
                peerName: "Alice",
                localPersistentId: "self-1",
                statusLogs: [],
                statusLogMax: 240
            };

            UiChat.appendMessage(appState, elements, "peer", "来自 Bob 的后台消息", false, {
                conversationId: "pid:B"
            });

            assertEqual(appState.currentConversationId, "pid:A", "后台消息不应切换当前活跃会话");
            assertEqual(chatMessages.children.length, 0, "后台消息不应渲染进当前会话 DOM");
            assertEqual(appState.conversations["pid:B"].messages.length, 1, "后台会话应记录该消息");
            assertEqual(appState.conversations["pid:B"].unreadCount, 1, "后台会话应累加未读计数");
            assertEqual(appState.conversations["pid:A"].unreadCount, 0, "当前会话未读数不应受影响");
        });

        runner.addTest("ReconnectController.resolveManualReconnectTarget 优先使用当前会话 peerId", () => {
            const appState = {
                currentConversationId: "pid:B",
                conversations: {
                    "pid:A": { id: "pid:A", peerId: "AirCopyAAAAAA", lastPeerId: "AirCopyAAAAAA" },
                    "pid:B": { id: "pid:B", peerId: "", lastPeerId: "AirCopyBBBBBB" }
                },
                recentNodeHint: { persistentId: "A", lastPeerId: "AirCopyAAAAAA" }
            };
            assertEqual(
                ReconnectController.resolveManualReconnectTarget(appState),
                "AirCopyBBBBBB",
                "应优先重连当前会话的 peerId/lastPeerId"
            );
        });

        runner.addTest("KeepAlive 启动、活跃续期与停止清理", () => {
            assert(typeof KeepAlive === "function", "KeepAlive 未加载");
            const ka = new KeepAlive({ idleTimeoutMs: 60000 });
            ka.start();
            assertEqual(ka.isRunning(), true, "start 后应处于运行状态");
            const before = ka._lastActivityAt;
            ka.markActivity();
            assert(ka._lastActivityAt >= before, "markActivity 应更新活跃时间戳");
            ka.stop();
            assertEqual(ka.isRunning(), false, "stop 后应停止运行");
            assertEqual(ka._idleTimer, null, "stop 后应清理定时器");
        });

        runner.addTest("BoardModel 坐标变换、缩放、撤销重做与视野擦除", () => {
            assert(typeof BoardModel === "object", "BoardModel 未加载");
            const metrics = { width: 800, height: 600, rect: { left: 0, top: 0 } };
            const viewport = { centerX: 100, centerY: -50, zoom: 2 };
            const screen = BoardModel.worldToScreen(viewport, { x: 150, y: 0 }, metrics);
            const roundTrip = BoardModel.screenToWorld(metrics, viewport, screen.x, screen.y);
            assert(Math.abs(roundTrip.x - 150) < 0.001, "worldToScreen/screenToWorld X 往返不一致");
            assert(Math.abs(roundTrip.y - 0) < 0.001, "worldToScreen/screenToWorld Y 往返不一致");

            const anchor = { x: 200, y: 50 };
            const beforeScreen = BoardModel.worldToScreen(viewport, anchor, metrics);
            BoardModel.zoomViewportAroundPoint(viewport, anchor, 1.5);
            const afterScreen = BoardModel.worldToScreen(viewport, anchor, metrics);
            assert(Math.abs(beforeScreen.x - afterScreen.x) < 0.001, "围绕锚点缩放 X 漂移");
            assert(Math.abs(beforeScreen.y - afterScreen.y) < 0.001, "围绕锚点缩放 Y 漂移");

            const session = BoardModel.createEmptyBoardSession("pid:demo");
            const p = BoardModel.ensureParticipant(session, "u1", "Tester");
            const s1 = BoardModel.deserializeStroke({
                id: "s1",
                tool: "brush",
                color: "#2563eb",
                size: 10,
                points: [{ x: 0, y: 0 }, { x: 10, y: 10 }]
            }, "u1");
            const s2 = BoardModel.deserializeStroke({
                id: "s2",
                tool: "brush",
                color: "#ef4444",
                size: 10,
                points: [{ x: 500, y: 500 }, { x: 520, y: 520 }]
            }, "u1");
            p.strokes.push(s1, s2);
            p.strokeMap[s1.id] = s1;
            p.strokeMap[s2.id] = s2;
            p.historyDone.push(s1.id, s2.id);

            const undone = BoardModel.undoParticipantStroke(p);
            assertEqual(undone.id, "s2", "undo 应隐藏最后一笔 s2");
            assertEqual(s2.hidden, true, "undo 后 s2.hidden 应为 true");
            const redone = BoardModel.redoParticipantStroke(p);
            assertEqual(redone.id, "s2", "redo 应恢复 s2");
            assertEqual(s2.hidden, false, "redo 后 s2.hidden 应为 false");

            BoardModel.applyClearVisible(session, { left: -50, top: -50, right: 50, bottom: 50 });
            assertEqual(s1.hidden, true, "视野内笔迹 s1 应被清空隐藏");
            assertEqual(s2.hidden, false, "视野外笔迹 s2 不应被清空");
        });

        runner.addTest("QrRegionDetector 暗区候选框检测", () => {
            assert(typeof QrRegionDetector === "object", "QrRegionDetector 未加载");
            const w = 280;
            const h = 280;
            const whiteData = new Uint8ClampedArray(w * h * 4);
            whiteData.fill(255);
            const emptyCandidates = QrRegionDetector.detectDarkRegionCandidates({ data: whiteData }, w, h);
            assertEqual(emptyCandidates.length, 0, "纯白画面不应检出候选框");

            const qrData = new Uint8ClampedArray(whiteData);
            for (let y = 80; y < 180; y += 1) {
                for (let x = 80; x < 180; x += 1) {
                    const idx = (y * w + x) * 4;
                    qrData[idx] = 10;
                    qrData[idx + 1] = 10;
                    qrData[idx + 2] = 10;
                    qrData[idx + 3] = 255;
                }
            }
            const found = QrRegionDetector.detectDarkRegionCandidates({ data: qrData }, w, h);
            assert(found.length >= 1, "包含暗色方形区域时应检出至少一个候选框");
            assert(found[0].w >= 70 && found[0].h >= 70, "候选框尺寸应合理");
        });

        runner.addTest("UiConnector.copyQrLink 点击二维码会复制链接并弹出提示", async () => {
            const statuses = [];
            let copiedValue = "";
            const qrContainer = document.createElement("div");
            const qrcodeLarge = document.createElement("div");
            const appToast = document.createElement("div");
            appToast.className = "app-toast hidden";
            const elements = {
                qrContainer,
                qrcodeLarge,
                appToast,
                statusText: document.createElement("p")
            };
            const appState = {
                currentQrText: "https://www.liedown.top/aircopy/?pairId=AirCopyAB2CD3",
                toastTimer: null,
                qrCopyFeedbackTimer: null,
                setStatus(text) {
                    statuses.push(String(text || ""));
                }
            };

            const ok = await UiConnector.copyQrLink(appState, elements, async (text) => {
                copiedValue = String(text || "");
            });

            assertEqual(ok, true, "复制链接应返回 true");
            assertEqual(copiedValue, "https://www.liedown.top/aircopy/?pairId=AirCopyAB2CD3", "复制的链接内容不正确");
            assert(!appToast.classList.contains("hidden"), "应展示复制成功提示 Toast");
            assert(appToast.textContent.includes("链接已复制"), "Toast 文案应提示链接已复制");
            assert(qrContainer.classList.contains("qr-copied"), "二维码容器应显示复制成功高亮");
            assert(statuses.length >= 1 && statuses[statuses.length - 1].includes("链接已复制"), "状态栏应同步提示链接已复制");

            if (appState.toastTimer) { window.clearTimeout(appState.toastTimer); }
            if (appState.qrCopyFeedbackTimer) { window.clearTimeout(appState.qrCopyFeedbackTimer); }
        });

        runner.addTest("UiConnector.copyQrLink 在二维码未就绪时给出提示且不报错", async () => {
            const statuses = [];
            const appToast = document.createElement("div");
            appToast.className = "app-toast hidden";
            const elements = {
                appToast,
                statusText: document.createElement("p")
            };
            const appState = {
                currentQrText: "",
                localPeerId: "",
                toastTimer: null,
                setStatus(text) {
                    statuses.push(String(text || ""));
                }
            };

            const ok = await UiConnector.copyQrLink(appState, elements, async () => {
                throw new Error("should not be called");
            });

            assertEqual(ok, false, "二维码未就绪时应返回 false");
            assert(!appToast.classList.contains("hidden"), "二维码未就绪时应显示等待提示 Toast");
            assert(appToast.textContent.includes("尚未生成"), "Toast 应提示二维码尚未生成");
            assert(statuses.length >= 1 && statuses[0].includes("尚未生成"), "状态栏应提示二维码尚未生成");

            if (appState.toastTimer) { window.clearTimeout(appState.toastTimer); }
        });
    }

    function setupStandaloneIfNeeded() {
        const body = document.body;
        const mode = body ? body.getAttribute("data-test-mode") : "";
        if (mode !== "single") {
            return;
        }

        const runner = createRunner({
            listEl: document.getElementById("test-list"),
            summaryEl: document.getElementById("test-summary"),
            logsEl: document.getElementById("test-logs"),
            copyBtnEl: document.getElementById("copy-logs-btn")
        });

        addCoreTests(runner);
        runner.run();
    }

    window.AirCopyTestKit = {
        createRunner,
        addCoreTests,
        wait,
        copyText
    };

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", setupStandaloneIfNeeded, { once: true });
    } else {
        setupStandaloneIfNeeded();
    }
})();

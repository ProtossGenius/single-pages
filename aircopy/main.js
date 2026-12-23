(function () {
    const PEER_INIT_TIMEOUT_MS = 20000;
    const COPY_LOGS_FEEDBACK_MS = 1200;
    const INIT_STAGE_ORDER = ["bootstrap", "location", "dependency", "peer", "qrcode"];
    const INIT_STAGE_LABELS = {
        bootstrap: "页面启动",
        location: "页面地址解析",
        dependency: "依赖检查",
        peer: "Peer 节点初始化",
        qrcode: "二维码生成"
    };
    const DEPENDENCY_CDN_URLS = {
        peerjs: ["./vendor/peerjs.min.js"],
        qrcode: ["./vendor/qrcode.min.js"],
        zxing: ["./vendor/zxing-browser.min.js"],
        jsqr: ["./vendor/jsQR.min.js"]
    };

    const appState = {
        mode: "qr",
        scannerRunning: false,
        handlingScan: false,
        scanSessionId: 0,
        currentQrText: "",
        scanVisualSuccess: false,
        lastScanErrorAt: 0,
        scanControls: null,
        smartRegionTimer: null,
        smartCanvas: null,
        smartCtx: null,
        localPeerId: "",
        localPersistentId: "",
        preferredConnectorMode: "",
        recentNodeHint: null,
        remotePersistentId: "",
        currentConversationId: "",
        peerName: "",
        connected: false,
        peerPresence: "offline",
        unreadCount: 0,
        chatHistory: [],
        conversations: {},
        statusLogs: [],
        statusLogMax: STATUS_LOG_DEFAULT_MAX,
        isMobileLayout: false,
        sidebarCollapsedDesktop: false,
        sessionOpenMobile: false,
        settingsOpen: false,
        headerMenuOpen: false,
        copyLogsFeedbackTimer: null,
        clearLogsFeedbackTimer: null,
        toastTimer: null,
        qrCopyFeedbackTimer: null,
        recordingVoice: false,
        voiceRecorder: null,
        voiceChunks: [],
        voiceStream: null,
        voiceSendAfterStop: true,
        lastVideoPlayHintAt: 0,
        localMediaSourceMode: "camera",
        remoteMediaSourceMode: "audio",
        videoState: "idle",
        videoModalOpen: false,
        boardModalOpen: false,
        boardSessions: {},
        boardPreferences: {},
        incomingCallInfo: null,
        incomingFileOffer: null,
        transferViews: {},
        objectUrls: [],
        refreshReconnectAttempted: false,
        refreshReconnectPending: null,
        manualReconnectInProgress: false,
        autoReconnectPeers: {},
        peerInitTask: null,
        initStages: createDefaultInitStages(),
        modeTask: Promise.resolve(),
        scannerTask: Promise.resolve(),
        keepAlive: typeof KeepAlive === "function" ? new KeepAlive() : null,
        peerManager: null,
        setStatus: null,
        ensurePeerReady: null,
        setSessionPanelOpen: null,
        setHeaderMenuOpen: null,
        clearRefreshReconnectPending: null,
        markRefreshReconnectPending: null,
        handleReusedConnection: null
    };

    const elements = {
        connectionSetup: document.getElementById("connection-setup"),
        baseUrlText: document.getElementById("base-url-text"),
        chatInterface: document.getElementById("chat-interface"),
        qrContainer: document.getElementById("qr-container"),
        scannerContainer: document.getElementById("scanner-container"),
        qrcode: document.getElementById("qrcode"),
        reader: document.getElementById("reader"),
        scannerShell: document.getElementById("scanner-shell"),
        toggleMethod: document.getElementById("toggle-method"),
        scanTrigger: document.getElementById("scan-trigger"),
        regenOffer: document.getElementById("regen-offer"),
        enlargeQr: document.getElementById("enlarge-qr"),
        backToChat: document.getElementById("back-to-chat"),
        qrModal: document.getElementById("qr-modal"),
        qrModalClose: document.getElementById("qr-modal-close"),
        qrcodeLarge: document.getElementById("qrcode-large"),
        appToast: document.getElementById("app-toast"),
        chatTitle: document.getElementById("chat-title"),
        chatStatus: document.getElementById("chat-status"),
        chatUnread: document.getElementById("chat-unread"),
        sessionList: document.getElementById("session-list"),
        settingsToggle: document.getElementById("settings-toggle"),
        sidebarSettings: document.getElementById("sidebar-settings"),
        copyLatestLogs: document.getElementById("copy-latest-logs"),
        clearLatestLogs: document.getElementById("clear-latest-logs"),
        statusLogMaxInput: document.getElementById("status-log-max"),
        sessionToggle: document.getElementById("session-toggle"),
        chatReconnect: document.getElementById("chat-reconnect"),
        sessionBackdrop: document.getElementById("session-backdrop"),
        chatMenuToggle: document.getElementById("chat-menu-toggle"),
        chatMenu: document.getElementById("chat-menu"),
        openConnector: document.getElementById("open-connector"),
        chatInterfaceRoot: document.getElementById("chat-interface"),
        displayName: document.getElementById("display-name"),
        statusText: document.getElementById("status-text"),
        shortcutCodeText: document.getElementById("shortcut-code-text"),
        shortcutCodeInput: document.getElementById("shortcut-code-input"),
        connectShortcut: document.getElementById("connect-shortcut"),
        chatMessages: document.getElementById("chat-messages"),
        chatInputArea: document.querySelector(".chat-input-area"),
        messageInput: document.getElementById("message-input"),
        sendBtn: document.getElementById("send-btn"),
        exitChat: document.getElementById("exit-chat"),
        sendFile: document.getElementById("send-file"),
        sendEmoji: document.getElementById("send-emoji"),
        recordVoice: document.getElementById("record-voice"),
        boardToggle: document.getElementById("board-toggle"),
        videoCall: document.getElementById("video-call"),
        fileInput: document.getElementById("file-input"),
        emojiPanel: document.getElementById("emoji-panel"),
        videoModal: document.getElementById("video-modal"),
        videoStatus: document.getElementById("video-status"),
        videoSourceSelect: document.getElementById("video-source-select"),
        applyVideoSource: document.getElementById("apply-video-source"),
        videoShowToggle: document.getElementById("video-show-toggle"),
        videoMuteToggle: document.getElementById("video-mute-toggle"),
        localVideo: document.getElementById("local-video"),
        remoteVideo: document.getElementById("remote-video"),
        incomingCallActions: document.getElementById("incoming-call-actions"),
        acceptVideoCall: document.getElementById("accept-video-call"),
        rejectVideoCall: document.getElementById("reject-video-call"),
        hangupVideo: document.getElementById("hangup-video"),
        closeVideoModal: document.getElementById("close-video-modal"),
        boardModal: document.getElementById("board-modal"),
        boardControls: document.getElementById("board-controls"),
        boardControlsToggle: document.getElementById("board-controls-toggle"),
        boardControlsBody: document.getElementById("board-controls-body"),
        boardStatus: document.getElementById("board-status"),
        boardVoiceToggle: document.getElementById("board-voice-toggle"),
        boardScreenToggle: document.getElementById("board-screen-toggle"),
        boardClearVisible: document.getElementById("board-clear-visible"),
        boardResetBoard: document.getElementById("board-reset-board"),
        boardFreeView: document.getElementById("board-free-view"),
        closeBoardModal: document.getElementById("close-board-modal"),
        boardFullscreenToggle: document.getElementById("board-fullscreen-toggle"),
        boardFullscreenHint: document.getElementById("board-fullscreen-hint"),
        boardToolBrush: document.getElementById("board-tool-brush"),
        boardToolEraser: document.getElementById("board-tool-eraser"),
        boardToolLaser: document.getElementById("board-tool-laser"),
        boardToolPan: document.getElementById("board-tool-pan"),
        boardUndo: document.getElementById("board-undo"),
        boardRedo: document.getElementById("board-redo"),
        boardColor: document.getElementById("board-color"),
        boardSize: document.getElementById("board-size"),
        boardLayerToggle: document.getElementById("board-layer-toggle"),
        boardLayerPopover: document.getElementById("board-layer-popover"),
        boardFollowPanel: document.getElementById("board-follow-panel"),
        boardFollowList: document.getElementById("board-follow-list"),
        boardStage: document.getElementById("board-stage"),
        boardCanvas: document.getElementById("board-canvas"),
        boardLaserCanvas: document.getElementById("board-laser-canvas"),
        boardMediaHint: document.getElementById("board-media-hint"),
        boardLayerList: document.getElementById("board-layer-list"),
        boardInviteModal: document.getElementById("board-invite-modal"),
        boardInviteText: document.getElementById("board-invite-text"),
        acceptBoardInvite: document.getElementById("accept-board-invite"),
        rejectBoardInvite: document.getElementById("reject-board-invite"),
        fileOfferModal: document.getElementById("file-offer-modal"),
        fileOfferText: document.getElementById("file-offer-text"),
        acceptFileOffer: document.getElementById("accept-file-offer"),
        rejectFileOffer: document.getElementById("reject-file-offer")
    };

    const helpers = {
        setStatus: (text) => setStatus(text),
        isCurrentConversationConnected: () => UiChat.isCurrentConversationConnected(appState),
        appendMessage: (from, text, isSystem, options) => UiChat.appendMessage(appState, elements, from, text, isSystem, options)
    };

    // ── PeerManager & Multi-Session Event Routing ──

    const peerManager = typeof PeerManager === "function" ? new PeerManager({
        onLocalId: (id) => {
            appState.localPeerId = id;
        },
        onConnected: (info) => {
            ReconnectController.clearRefreshReconnectPending(appState);
            if (appState.keepAlive) {
                appState.keepAlive.start();
            }
            const onSetupScreen = Boolean(elements.chatInterface && elements.chatInterface.classList.contains("hidden"));
            const shouldActivate = onSetupScreen || !UiChat.isCurrentConversationConnected(appState);
            const bound = bindPeerConversation(
                info && info.peerPersistentId ? info.peerPersistentId : "",
                info && info.peerName ? info.peerName : "",
                info && info.peerId ? info.peerId : "",
                { activate: shouldActivate }
            );
            if (info) {
                rememberPeerNode(appState, {
                    persistentId: info.peerPersistentId || "",
                    peerName: info.peerName || (bound && bound.conversation ? bound.conversation.peerName : "") || "",
                    peerId: info.peerId || ""
                });
            }
            syncConnectionState();
            if (shouldActivate || (bound && bound.conversationId === appState.currentConversationId)) {
                UiChat.clearUnread(appState, elements);
                UiChat.enterChatInterface(appState, elements);
            }
            setStatus("连接成功。");
            if (typeof UiBoard !== "undefined" && UiBoard && typeof UiBoard.onPeerConnected === "function") {
                UiBoard.onPeerConnected(appState, elements, peerManager, info);
            }
            if (info && info.peerId && appState.autoReconnectPeers && appState.autoReconnectPeers[info.peerId]) {
                delete appState.autoReconnectPeers[info.peerId];
            }
        },
        onConnectionClosed: (info) => {
            const closeDetails = describePeerRuntimeError(
                info && info.error ? info.error : (info && info.reason ? { message: info.reason, reason: info.reason } : null),
                "连接已断开"
            );
            const closeReason = closeDetails.reason;
            const closedPeerId = info && info.peerId ? String(info.peerId).trim() : "";
            const hiddenText = document.hidden ? "是" : "否";
            const affectedConvId = closedPeerId
                ? (findConversationIdByPeerId(appState, closedPeerId) || appState.currentConversationId)
                : appState.currentConversationId;
            const isCurrentAffected = Boolean(affectedConvId && affectedConvId === appState.currentConversationId);

            if (affectedConvId && appState.conversations[affectedConvId]) {
                UiChat.appendMessage(
                    appState,
                    elements,
                    "system",
                    `连接已断开：${closeReason}（页面隐藏：${hiddenText}）`,
                    true,
                    { conversationId: affectedConvId, markUnread: false }
                );
            }

            if (closedPeerId) {
                UiFileOffer.clearTransferProgressForPeer(appState, closedPeerId, "已中断");
            } else {
                UiFileOffer.clearAllTransferProgress(appState);
            }

            if (appState.incomingFileOffer && (!closedPeerId || appState.incomingFileOffer.peerId === closedPeerId)) {
                UiFileOffer.closeFileOfferModal(appState, elements);
            }

            if (!peerManager || !peerManager.hasAnyConnection()) {
                if (appState.keepAlive) {
                    appState.keepAlive.stop();
                }
            }

            if (isCurrentAffected) {
                appState.remoteMediaSourceMode = "audio";
                UiVideo.resetVideoUI(appState, elements, "未开始");
                setStatus(`连接已断开：${closeReason}（页面隐藏：${hiddenText}），可点击重连或重新扫码连接。`);
            }

            syncConnectionState();
            if (typeof UiBoard !== "undefined" && UiBoard && typeof UiBoard.handlePeerDisconnected === "function") {
                UiBoard.handlePeerDisconnected(appState, elements, info);
            }
            if (ReconnectController.isRefreshReconnectPendingForPeer(appState, closedPeerId)) {
                ReconnectController.handleRefreshReconnectFailure(appState, elements, closeReason);
                return;
            }
            if (closedPeerId && appState.autoReconnectPeers && appState.autoReconnectPeers[closedPeerId]) {
                ReconnectController.handleAutoReconnectPeerFailure(appState, elements, closedPeerId, closeReason);
            }
            UiChat.renderSessionList(appState, elements);
        },
        onError: (error) => {
            const details = describePeerRuntimeError(error, "连接异常");
            appendPeerRuntimeErrorLog(details, "peer-error");
            if (details.handledByConnectionClose) {
                return;
            }
            if (details.source === "peer" && appState.connected) {
                return;
            }
            if (ReconnectController.isRefreshReconnectPendingForPeer(appState, details.peerId)) {
                ReconnectController.handleRefreshReconnectFailure(appState, elements, details.message);
                return;
            }
            if (details.peerId && appState.autoReconnectPeers && appState.autoReconnectPeers[details.peerId]) {
                ReconnectController.handleAutoReconnectPeerFailure(appState, elements, details.peerId, details.message);
                return;
            }
            setStatus(`连接异常：${details.message}`);
        },
        onMessage: (message) => {
            UiChat.logPeerMessageTraffic(appState, "in", message);
            if (appState.keepAlive) {
                appState.keepAlive.markActivity();
            }
            const remotePersistentId = message && message.persistentId ? String(message.persistentId) : "";
            const senderPeerId = message && message.peerId ? String(message.peerId) : "";
            const senderName = message && message.name ? String(message.name) : "";
            const bound = bindPeerConversation(remotePersistentId, senderName, senderPeerId, {
                activate: !appState.currentConversationId
            });
            const targetConvId = (bound && bound.conversationId) || appState.currentConversationId;
            if (remotePersistentId) {
                rememberPeerNode(appState, {
                    persistentId: remotePersistentId,
                    peerName: senderName || (bound && bound.conversation ? bound.conversation.peerName : ""),
                    peerId: senderPeerId
                });
            }
            syncConnectionState();

            const isCurrent = targetConvId === appState.currentConversationId;
            if (message.type === "hello") {
                const remoteName = senderName || (bound && bound.conversation ? bound.conversation.peerName : "") || "对方";
                if (isCurrent) {
                    UiChat.setPeerName(appState, elements, remoteName);
                    UiChat.appendMessage(appState, elements, "system", `hello ${getDisplayName()} 与 ${remoteName}`, true);
                    UiChat.markUnreadIfNeeded(appState, elements, true);
                } else {
                    UiChat.appendMessage(appState, elements, "system", `hello ${getDisplayName()} 与 ${remoteName}`, true, {
                        conversationId: targetConvId,
                        markUnread: true
                    });
                }
                return;
            }

            if (isCurrent) {
                UiChat.appendMessage(appState, elements, message.from, message.body, false);
                UiChat.markUnreadIfNeeded(appState, elements, message.from === "peer");
            } else {
                UiChat.appendMessage(appState, elements, message.from, message.body, false, {
                    conversationId: targetConvId,
                    markUnread: message.from === "peer"
                });
            }
        },
        onStructuredPayload: (payload, pc) => {
            if (!payload || !payload.t) {
                return false;
            }
            if (payload.t === "media-state") {
                appState.remoteMediaSourceMode = payload.sourceMode ? String(payload.sourceMode) : "audio";
                if (payload.state === "idle" && elements.remoteVideo) {
                    elements.remoteVideo.srcObject = null;
                }
                if (payload.state === "idle" && typeof UiBoard !== "undefined" && UiBoard && typeof UiBoard.onRemoteStream === "function") {
                    UiBoard.onRemoteStream(appState, elements, null, { hasVideoTrack: false });
                }
                if (typeof UiBoard !== "undefined" && UiBoard && typeof UiBoard.updateBoardMediaUI === "function") {
                    UiBoard.updateBoardMediaUI(appState, elements);
                    UiBoard.requestRender(appState, elements);
                }
                return true;
            }
            if (typeof UiBoard !== "undefined" && UiBoard && typeof UiBoard.handleStructuredPayload === "function") {
                return UiBoard.handleStructuredPayload(appState, elements, peerManager, helpers, payload, pc);
            }
            return false;
        },
        onHeartbeat: (info) => {
            if (appState.keepAlive) {
                appState.keepAlive.markActivity();
            }
            handleHeartbeatPing(info);
        },
        onHeartbeatStatus: (payload) => {
            const status = payload && payload.status ? String(payload.status) : "online";
            const peerId = payload && payload.peerId ? String(payload.peerId).trim() : "";
            const currentConv = appState.conversations[appState.currentConversationId];
            const currentPeerId = currentConv && currentConv.peerId ? String(currentConv.peerId).trim() : "";
            if (!peerId || (currentPeerId && currentPeerId === peerId)) {
                UiChat.setPeerPresence(appState, elements, status);
            }
            UiChat.renderSessionList(appState, elements);
        },
        onIncomingFileOffer: (offer) => {
            appState.incomingFileOffer = offer || null;
            UiFileOffer.showFileOfferModal(appState, elements);
        },
        onTransferProgress: (progress) => {
            UiFileOffer.updateTransferProgress(appState, elements, progress);
        },
        onFileReceived: async (payload) => {
            UiFileOffer.clearTransferProgress(appState, payload.transferId);
            const targetConvId = payload && payload.peerId
                ? (findConversationIdByPeerId(appState, payload.peerId) || appState.currentConversationId)
                : appState.currentConversationId;
            await UiFileOffer.appendAttachmentMessage("peer", payload, appState, elements, helpers, {
                conversationId: targetConvId
            });
            if (targetConvId === appState.currentConversationId) {
                UiChat.markUnreadIfNeeded(appState, elements, true);
            }
            if (payload.savedToDisk) {
                UiChat.appendMessage(appState, elements, "system", `文件已保存到本地：${payload.fileName}`, true, {
                    conversationId: targetConvId,
                    markUnread: false
                });
            } else if (payload.kind === "voice") {
                setStatus(`收到语音：${payload.fileName}`);
            } else {
                setStatus(`收到文件：${payload.fileName}`);
            }
        },
        onIncomingCall: (info) => {
            appState.incomingCallInfo = info || null;
            appState.videoState = "incoming";
            appState.remoteMediaSourceMode = info && info.metadata && info.metadata.sourceMode
                ? String(info.metadata.sourceMode)
                : "camera";
            const callerName = info && info.metadata && info.metadata.name ? String(info.metadata.name) : (appState.peerName || "对方");
            const modeText = appState.remoteMediaSourceMode === "screen"
                ? "屏幕共享"
                : `${describeMediaSourceMode(appState.remoteMediaSourceMode)}通话`;
            UiVideo.setVideoStatus(elements, `${callerName} 邀请${modeText}`);
            UiVideo.openVideoModal(appState, elements, { incoming: true });
            UiVideo.updateVideoButton(appState, elements);
            if (typeof UiBoard !== "undefined" && UiBoard && typeof UiBoard.updateBoardMediaUI === "function") {
                UiBoard.updateBoardMediaUI(appState, elements);
            }
        },
        onLocalStream: (stream, info) => {
            appState.localMediaSourceMode = info && info.sourceMode ? String(info.sourceMode) : appState.localMediaSourceMode;
            elements.localVideo.srcObject = stream || null;
            if (elements.localVideo && elements.localVideo.parentElement) {
                elements.localVideo.parentElement.classList.toggle("video-off", !info || !info.hasVideoTrack);
            }
            UiVideo.applyLocalMediaTrackToggles(elements);
            UiVideo.ensureVideoPlayback(elements.localVideo, appState, helpers, { muted: true });
            if (typeof UiBoard !== "undefined" && UiBoard && typeof UiBoard.onLocalStream === "function") {
                UiBoard.onLocalStream(appState, elements, stream, info);
            }
        },
        onRemoteStream: (stream, info) => {
            elements.remoteVideo.srcObject = stream || null;
            if (elements.remoteVideo && elements.remoteVideo.parentElement) {
                elements.remoteVideo.parentElement.classList.toggle("video-off", !info || !info.hasVideoTrack);
            }
            UiVideo.ensureVideoPlayback(elements.remoteVideo, appState, helpers, { muted: false });
            if (stream) {
                UiVideo.openVideoModal(appState, elements, { incoming: false });
            }
            if (typeof UiBoard !== "undefined" && UiBoard && typeof UiBoard.onRemoteStream === "function") {
                UiBoard.onRemoteStream(appState, elements, stream, info);
            }
        },
        onCallState: (state) => {
            const next = state && state.state ? state.state : "idle";
            if (state && state.sourceMode) {
                appState.localMediaSourceMode = String(state.sourceMode);
            }
            const sourceLabel = describeMediaSourceMode(appState.localMediaSourceMode);
            if (next === "calling") {
                UiVideo.setVideoStatus(elements, `${sourceLabel}呼叫中...`);
                appState.videoState = "calling";
            } else if (next === "connecting") {
                UiVideo.setVideoStatus(elements, `${sourceLabel}连接中...`);
                appState.videoState = "connecting";
            } else if (next === "connected") {
                UiVideo.setVideoStatus(elements, `${sourceLabel}进行中`);
                appState.videoState = "connected";
            } else if (next === "rejected") {
                UiVideo.setVideoStatus(elements, "对方未接听");
                appState.videoState = "idle";
            } else if (next === "error") {
                UiVideo.setVideoStatus(elements, "通话异常");
                appState.videoState = "idle";
            } else {
                UiVideo.setVideoStatus(elements, "未开始");
                appState.videoState = "idle";
                appState.incomingCallInfo = null;
                if (elements.videoModal && !elements.videoModal.classList.contains("hidden")) {
                    UiVideo.closeVideoModal(appState, elements, { keepCall: false, peerManager: peerManager });
                }
            }
            UiVideo.updateVideoButton(appState, elements);
            if (typeof UiBoard !== "undefined" && UiBoard && typeof UiBoard.updateBoardMediaUI === "function") {
                UiBoard.updateBoardMediaUI(appState, elements);
            }
        },
        onStateChange: (state) => {
            if (state === "disconnected") {
                setStatus("Peer 服务连接断开，请稍后手动重连。");
            }
        }
    }) : null;

    appState.peerManager = peerManager;
    appState.setStatus = (text) => setStatus(text);
    appState.ensurePeerReady = () => ensurePeerReady();
    appState.setSessionPanelOpen = (open) => setSessionPanelOpen(open);
    appState.setHeaderMenuOpen = (open) => setHeaderMenuOpen(open);
    appState.clearRefreshReconnectPending = () => ReconnectController.clearRefreshReconnectPending(appState);
    appState.markRefreshReconnectPending = (targetPeerId, options) => ReconnectController.markRefreshReconnectPending(appState, elements, targetPeerId, options);
    appState.handleReusedConnection = (remotePeerId, connectResult, statusText) => {
        const knownPersistentId = connectResult && connectResult.peerPersistentId ? connectResult.peerPersistentId : "";
        const knownPeerName = connectResult && connectResult.peerName ? connectResult.peerName : "";
        bindPeerConversation(knownPersistentId, knownPeerName, remotePeerId, { activate: true });
        rememberPeerNode(appState, {
            persistentId: knownPersistentId || appState.remotePersistentId,
            peerName: knownPeerName || appState.peerName,
            peerId: remotePeerId
        });
        syncConnectionState();
        UiChat.clearUnread(appState, elements);
        UiChat.enterChatInterface(appState, elements);
        setStatus(statusText || "已连接到该节点，已打开对应会话。");
    };

    // ── Global Error Traps & Bootstrap ──

    window.addEventListener("error", (event) => {
        const reason = event && event.error ? toErrorMessage(event.error) : (event && event.message ? String(event.message) : "未知脚本错误");
        console.error("[AirCopy][Fatal]", reason, event && event.error ? event.error : "");
        setStatus(`初始化失败：${reason}`);
    });
    window.addEventListener("unhandledrejection", (event) => {
        const reason = event && event.reason ? toErrorMessage(event.reason) : "未知 Promise 异常";
        console.error("[AirCopy][UnhandledPromise]", reason, event && event.reason ? event.reason : "");
        setStatus(`初始化失败：${reason}`);
    });

    void init().catch((error) => {
        console.error("[AirCopy][InitError]", error);
        setStatus(`初始化失败：${toErrorMessage(error)}`);
    });

    async function init() {
        appState.initStages = createDefaultInitStages();
        setInitStage("bootstrap", "running", "入口脚本已启动");
        ensureLocalPersistentId(appState);
        loadPersistedNodeHint(appState);
        loadConnectorModePreference(appState);
        loadStatusLogMaxSetting(appState);
        loadPersistedStatusLogs(appState);
        loadBoardPreferences(appState);
        renderBaseUrlText();
        setInitStage("location", "success", "已读取当前页面链接");

        if (!peerManager) {
            const detail = "PeerManager 脚本未加载，请确认 peer-manager.js 可访问";
            setInitStage("peer", "error", detail);
            setStatus(`初始化失败：${detail}`);
            return;
        }
        setStatus("正在加载依赖资源…");
        await loadRuntimeDependencies();
        if (!validateRuntimeDependencies()) {
            return;
        }

        const seed = Math.floor(Math.random() * 9000 + 1000);
        elements.displayName.value = `用户_${seed}`;
        peerManager.setDisplayName(getDisplayName());
        peerManager.setPersistentId(appState.localPersistentId);
        if (elements.settingsToggle) {
            elements.settingsToggle.setAttribute("aria-expanded", "false");
        }

        bindEventListeners();
        updateLayoutMode();
        UiChat.initEmojiPanel(appState, elements);
        UiVideo.syncVideoPrefForCurrentPeer(appState, elements);
        UiVideo.setScreenShareAvailability(elements, Boolean(
            navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === "function"
        ));
        setSettingsPanelOpen(false);
        setHeaderMenuOpen(false);
        syncConnectionState();
        UiVideo.updateVideoButton(appState, elements);

        loadPersistedChatState(appState);
        UiChat.setPeerName(appState, elements, appState.peerName || "", { persist: false });
        UiChat.renderUnread(appState, elements);
        UiChat.renderSessionList(appState, elements);
        UiChat.updateSendControlsEnabledState(appState, elements);
        if (typeof UiBoard !== "undefined" && UiBoard && typeof UiBoard.onConversationChanged === "function") {
            UiBoard.onConversationChanged(appState, elements);
        }
        if (elements.statusLogMaxInput) {
            elements.statusLogMaxInput.value = String(appState.statusLogMax);
        }
        UiConnector.updateShortcutCodeDisplay(elements, "");

        const isMobile = /Android|webOS|iPhone|iPod|iPad|Mobile/i.test(navigator.userAgent);
        const initialMode = getPreferredConnectorMode(appState, isMobile ? "scanner" : "qr");
        setInitStage("bootstrap", "success", "基础页面初始化完成");

        void (async () => {
            void warmupPeerForShortcut();
            await UiConnector.setMode(appState, elements, initialMode, { force: true });
            const hasUrlPeerTarget = await ReconnectController.tryConnectToUrlPeerIdOnFirstLoad(appState, elements, peerManager);
            if (!hasUrlPeerTarget) {
                await ReconnectController.tryRefreshReconnectFromPersistedNode(appState, elements, peerManager);
            }
            await ReconnectController.tryReconnectAllPersistedConversations(appState, elements, peerManager);
        })();
    }

    // ── Event Binding ──

    function bindEventListeners() {
        elements.displayName.addEventListener("input", () => {
            peerManager.setDisplayName(getDisplayName());
            if (typeof UiBoard !== "undefined" && UiBoard && typeof UiBoard.onConversationChanged === "function") {
                UiBoard.onConversationChanged(appState, elements);
            }
        });
        elements.toggleMethod.addEventListener("click", () => {
            UiConnector.setMode(appState, elements, appState.mode === "qr" ? "scanner" : "qr");
        });
        elements.scanTrigger.addEventListener("click", () => {
            if (appState.scannerRunning) {
                UiConnector.stopScanIfRunning(appState, elements);
            } else {
                UiConnector.startScan(appState, elements);
            }
        });
        elements.regenOffer.addEventListener("click", () => UiConnector.regenerateOffer(appState, elements));
        if (elements.shortcutCodeInput) {
            elements.shortcutCodeInput.addEventListener("input", () => {
                elements.shortcutCodeInput.value = sanitizeShortcutCodeInput(elements.shortcutCodeInput.value, PEER_ID_SHORTCUT_LENGTH);
            });
            elements.shortcutCodeInput.addEventListener("keydown", (event) => {
                if (event.key === "Enter") {
                    event.preventDefault();
                    void UiConnector.connectByShortcutCode(appState, elements, elements.shortcutCodeInput.value);
                }
            });
        }
        if (elements.connectShortcut) {
            elements.connectShortcut.addEventListener("click", () => {
                void UiConnector.connectByShortcutCode(appState, elements, elements.shortcutCodeInput ? elements.shortcutCodeInput.value : "");
            });
        }
        elements.backToChat.addEventListener("click", () => UiChat.showChatScreen(elements));
        elements.enlargeQr.addEventListener("click", () => UiConnector.openQrModal(appState, elements));
        elements.qrcode.addEventListener("click", (event) => {
            if (event && event.detail > 1) { return; }
            void UiConnector.copyQrLink(appState, elements);
        });
        elements.qrcode.addEventListener("dblclick", () => UiConnector.openQrModal(appState, elements));
        elements.qrcodeLarge.addEventListener("click", (event) => {
            event.stopPropagation();
            void UiConnector.copyQrLink(appState, elements);
        });
        elements.qrModalClose.addEventListener("click", () => UiConnector.closeQrModal(elements));
        elements.qrModal.addEventListener("click", (event) => {
            if (event.target === elements.qrModal) { UiConnector.closeQrModal(elements); }
        });

        elements.sessionToggle.addEventListener("click", toggleSessionPanel);
        elements.sessionBackdrop.addEventListener("click", () => setSessionPanelOpen(false));
        if (elements.chatMenuToggle) {
            elements.chatMenuToggle.addEventListener("click", (event) => {
                event.stopPropagation();
                setHeaderMenuOpen(!appState.headerMenuOpen);
            });
        }
        elements.openConnector.addEventListener("click", () => {
            setHeaderMenuOpen(false);
            UiConnector.showConnectorScreen(appState, elements);
        });
        if (elements.sessionList) {
            elements.sessionList.addEventListener("click", (event) => {
                const target = event.target;
                if (!(target instanceof HTMLElement)) { return; }
                const item = target.closest(".session-item");
                if (!item || item.dataset.empty === "1") { return; }
                const id = String(item.dataset.id || "").trim();
                if (!id) { return; }
                if (target.classList.contains("session-delete")) {
                    event.stopPropagation();
                    UiChat.handleDeleteConversation(appState, elements, id);
                    return;
                }
                UiChat.selectConversation(appState, elements, id);
                if (typeof UiBoard !== "undefined" && UiBoard && typeof UiBoard.onConversationChanged === "function") {
                    UiBoard.onConversationChanged(appState, elements);
                }
                UiChat.clearUnread(appState, elements);
                if (appState.isMobileLayout) { setSessionPanelOpen(false); }
            });
        }
        if (elements.settingsToggle) {
            elements.settingsToggle.addEventListener("click", () => setSettingsPanelOpen(!appState.settingsOpen));
        }
        if (elements.statusLogMaxInput) {
            const syncLogMaxInput = (notify) => {
                const previous = appState.statusLogMax;
                setStatusLogMax(appState, elements.statusLogMaxInput.value);
                if (elements.statusLogMaxInput.value !== String(appState.statusLogMax)) {
                    elements.statusLogMaxInput.value = String(appState.statusLogMax);
                }
                if (notify && appState.statusLogMax !== previous) {
                    setStatus(`日志保留上限已设置为 ${appState.statusLogMax} 条。`);
                }
            };
            elements.statusLogMaxInput.addEventListener("change", () => syncLogMaxInput(true));
            elements.statusLogMaxInput.addEventListener("blur", () => syncLogMaxInput(false));
        }
        if (elements.copyLatestLogs) {
            elements.copyLatestLogs.addEventListener("click", copyLatestLogs);
        }
        if (elements.clearLatestLogs) {
            elements.clearLatestLogs.addEventListener("click", clearLatestLogs);
        }
        if (elements.chatReconnect) {
            elements.chatReconnect.addEventListener("click", (event) => {
                event.stopPropagation();
                void ReconnectController.runManualReconnect(appState, elements, peerManager);
            });
        }

        elements.sendBtn.addEventListener("click", () => UiChat.sendCurrentMessage(appState, elements));
        elements.exitChat.addEventListener("click", () => {
            setHeaderMenuOpen(false);
            void resetToSetup();
        });
        elements.sendFile.addEventListener("click", () => {
            if (!UiChat.isCurrentConversationConnected(appState)) {
                setStatus("当前会话未连接，当前无法发送文件。");
                return;
            }
            elements.fileInput.click();
        });
        elements.fileInput.addEventListener("change", (event) => {
            UiFileOffer.onFileInputChanged(event, appState, elements, peerManager, helpers);
        });
        UiChat.bindFileDrop(appState, elements, {
            onDropFiles: (files) => UiFileOffer.sendFiles(files, appState, elements, peerManager, helpers)
        });
        elements.sendEmoji.addEventListener("click", () => UiChat.toggleEmojiPanel(appState, elements));
        elements.recordVoice.addEventListener("click", () => UiFileOffer.toggleVoiceRecording(appState, elements, peerManager, helpers));
        elements.videoCall.addEventListener("click", () => UiVideo.toggleVideoCall(appState, elements, peerManager, helpers));
        if (elements.applyVideoSource) {
            elements.applyVideoSource.addEventListener("click", () => UiVideo.applySelectedSource(appState, elements, peerManager, helpers));
        }
        elements.videoShowToggle.addEventListener("change", () => UiVideo.onVideoShowToggleChanged(elements));
        elements.videoMuteToggle.addEventListener("change", () => UiVideo.onVideoMuteToggleChanged(elements));
        elements.acceptVideoCall.addEventListener("click", () => UiVideo.acceptIncomingVideoCall(appState, elements, peerManager, helpers));
        elements.rejectVideoCall.addEventListener("click", () => UiVideo.rejectIncomingVideoCall(appState, elements, peerManager));
        elements.hangupVideo.addEventListener("click", () => {
            peerManager.hangupVideoCall();
            appState.videoState = "idle";
            UiVideo.updateVideoButton(appState, elements);
            if (typeof UiBoard !== "undefined" && UiBoard && typeof UiBoard.updateBoardMediaUI === "function") {
                UiBoard.updateBoardMediaUI(appState, elements);
            }
        });
        elements.closeVideoModal.addEventListener("click", () => UiVideo.closeVideoModal(appState, elements, { keepCall: true }));
        elements.localVideo.addEventListener("click", () => UiVideo.ensureVideoPlayback(elements.localVideo, appState, helpers, { muted: true }));
        elements.remoteVideo.addEventListener("click", () => UiVideo.ensureVideoPlayback(elements.remoteVideo, appState, helpers, { muted: false }));
        elements.acceptFileOffer.addEventListener("click", () => UiFileOffer.acceptIncomingFileOffer(appState, elements, peerManager, helpers));
        elements.rejectFileOffer.addEventListener("click", () => UiFileOffer.rejectIncomingFileOffer(appState, elements, peerManager, helpers));
        elements.messageInput.addEventListener("keydown", (event) => {
            if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                UiChat.sendCurrentMessage(appState, elements);
            }
        });

        if (typeof UiBoard !== "undefined" && UiBoard && typeof UiBoard.bindEvents === "function") {
            UiBoard.bindEvents(appState, elements, peerManager, helpers);
        }

        document.addEventListener("keydown", (event) => {
            if (event.key !== "Escape") { return; }
            UiConnector.closeQrModal(elements);
            setSessionPanelOpen(false);
            setSettingsPanelOpen(false);
            setHeaderMenuOpen(false);
            UiChat.closeEmojiPanel(elements);
            UiVideo.closeVideoModal(appState, elements, { keepCall: true });
            if (elements.boardLayerPopover && !elements.boardLayerPopover.classList.contains("hidden")) {
                UiBoard.toggleLayerPopover(appState, elements, false);
            } else if (elements.boardInviteModal && !elements.boardInviteModal.classList.contains("hidden")) {
                UiBoard.rejectBoardInvite(appState, elements, peerManager);
            } else if (appState.boardModalOpen && typeof UiBoard !== "undefined" && UiBoard) {
                UiBoard.leaveBoardSession(appState, elements, peerManager);
            }
            if (appState.incomingFileOffer) {
                UiFileOffer.rejectIncomingFileOffer(appState, elements, peerManager, helpers);
            }
        });

        window.addEventListener("resize", () => {
            updateLayoutMode();
            if (typeof UiBoard !== "undefined" && UiBoard) {
                UiBoard.resizeBoardCanvas(elements);
                UiBoard.onFullscreenChanged(appState, elements);
                UiBoard.requestRender(appState, elements);
            }
        });
        window.addEventListener("orientationchange", () => {
            if (typeof UiBoard !== "undefined" && UiBoard) { UiBoard.onFullscreenChanged(appState, elements); }
        });
        document.addEventListener("fullscreenchange", () => {
            if (typeof UiBoard !== "undefined" && UiBoard) { UiBoard.onFullscreenChanged(appState, elements); }
        });
        document.addEventListener("webkitfullscreenchange", () => {
            if (typeof UiBoard !== "undefined" && UiBoard) { UiBoard.onFullscreenChanged(appState, elements); }
        });
        document.addEventListener("visibilitychange", () => {
            if (typeof UiBoard !== "undefined" && UiBoard) { UiBoard.onFullscreenChanged(appState, elements); }
            if (!document.hidden) { UiChat.clearUnread(appState, elements); }
        });

        document.addEventListener("click", (event) => {
            const target = event.target;
            if (target instanceof HTMLElement && target.closest) {
                if (appState.settingsOpen && !target.closest("#sidebar-settings") && !target.closest("#settings-toggle")) {
                    setSettingsPanelOpen(false);
                }
                if (appState.headerMenuOpen && !target.closest("#chat-menu") && !target.closest("#chat-menu-toggle")) {
                    setHeaderMenuOpen(false);
                }
                if (typeof UiBoard !== "undefined" && UiBoard) {
                    UiBoard.handleDocumentClick(appState, elements, event);
                }
                if (elements.emojiPanel && !elements.emojiPanel.classList.contains("hidden")
                    && !target.closest("#emoji-panel") && !target.closest("#send-emoji")) {
                    UiChat.closeEmojiPanel(elements);
                }
            }
        });
    }

    // ── Dependencies & Init Stages ──

    function createDefaultInitStages() {
        return INIT_STAGE_ORDER.reduce((result, stage) => {
            result[stage] = { state: "pending", detail: "" };
            return result;
        }, {});
    }

    function setInitStage(stage, state, detail = "") {
        if (!appState.initStages[stage]) { return; }
        appState.initStages[stage] = { state: state || "pending", detail: detail ? String(detail) : "" };
        const markers = { success: "✓", running: "…", error: "✗" };
        const stateLabels = { success: "完成", running: "进行中", error: "失败" };
        const detailText = detail ? ` | ${detail}` : "";
        console.info(`[AirCopy][Init] ${markers[state] || "·"} ${INIT_STAGE_LABELS[stage] || stage} ${stateLabels[state] || "等待"}${detailText}`);
    }

    function getHostFromUrl(url) {
        try { return new URL(String(url)).host || String(url); }
        catch (_error) { return String(url); }
    }

    async function loadDependencyFromUrls(label, urls, checkReady, options = {}) {
        if (typeof checkReady === "function" && checkReady()) { return true; }
        const list = Array.isArray(urls) ? urls : [];
        let lastError = null;
        for (let i = 0; i < list.length; i += 1) {
            const url = String(list[i] || "").trim();
            if (!url) { continue; }
            const host = getHostFromUrl(url);
            setStatus(`正在加载 ${label}（${host}）…`);
            try {
                await loadScriptOnce(url);
                if (typeof checkReady !== "function" || checkReady()) {
                    console.info(`[AirCopy][Dependency] ${label} loaded from ${host}`);
                    return true;
                }
                lastError = new Error(`${label} 脚本已加载但全局对象不可用`);
            } catch (error) {
                lastError = error;
                console.warn(`[AirCopy][Dependency] ${label} load failed from ${host}`, error);
            }
        }
        if (options.optional) {
            console.warn(`[AirCopy][Dependency] ${label} not available, continue without it`, lastError || "");
            return false;
        }
        throw (lastError || new Error(`${label} 加载失败`));
    }

    function hasPeerDependency() { return typeof window.Peer === "function"; }

    async function loadRuntimeDependencies() {
        setInitStage("dependency", "running", "开始加载第三方依赖");
        try {
            await loadDependencyFromUrls("PeerJS", DEPENDENCY_CDN_URLS.peerjs, hasPeerDependency);
            await loadDependencyFromUrls("QRCode", DEPENDENCY_CDN_URLS.qrcode, UiConnector.hasQrDependency);
            await loadDependencyFromUrls("ZXing", DEPENDENCY_CDN_URLS.zxing, UiConnector.hasScannerDependency, { optional: true });
            await loadDependencyFromUrls("jsQR", DEPENDENCY_CDN_URLS.jsqr, () => typeof jsQR === "function", { optional: true });
            setInitStage("dependency", "success", "依赖加载完成");
        } catch (error) {
            setInitStage("dependency", "error", toErrorMessage(error));
            throw error;
        }
    }

    function validateRuntimeDependencies() {
        const missingCore = [];
        if (!hasPeerDependency()) { missingCore.push("PeerJS"); }
        if (!UiConnector.hasQrDependency()) { missingCore.push("QRCode"); }
        if (typeof FileTransferManager !== "function") { missingCore.push("FileTransferManager（file-transfer.js）"); }
        if (typeof MediaCallManager !== "function") { missingCore.push("MediaCallManager（media-call.js）"); }
        const warnings = [];
        if (!UiConnector.hasScannerDependency()) { warnings.push("ZXing（内置扫码不可用）"); }
        if (missingCore.length > 0) {
            const detail = `缺少 ${missingCore.join(", ")}`;
            setInitStage("dependency", "error", detail);
            setStatus(`依赖加载失败：${detail}。请检查网络或 CDN 是否可用。`);
            return false;
        }
        setInitStage("dependency", "success", warnings.length > 0 ? `可选依赖缺失：${warnings.join("，")}` : "依赖加载正常");
        return true;
    }

    function renderBaseUrlText() {
        if (!elements.baseUrlText) { return; }
        elements.baseUrlText.textContent = String(ReconnectController.getCurrentBaseUrl() || "").trim() || "(无法解析当前地址)";
        console.info(`[AirCopy][URL] base=${elements.baseUrlText.textContent} href=${window.location.href}`);
    }

    // ── Layout & Menus ──

    function updateLayoutMode() {
        appState.isMobileLayout = window.matchMedia("(max-width: 760px)").matches;
        if (!appState.isMobileLayout) { appState.sessionOpenMobile = false; }
        applySessionPanelState();
    }

    function toggleSessionPanel() {
        if (appState.isMobileLayout) {
            setSessionPanelOpen(!appState.sessionOpenMobile);
            return;
        }
        appState.sidebarCollapsedDesktop = !appState.sidebarCollapsedDesktop;
        if (!appState.sidebarCollapsedDesktop) { UiChat.clearUnread(appState, elements); }
        applySessionPanelState();
    }

    function setSessionPanelOpen(open) {
        appState.sessionOpenMobile = Boolean(open);
        applySessionPanelState();
        if (appState.sessionOpenMobile) { UiChat.clearUnread(appState, elements); }
    }

    function setSettingsPanelOpen(open) {
        appState.settingsOpen = Boolean(open);
        if (elements.sidebarSettings) { elements.sidebarSettings.classList.toggle("hidden", !appState.settingsOpen); }
        if (elements.settingsToggle) { elements.settingsToggle.setAttribute("aria-expanded", appState.settingsOpen ? "true" : "false"); }
    }

    function setHeaderMenuOpen(open) {
        appState.headerMenuOpen = Boolean(open);
        if (elements.chatMenu) { elements.chatMenu.classList.toggle("hidden", !appState.headerMenuOpen); }
        if (elements.chatMenuToggle) { elements.chatMenuToggle.setAttribute("aria-expanded", appState.headerMenuOpen ? "true" : "false"); }
    }

    function applySessionPanelState() {
        if (appState.isMobileLayout) {
            elements.chatInterfaceRoot.classList.toggle("session-open", appState.sessionOpenMobile);
            elements.chatInterfaceRoot.classList.remove("sidebar-collapsed");
        } else {
            elements.chatInterfaceRoot.classList.remove("session-open");
            elements.chatInterfaceRoot.classList.toggle("sidebar-collapsed", appState.sidebarCollapsedDesktop);
        }
    }

    // ── Peer Init & Multi-Session State Sync ──

    async function ensurePeerReady() {
        if (appState.localPeerId && peerManager && typeof peerManager.isSignalingConnected === "function" && peerManager.isSignalingConnected()) {
            return appState.localPeerId;
        }
        appState.localPeerId = "";
        if (!hasPeerDependency()) {
            setInitStage("dependency", "error", "PeerJS 未加载");
            throw new Error("PeerJS 未加载，无法初始化节点。");
        }
        if (!appState.peerInitTask) {
            setInitStage("peer", "running", "正在连接 Peer 信令服务");
            appState.peerInitTask = withTimeout(
                peerManager.init(getDisplayName()),
                PEER_INIT_TIMEOUT_MS,
                `Peer 初始化超时（>${Math.round(PEER_INIT_TIMEOUT_MS / 1000)} 秒）`
            )
                .then((id) => {
                    appState.localPeerId = id;
                    setInitStage("peer", "success", `peerId=${ReconnectController.formatPeerIdHint(id)}`);
                    return id;
                })
                .catch((error) => {
                    appState.localPeerId = "";
                    try { peerManager.destroy(); } catch (_destroyError) {}
                    setInitStage("peer", "error", toErrorMessage(error));
                    throw error;
                })
                .finally(() => {
                    appState.peerInitTask = null;
                });
        }
        return appState.peerInitTask;
    }

    async function warmupPeerForShortcut() {
        try {
            const peerId = await ensurePeerReady();
            UiConnector.updateShortcutCodeDisplay(elements, peerId);
            return peerId;
        } catch (error) {
            appendStatusLog(appState, `快捷码节点预热失败：${toErrorMessage(error)}`, "shortcut");
            return "";
        }
    }

    function syncConnectionState() {
        appState.connected = Boolean(peerManager && typeof peerManager.hasAnyConnection === "function" && peerManager.hasAnyConnection());
        const currentConnected = UiChat.isCurrentConversationConnected(appState);
        if (!currentConnected) {
            UiChat.closeEmojiPanel(elements);
            if (appState.recordingVoice) {
                UiFileOffer.stopVoiceRecording(appState, elements, false);
            }
        }
        UiChat.updateSendControlsEnabledState(appState, elements);
        UiFileOffer.updateVoiceButton(appState, elements);
        UiVideo.updateVideoButton(appState, elements);
        const currentConv = appState.conversations[appState.currentConversationId];
        const presence = currentConv ? UiChat.getConversationPresence(appState, currentConv) : "offline";
        UiChat.setPeerPresence(appState, elements, presence);
        if (typeof UiBoard !== "undefined" && UiBoard && typeof UiBoard.updateBoardMediaUI === "function") {
            UiBoard.updateBoardMediaUI(appState, elements);
        }
    }

    function bindPeerConversation(remotePersistentId, peerName = "", fallbackPeerId = "", options = {}) {
        const prevCurrentId = appState.currentConversationId;
        const resolved = resolvePeerConversation(appState, {
            persistentId: remotePersistentId,
            peerName,
            peerId: fallbackPeerId
        });
        if (!resolved.conversationId || !resolved.conversation) {
            return resolved;
        }
        if (resolved.migratedFromId && typeof UiBoard !== "undefined" && UiBoard && typeof UiBoard.migrateSession === "function") {
            UiBoard.migrateSession(appState, resolved.migratedFromId, resolved.conversationId);
        }
        const shouldActivate = Boolean(options.activate) || appState.currentConversationId === resolved.conversationId;
        if (shouldActivate) {
            const switched = prevCurrentId !== resolved.conversationId;
            syncActiveConversationView(appState, resolved.conversationId);
            UiChat.setPeerName(appState, elements, resolved.conversation.peerName || peerName || "", { persist: false });
            UiVideo.syncVideoPrefForCurrentPeer(appState, elements);
            if (typeof UiBoard !== "undefined" && UiBoard && typeof UiBoard.onConversationChanged === "function") {
                UiBoard.onConversationChanged(appState, elements);
            }
            if (switched || elements.chatMessages.dataset.inited) {
                UiChat.renderHistoryFromState(appState, elements);
            }
            if (UiChat.isChatActive(elements)) {
                UiChat.clearUnread(appState, elements);
            } else {
                UiChat.renderUnread(appState, elements);
            }
            UiChat.updateSendControlsEnabledState(appState, elements);
        }
        UiChat.renderSessionList(appState, elements);
        persistChatState(appState);
        return resolved;
    }

    function handleHeartbeatPing(info) {
        const peerId = info && info.peerId ? String(info.peerId).trim() : "";
        if (!peerId) { return; }
        const currentConv = appState.conversations[appState.currentConversationId];
        const currentPeerId = currentConv && currentConv.peerId ? String(currentConv.peerId).trim() : "";
        if (currentPeerId && currentPeerId === peerId) {
            syncConnectionState();
            UiChat.playHeartbeatFloatBurst(appState, elements);
        }
        UiChat.renderSessionList(appState, elements);
    }

    function describePeerRuntimeError(error, fallbackMessage = "连接异常") {
        const message = toErrorMessage(error) || String(fallbackMessage || "连接异常");
        return {
            message,
            reason: error && error.reason ? String(error.reason) : message,
            source: error && error.source ? String(error.source) : "",
            code: error && error.code ? String(error.code) : "",
            phase: error && error.phase ? String(error.phase) : "",
            peerId: error && error.peerId ? String(error.peerId) : "",
            handledByConnectionClose: Boolean(error && error.handledByConnectionClose)
        };
    }

    function appendPeerRuntimeErrorLog(details, source = "peer-error") {
        if (!details || !details.message) { return; }
        const tags = [details.source, details.code, details.phase].filter(Boolean);
        const tagText = tags.length > 0 ? ` [${tags.join("/")}]` : "";
        const peerText = details.peerId ? ` peerId=${ReconnectController.formatPeerIdHint(details.peerId)}` : "";
        appendStatusLog(appState, `${details.message}${tagText}${peerText}`, source);
    }

    // ── Reset & Logs ──

    async function resetToSetup() {
        ReconnectController.clearRefreshReconnectPending(appState);
        if (appState.keepAlive) { appState.keepAlive.stop(); }
        UiConnector.setScanVisualSuccess(appState, elements, false);
        UiConnector.closeQrModal(elements);
        UiChat.closeEmojiPanel(elements);
        UiFileOffer.closeFileOfferModal(appState, elements);
        setSessionPanelOpen(false);
        setHeaderMenuOpen(false);
        document.body.classList.remove("chat-active");
        appState.videoState = "idle";
        if (appState.recordingVoice) {
            await UiFileOffer.stopVoiceRecording(appState, elements, false);
        }
        await UiConnector.stopScanIfRunning(appState, elements);
        peerManager.destroy();
        appState.localPeerId = "";
        appState.peerInitTask = null;
        appState.peerName = "";
        appState.remotePersistentId = "";
        appState.currentConversationId = "";
        appState.currentQrText = "";
        appState.handlingScan = false;
        appState.sidebarCollapsedDesktop = false;
        UiFileOffer.clearAllTransferProgress(appState);
        appState.chatHistory = [];
        appState.unreadCount = 0;
        elements.chatMessages.innerHTML = "";
        delete elements.chatMessages.dataset.inited;
        syncConnectionState();
        UiVideo.resetVideoUI(appState, elements, "未开始");
        UiVideo.closeVideoModal(appState, elements, { keepCall: false, peerManager: peerManager });
        UiFileOffer.releaseObjectUrls(appState);
        UiChat.renderUnread(appState, elements);
        UiChat.setPeerName(appState, elements, "", { persist: false });
        elements.chatInterface.classList.add("hidden");
        elements.connectionSetup.classList.remove("hidden");
        const preferredMode = getPreferredConnectorMode(appState, appState.isMobileLayout ? "scanner" : "qr");
        await UiConnector.setMode(appState, elements, preferredMode, { force: true });
        setStatus("已退出会话，请重新扫码连接。");
    }

    function setStatus(text) {
        const message = String(text || "");
        elements.statusText.textContent = message;
        appendStatusLog(appState, message, "status");
        console.info(`[AirCopy][Status] ${message}`);
    }

    function getDisplayName() {
        return (elements.displayName.value || "").trim() || "匿名用户";
    }

    function formatLogTimestamp(ts) {
        const stamp = Number(ts) || Date.now();
        try { return new Date(stamp).toLocaleString("zh-CN", { hour12: false }); }
        catch (_error) { return String(stamp); }
    }

    function buildLatestLogsText() {
        const exportLimit = appState.statusLogMax;
        const lines = [
            "[AirCopy] 最新日志",
            `导出时间: ${formatLogTimestamp(Date.now())}`,
            `页面: ${window.location.href}`,
            `UA: ${navigator.userAgent || "unknown"}`,
            `日志导出上限: ${exportLimit}`,
            ""
        ];
        const records = appState.statusLogs.slice(-exportLimit);
        if (records.length === 0) {
            lines.push("(暂无日志)");
        } else {
            for (let i = 0; i < records.length; i += 1) {
                const item = records[i];
                lines.push(`${formatLogTimestamp(item.ts)} [${item.source}] ${item.text}`);
            }
        }
        return lines.join("\n");
    }

    function setLogActionFeedback(buttonEl, timerKey, defaultLabel, successLabel, errorLabel, state = "idle") {
        if (!buttonEl) { return; }
        if (appState[timerKey]) {
            window.clearTimeout(appState[timerKey]);
            appState[timerKey] = null;
        }
        buttonEl.classList.remove("state-success");
        if (state === "success") {
            buttonEl.textContent = successLabel;
            buttonEl.classList.add("state-success");
            appState[timerKey] = window.setTimeout(
                () => setLogActionFeedback(buttonEl, timerKey, defaultLabel, successLabel, errorLabel, "idle"),
                COPY_LOGS_FEEDBACK_MS
            );
            return;
        }
        if (state === "error") {
            buttonEl.textContent = errorLabel;
            appState[timerKey] = window.setTimeout(
                () => setLogActionFeedback(buttonEl, timerKey, defaultLabel, successLabel, errorLabel, "idle"),
                COPY_LOGS_FEEDBACK_MS
            );
            return;
        }
        buttonEl.textContent = defaultLabel;
    }

    async function copyLatestLogs() {
        try {
            await copyTextToClipboard(buildLatestLogsText());
            setLogActionFeedback(elements.copyLatestLogs, "copyLogsFeedbackTimer", "复制最新日志", "已复制", "复制失败", "success");
            setStatus(`已复制最新日志（${Math.min(appState.statusLogs.length, appState.statusLogMax)} 条）。`);
        } catch (error) {
            setLogActionFeedback(elements.copyLatestLogs, "copyLogsFeedbackTimer", "复制最新日志", "已复制", "复制失败", "error");
            setStatus(`复制日志失败：${toErrorMessage(error)}`);
        }
    }

    function clearLatestLogs() {
        try {
            appState.statusLogs = [];
            try { localStorage.removeItem(STATUS_LOG_STORAGE_KEY); } catch (_error) {}
            if (elements.statusText) { elements.statusText.textContent = "日志已清空。"; }
            setLogActionFeedback(elements.copyLatestLogs, "copyLogsFeedbackTimer", "复制最新日志", "已复制", "复制失败", "idle");
            setLogActionFeedback(elements.clearLatestLogs, "clearLogsFeedbackTimer", "清空日志/缓存日志", "已清空", "清空失败", "success");
            console.info("[AirCopy][Status] 日志已清空。");
        } catch (error) {
            setLogActionFeedback(elements.clearLatestLogs, "clearLogsFeedbackTimer", "清空日志/缓存日志", "已清空", "清空失败", "error");
            setStatus(`清空日志失败：${toErrorMessage(error)}`);
        }
    }

    window.addEventListener("beforeunload", () => {
        if (appState.copyLogsFeedbackTimer) { window.clearTimeout(appState.copyLogsFeedbackTimer); }
        if (appState.clearLogsFeedbackTimer) { window.clearTimeout(appState.clearLogsFeedbackTimer); }
        if (appState.toastTimer) { window.clearTimeout(appState.toastTimer); }
        if (appState.qrCopyFeedbackTimer) { window.clearTimeout(appState.qrCopyFeedbackTimer); }
        ReconnectController.clearRefreshReconnectPending(appState);
        if (appState.keepAlive) { appState.keepAlive.stop(); }
        UiConnector.closeQrModal(elements);
        UiChat.closeEmojiPanel(elements);
        UiFileOffer.closeFileOfferModal(appState, elements);
        UiFileOffer.releaseObjectUrls(appState);
        UiConnector.stopScanIfRunning(appState, elements);
        if (peerManager) { peerManager.destroy(); }
    });
})();

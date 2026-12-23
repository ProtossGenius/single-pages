/**
 * ui-board.js - Shared whiteboard controller, protocol sync, floating controls, and media integration.
 *
 * Depends on: board-model.js, board-renderer.js, board-gesture.js, storage.js, ui-video.js, utils.js
 */

var UiBoard = (function () {
    var BOARD_PAYLOAD_TYPES = {
        "board-invite": true,
        "board-invite-response": true,
        "board-session-ended": true,
        "board-stroke": true,
        "board-stroke-visibility": true,
        "board-laser": true,
        "board-sync-request": true,
        "board-sync-snapshot": true,
        "board-viewport": true,
        "board-clear": true,
        "board-reset": true
    };

    function ensureBoardRoot(appState) {
        if (!appState.boardSessions || typeof appState.boardSessions !== "object") {
            appState.boardSessions = {};
        }
        if (!appState.boardUi || typeof appState.boardUi !== "object") {
            appState.boardUi = {
                controlsCollapsed: false,
                layerPopoverOpen: false,
                pseudoFullscreen: false,
                fullscreenRequested: false,
                dragParticipantId: "",
                touchDragTimer: null,
                touchDragPending: null,
                touchDragState: null
            };
        }
        if (!appState.boardPointerState || typeof appState.boardPointerState !== "object") {
            appState.boardPointerState = BoardGesture.createPointerState();
        }
    }

    function getCurrentConversationId(appState) {
        return String((appState && appState.currentConversationId) || "").trim();
    }

    function getLocalParticipantId(appState) {
        return BoardModel.getLocalParticipantId(appState);
    }

    function getLocalParticipantName(appState, elements) {
        if (elements && elements.displayName && elements.displayName.value) {
            return String(elements.displayName.value || "").trim() || "我";
        }
        return "我";
    }

    function ensureBoardSession(appState, elements, conversationId) {
        ensureBoardRoot(appState);
        var id = String(conversationId || getCurrentConversationId(appState)).trim();
        if (!id) {
            return null;
        }
        if (!appState.boardSessions[id]) {
            appState.boardSessions[id] = BoardModel.createEmptyBoardSession(id);
        }
        var session = appState.boardSessions[id];
        session.conversationId = id;
        applyStoredPrefsToSession(appState, session);
        BoardModel.ensureParticipant(session, getLocalParticipantId(appState), getLocalParticipantName(appState, elements));
        return session;
    }

    function applyStoredPrefsToSession(appState, session) {
        if (!session) {
            return;
        }
        var prefs = ensureBoardConversationPrefs(appState, session.conversationId);
        session.viewMode = prefs && prefs.viewMode === "follow" ? "follow" : "free";
        session.followParticipantId = session.viewMode === "follow"
            ? String(prefs.followParticipantId || "").trim()
            : "";
    }

    function getLocalParticipant(appState, elements, session) {
        return BoardModel.ensureParticipant(session, getLocalParticipantId(appState), getLocalParticipantName(appState, elements));
    }

    function getConversationPeerId(appState, conversationId) {
        var id = String(conversationId || getCurrentConversationId(appState)).trim();
        if (!id || !appState.conversations || !appState.conversations[id]) {
            return "";
        }
        return String(appState.conversations[id].peerId || "").trim();
    }

    function getConversationDisplayName(appState, conversationId) {
        var id = String(conversationId || getCurrentConversationId(appState)).trim();
        if (!id || !appState.conversations || !appState.conversations[id]) {
            return "";
        }
        return String(appState.conversations[id].peerName || "").trim();
    }

    function supportsScreenShare() {
        return Boolean(navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === "function");
    }

    // ── Session Modal Lifecycle ──

    function openBoardModal(appState, elements, peerManager, helpers, conversationId) {
        if (!helpers || typeof helpers.isCurrentConversationConnected !== "function" || !helpers.isCurrentConversationConnected()) {
            if (helpers && typeof helpers.setStatus === "function") {
                helpers.setStatus("当前会话未连接，当前无法打开共享画板。");
            }
            return;
        }
        var session = ensureBoardSession(appState, elements, conversationId);
        if (!session || !elements.boardModal) {
            return;
        }
        BoardModel.setSessionState(session, "active");
        appState.boardModalOpen = true;
        closeBoardInviteModal(elements);
        BoardGesture.lockBoardViewportGestures(appState);
        elements.boardModal.classList.remove("hidden");
        BoardRenderer.resizeBoardCanvas(elements);
        syncBoardUI(appState, elements, session);
        sendViewportUpdate(appState, elements, peerManager, session.conversationId, true);
        requestBoardSync(appState, elements, peerManager, session.conversationId);
        requestRender(appState, elements, session.conversationId);
    }

    function closeBoardModal(appState, elements) {
        ensureBoardRoot(appState);
        appState.boardUi.fullscreenRequested = false;
        BoardGesture.setPseudoFullscreen(appState, elements, false);
        BoardGesture.unlockBoardViewportGestures(appState);
        if (BoardGesture.getNativeFullscreenElement() && document.exitFullscreen) {
            document.exitFullscreen().catch(function () {});
        }
        appState.boardModalOpen = false;
        appState.boardUi.layerPopoverOpen = false;
        BoardGesture.clearTouchLayerDrag(appState);
        appState.boardPointerState = BoardGesture.createPointerState();
        if (elements && elements.boardModal) {
            elements.boardModal.classList.add("hidden");
        }
        if (elements && elements.boardLayerPopover) {
            elements.boardLayerPopover.classList.add("hidden");
        }
    }

    function openBoardInviteModal(elements, text) {
        if (!elements || !elements.boardInviteModal) {
            return;
        }
        if (elements.boardInviteText) {
            elements.boardInviteText.textContent = text || "对方邀请你进入共享画板";
        }
        elements.boardInviteModal.classList.remove("hidden");
    }

    function closeBoardInviteModal(elements) {
        if (!elements || !elements.boardInviteModal) {
            return;
        }
        elements.boardInviteModal.classList.add("hidden");
    }

    function handleBoardToggle(appState, elements, peerManager, helpers) {
        var session = ensureBoardSession(appState, elements);
        if (!session) {
            return;
        }
        var state = BoardModel.getSessionState(session);
        if (state === "active" || state === "outgoing") {
            leaveBoardSession(appState, elements, peerManager);
            return;
        }
        if (state === "incoming") {
            openBoardInviteModal(
                elements,
                (session.incomingInviteName || getConversationDisplayName(appState, session.conversationId) || "对方") + " 邀请你进入共享画板"
            );
            return;
        }
        requestBoardSession(appState, elements, peerManager, helpers);
    }

    function requestBoardSession(appState, elements, peerManager, helpers) {
        if (!helpers || typeof helpers.isCurrentConversationConnected !== "function" || !helpers.isCurrentConversationConnected()) {
            if (helpers && typeof helpers.setStatus === "function") {
                helpers.setStatus("当前会话未连接，当前无法发起共享画板。");
            }
            return;
        }
        var session = ensureBoardSession(appState, elements);
        var peerId = getConversationPeerId(appState, session && session.conversationId);
        if (!session || !peerId || !peerManager || typeof peerManager.sendStructured !== "function") {
            return;
        }
        BoardModel.setSessionState(session, "outgoing");
        updateBoardButton(appState, elements, session);
        peerManager.sendStructured(peerId, "board-invite", {
            pid: getLocalParticipantId(appState),
            name: getLocalParticipantName(appState, elements)
        });
        if (helpers && typeof helpers.setStatus === "function") {
            helpers.setStatus("已发送共享画板邀请，等待对方确认。");
        }
    }

    function acceptBoardInvite(appState, elements, peerManager, helpers) {
        var session = ensureBoardSession(appState, elements);
        var peerId = getConversationPeerId(appState, session && session.conversationId);
        if (
            !session
            || BoardModel.getSessionState(session) !== "incoming"
            || !peerId
            || !peerManager
            || typeof peerManager.sendStructured !== "function"
        ) {
            return;
        }
        peerManager.sendStructured(peerId, "board-invite-response", {
            pid: getLocalParticipantId(appState),
            name: getLocalParticipantName(appState, elements),
            accepted: true
        });
        openBoardModal(appState, elements, peerManager, helpers || {
            isCurrentConversationConnected: function () { return true; }
        }, session.conversationId);
    }

    function rejectBoardInvite(appState, elements, peerManager) {
        var session = ensureBoardSession(appState, elements);
        var peerId = getConversationPeerId(appState, session && session.conversationId);
        if (!session) {
            return;
        }
        if (BoardModel.getSessionState(session) === "incoming" && peerId && peerManager && typeof peerManager.sendStructured === "function") {
            peerManager.sendStructured(peerId, "board-invite-response", {
                pid: getLocalParticipantId(appState),
                name: getLocalParticipantName(appState, elements),
                accepted: false
            });
        }
        BoardModel.resetSessionUiState(session);
        closeBoardInviteModal(elements);
        closeBoardModal(appState, elements);
        updateBoardButton(appState, elements, session);
    }

    function leaveBoardSession(appState, elements, peerManager, options) {
        options = options || {};
        var session = ensureBoardSession(appState, elements);
        if (!session) {
            closeBoardModal(appState, elements);
            closeBoardInviteModal(elements);
            return;
        }
        var peerId = getConversationPeerId(appState, session.conversationId);
        if (options.notify !== false && peerId && peerManager && typeof peerManager.sendStructured === "function") {
            peerManager.sendStructured(peerId, "board-session-ended", {
                pid: getLocalParticipantId(appState),
                name: getLocalParticipantName(appState, elements)
            });
        }
        BoardModel.resetSessionUiState(session);
        closeBoardModal(appState, elements);
        closeBoardInviteModal(elements);
        updateBoardButton(appState, elements, session);
    }

    // ── Rendering Dispatch ──

    function requestRender(appState, elements, conversationId) {
        var session = ensureBoardSession(appState, elements, conversationId);
        if (!session || session.renderQueued || !appState.boardModalOpen) {
            return;
        }
        session.renderQueued = true;
        window.requestAnimationFrame(function () {
            session.renderQueued = false;
            BoardRenderer.renderBoard(appState, elements, session);
            BoardRenderer.renderLaserOverlay(appState, elements, session, BoardRenderer.getCanvasMetrics(elements));
            if (appState.boardModalOpen && BoardRenderer.isRemoteScreenBackgroundActive(appState, elements)) {
                requestRender(appState, elements, session.conversationId);
            }
        });
    }

    function requestLaserRender(appState, elements, conversationId) {
        var session = ensureBoardSession(appState, elements, conversationId);
        if (!session || session.laserRenderQueued || !appState.boardModalOpen) {
            return;
        }
        session.laserRenderQueued = true;
        window.requestAnimationFrame(function () {
            session.laserRenderQueued = false;
            BoardRenderer.renderLaserOverlay(appState, elements, session, BoardRenderer.getCanvasMetrics(elements));
            BoardRenderer.scheduleLaserAutoClear(session, function () {
                requestLaserRender(appState, elements, session.conversationId);
            });
        });
    }

    // ── Toolbar / UI Synchronization ──

    function toggleButtonActive(element, active) {
        if (element) {
            element.classList.toggle("active", Boolean(active));
        }
    }

    function updateToolButtons(elements, tool) {
        if (!elements) { return; }
        toggleButtonActive(elements.boardToolBrush, String(tool || "") === "brush");
        toggleButtonActive(elements.boardToolEraser, String(tool || "") === "eraser");
        toggleButtonActive(elements.boardToolLaser, String(tool || "") === "laser");
        toggleButtonActive(elements.boardToolPan, String(tool || "") === "pan");
    }

    function updateBoardButton(appState, elements, session) {
        if (!elements || !elements.boardToggle) {
            return;
        }
        var currentSession = session || ensureBoardSession(appState, elements);
        var state = BoardModel.getSessionState(currentSession);
        if (state === "active") {
            elements.boardToggle.textContent = "退出画板";
        } else if (state === "outgoing") {
            elements.boardToggle.textContent = "取消画板邀请";
        } else if (state === "incoming") {
            elements.boardToggle.textContent = "处理画板邀请";
        } else {
            elements.boardToggle.textContent = "发起画板";
        }
    }

    function updateBoardStatus(appState, elements, session) {
        if (!elements || !elements.boardStatus) {
            return;
        }
        if (!session) {
            elements.boardStatus.textContent = "未打开";
            return;
        }
        var toolLabel = session.tool === "eraser"
            ? "橡皮"
            : (session.tool === "pan" ? "平移" : (session.tool === "laser" ? "激光棒" : "画笔"));
        var viewLabel = session.viewMode === "follow"
            ? "跟随：" + BoardModel.getParticipantDisplayName(session, session.followParticipantId)
            : "自由视角";
        var screenLabel = BoardRenderer.isRemoteScreenBackgroundActive(appState, elements) ? " · 对方屏幕背景" : "";
        elements.boardStatus.textContent = toolLabel + " · " + viewLabel + screenLabel;
    }

    function updateBoardMediaUI(appState, elements) {
        if (!elements) {
            return;
        }
        var voiceActive = appState.videoState !== "idle" && appState.localMediaSourceMode === "audio";
        var screenActive = appState.videoState !== "idle" && appState.localMediaSourceMode === "screen";
        if (elements.boardVoiceToggle) {
            elements.boardVoiceToggle.textContent = voiceActive ? "关闭语音" : "开启语音";
            elements.boardVoiceToggle.classList.toggle("active", voiceActive);
        }
        if (elements.boardScreenToggle) {
            var screenSupported = supportsScreenShare();
            elements.boardScreenToggle.classList.toggle("hidden", !screenSupported);
            elements.boardScreenToggle.textContent = screenActive ? "停止共享屏幕" : "共享屏幕";
            elements.boardScreenToggle.classList.toggle("active", screenActive);
        }
        if (elements.boardMediaHint) {
            if (appState.videoState === "idle") {
                elements.boardMediaHint.textContent = "默认自动共享我的视角；如需语音或屏幕共享，可在这里直接切换。";
            } else if (appState.localMediaSourceMode === "screen") {
                elements.boardMediaHint.textContent = "我正在共享屏幕，若对方跟随我会看到相同背景。";
            } else if (appState.remoteMediaSourceMode === "screen") {
                elements.boardMediaHint.textContent = "对方屏幕正作为背景显示，清空和擦除都不会影响背景。";
            } else if (appState.localMediaSourceMode === "audio") {
                elements.boardMediaHint.textContent = "当前为语音模式，画板仍会继续同步。";
            } else {
                elements.boardMediaHint.textContent = "当前媒体已连接，可继续绘制或切换语音/屏幕共享。";
            }
        }
    }

    function updateHistoryButtons(appState, elements, session) {
        if (!elements || !session) {
            return;
        }
        var participant = session.participants[getLocalParticipantId(appState)];
        if (elements.boardUndo) {
            elements.boardUndo.disabled = BoardModel.getLastVisibleHistoryStroke(participant) === null;
        }
        if (elements.boardRedo) {
            elements.boardRedo.disabled = BoardModel.getLastHiddenRedoStroke(participant) === null;
        }
    }

    function syncControlsState(appState, elements) {
        ensureBoardRoot(appState);
        var collapsed = Boolean(appState.boardUi.controlsCollapsed);
        if (elements.boardControls) {
            elements.boardControls.classList.toggle("collapsed", collapsed);
        }
        if (elements.boardControlsToggle) {
            elements.boardControlsToggle.textContent = collapsed ? "展开" : "收起";
        }
        if (elements.boardLayerPopover) {
            elements.boardLayerPopover.classList.toggle("hidden", !appState.boardUi.layerPopoverOpen || collapsed);
        }
        toggleButtonActive(elements.boardLayerToggle, Boolean(appState.boardUi.layerPopoverOpen && !collapsed));
    }

    function syncBoardUI(appState, elements, session) {
        if (!session) {
            return;
        }
        updateBoardButton(appState, elements, session);
        if (elements.boardColor) {
            elements.boardColor.value = session.brushColor || BoardModel.DEFAULT_BRUSH_COLOR;
        }
        if (elements.boardSize) {
            elements.boardSize.value = String(session.brushSize || BoardModel.DEFAULT_BRUSH_SIZE);
        }
        updateToolButtons(elements, session.tool);
        toggleButtonActive(elements.boardFreeView, session.viewMode !== "follow");
        toggleButtonActive(elements.boardLayerToggle, Boolean(appState.boardUi && appState.boardUi.layerPopoverOpen));
        updateBoardStatus(appState, elements, session);
        updateBoardMediaUI(appState, elements);
        updateHistoryButtons(appState, elements, session);
        syncControlsState(appState, elements);
        syncLayerList(appState, elements, session);
        syncFollowList(appState, elements, session);
        BoardGesture.syncFullscreenButton(elements);
    }

    function syncFollowList(appState, elements, session) {
        if (!elements || !elements.boardFollowList) {
            return;
        }
        elements.boardFollowList.innerHTML = "";
        var ordered = BoardModel.getOrderedParticipants(appState, session);
        if (!ordered.length) {
            var empty = document.createElement("div");
            empty.className = "board-layer-empty";
            empty.textContent = "当前没有可跟随的视角。";
            elements.boardFollowList.appendChild(empty);
            return;
        }

        var selfId = getLocalParticipantId(appState);
        var selfSelected = session.viewMode !== "follow" || !session.followParticipantId || session.followParticipantId === selfId;
        elements.boardFollowList.appendChild(
            createFollowRow(appState, elements, session, selfId, "我", "自己操作，不跟随别人", selfSelected)
        );
        for (var i = 0; i < ordered.length; i += 1) {
            var participant = ordered[i];
            if (!participant || participant.id === selfId) {
                continue;
            }
            var selected = session.viewMode === "follow" && session.followParticipantId === participant.id;
            elements.boardFollowList.appendChild(createFollowRow(
                appState,
                elements,
                session,
                participant.id,
                participant.name || participant.id,
                participant.lastViewport ? "自动跟随对方当前视角" : "等待对方发送视角",
                selected
            ));
        }
    }

    function createFollowRow(appState, elements, session, participantId, title, subtitle, selected) {
        var row = document.createElement("label");
        row.className = "board-follow-row" + (selected ? " active" : "");
        var input = document.createElement("input");
        input.type = "radio";
        input.name = "board-follow-target";
        input.value = participantId === getLocalParticipantId(appState) ? BoardModel.SELF_FOLLOW_VALUE : participantId;
        input.checked = Boolean(selected);
        input.addEventListener("change", function () {
            if (participantId === getLocalParticipantId(appState)) {
                setViewMode(appState, elements, null, "free", session.conversationId);
                return;
            }
            setFollowTarget(appState, elements, null, participantId, session.conversationId);
        });
        var copy = document.createElement("span");
        copy.className = "board-follow-copy";
        var strong = document.createElement("strong");
        strong.textContent = title;
        var small = document.createElement("small");
        small.textContent = subtitle;
        copy.appendChild(strong);
        copy.appendChild(small);
        row.appendChild(input);
        row.appendChild(copy);
        return row;
    }

    function syncLayerList(appState, elements, session) {
        if (!elements || !elements.boardLayerList) {
            return;
        }
        elements.boardLayerList.innerHTML = "";
        var ordered = BoardModel.getOrderedParticipants(appState, session);
        if (!ordered.length) {
            var empty = document.createElement("div");
            empty.className = "board-layer-empty";
            empty.textContent = "当前没有可展示的涂层。";
            elements.boardLayerList.appendChild(empty);
            return;
        }
        var allowDrag = BoardGesture.canUseDesktopLayerDrag();
        for (var i = 0; i < ordered.length; i += 1) {
            elements.boardLayerList.appendChild(createLayerRow(appState, elements, session, ordered[i], allowDrag));
        }
    }

    function createLayerRow(appState, elements, session, participant, allowDrag) {
        var layerPrefs = BoardModel.getLayerPrefs(appState, session.conversationId, participant.id);
        var row = document.createElement("div");
        row.className = "board-layer-row";
        row.dataset.participantId = participant.id;
        row.draggable = allowDrag;

        BoardGesture.bindLayerRowDrag(row, appState, session, allowDrag, function (shouldRender) {
            syncLayerList(appState, elements, session);
            if (shouldRender !== false) {
                requestRender(appState, elements, session.conversationId);
            }
        });

        var title = document.createElement("div");
        title.className = "board-layer-title";
        var label = document.createElement("span");
        label.textContent = BoardModel.getParticipantDisplayName(session, participant.id);
        title.appendChild(label);
        var handle = document.createElement("span");
        handle.className = "board-layer-handle";
        handle.textContent = allowDrag ? "拖动排序" : "长按拖动排序";
        title.appendChild(handle);
        row.appendChild(title);

        var inline = document.createElement("div");
        inline.className = "board-layer-inline";

        var visibleLabel = document.createElement("label");
        visibleLabel.className = "board-field";
        var visibleCheckbox = document.createElement("input");
        visibleCheckbox.type = "checkbox";
        visibleCheckbox.checked = !layerPrefs.hidden;
        visibleCheckbox.addEventListener("change", function () {
            setBoardLayerPrefs(appState, session.conversationId, participant.id, { hidden: !visibleCheckbox.checked });
            requestRender(appState, elements, session.conversationId);
            syncLayerList(appState, elements, session);
        });
        var visibleText = document.createElement("span");
        visibleText.textContent = "显示";
        visibleLabel.appendChild(visibleCheckbox);
        visibleLabel.appendChild(visibleText);
        inline.appendChild(visibleLabel);

        var opacityWrap = document.createElement("label");
        opacityWrap.className = "board-layer-opacity";
        var opacityText = document.createElement("span");
        opacityText.textContent = "透明度";
        var opacityRange = document.createElement("input");
        opacityRange.type = "range";
        opacityRange.min = "0.1";
        opacityRange.max = "1";
        opacityRange.step = "0.05";
        opacityRange.value = String(layerPrefs.opacity);
        opacityRange.addEventListener("input", function () {
            setBoardLayerPrefs(appState, session.conversationId, participant.id, { opacity: opacityRange.value });
            requestRender(appState, elements, session.conversationId);
        });
        opacityWrap.appendChild(opacityText);
        opacityWrap.appendChild(opacityRange);
        inline.appendChild(opacityWrap);

        row.appendChild(inline);
        return row;
    }

    // ── Tool, View, History & Board Actions ──

    function toggleControlsCollapsed(appState, elements) {
        ensureBoardRoot(appState);
        appState.boardUi.controlsCollapsed = !appState.boardUi.controlsCollapsed;
        if (appState.boardUi.controlsCollapsed) {
            appState.boardUi.layerPopoverOpen = false;
        }
        syncControlsState(appState, elements);
    }

    function toggleLayerPopover(appState, elements, forceOpen) {
        ensureBoardRoot(appState);
        appState.boardUi.layerPopoverOpen = typeof forceOpen === "boolean"
            ? forceOpen
            : !appState.boardUi.layerPopoverOpen;
        if (appState.boardUi.controlsCollapsed) {
            appState.boardUi.layerPopoverOpen = false;
        }
        var session = ensureBoardSession(appState, elements);
        if (session) {
            syncFollowList(appState, elements, session);
            syncLayerList(appState, elements, session);
        }
        syncControlsState(appState, elements);
    }

    function handleDocumentClick(appState, elements, event) {
        if (!appState.boardModalOpen || !appState.boardUi || !appState.boardUi.layerPopoverOpen) {
            return;
        }
        var target = event && event.target;
        if (!(target instanceof HTMLElement)) {
            return;
        }
        if (target.closest && target.closest("#board-controls")) {
            return;
        }
        toggleLayerPopover(appState, elements, false);
    }

    function setTool(appState, elements, tool, conversationId) {
        var session = ensureBoardSession(appState, elements, conversationId);
        if (!session) { return; }
        session.tool = tool === "eraser" || tool === "pan" || tool === "laser" ? tool : "brush";
        updateToolButtons(elements, session.tool);
        updateBoardStatus(appState, elements, session);
    }

    function setBrushColor(appState, elements, color, conversationId) {
        var session = ensureBoardSession(appState, elements, conversationId);
        if (!session) { return; }
        session.brushColor = String(color || "").trim() || BoardModel.DEFAULT_BRUSH_COLOR;
    }

    function setBrushSize(appState, elements, size, conversationId) {
        var session = ensureBoardSession(appState, elements, conversationId);
        if (!session) { return; }
        var numeric = Number(size);
        session.brushSize = Number.isFinite(numeric) && numeric > 0 ? numeric : BoardModel.DEFAULT_BRUSH_SIZE;
    }

    function persistViewPrefs(appState, session) {
        setBoardConversationPrefs(appState, session.conversationId, {
            viewMode: session.viewMode,
            followParticipantId: session.viewMode === "follow" ? session.followParticipantId : ""
        });
    }

    function setViewMode(appState, elements, peerManager, mode, conversationId) {
        var session = ensureBoardSession(appState, elements, conversationId);
        if (!session) { return; }
        session.viewMode = mode === "follow" ? "follow" : "free";
        if (session.viewMode !== "follow") {
            session.followParticipantId = "";
        }
        persistViewPrefs(appState, session);
        if (elements) {
            toggleButtonActive(elements.boardFreeView, session.viewMode !== "follow");
            updateBoardStatus(appState, elements, session);
            syncFollowList(appState, elements, session);
        }
    }

    function setFollowTarget(appState, elements, peerManager, participantId, conversationId) {
        var session = ensureBoardSession(appState, elements, conversationId);
        if (!session) { return; }
        var normalized = String(participantId || "").trim();
        if (!normalized || normalized === getLocalParticipantId(appState)) {
            setViewMode(appState, elements, peerManager, "free", session.conversationId);
            return;
        }
        session.viewMode = "follow";
        session.followParticipantId = normalized;
        var participant = BoardModel.ensureParticipant(session, normalized, "");
        if (participant && participant.lastViewport) {
            session.viewport = BoardModel.cloneViewport(participant.lastViewport);
        }
        persistViewPrefs(appState, session);
        if (elements) {
            toggleButtonActive(elements.boardFreeView, false);
            updateBoardStatus(appState, elements, session);
            syncFollowList(appState, elements, session);
            requestRender(appState, elements, session.conversationId);
        }
    }

    function clearVisible(appState, elements, peerManager, conversationId) {
        var session = ensureBoardSession(appState, elements, conversationId);
        if (!session) { return; }
        var bounds = BoardModel.getViewportWorldBoundsFromMetrics(session, BoardRenderer.getCanvasMetrics(elements));
        if (!bounds) { return; }
        BoardModel.applyClearVisible(session, bounds);
        updateHistoryButtons(appState, elements, session);
        requestRender(appState, elements, session.conversationId);
        var peerId = getConversationPeerId(appState, session.conversationId);
        if (peerId && peerManager && typeof peerManager.sendStructured === "function") {
            peerManager.sendStructured(peerId, "board-clear", {
                pid: getLocalParticipantId(appState),
                name: getLocalParticipantName(appState, elements),
                bounds: bounds
            });
        }
    }

    function resetBoard(appState, elements, peerManager, conversationId) {
        var session = ensureBoardSession(appState, elements, conversationId);
        if (!session) { return; }
        BoardModel.applyResetSession(appState, session);
        syncBoardUI(appState, elements, session);
        requestRender(appState, elements, session.conversationId);
        var peerId = getConversationPeerId(appState, session.conversationId);
        if (peerId && peerManager && typeof peerManager.sendStructured === "function") {
            peerManager.sendStructured(peerId, "board-reset", {
                pid: getLocalParticipantId(appState),
                name: getLocalParticipantName(appState, elements)
            });
        }
    }

    function undo(appState, elements, peerManager, conversationId) {
        var session = ensureBoardSession(appState, elements, conversationId);
        if (!session) { return; }
        var stroke = BoardModel.undoParticipantStroke(getLocalParticipant(appState, elements, session));
        if (!stroke) { return; }
        updateHistoryButtons(appState, elements, session);
        requestRender(appState, elements, session.conversationId);
        sendStrokeVisibility(appState, elements, peerManager, session.conversationId, stroke.id, true);
    }

    function redo(appState, elements, peerManager, conversationId) {
        var session = ensureBoardSession(appState, elements, conversationId);
        if (!session) { return; }
        var stroke = BoardModel.redoParticipantStroke(getLocalParticipant(appState, elements, session));
        if (!stroke) { return; }
        updateHistoryButtons(appState, elements, session);
        requestRender(appState, elements, session.conversationId);
        sendStrokeVisibility(appState, elements, peerManager, session.conversationId, stroke.id, false);
    }

    // ── Outgoing Protocol Senders ──

    function sendStrokeVisibility(appState, elements, peerManager, conversationId, strokeId, hidden) {
        var peerId = getConversationPeerId(appState, conversationId);
        if (!peerId || !peerManager || typeof peerManager.sendStructured !== "function") { return; }
        peerManager.sendStructured(peerId, "board-stroke-visibility", {
            pid: getLocalParticipantId(appState),
            name: getLocalParticipantName(appState, elements),
            strokeId: strokeId,
            hidden: Boolean(hidden)
        });
    }

    function sendStroke(conversationId, appState, elements, peerManager, stroke) {
        var peerId = getConversationPeerId(appState, conversationId);
        if (!peerId || !peerManager || typeof peerManager.sendStructured !== "function") { return; }
        peerManager.sendStructured(peerId, "board-stroke", {
            pid: getLocalParticipantId(appState),
            name: getLocalParticipantName(appState, elements),
            stroke: BoardModel.serializeStroke(stroke)
        });
    }

    function sendLaserPoint(conversationId, appState, elements, peerManager, point, active) {
        var peerId = getConversationPeerId(appState, conversationId);
        if (!peerId || !peerManager || typeof peerManager.sendStructured !== "function") { return; }
        var normalized = point && typeof point === "object"
            ? { x: Number(point.x) || 0, y: Number(point.y) || 0 }
            : null;
        peerManager.sendStructured(peerId, "board-laser", {
            pid: getLocalParticipantId(appState),
            name: getLocalParticipantName(appState, elements),
            point: normalized,
            active: Boolean(active),
            ts: Date.now()
        });
    }

    function requestBoardSync(appState, elements, peerManager, conversationId) {
        var peerId = getConversationPeerId(appState, conversationId);
        if (!peerId || !peerManager || typeof peerManager.sendStructured !== "function") { return; }
        peerManager.sendStructured(peerId, "board-sync-request", {
            pid: getLocalParticipantId(appState),
            name: getLocalParticipantName(appState, elements)
        });
    }

    function sendBoardSnapshot(appState, elements, peerManager, conversationId) {
        var session = ensureBoardSession(appState, elements, conversationId);
        var peerId = getConversationPeerId(appState, conversationId);
        if (!session || !peerId || !peerManager || typeof peerManager.sendStructured !== "function") { return; }
        var participantIds = Object.keys(session.participants || {});
        var snapshotParticipants = [];
        for (var i = 0; i < participantIds.length; i += 1) {
            var participant = session.participants[participantIds[i]];
            snapshotParticipants.push({
                id: participant.id,
                name: participant.name,
                lastViewport: BoardModel.cloneViewport(participant.lastViewport),
                strokes: participant.strokes.map(BoardModel.serializeStroke)
            });
        }
        peerManager.sendStructured(peerId, "board-sync-snapshot", {
            pid: getLocalParticipantId(appState),
            name: getLocalParticipantName(appState, elements),
            viewport: BoardModel.cloneViewport(session.viewport),
            participants: snapshotParticipants
        });
    }

    function flushViewportBroadcast(appState, elements, peerManager, session) {
        var peerId = getConversationPeerId(appState, session.conversationId);
        if (!peerId || !peerManager || typeof peerManager.sendStructured !== "function") { return; }
        peerManager.sendStructured(peerId, "board-viewport", {
            pid: getLocalParticipantId(appState),
            name: getLocalParticipantName(appState, elements),
            viewport: BoardModel.cloneViewport(session.viewport)
        });
    }

    function sendViewportUpdate(appState, elements, peerManager, conversationId, immediate) {
        var session = ensureBoardSession(appState, elements, conversationId);
        if (!session) { return; }
        var localParticipant = getLocalParticipant(appState, elements, session);
        if (localParticipant) {
            localParticipant.lastViewport = BoardModel.cloneViewport(session.viewport);
        }
        if (immediate) {
            flushViewportBroadcast(appState, elements, peerManager, session);
            return;
        }
        if (session.viewportBroadcastTimer) {
            window.clearTimeout(session.viewportBroadcastTimer);
        }
        session.viewportBroadcastTimer = window.setTimeout(function () {
            session.viewportBroadcastTimer = null;
            flushViewportBroadcast(appState, elements, peerManager, session);
        }, BoardModel.VIEWPORT_BROADCAST_DELAY_MS);
    }

    // ── Local Stroke & Laser Helpers for Gesture Hooks ──

    function updateLocalLaser(appState, elements, peerManager, session, point, active, forceSend) {
        if (!session) { return; }
        var participant = getLocalParticipant(appState, elements, session);
        var now = Date.now();
        if (!active) {
            if (participant) { participant.laser = null; }
        } else if (participant && point) {
            participant.laser = { point: point, active: true, updatedAt: now };
        }
        requestLaserRender(appState, elements, session.conversationId);

        if (!peerManager || typeof peerManager.sendStructured !== "function") { return; }
        var shouldSend = Boolean(forceSend) || ((now - (Number(session.laserSendAt) || 0)) >= BoardModel.LASER_SEND_INTERVAL_MS);
        if (shouldSend) {
            session.laserSendAt = now;
            sendLaserPoint(session.conversationId, appState, elements, peerManager, point, active);
        }
    }

    function finalizeLiveStroke(appState, elements, peerManager, session, sendRemote) {
        var stroke = session.liveStroke;
        session.liveStroke = null;
        if (!stroke || !stroke.points || !stroke.points.length) {
            requestRender(appState, elements, session.conversationId);
            return;
        }
        if (stroke.points.length === 1) {
            stroke.points.push({ x: stroke.points[0].x + 0.0001, y: stroke.points[0].y + 0.0001 });
        }
        var participant = getLocalParticipant(appState, elements, session);
        participant.strokes.push(stroke);
        participant.strokeMap[stroke.id] = stroke;
        participant.historyDone.push(stroke.id);
        participant.historyUndone = [];
        updateHistoryButtons(appState, elements, session);
        requestRender(appState, elements, session.conversationId);
        if (sendRemote) {
            sendStroke(session.conversationId, appState, elements, peerManager, stroke);
        }
    }

    function buildGestureHooks(appState, elements, peerManager) {
        return {
            onBeforePinch: function (session) {
                var localParticipant = getLocalParticipant(appState, elements, session);
                if (localParticipant && localParticipant.laser && localParticipant.laser.active) {
                    updateLocalLaser(appState, elements, peerManager, session, localParticipant.laser.point, false, true);
                }
                if (session.liveStroke) {
                    finalizeLiveStroke(appState, elements, peerManager, session, false);
                }
            },
            exitFollowMode: function (session) {
                setViewMode(appState, elements, peerManager, "free", session.conversationId);
            },
            updateLaser: function (session, point, active, forceSend) {
                updateLocalLaser(appState, elements, peerManager, session, point, active, forceSend);
            },
            startStroke: function (session, worldPoint) {
                var participantId = getLocalParticipantId(appState);
                BoardModel.ensureParticipant(session, participantId, getLocalParticipantName(appState, elements));
                session.liveStroke = {
                    id: BoardModel.createStrokeId(),
                    participantId: participantId,
                    tool: session.tool === "eraser" ? "eraser" : "brush",
                    color: session.brushColor || BoardModel.DEFAULT_BRUSH_COLOR,
                    size: Math.max(0.5, Number(session.brushSize || BoardModel.DEFAULT_BRUSH_SIZE) / session.viewport.zoom),
                    points: [worldPoint],
                    hidden: false,
                    createdAt: Date.now()
                };
            },
            finalizeStroke: function (session, sendRemote) {
                finalizeLiveStroke(appState, elements, peerManager, session, sendRemote);
            },
            requestRender: function (session) {
                requestRender(appState, elements, session.conversationId);
            },
            onViewportChanged: function (session) {
                updateBoardStatus(appState, elements, session);
                requestRender(appState, elements, session.conversationId);
                sendViewportUpdate(appState, elements, peerManager, session.conversationId, false);
            }
        };
    }

    function handlePointerDown(event, appState, elements, peerManager) {
        var session = ensureBoardSession(appState, elements);
        BoardGesture.handlePointerDown(event, appState, elements, session, buildGestureHooks(appState, elements, peerManager));
    }

    function handlePointerMove(event, appState, elements, peerManager) {
        var session = ensureBoardSession(appState, elements);
        BoardGesture.handlePointerMove(event, appState, elements, session, buildGestureHooks(appState, elements, peerManager));
    }

    function handlePointerUp(event, appState, elements, peerManager) {
        var session = ensureBoardSession(appState, elements);
        BoardGesture.handlePointerUp(event, appState, elements, session, buildGestureHooks(appState, elements, peerManager));
    }

    function handleWheel(event, appState, elements, peerManager) {
        var session = ensureBoardSession(appState, elements);
        BoardGesture.handleWheel(event, appState, elements, session, buildGestureHooks(appState, elements, peerManager));
    }

    // ── Incoming Protocol Handlers ──

    function resolveParticipantName(appState, payload, pc, conversationId, participantId) {
        var fromPayload = payload && payload.name ? String(payload.name || "").trim() : "";
        if (fromPayload) { return fromPayload; }
        var fromConnection = pc && pc.remoteDisplayName ? String(pc.remoteDisplayName || "").trim() : "";
        if (fromConnection) { return fromConnection; }
        var fromConversation = getConversationDisplayName(appState, conversationId);
        if (fromConversation) { return fromConversation; }
        var session = appState && appState.boardSessions ? appState.boardSessions[String(conversationId || "").trim()] : null;
        var existing = session && session.participants && participantId ? session.participants[participantId] : null;
        return existing && existing.name ? String(existing.name || "").trim() : "";
    }

    function resolveConversationId(appState, payload, pc) {
        var persistentId = payload && payload.pid ? String(payload.pid).trim() : "";
        var peerId = pc && pc.peerId ? String(pc.peerId).trim() : "";
        if (persistentId && persistentId !== getLocalParticipantId(appState)) {
            return "pid:" + persistentId;
        }
        if (peerId) {
            if (typeof findConversationIdByPeerId === "function") {
                var matched = findConversationIdByPeerId(appState, peerId);
                if (matched) { return matched; }
            }
            return "peer:" + peerId;
        }
        return getCurrentConversationId(appState);
    }

    function resolveParticipantId(payload, pc) {
        var persistentId = payload && payload.pid ? String(payload.pid).trim() : "";
        if (persistentId) { return persistentId; }
        if (pc && pc.peerId) { return "peer:" + String(pc.peerId).trim(); }
        return "";
    }

    function handleStructuredPayload(appState, elements, peerManager, helpers, payload, pc) {
        if (!payload || typeof payload !== "object") {
            return false;
        }
        var type = String(payload.t || payload.type || "").trim();
        if (!BOARD_PAYLOAD_TYPES[type]) {
            return false;
        }
        var conversationId = resolveConversationId(appState, payload, pc);
        var session = ensureBoardSession(appState, elements, conversationId);
        if (!session) {
            return true;
        }
        var participantId = resolveParticipantId(payload, pc);
        var participantName = resolveParticipantName(appState, payload, pc, conversationId, participantId);
        if (participantId) {
            BoardModel.ensureParticipant(session, participantId, participantName);
        }

        if (type === "board-invite") {
            BoardModel.setSessionState(session, "incoming");
            session.incomingInviteName = participantName || getConversationDisplayName(appState, conversationId) || "对方";
            if (conversationId === getCurrentConversationId(appState)) {
                openBoardInviteModal(elements, session.incomingInviteName + " 邀请你进入共享画板");
                updateBoardButton(appState, elements, session);
            }
            return true;
        }
        if (type === "board-invite-response") {
            if (payload.accepted) {
                if (conversationId === getCurrentConversationId(appState)) {
                    openBoardModal(appState, elements, peerManager, helpers || {
                        isCurrentConversationConnected: function () { return true; }
                    }, session.conversationId);
                } else {
                    BoardModel.setSessionState(session, "active");
                }
            } else {
                BoardModel.resetSessionUiState(session);
                if (conversationId === getCurrentConversationId(appState)) {
                    closeBoardInviteModal(elements);
                    closeBoardModal(appState, elements);
                    updateBoardButton(appState, elements, session);
                }
                if (helpers && typeof helpers.setStatus === "function") {
                    helpers.setStatus((participantName || "对方") + " 拒绝了共享画板邀请。");
                }
            }
            return true;
        }
        if (type === "board-session-ended") {
            BoardModel.resetSessionUiState(session);
            if (conversationId === getCurrentConversationId(appState)) {
                closeBoardInviteModal(elements);
                closeBoardModal(appState, elements);
                updateBoardButton(appState, elements, session);
            }
            if (helpers && typeof helpers.setStatus === "function") {
                helpers.setStatus((participantName || "对方") + " 已退出共享画板。");
            }
            return true;
        }

        if (BoardModel.getSessionState(session) !== "active") {
            return true;
        }

        if (type === "board-sync-request") {
            sendBoardSnapshot(appState, elements, peerManager, session.conversationId);
        } else if (type === "board-sync-snapshot") {
            applySnapshot(appState, elements, session, payload, participantId);
        } else if (type === "board-viewport") {
            applyRemoteViewport(appState, elements, session, participantId, payload.viewport);
        } else if (type === "board-stroke") {
            applyIncomingStroke(appState, elements, session, participantId, participantName, payload.stroke);
        } else if (type === "board-stroke-visibility") {
            if (BoardModel.applyStrokeVisibility(session, participantId, payload.strokeId, payload.hidden)) {
                updateHistoryButtons(appState, elements, session);
                requestRender(appState, elements, session.conversationId);
            }
        } else if (type === "board-laser") {
            applyIncomingLaser(appState, elements, session, participantId, participantName, payload);
        } else if (type === "board-clear") {
            BoardModel.applyClearVisible(session, BoardModel.sanitizeBounds(payload.bounds));
            updateHistoryButtons(appState, elements, session);
            requestRender(appState, elements, session.conversationId);
        } else if (type === "board-reset") {
            BoardModel.applyResetSession(appState, session);
            syncBoardUI(appState, elements, session);
            requestRender(appState, elements, session.conversationId);
        }
        return true;
    }

    function applySnapshot(appState, elements, session, payload, senderParticipantId) {
        var participants = Array.isArray(payload.participants) ? payload.participants : [];
        var localParticipantId = getLocalParticipantId(appState);
        for (var i = 0; i < participants.length; i += 1) {
            var incoming = participants[i] && typeof participants[i] === "object" ? participants[i] : null;
            if (!incoming || !incoming.id || incoming.id === localParticipantId) {
                continue;
            }
            var participant = BoardModel.ensureParticipant(session, incoming.id, incoming.name || "");
            participant.lastViewport = BoardModel.sanitizeViewport(incoming.lastViewport) || participant.lastViewport;
            participant.strokes = [];
            participant.strokeMap = {};
            participant.historyDone = [];
            participant.historyUndone = [];
            var strokes = Array.isArray(incoming.strokes) ? incoming.strokes : [];
            for (var j = 0; j < strokes.length; j += 1) {
                var stroke = BoardModel.deserializeStroke(strokes[j], incoming.id);
                if (!stroke) { continue; }
                participant.strokes.push(stroke);
                participant.strokeMap[stroke.id] = stroke;
                if (stroke.hidden) {
                    participant.historyUndone.push(stroke.id);
                } else {
                    participant.historyDone.push(stroke.id);
                }
            }
        }
        if (senderParticipantId && payload.viewport) {
            var sender = BoardModel.ensureParticipant(
                session,
                senderParticipantId,
                resolveParticipantName(appState, payload, null, session.conversationId, senderParticipantId)
            );
            sender.lastViewport = BoardModel.sanitizeViewport(payload.viewport) || sender.lastViewport;
            if (session.viewMode === "follow" && session.followParticipantId === senderParticipantId && sender.lastViewport) {
                session.viewport = BoardModel.cloneViewport(sender.lastViewport);
            }
        }
        syncBoardUI(appState, elements, session);
        requestRender(appState, elements, session.conversationId);
    }

    function applyRemoteViewport(appState, elements, session, participantId, viewport) {
        if (!participantId) { return; }
        var participant = BoardModel.ensureParticipant(session, participantId, "");
        participant.lastViewport = BoardModel.sanitizeViewport(viewport);
        if (session.viewMode === "follow" && session.followParticipantId === participantId && participant.lastViewport) {
            session.viewport = BoardModel.cloneViewport(participant.lastViewport);
            updateBoardStatus(appState, elements, session);
            requestRender(appState, elements, session.conversationId);
        }
        syncFollowList(appState, elements, session);
    }

    function applyIncomingStroke(appState, elements, session, participantId, participantName, rawStroke) {
        if (!participantId) { return; }
        var participant = BoardModel.ensureParticipant(session, participantId, participantName);
        var stroke = BoardModel.deserializeStroke(rawStroke, participantId);
        if (!stroke || participant.strokeMap[stroke.id]) { return; }
        participant.strokes.push(stroke);
        participant.strokeMap[stroke.id] = stroke;
        if (stroke.hidden) {
            participant.historyUndone.push(stroke.id);
        } else {
            participant.historyDone.push(stroke.id);
        }
        syncLayerList(appState, elements, session);
        syncFollowList(appState, elements, session);
        requestRender(appState, elements, session.conversationId);
    }

    function applyIncomingLaser(appState, elements, session, participantId, participantName, payload) {
        if (!participantId) { return; }
        var participant = BoardModel.ensureParticipant(session, participantId, participantName);
        var active = payload && typeof payload.active === "boolean" ? Boolean(payload.active) : true;
        var point = BoardModel.sanitizeWorldPoint(payload && payload.point);
        if (!active) {
            participant.laser = null;
            requestLaserRender(appState, elements, session.conversationId);
            return;
        }
        if (!point) { return; }
        participant.laser = { point: point, active: true, updatedAt: Date.now() };
        requestLaserRender(appState, elements, session.conversationId);
    }

    // ── Cross-Module Lifecycle Callbacks ──

    function onConversationChanged(appState, elements) {
        var session = ensureBoardSession(appState, elements);
        if (!session) { return; }
        BoardModel.ensureParticipant(session, getLocalParticipantId(appState), getLocalParticipantName(appState, elements));
        updateBoardButton(appState, elements, session);
        if (BoardModel.getSessionState(session) === "incoming") {
            openBoardInviteModal(
                elements,
                (session.incomingInviteName || getConversationDisplayName(appState, session.conversationId) || "对方") + " 邀请你进入共享画板"
            );
        } else {
            closeBoardInviteModal(elements);
        }
        if (appState.boardModalOpen && BoardModel.getSessionState(session) === "active") {
            syncBoardUI(appState, elements, session);
            requestRender(appState, elements, session.conversationId);
        } else if (appState.boardModalOpen) {
            closeBoardModal(appState, elements);
        }
    }

    function onPeerConnected(appState, elements, peerManager, info) {
        if (!info) { return; }
        var conversationId = info.peerPersistentId
            ? ("pid:" + info.peerPersistentId)
            : (info.peerId && typeof findConversationIdByPeerId === "function"
                ? (findConversationIdByPeerId(appState, info.peerId) || ("peer:" + info.peerId))
                : (info.peerId ? ("peer:" + info.peerId) : getCurrentConversationId(appState)));
        var session = ensureBoardSession(appState, elements, conversationId);
        if (!session) { return; }
        var participantId = String(info.peerPersistentId || "").trim() || (info.peerId ? ("peer:" + info.peerId) : "");
        if (participantId) {
            BoardModel.ensureParticipant(session, participantId, info.peerName || getConversationDisplayName(appState, conversationId));
        }
        if (conversationId === getCurrentConversationId(appState)) {
            updateBoardButton(appState, elements, session);
        }
        if (BoardModel.getSessionState(session) === "active") {
            requestBoardSync(appState, elements, peerManager, conversationId);
            sendViewportUpdate(appState, elements, peerManager, conversationId, true);
        }
        if (appState.boardModalOpen && conversationId === getCurrentConversationId(appState)) {
            syncBoardUI(appState, elements, session);
            requestRender(appState, elements, conversationId);
        }
    }

    function migrateSession(appState, fromConversationId, toConversationId) {
        ensureBoardRoot(appState);
        var fromId = String(fromConversationId || "").trim();
        var toId = String(toConversationId || "").trim();
        if (!fromId || !toId || fromId === toId) {
            return;
        }
        if (appState.boardSessions[fromId] && !appState.boardSessions[toId]) {
            appState.boardSessions[toId] = appState.boardSessions[fromId];
            appState.boardSessions[toId].conversationId = toId;
        }
        delete appState.boardSessions[fromId];
        if (appState.boardPreferences && appState.boardPreferences[fromId] && !appState.boardPreferences[toId]) {
            appState.boardPreferences[toId] = appState.boardPreferences[fromId];
            persistBoardPreferences(appState);
        }
        if (appState.boardPreferences && appState.boardPreferences[fromId]) {
            delete appState.boardPreferences[fromId];
            persistBoardPreferences(appState);
        }
    }

    function handlePeerDisconnected(appState, elements, info) {
        ensureBoardRoot(appState);
        var currentConversationId = getCurrentConversationId(appState);
        var affectedIds = [];
        var peerPersistentId = info && info.peerPersistentId ? String(info.peerPersistentId || "").trim() : "";
        var peerId = info && info.peerId ? String(info.peerId || "").trim() : "";
        if (peerPersistentId) {
            affectedIds.push("pid:" + peerPersistentId);
        }
        if (peerId) {
            affectedIds.push("peer:" + peerId);
            if (typeof findConversationIdByPeerId === "function") {
                var matchedId = findConversationIdByPeerId(appState, peerId);
                if (matchedId && affectedIds.indexOf(matchedId) === -1) {
                    affectedIds.push(matchedId);
                }
            }
        }
        if (!affectedIds.length && currentConversationId) {
            affectedIds.push(currentConversationId);
        }
        for (var i = 0; i < affectedIds.length; i += 1) {
            var session = appState.boardSessions[affectedIds[i]];
            if (session) {
                BoardModel.resetSessionUiState(session);
            }
        }
        var affectsCurrent = Boolean(currentConversationId && affectedIds.indexOf(currentConversationId) >= 0);
        if (affectsCurrent) {
            closeBoardInviteModal(elements);
            closeBoardModal(appState, elements);
            var currentSession = ensureBoardSession(appState, elements, currentConversationId);
            if (currentSession) {
                updateBoardButton(appState, elements, currentSession);
            }
        }
    }

    function onLocalStream(appState, elements) {
        updateBoardMediaUI(appState, elements);
        if (appState.boardModalOpen) {
            requestRender(appState, elements);
        }
    }

    function onRemoteStream(appState, elements) {
        updateBoardMediaUI(appState, elements);
        if (appState.boardModalOpen) {
            requestRender(appState, elements);
        }
    }

    function openVideoSettings() {
        return;
    }

    async function toggleVoice(appState, elements, peerManager, helpers) {
        if (!elements || !elements.videoSourceSelect) { return; }
        if (appState.videoState !== "idle" && appState.localMediaSourceMode === "audio") {
            peerManager.hangupVideoCall();
            appState.videoState = "idle";
            updateBoardMediaUI(appState, elements);
            if (typeof UiVideo !== "undefined" && UiVideo && typeof UiVideo.updateVideoButton === "function") {
                UiVideo.updateVideoButton(appState, elements);
            }
            return;
        }
        elements.videoSourceSelect.value = "audio";
        if (appState.videoState === "idle" || appState.videoState === "incoming") {
            await UiVideo.applySelectedSource(appState, elements, peerManager, helpers);
            if (appState.videoState === "idle") {
                await UiVideo.startVideoCall(appState, elements, peerManager, helpers, { silent: true });
            }
        } else {
            await UiVideo.applySelectedSource(appState, elements, peerManager, helpers);
        }
        updateBoardMediaUI(appState, elements);
    }

    async function toggleScreenShare(appState, elements, peerManager, helpers) {
        if (!elements || !elements.videoSourceSelect || !supportsScreenShare()) { return; }
        elements.videoSourceSelect.value = appState.localMediaSourceMode === "screen" ? "camera" : "screen";
        if (appState.videoState === "idle" || appState.videoState === "incoming") {
            await UiVideo.applySelectedSource(appState, elements, peerManager, helpers);
            if (elements.videoSourceSelect.value === "screen" && appState.videoState === "idle") {
                await UiVideo.startVideoCall(appState, elements, peerManager, helpers, { silent: true });
            }
        } else {
            await UiVideo.applySelectedSource(appState, elements, peerManager, helpers);
        }
        updateBoardMediaUI(appState, elements);
    }

    async function toggleFullscreen(appState, elements) {
        ensureBoardRoot(appState);
        return BoardGesture.toggleFullscreen(appState, elements, function () {
            requestRender(appState, elements);
        });
    }

    function onFullscreenChanged(appState, elements) {
        ensureBoardRoot(appState);
        BoardGesture.onFullscreenChanged(appState, elements, function () {
            requestRender(appState, elements);
        });
    }

    // ── DOM Event Wiring ──

    function bindEvents(appState, elements, peerManager, helpers) {
        if (!elements) { return; }
        if (elements.boardToggle) {
            elements.boardToggle.addEventListener("click", function () {
                handleBoardToggle(appState, elements, peerManager, helpers);
            });
        }
        if (elements.closeBoardModal) {
            elements.closeBoardModal.addEventListener("click", function () {
                leaveBoardSession(appState, elements, peerManager);
            });
        }
        if (elements.boardFullscreenToggle) {
            elements.boardFullscreenToggle.addEventListener("click", function () {
                void toggleFullscreen(appState, elements);
            });
        }
        if (elements.boardControlsToggle) {
            elements.boardControlsToggle.addEventListener("click", function () {
                toggleControlsCollapsed(appState, elements);
            });
        }
        if (elements.boardVoiceToggle) {
            elements.boardVoiceToggle.addEventListener("click", function () {
                void toggleVoice(appState, elements, peerManager, helpers);
            });
        }
        if (elements.boardScreenToggle) {
            elements.boardScreenToggle.addEventListener("click", function () {
                void toggleScreenShare(appState, elements, peerManager, helpers);
            });
        }
        if (elements.boardToolBrush) {
            elements.boardToolBrush.addEventListener("click", function () { setTool(appState, elements, "brush"); });
        }
        if (elements.boardToolEraser) {
            elements.boardToolEraser.addEventListener("click", function () { setTool(appState, elements, "eraser"); });
        }
        if (elements.boardToolLaser) {
            elements.boardToolLaser.addEventListener("click", function () { setTool(appState, elements, "laser"); });
        }
        if (elements.boardToolPan) {
            elements.boardToolPan.addEventListener("click", function () { setTool(appState, elements, "pan"); });
        }
        if (elements.boardUndo) {
            elements.boardUndo.addEventListener("click", function () { undo(appState, elements, peerManager); });
        }
        if (elements.boardRedo) {
            elements.boardRedo.addEventListener("click", function () { redo(appState, elements, peerManager); });
        }
        if (elements.boardColor) {
            elements.boardColor.addEventListener("input", function () { setBrushColor(appState, elements, elements.boardColor.value); });
        }
        if (elements.boardSize) {
            elements.boardSize.addEventListener("input", function () { setBrushSize(appState, elements, elements.boardSize.value); });
        }
        if (elements.boardLayerToggle) {
            elements.boardLayerToggle.addEventListener("click", function (event) {
                event.stopPropagation();
                toggleLayerPopover(appState, elements);
            });
        }
        if (elements.boardFreeView) {
            elements.boardFreeView.addEventListener("click", function () { setViewMode(appState, elements, peerManager, "free"); });
        }
        if (elements.boardClearVisible) {
            elements.boardClearVisible.addEventListener("click", function () { clearVisible(appState, elements, peerManager); });
        }
        if (elements.boardResetBoard) {
            elements.boardResetBoard.addEventListener("click", function () { resetBoard(appState, elements, peerManager); });
        }
        if (elements.acceptBoardInvite) {
            elements.acceptBoardInvite.addEventListener("click", function () { acceptBoardInvite(appState, elements, peerManager, helpers); });
        }
        if (elements.rejectBoardInvite) {
            elements.rejectBoardInvite.addEventListener("click", function () { rejectBoardInvite(appState, elements, peerManager); });
        }
        if (elements.boardCanvas) {
            var suppress = function (event) { BoardGesture.suppressCanvasNativeUi(appState, event); };
            elements.boardCanvas.addEventListener("contextmenu", suppress);
            elements.boardCanvas.addEventListener("selectstart", suppress);
            elements.boardCanvas.addEventListener("dragstart", suppress);
            elements.boardCanvas.addEventListener("dblclick", suppress);
            elements.boardCanvas.addEventListener("click", suppress);
            elements.boardCanvas.addEventListener("touchstart", suppress, { passive: false });
            elements.boardCanvas.addEventListener("touchmove", suppress, { passive: false });
            elements.boardCanvas.addEventListener("touchend", suppress, { passive: false });
            elements.boardCanvas.addEventListener("touchcancel", suppress, { passive: false });
            elements.boardCanvas.addEventListener("pointerdown", function (event) { handlePointerDown(event, appState, elements, peerManager); });
            elements.boardCanvas.addEventListener("pointermove", function (event) { handlePointerMove(event, appState, elements, peerManager); });
            elements.boardCanvas.addEventListener("pointerup", function (event) { handlePointerUp(event, appState, elements, peerManager); });
            elements.boardCanvas.addEventListener("pointercancel", function (event) { handlePointerUp(event, appState, elements, peerManager); });
            elements.boardCanvas.addEventListener("wheel", function (event) { handleWheel(event, appState, elements, peerManager); }, { passive: false });
        }
    }

    return {
        openBoardModal: openBoardModal,
        closeBoardModal: closeBoardModal,
        handleBoardToggle: handleBoardToggle,
        requestBoardSession: requestBoardSession,
        acceptBoardInvite: acceptBoardInvite,
        rejectBoardInvite: rejectBoardInvite,
        leaveBoardSession: leaveBoardSession,
        resizeBoardCanvas: BoardRenderer.resizeBoardCanvas,
        handleStructuredPayload: handleStructuredPayload,
        handleDocumentClick: handleDocumentClick,
        setTool: setTool,
        setBrushColor: setBrushColor,
        setBrushSize: setBrushSize,
        setViewMode: setViewMode,
        setFollowTarget: setFollowTarget,
        toggleLayerPopover: toggleLayerPopover,
        toggleControlsCollapsed: toggleControlsCollapsed,
        undo: undo,
        redo: redo,
        clearVisible: clearVisible,
        resetBoard: resetBoard,
        onConversationChanged: onConversationChanged,
        onPeerConnected: onPeerConnected,
        handlePeerDisconnected: handlePeerDisconnected,
        migrateSession: migrateSession,
        onLocalStream: onLocalStream,
        onRemoteStream: onRemoteStream,
        updateBoardMediaUI: updateBoardMediaUI,
        updateBoardButton: updateBoardButton,
        openVideoSettings: openVideoSettings,
        toggleVoice: toggleVoice,
        toggleScreenShare: toggleScreenShare,
        toggleFullscreen: toggleFullscreen,
        onFullscreenChanged: onFullscreenChanged,
        handlePointerDown: handlePointerDown,
        handlePointerMove: handlePointerMove,
        handlePointerUp: handlePointerUp,
        handleWheel: handleWheel,
        requestRender: requestRender,
        syncLayerList: syncLayerList,
        bindEvents: bindEvents
    };
})();

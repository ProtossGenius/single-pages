/**
 * reconnect-controller.js - URL target auto-connect, refresh reconnect, batch reconnect, and manual reconnect.
 *
 * Depends on: utils.js, storage.js, peer-id.js, ui-connector.js, ui-chat.js
 */

var ReconnectController = (function () {
    var REFRESH_RECONNECT_TIMEOUT_MS = 12000;

    function formatPeerIdHint(peerId) {
        var value = String(peerId || "").trim();
        if (!value) {
            return "";
        }
        var shortcutCode = getShortcutCodeFromPeerId(value);
        if (shortcutCode) {
            return shortcutCode;
        }
        if (value.length <= 14) {
            return value;
        }
        return value.slice(0, 7) + "..." + value.slice(-5);
    }

    function getCurrentBaseUrl() {
        try {
            var url = new URL(String(window.location.href || document.URL || "").trim());
            url.searchParams.delete("pairId");
            url.searchParams.delete("peerId");
            return url.toString();
        } catch (_error) {
            var fallback = String(window.location.origin || "").trim() + String(window.location.pathname || "").trim();
            return fallback || String(window.location.href || document.URL || "").trim();
        }
    }

    function removePeerIdParamFromCurrentUrl(expectedPeerId) {
        try {
            var parsed = new URL(String(window.location.href || document.URL || ""));
            var urlPeerId = String(parsed.searchParams.get("peerId") || "").trim();
            if (!urlPeerId) {
                return false;
            }
            var expected = String(expectedPeerId || "").trim();
            if (expected && expected !== urlPeerId) {
                return false;
            }
            parsed.searchParams.delete("peerId");
            var nextUrl = parsed.toString();
            if (nextUrl !== window.location.href) {
                window.history.replaceState(window.history.state, "", nextUrl);
            }
            return true;
        } catch (_error) {
            return false;
        }
    }

    function readUrlPeerIdTarget() {
        try {
            var parsed = new URL(window.location.href);
            var hasPairIdParam = parsed.searchParams.has("pairId");
            var hasPeerIdParam = parsed.searchParams.has("peerId");
            var value = String(parsed.searchParams.get("pairId") || parsed.searchParams.get("peerId") || "").trim();
            return {
                hasTargetParam: hasPairIdParam || hasPeerIdParam,
                pairId: value,
                sourceParam: hasPairIdParam ? "pairId" : (hasPeerIdParam ? "peerId" : "")
            };
        } catch (_error) {
            return { hasTargetParam: false, pairId: "", sourceParam: "" };
        }
    }

    function clearRefreshReconnectPending(appState) {
        if (!appState || !appState.refreshReconnectPending) {
            return;
        }
        if (appState.refreshReconnectPending.timer) {
            window.clearTimeout(appState.refreshReconnectPending.timer);
        }
        appState.refreshReconnectPending = null;
    }

    function isRefreshReconnectPending(appState) {
        return Boolean(appState && appState.refreshReconnectPending && appState.refreshReconnectPending.targetPeerId);
    }

    function isRefreshReconnectPendingForPeer(appState, peerId) {
        if (!isRefreshReconnectPending(appState)) {
            return false;
        }
        var pendingTargetPeerId = String(appState.refreshReconnectPending.targetPeerId || "").trim();
        var normalizedPeerId = String(peerId || "").trim();
        return Boolean(pendingTargetPeerId && normalizedPeerId && normalizedPeerId === pendingTargetPeerId);
    }

    function markRefreshReconnectPending(appState, elements, targetPeerId, options) {
        options = options || {};
        clearRefreshReconnectPending(appState);
        var normalizedTargetPeerId = String(targetPeerId || "").trim();
        if (!normalizedTargetPeerId) {
            return;
        }
        var timeoutMs = Math.max(1000, Number(options.timeoutMs) || REFRESH_RECONNECT_TIMEOUT_MS);
        var pending = {
            targetPeerId: normalizedTargetPeerId,
            clearCachedPeerId: Boolean(options.clearCachedPeerId),
            removeUrlPeerIdParam: Boolean(options.removeUrlPeerIdParam),
            timer: null
        };
        pending.timer = window.setTimeout(function () {
            if (appState.refreshReconnectPending && appState.refreshReconnectPending.targetPeerId === normalizedTargetPeerId) {
                handleRefreshReconnectFailure(appState, elements, "连接超时");
            }
        }, timeoutMs);
        appState.refreshReconnectPending = pending;
    }

    function handleRefreshReconnectFailure(appState, elements, reasonText) {
        var pending = appState.refreshReconnectPending;
        if (!pending) {
            return;
        }
        var targetPeerId = String(pending.targetPeerId || "").trim();
        clearRefreshReconnectPending(appState);
        if (pending.clearCachedPeerId) {
            clearRecentNodePeerId(appState);
        }
        if (pending.removeUrlPeerIdParam) {
            removePeerIdParamFromCurrentUrl(targetPeerId);
        }
        var peerIdHint = formatPeerIdHint(targetPeerId);
        var suffix = peerIdHint ? ("（目标 peerId: " + peerIdHint + "）") : "";
        var clearText = pending.clearCachedPeerId ? "已清除缓存 peerId，不再自动重连。" : "本次不会自动重连。";
        var message = "重连失败" + suffix + "：" + toErrorMessage(reasonText) + "。" + clearText;
        if (elements && elements.chatMessages) {
            UiChat.appendMessage(appState, elements, "system", message, true);
        }
        if (typeof appState.setStatus === "function") {
            appState.setStatus(message);
        }
    }

    function resolveManualReconnectTarget(appState) {
        var currentId = String((appState && appState.currentConversationId) || "").trim();
        var conv = currentId && appState.conversations ? appState.conversations[currentId] : null;
        if (conv) {
            var convPeerId = String(conv.peerId || conv.lastPeerId || "").trim();
            if (convPeerId) {
                return convPeerId;
            }
        }
        return getReconnectTargetPeerId(appState);
    }

    async function runManualReconnect(appState, elements, peerManager) {
        if (UiChat.isCurrentConversationConnected(appState) || appState.manualReconnectInProgress) {
            return false;
        }
        clearRefreshReconnectPending(appState);
        var targetPeerId = resolveManualReconnectTarget(appState);
        if (!targetPeerId) {
            appState.setStatus("没有可重连的 peerId，请重新扫码连接。");
            return false;
        }
        appState.manualReconnectInProgress = true;
        UiChat.setPeerPresence(appState, elements, appState.peerPresence);
        try {
            var localPeerId = await appState.ensurePeerReady();
            if (targetPeerId === localPeerId) {
                clearRecentNodePeerId(appState);
                appState.setStatus("保存的 peerId 指向当前节点，已清除，请重新扫码连接。");
                return false;
            }
            var peerIdHint = formatPeerIdHint(targetPeerId);
            var suffix = peerIdHint ? ("（目标 peerId: " + peerIdHint + "）") : "";
            appState.setStatus("正在重连" + suffix + "…");
            peerManager.connect(targetPeerId, { force: true });
            return true;
        } catch (error) {
            appState.setStatus("重连失败：" + toErrorMessage(error) + "。");
            return false;
        } finally {
            appState.manualReconnectInProgress = false;
            UiChat.setPeerPresence(appState, elements, appState.peerPresence);
        }
    }

    async function tryConnectToUrlPeerIdOnFirstLoad(appState, elements, peerManager) {
        var target = readUrlPeerIdTarget();
        if (!target.hasTargetParam) {
            return false;
        }
        UiConnector.setScanVisualSuccess(appState, elements, true);
        appState.refreshReconnectAttempted = true;
        var urlPeerId = target.pairId;
        var sourceParam = target.sourceParam || "pairId";
        if (!urlPeerId) {
            if (sourceParam === "peerId") {
                removePeerIdParamFromCurrentUrl();
            }
            appState.setStatus("URL 中的 pairId/peerId 为空，请重新扫码连接。");
            return true;
        }
        try {
            var localPeerId = await appState.ensurePeerReady();
            if (urlPeerId === localPeerId) {
                appState.setStatus("URL 中的 " + sourceParam + " 指向当前节点，已跳过连接。");
                return true;
            }
            markRefreshReconnectPending(appState, elements, urlPeerId, {
                clearCachedPeerId: false,
                removeUrlPeerIdParam: sourceParam === "peerId"
            });
            var connectResult = peerManager.connect(urlPeerId);
            if (connectResult && connectResult.reused) {
                clearRefreshReconnectPending(appState);
                if (typeof appState.handleReusedConnection === "function") {
                    appState.handleReusedConnection(urlPeerId, connectResult, "已连接到 URL 指定节点，已打开对应会话。");
                }
                return true;
            }
            appState.setStatus("检测到 URL " + sourceParam + "，正在发起连接…");
            appState.setSessionPanelOpen(false);
            return true;
        } catch (error) {
            clearRefreshReconnectPending(appState);
            if (sourceParam === "peerId") {
                removePeerIdParamFromCurrentUrl(urlPeerId);
            }
            appState.setStatus("URL " + sourceParam + " 连接失败：" + toErrorMessage(error) + "。");
            return true;
        }
    }

    async function tryRefreshReconnectFromPersistedNode(appState, elements, peerManager) {
        if (appState.refreshReconnectAttempted) {
            return;
        }
        appState.refreshReconnectAttempted = true;
        var hint = appState.recentNodeHint;
        if (!hint || !hint.persistentId || !hint.lastPeerId) {
            return;
        }
        try {
            var targetPeerId = String(hint.lastPeerId || "").trim();
            if (!targetPeerId) {
                return;
            }
            var localPeerId = await appState.ensurePeerReady();
            if (targetPeerId === localPeerId) {
                clearRecentNodePeerId(appState);
                return;
            }
            markRefreshReconnectPending(appState, elements, targetPeerId, {
                clearCachedPeerId: true,
                removeUrlPeerIdParam: false
            });
            var connectResult = peerManager.connect(targetPeerId, { force: true });
            if (connectResult && connectResult.reused) {
                clearRefreshReconnectPending(appState);
                return;
            }
            var peerIdHint = formatPeerIdHint(targetPeerId);
            var peerTitle = hint.peerName || hint.persistentId;
            appState.setStatus("检测到历史节点 " + peerTitle + "，正在尝试一次重连（peerId: " + peerIdHint + "）…");
        } catch (error) {
            if (isRefreshReconnectPending(appState)) {
                handleRefreshReconnectFailure(appState, elements, error);
                return;
            }
            clearRecentNodePeerId(appState);
            appState.setStatus("历史节点重连失败：" + toErrorMessage(error) + "。已清除缓存 peerId，不再自动重连。");
        }
    }

    async function tryReconnectAllPersistedConversations(appState, elements, peerManager) {
        var conversations = appState.conversations || {};
        var allIds = Object.keys(conversations);
        if (allIds.length === 0) {
            return;
        }
        var peerMap = {};
        for (var i = 0; i < allIds.length; i += 1) {
            var id = allIds[i];
            var conversation = conversations[id];
            if (!conversation || !conversation.peerId) {
                continue;
            }
            var peerId = String(conversation.peerId).trim();
            if (!peerId) {
                continue;
            }
            if (!peerMap[peerId]) {
                peerMap[peerId] = [];
            }
            peerMap[peerId].push(id);
        }
        var peerIds = Object.keys(peerMap);
        if (peerIds.length === 0) {
            return;
        }
        appState.autoReconnectPeers = peerMap;
        try {
            await appState.ensurePeerReady();
        } catch (_error) {
            appState.autoReconnectPeers = {};
            return;
        }
        for (var j = 0; j < peerIds.length; j += 1) {
            var targetPeerId = peerIds[j];
            try {
                peerManager.connect(targetPeerId);
            } catch (error) {
                handleAutoReconnectPeerFailure(appState, elements, targetPeerId, error);
            }
        }
    }

    function handleAutoReconnectPeerFailure(appState, elements, peerId, reason) {
        var id = String(peerId || "").trim();
        if (!id || !appState.autoReconnectPeers || !appState.autoReconnectPeers[id]) {
            return;
        }
        var relatedConversations = appState.autoReconnectPeers[id] || [];
        delete appState.autoReconnectPeers[id];
        var changed = false;
        for (var i = 0; i < relatedConversations.length; i += 1) {
            var convId = relatedConversations[i];
            var conversation = appState.conversations[convId];
            if (conversation && conversation.peerId === id) {
                conversation.lastPeerId = conversation.lastPeerId || id;
                conversation.peerId = "";
                changed = true;
            }
        }
        if (changed) {
            persistChatState(appState);
            if (relatedConversations.indexOf(appState.currentConversationId) >= 0) {
                UiChat.updateSendControlsEnabledState(appState, elements);
            }
            UiChat.renderSessionList(appState, elements);
        }
        if (reason) {
            appendStatusLog(appState, "自动重连失败：" + toErrorMessage(reason) + "（peerId=" + formatPeerIdHint(id) + "）", "auto-reconnect");
        }
    }

    return {
        formatPeerIdHint: formatPeerIdHint,
        getCurrentBaseUrl: getCurrentBaseUrl,
        removePeerIdParamFromCurrentUrl: removePeerIdParamFromCurrentUrl,
        readUrlPeerIdTarget: readUrlPeerIdTarget,
        clearRefreshReconnectPending: clearRefreshReconnectPending,
        isRefreshReconnectPending: isRefreshReconnectPending,
        isRefreshReconnectPendingForPeer: isRefreshReconnectPendingForPeer,
        markRefreshReconnectPending: markRefreshReconnectPending,
        handleRefreshReconnectFailure: handleRefreshReconnectFailure,
        resolveManualReconnectTarget: resolveManualReconnectTarget,
        runManualReconnect: runManualReconnect,
        tryConnectToUrlPeerIdOnFirstLoad: tryConnectToUrlPeerIdOnFirstLoad,
        tryRefreshReconnectFromPersistedNode: tryRefreshReconnectFromPersistedNode,
        tryReconnectAllPersistedConversations: tryReconnectAllPersistedConversations,
        handleAutoReconnectPeerFailure: handleAutoReconnectPeerFailure
    };
})();

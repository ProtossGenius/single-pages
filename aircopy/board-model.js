/**
 * board-model.js - Whiteboard geometry, viewport transforms, stroke serialization, and session model.
 *
 * Depends on: utils.js, storage.js
 */

var BoardModel = (function () {
    var MIN_ZOOM = 0.2;
    var MAX_ZOOM = 10;
    var DEFAULT_BRUSH_COLOR = "#2563eb";
    var DEFAULT_BRUSH_SIZE = 12;
    var VIEWPORT_BROADCAST_DELAY_MS = 80;
    var MIN_POINT_DISTANCE_PX = 0.6;
    var SELF_FOLLOW_VALUE = "__self__";
    var LASER_TTL_MS = 1200;
    var LASER_SEND_INTERVAL_MS = 33;

    function createDefaultViewport() {
        return {
            centerX: 0,
            centerY: 0,
            zoom: 1
        };
    }

    function createEmptyBoardSession(conversationId) {
        return {
            conversationId: String(conversationId || "").trim(),
            viewport: createDefaultViewport(),
            tool: "brush",
            brushColor: DEFAULT_BRUSH_COLOR,
            brushSize: DEFAULT_BRUSH_SIZE,
            viewMode: "free",
            followParticipantId: "",
            sessionState: "idle",
            incomingInviteName: "",
            participants: {},
            liveStroke: null,
            renderQueued: false,
            viewportBroadcastTimer: null,
            laserRenderQueued: false,
            laserAutoClearTimer: null,
            laserSendAt: 0
        };
    }

    function ensureParticipant(session, participantId, name) {
        var id = String(participantId || "").trim();
        if (!session || !id) {
            return null;
        }
        if (!session.participants[id]) {
            session.participants[id] = {
                id: id,
                name: String(name || "").trim() || "匿名用户",
                strokes: [],
                strokeMap: {},
                historyDone: [],
                historyUndone: [],
                lastViewport: null,
                laser: null
            };
        } else if (name) {
            session.participants[id].name = String(name || "").trim() || session.participants[id].name;
        }
        return session.participants[id];
    }

    function getSessionState(session) {
        if (!session || !session.sessionState) {
            return "idle";
        }
        return String(session.sessionState);
    }

    function setSessionState(session, nextState) {
        if (!session) {
            return;
        }
        if (nextState !== "outgoing" && nextState !== "incoming" && nextState !== "active") {
            nextState = "idle";
        }
        session.sessionState = nextState;
        if (nextState !== "incoming") {
            session.incomingInviteName = "";
        }
    }

    function resetSessionUiState(session) {
        if (!session) {
            return;
        }
        session.liveStroke = null;
        if (session.viewportBroadcastTimer) {
            window.clearTimeout(session.viewportBroadcastTimer);
            session.viewportBroadcastTimer = null;
        }
        if (session.laserAutoClearTimer) {
            window.clearTimeout(session.laserAutoClearTimer);
            session.laserAutoClearTimer = null;
        }
        setSessionState(session, "idle");
    }

    function getLocalParticipantId(appState) {
        return String((appState && appState.localPersistentId) || "").trim() || "local:self";
    }

    function getParticipantDisplayName(session, participantId) {
        var normalized = String(participantId || "").trim();
        if (!normalized) {
            return "我";
        }
        var participant = session && session.participants ? session.participants[normalized] : null;
        return participant && participant.name ? participant.name : normalized;
    }

    function getLayerPrefs(appState, conversationId, participantId) {
        var prefs = ensureBoardConversationPrefs(appState, conversationId);
        return prefs.layers && prefs.layers[participantId]
            ? prefs.layers[participantId]
            : {
                hidden: false,
                opacity: 1,
                order: 0
            };
    }

    function getOrderedParticipants(appState, session) {
        var ids = Object.keys((session && session.participants) || {});
        var localId = getLocalParticipantId(appState);
        return ids.map(function (participantId) {
            return session.participants[participantId];
        }).sort(function (a, b) {
            var aPrefs = getLayerPrefs(appState, session.conversationId, a.id);
            var bPrefs = getLayerPrefs(appState, session.conversationId, b.id);
            if (aPrefs.order !== bPrefs.order) {
                return aPrefs.order - bPrefs.order;
            }
            if (a.id === localId) {
                return -1;
            }
            if (b.id === localId) {
                return 1;
            }
            return String(a.name || a.id).localeCompare(String(b.name || b.id), "zh-CN");
        });
    }

    function reorderLayerPrefs(appState, session, sourceParticipantId, targetParticipantId) {
        var conversationId = session && session.conversationId ? session.conversationId : "";
        var prefs = ensureBoardConversationPrefs(appState, conversationId);
        var layers = prefs.layers || {};
        var ids = Object.keys((session && session.participants) || {});
        var layerKeys = Object.keys(layers);
        for (var i = 0; i < layerKeys.length; i += 1) {
            if (ids.indexOf(layerKeys[i]) === -1) {
                ids.push(layerKeys[i]);
            }
        }
        if (ids.indexOf(sourceParticipantId) === -1) {
            ids.push(sourceParticipantId);
        }
        if (ids.indexOf(targetParticipantId) === -1) {
            ids.push(targetParticipantId);
        }
        ids.sort(function (a, b) {
            return getLayerPrefs(appState, conversationId, a).order - getLayerPrefs(appState, conversationId, b).order;
        });
        var sourceIndex = ids.indexOf(sourceParticipantId);
        var targetIndex = ids.indexOf(targetParticipantId);
        if (sourceIndex === -1 || targetIndex === -1) {
            return;
        }
        ids.splice(sourceIndex, 1);
        ids.splice(targetIndex, 0, sourceParticipantId);
        for (var index = 0; index < ids.length; index += 1) {
            setBoardLayerPrefs(appState, conversationId, ids[index], { order: index });
        }
    }

    // ── Coordinate & Geometry Transforms ──

    function clampZoom(value) {
        var numeric = Number(value);
        if (!Number.isFinite(numeric)) {
            return 1;
        }
        return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, numeric));
    }

    function cloneViewport(viewport) {
        return {
            centerX: Number(viewport && viewport.centerX) || 0,
            centerY: Number(viewport && viewport.centerY) || 0,
            zoom: clampZoom(viewport && viewport.zoom)
        };
    }

    function sanitizeViewport(rawViewport) {
        if (!rawViewport || typeof rawViewport !== "object") {
            return null;
        }
        var centerX = Number(rawViewport.centerX);
        var centerY = Number(rawViewport.centerY);
        var zoom = clampZoom(rawViewport.zoom);
        if (!Number.isFinite(centerX) || !Number.isFinite(centerY)) {
            return null;
        }
        return {
            centerX: centerX,
            centerY: centerY,
            zoom: zoom
        };
    }

    function sanitizeWorldPoint(rawPoint) {
        if (!rawPoint || typeof rawPoint !== "object") {
            return null;
        }
        var x = Number(rawPoint.x);
        var y = Number(rawPoint.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
            return null;
        }
        return { x: x, y: y };
    }

    function sanitizeBounds(rawBounds) {
        if (!rawBounds || typeof rawBounds !== "object") {
            return null;
        }
        var left = Number(rawBounds.left);
        var top = Number(rawBounds.top);
        var right = Number(rawBounds.right);
        var bottom = Number(rawBounds.bottom);
        if (!Number.isFinite(left) || !Number.isFinite(top) || !Number.isFinite(right) || !Number.isFinite(bottom)) {
            return null;
        }
        return {
            left: Math.min(left, right),
            top: Math.min(top, bottom),
            right: Math.max(left, right),
            bottom: Math.max(top, bottom)
        };
    }

    function worldToScreen(viewport, point, metrics) {
        return {
            x: (point.x - viewport.centerX) * viewport.zoom + (metrics.width / 2),
            y: (point.y - viewport.centerY) * viewport.zoom + (metrics.height / 2)
        };
    }

    function screenToWorld(metrics, viewport, clientX, clientY) {
        var rectLeft = metrics.rect ? metrics.rect.left : 0;
        var rectTop = metrics.rect ? metrics.rect.top : 0;
        var x = clientX - rectLeft;
        var y = clientY - rectTop;
        return {
            x: ((x - (metrics.width / 2)) / viewport.zoom) + viewport.centerX,
            y: ((y - (metrics.height / 2)) / viewport.zoom) + viewport.centerY
        };
    }

    function getViewportWorldBoundsFromMetrics(session, metrics) {
        if (!metrics || !session) {
            return null;
        }
        var halfWidth = metrics.width / (2 * session.viewport.zoom);
        var halfHeight = metrics.height / (2 * session.viewport.zoom);
        return {
            left: session.viewport.centerX - halfWidth,
            top: session.viewport.centerY - halfHeight,
            right: session.viewport.centerX + halfWidth,
            bottom: session.viewport.centerY + halfHeight
        };
    }

    function zoomViewportAroundPoint(viewport, anchorWorld, factor) {
        var nextZoom = clampZoom(viewport.zoom * factor);
        viewport.centerX = anchorWorld.x - (((anchorWorld.x - viewport.centerX) * viewport.zoom) / nextZoom);
        viewport.centerY = anchorWorld.y - (((anchorWorld.y - viewport.centerY) * viewport.zoom) / nextZoom);
        viewport.zoom = nextZoom;
    }

    function distanceBetweenScreenPoints(a, b) {
        var dx = (a.x || 0) - (b.x || 0);
        var dy = (a.y || 0) - (b.y || 0);
        return Math.sqrt(dx * dx + dy * dy);
    }

    function getStrokeBounds(stroke) {
        var points = stroke.points || [];
        var first = points[0] || { x: 0, y: 0 };
        var left = first.x;
        var right = first.x;
        var top = first.y;
        var bottom = first.y;
        for (var i = 1; i < points.length; i += 1) {
            left = Math.min(left, points[i].x);
            right = Math.max(right, points[i].x);
            top = Math.min(top, points[i].y);
            bottom = Math.max(bottom, points[i].y);
        }
        var pad = Math.max(0.5, Number(stroke.size || 0)) / 2;
        return {
            left: left - pad,
            top: top - pad,
            right: right + pad,
            bottom: bottom + pad
        };
    }

    function strokeIntersectsBounds(stroke, bounds) {
        if (!stroke || !bounds) {
            return false;
        }
        var bbox = getStrokeBounds(stroke);
        return Boolean(
            bbox.right >= bounds.left
            && bbox.left <= bounds.right
            && bbox.bottom >= bounds.top
            && bbox.top <= bounds.bottom
        );
    }

    // ── Stroke Serialization & History Mutations ──

    function createStrokeId() {
        if (typeof createRandomId === "function") {
            return createRandomId("s", 8);
        }
        return "s" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    }

    function serializeStroke(stroke) {
        return {
            id: stroke.id,
            participantId: stroke.participantId,
            tool: stroke.tool,
            color: stroke.color,
            size: stroke.size,
            hidden: Boolean(stroke.hidden),
            points: Array.isArray(stroke.points) ? stroke.points.map(function (point) {
                return { x: Number(point.x) || 0, y: Number(point.y) || 0 };
            }) : []
        };
    }

    function deserializeStroke(rawStroke, participantId) {
        if (!rawStroke || typeof rawStroke !== "object") {
            return null;
        }
        var id = String(rawStroke.id || "").trim();
        if (!id) {
            return null;
        }
        var size = Number(rawStroke.size);
        var tool = rawStroke.tool === "eraser" ? "eraser" : "brush";
        var points = Array.isArray(rawStroke.points) ? rawStroke.points.map(function (point) {
            return {
                x: Number(point && point.x),
                y: Number(point && point.y)
            };
        }).filter(function (point) {
            return Number.isFinite(point.x) && Number.isFinite(point.y);
        }) : [];
        if (!points.length) {
            return null;
        }
        return {
            id: id,
            participantId: String(participantId || rawStroke.participantId || "").trim(),
            tool: tool,
            color: String(rawStroke.color || DEFAULT_BRUSH_COLOR),
            size: Number.isFinite(size) && size > 0 ? size : DEFAULT_BRUSH_SIZE,
            hidden: Boolean(rawStroke.hidden),
            points: points
        };
    }

    function getLastVisibleHistoryStroke(participant) {
        if (!participant || !participant.historyDone) {
            return null;
        }
        for (var i = participant.historyDone.length - 1; i >= 0; i -= 1) {
            var stroke = participant.strokeMap[participant.historyDone[i]];
            if (stroke && !stroke.hidden) {
                return stroke;
            }
        }
        return null;
    }

    function getLastHiddenRedoStroke(participant) {
        if (!participant || !participant.historyUndone) {
            return null;
        }
        for (var i = participant.historyUndone.length - 1; i >= 0; i -= 1) {
            var stroke = participant.strokeMap[participant.historyUndone[i]];
            if (stroke && stroke.hidden) {
                return stroke;
            }
        }
        return null;
    }

    function undoParticipantStroke(participant) {
        var stroke = getLastVisibleHistoryStroke(participant);
        if (!stroke) {
            return null;
        }
        stroke.hidden = true;
        participant.historyDone = participant.historyDone.filter(function (strokeId) {
            return strokeId !== stroke.id;
        });
        participant.historyUndone.push(stroke.id);
        return stroke;
    }

    function redoParticipantStroke(participant) {
        var stroke = getLastHiddenRedoStroke(participant);
        if (!stroke) {
            return null;
        }
        stroke.hidden = false;
        participant.historyUndone = participant.historyUndone.filter(function (strokeId) {
            return strokeId !== stroke.id;
        });
        participant.historyDone.push(stroke.id);
        return stroke;
    }

    function applyStrokeVisibility(session, participantId, strokeId, hidden) {
        if (!session || !participantId || !strokeId) {
            return false;
        }
        var participant = ensureParticipant(session, participantId, "");
        var stroke = participant && participant.strokeMap[String(strokeId || "").trim()];
        if (!stroke) {
            return false;
        }
        stroke.hidden = Boolean(hidden);
        participant.historyDone = participant.historyDone.filter(function (id) {
            return id !== stroke.id;
        });
        participant.historyUndone = participant.historyUndone.filter(function (id) {
            return id !== stroke.id;
        });
        if (stroke.hidden) {
            participant.historyUndone.push(stroke.id);
        } else {
            participant.historyDone.push(stroke.id);
        }
        return true;
    }

    function applyClearVisible(session, bounds) {
        if (!session || !bounds) {
            return;
        }
        var participantIds = Object.keys(session.participants || {});
        for (var i = 0; i < participantIds.length; i += 1) {
            var participant = session.participants[participantIds[i]];
            var affectedIds = [];
            for (var j = 0; j < participant.strokes.length; j += 1) {
                var stroke = participant.strokes[j];
                if (!stroke.hidden && strokeIntersectsBounds(stroke, bounds)) {
                    stroke.hidden = true;
                    affectedIds.push(stroke.id);
                }
            }
            if (affectedIds.length) {
                participant.historyDone = participant.historyDone.filter(function (strokeId) {
                    return affectedIds.indexOf(strokeId) === -1;
                });
                participant.historyUndone = participant.historyUndone.filter(function (strokeId) {
                    return affectedIds.indexOf(strokeId) === -1;
                });
            }
        }
    }

    function applyResetSession(appState, session) {
        if (!session) {
            return;
        }
        var participantIds = Object.keys(session.participants || {});
        for (var i = 0; i < participantIds.length; i += 1) {
            var participant = session.participants[participantIds[i]];
            participant.strokes = [];
            participant.strokeMap = {};
            participant.historyDone = [];
            participant.historyUndone = [];
            participant.lastViewport = null;
            participant.laser = null;
        }
        session.liveStroke = null;
        session.viewport = createDefaultViewport();
        session.viewMode = "free";
        session.followParticipantId = "";
        if (appState && typeof setBoardConversationPrefs === "function") {
            setBoardConversationPrefs(appState, session.conversationId, {
                viewMode: "free",
                followParticipantId: "",
                layers: {}
            });
        }
    }

    return {
        MIN_ZOOM: MIN_ZOOM,
        MAX_ZOOM: MAX_ZOOM,
        DEFAULT_BRUSH_COLOR: DEFAULT_BRUSH_COLOR,
        DEFAULT_BRUSH_SIZE: DEFAULT_BRUSH_SIZE,
        VIEWPORT_BROADCAST_DELAY_MS: VIEWPORT_BROADCAST_DELAY_MS,
        MIN_POINT_DISTANCE_PX: MIN_POINT_DISTANCE_PX,
        SELF_FOLLOW_VALUE: SELF_FOLLOW_VALUE,
        LASER_TTL_MS: LASER_TTL_MS,
        LASER_SEND_INTERVAL_MS: LASER_SEND_INTERVAL_MS,
        createDefaultViewport: createDefaultViewport,
        createEmptyBoardSession: createEmptyBoardSession,
        ensureParticipant: ensureParticipant,
        getSessionState: getSessionState,
        setSessionState: setSessionState,
        resetSessionUiState: resetSessionUiState,
        getLocalParticipantId: getLocalParticipantId,
        getParticipantDisplayName: getParticipantDisplayName,
        getLayerPrefs: getLayerPrefs,
        getOrderedParticipants: getOrderedParticipants,
        reorderLayerPrefs: reorderLayerPrefs,
        clampZoom: clampZoom,
        cloneViewport: cloneViewport,
        sanitizeViewport: sanitizeViewport,
        sanitizeWorldPoint: sanitizeWorldPoint,
        sanitizeBounds: sanitizeBounds,
        worldToScreen: worldToScreen,
        screenToWorld: screenToWorld,
        getViewportWorldBoundsFromMetrics: getViewportWorldBoundsFromMetrics,
        zoomViewportAroundPoint: zoomViewportAroundPoint,
        distanceBetweenScreenPoints: distanceBetweenScreenPoints,
        getStrokeBounds: getStrokeBounds,
        strokeIntersectsBounds: strokeIntersectsBounds,
        createStrokeId: createStrokeId,
        serializeStroke: serializeStroke,
        deserializeStroke: deserializeStroke,
        getLastVisibleHistoryStroke: getLastVisibleHistoryStroke,
        getLastHiddenRedoStroke: getLastHiddenRedoStroke,
        undoParticipantStroke: undoParticipantStroke,
        redoParticipantStroke: redoParticipantStroke,
        applyStrokeVisibility: applyStrokeVisibility,
        applyClearVisible: applyClearVisible,
        applyResetSession: applyResetSession
    };
})();

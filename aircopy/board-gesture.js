/**
 * board-gesture.js - Whiteboard pointer/pinch/wheel gestures, iPad viewport lock,
 * fullscreen/PWA guard, and layer list drag-and-drop reordering.
 *
 * Depends on: board-model.js, board-renderer.js
 */

var BoardGesture = (function () {
    function createPointerState() {
        return {
            pointers: {},
            gestureMode: "",
            drawPointerId: null,
            panPointerId: null,
            lastScreenPoint: null,
            pinchBaseDistance: 0,
            pinchBaseViewport: null,
            pinchBaseCenterWorld: null,
            pinchBaseScreenCenter: null
        };
    }

    // ── Fullscreen & PWA Pseudo-Fullscreen ──

    function getNativeFullscreenElement() {
        if (document.fullscreenElement) {
            return document.fullscreenElement;
        }
        if (document.webkitFullscreenElement) {
            return document.webkitFullscreenElement;
        }
        return null;
    }

    function shouldUseFullscreenGuard() {
        var touchCapable = Boolean(
            (typeof navigator !== "undefined" && navigator.maxTouchPoints > 0)
            || (typeof window !== "undefined" && window.matchMedia && window.matchMedia("(pointer: coarse)").matches)
        );
        if (!touchCapable) {
            return false;
        }
        var ua = typeof navigator !== "undefined" ? String(navigator.userAgent || "") : "";
        return /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && touchCapable);
    }

    function isStandaloneDisplayMode() {
        var navigatorStandalone = typeof navigator !== "undefined" && navigator.standalone === true;
        var mediaStandalone = typeof window !== "undefined"
            && window.matchMedia
            && window.matchMedia("(display-mode: standalone)").matches;
        return Boolean(navigatorStandalone || mediaStandalone);
    }

    function canUseInstalledAppFullscreen(target) {
        return Boolean(target && shouldUseFullscreenGuard() && isStandaloneDisplayMode());
    }

    function canUseNativeFullscreen(target) {
        return Boolean(
            target
            && typeof target.requestFullscreen === "function"
            && document
            && document.fullscreenEnabled !== false
        );
    }

    function supportsFullscreen(target) {
        return canUseNativeFullscreen(target) || canUseInstalledAppFullscreen(target);
    }

    function isFullscreenActive(elements) {
        if (!elements || !elements.boardModal) {
            return false;
        }
        if (elements.boardModal.classList.contains("board-modal-pseudo-fullscreen")) {
            return true;
        }
        var active = getNativeFullscreenElement();
        return Boolean(active && (active === elements.boardModal || elements.boardModal.contains(active)));
    }

    function getMobileBrowserLabel() {
        var ua = typeof navigator !== "undefined" ? String(navigator.userAgent || "") : "";
        if (/CriOS/i.test(ua)) { return "Chrome"; }
        if (/FxiOS/i.test(ua)) { return "Firefox"; }
        if (/EdgiOS/i.test(ua)) { return "Edge"; }
        if (/Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS/i.test(ua)) { return "Safari"; }
        return "当前浏览器";
    }

    function setPseudoFullscreen(appState, elements, active) {
        var enabled = Boolean(active);
        if (appState && appState.boardUi) {
            appState.boardUi.pseudoFullscreen = enabled;
        }
        if (!elements || !elements.boardModal) {
            return;
        }
        elements.boardModal.classList.toggle("board-modal-pseudo-fullscreen", enabled);
        if (document && document.documentElement) {
            document.documentElement.classList.toggle("board-pseudo-fullscreen", enabled);
        }
        if (document && document.body) {
            document.body.classList.toggle("board-pseudo-fullscreen", enabled);
        }
    }

    function updateFullscreenHint(elements) {
        if (!elements || !elements.boardFullscreenHint) {
            return;
        }
        var showHint = shouldUseFullscreenGuard();
        elements.boardFullscreenHint.classList.toggle("hidden", !showHint);
        if (!showHint) {
            elements.boardFullscreenHint.textContent = "";
            return;
        }
        if (canUseInstalledAppFullscreen(elements.boardModal)) {
            elements.boardFullscreenHint.textContent = isFullscreenActive(elements)
                ? "当前已从主屏幕 App 模式运行；若退出全屏，按钮会按真实状态自动恢复。"
                : "已处于主屏幕 App 模式；此时全屏不会受 Safari 标签页手势干扰。";
            return;
        }
        var browserLabel = getMobileBrowserLabel();
        if (browserLabel !== "Safari") {
            elements.boardFullscreenHint.textContent = "你当前在 iPad " + browserLabel + " 中；这里看不到主屏幕独立启动。若要规避全屏上扫/下扫退出，请改用 Safari 打开本页，再点“分享”→“添加到主屏幕”，然后从主屏幕启动 AirCopy。";
            return;
        }
        elements.boardFullscreenHint.textContent = "若要规避 iPad 上扫/下扫导致的全屏退出，请在 Safari 里点“分享”→“添加到主屏幕”，再从主屏幕打开 AirCopy 后使用全屏。";
    }

    function syncFullscreenButton(elements) {
        if (!elements || !elements.boardFullscreenToggle) {
            return;
        }
        var canFullscreen = supportsFullscreen(elements.boardModal);
        elements.boardFullscreenToggle.classList.toggle("hidden", !canFullscreen);
        elements.boardFullscreenToggle.textContent = isFullscreenActive(elements) ? "退出全屏" : "全屏";
        updateFullscreenHint(elements);
    }

    async function toggleFullscreen(appState, elements, requestRenderFn) {
        if (!elements || !elements.boardModal || !supportsFullscreen(elements.boardModal)) {
            return;
        }
        if (isFullscreenActive(elements)) {
            appState.boardUi.fullscreenRequested = false;
            setPseudoFullscreen(appState, elements, false);
            if (getNativeFullscreenElement() && document.exitFullscreen) {
                await document.exitFullscreen();
            }
            return;
        }
        appState.boardUi.fullscreenRequested = true;
        if (canUseInstalledAppFullscreen(elements.boardModal)) {
            setPseudoFullscreen(appState, elements, true);
            syncFullscreenButton(elements);
            if (typeof requestRenderFn === "function") {
                requestRenderFn();
            }
            return;
        }
        if (canUseNativeFullscreen(elements.boardModal)) {
            try {
                await elements.boardModal.requestFullscreen();
                return;
            } catch (error) {
                appState.boardUi.fullscreenRequested = false;
                throw error;
            }
        }
    }

    function onFullscreenChanged(appState, elements, requestRenderFn) {
        if (getNativeFullscreenElement()) {
            setPseudoFullscreen(appState, elements, false);
        } else if (
            appState.boardModalOpen
            && appState.boardUi
            && appState.boardUi.fullscreenRequested
            && canUseInstalledAppFullscreen(elements.boardModal)
        ) {
            setPseudoFullscreen(appState, elements, true);
        }
        syncFullscreenButton(elements);
        if (typeof requestRenderFn === "function") {
            requestRenderFn();
        }
    }

    // ── iPad / Touch Viewport & Selection Lock ──

    function getViewportMetaElement() {
        return document.querySelector('meta[name="viewport"]');
    }

    function clearDocumentSelection() {
        if (!window.getSelection) {
            return;
        }
        var selection = window.getSelection();
        if (selection && typeof selection.removeAllRanges === "function" && String(selection).length > 0) {
            selection.removeAllRanges();
        }
    }

    function suppressCanvasNativeUi(appState, event) {
        if (!appState || !appState.boardModalOpen || !event || event.cancelable === false) {
            return;
        }
        event.preventDefault();
    }

    function lockBoardViewportGestures(appState) {
        if (!appState || !appState.boardUi || appState.boardUi.viewportLockActive) {
            return;
        }
        var viewportMeta = getViewportMetaElement();
        appState.boardUi.viewportMetaElement = viewportMeta || null;
        appState.boardUi.viewportMetaOriginal = viewportMeta ? String(viewportMeta.getAttribute("content") || "") : "";
        if (viewportMeta) {
            viewportMeta.setAttribute("content", "width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover");
        }
        var blockGesture = function (event) {
            if (!appState.boardModalOpen || !event || !event.cancelable) { return; }
            event.preventDefault();
        };
        var blockBoardPinch = function (event) {
            if (!appState.boardModalOpen || !event || !event.cancelable) { return; }
            var target = event.target;
            if (!(target instanceof HTMLElement) || !target.closest("#board-modal")) { return; }
            if (event.touches && event.touches.length >= 2) {
                event.preventDefault();
            }
        };
        var blockSelection = function (event) {
            if (!appState.boardModalOpen || !event || !event.cancelable) { return; }
            event.preventDefault();
        };
        var clearSelection = function () {
            if (!appState.boardModalOpen) { return; }
            clearDocumentSelection();
        };
        var blockBoardContextMenu = function (event) {
            if (!appState.boardModalOpen || !event || !event.cancelable) { return; }
            var target = event.target;
            if (!(target instanceof HTMLElement) || !target.closest("#board-modal")) { return; }
            event.preventDefault();
        };
        var blockBoardDblClick = function (event) {
            if (!appState.boardModalOpen || !event) { return; }
            var target = event.target;
            if (!(target instanceof HTMLElement) || !target.closest("#board-modal")) { return; }
            if (event.cancelable) {
                event.preventDefault();
            }
            event.stopPropagation();
        };

        clearDocumentSelection();
        if (document && document.documentElement) {
            document.documentElement.classList.add("board-interaction-lock");
        }
        if (document && document.body) {
            document.body.classList.add("board-interaction-lock");
        }
        document.addEventListener("gesturestart", blockGesture, { passive: false });
        document.addEventListener("gesturechange", blockGesture, { passive: false });
        document.addEventListener("gestureend", blockGesture, { passive: false });
        document.addEventListener("touchmove", blockBoardPinch, { passive: false });
        document.addEventListener("selectstart", blockSelection, true);
        document.addEventListener("selectionchange", clearSelection, true);
        document.addEventListener("contextmenu", blockBoardContextMenu, true);
        document.addEventListener("dblclick", blockBoardDblClick, true);
        appState.boardUi.viewportLockHandlers = {
            blockGesture: blockGesture,
            blockBoardPinch: blockBoardPinch,
            blockSelection: blockSelection,
            clearSelection: clearSelection,
            blockBoardContextMenu: blockBoardContextMenu,
            blockBoardDblClick: blockBoardDblClick
        };
        appState.boardUi.viewportLockActive = true;
    }

    function unlockBoardViewportGestures(appState) {
        if (!appState || !appState.boardUi || !appState.boardUi.viewportLockActive) {
            return;
        }
        var handlers = appState.boardUi.viewportLockHandlers || null;
        if (handlers) {
            document.removeEventListener("gesturestart", handlers.blockGesture, { passive: false });
            document.removeEventListener("gesturechange", handlers.blockGesture, { passive: false });
            document.removeEventListener("gestureend", handlers.blockGesture, { passive: false });
            document.removeEventListener("touchmove", handlers.blockBoardPinch, { passive: false });
            document.removeEventListener("selectstart", handlers.blockSelection, true);
            document.removeEventListener("selectionchange", handlers.clearSelection, true);
            document.removeEventListener("contextmenu", handlers.blockBoardContextMenu, true);
            document.removeEventListener("dblclick", handlers.blockBoardDblClick, true);
        }
        var viewportMeta = appState.boardUi.viewportMetaElement || getViewportMetaElement();
        if (viewportMeta && typeof appState.boardUi.viewportMetaOriginal === "string") {
            viewportMeta.setAttribute("content", appState.boardUi.viewportMetaOriginal || "width=device-width, initial-scale=1.0");
        }
        clearDocumentSelection();
        if (document && document.documentElement) {
            document.documentElement.classList.remove("board-interaction-lock");
        }
        if (document && document.body) {
            document.body.classList.remove("board-interaction-lock");
        }
        appState.boardUi.viewportLockHandlers = null;
        appState.boardUi.viewportMetaElement = null;
        appState.boardUi.viewportMetaOriginal = "";
        appState.boardUi.viewportLockActive = false;
    }

    // ── Layer Drag & Drop (Desktop + Touch Long-Press) ──

    function canUseDesktopLayerDrag() {
        return Boolean(window.matchMedia && window.matchMedia("(hover: hover) and (pointer: fine)").matches);
    }

    function clearTouchLayerDrag(appState) {
        if (!appState || !appState.boardUi) {
            return;
        }
        if (appState.boardUi.touchDragTimer) {
            window.clearTimeout(appState.boardUi.touchDragTimer);
            appState.boardUi.touchDragTimer = null;
        }
        appState.boardUi.touchDragPending = null;
        var touchDragState = appState.boardUi.touchDragState;
        if (touchDragState && touchDragState.row) {
            touchDragState.row.classList.remove("dragging");
            touchDragState.row.classList.remove("touch-dragging");
            touchDragState.row.style.transform = "";
            touchDragState.row.style.pointerEvents = "";
        }
        if (touchDragState && touchDragState.targetRow) {
            touchDragState.targetRow.classList.remove("drag-over");
        }
        appState.boardUi.touchDragState = null;
    }

    function startTouchLayerDrag(appState, row, pointerId, startX, startY) {
        if (!(row instanceof HTMLElement)) {
            return;
        }
        clearTouchLayerDrag(appState);
        var pid = String(row.dataset.participantId || "").trim();
        appState.boardUi.touchDragState = {
            participantId: pid,
            pointerId: pointerId,
            row: row,
            startX: startX,
            startY: startY,
            lastX: startX,
            lastY: startY,
            targetParticipantId: pid,
            targetRow: row
        };
        appState.boardUi.touchDragPending = null;
        row.classList.add("dragging");
        row.classList.add("touch-dragging");
        row.style.pointerEvents = "none";
    }

    function updateTouchDragTarget(touchDragState, clientX, clientY) {
        if (!touchDragState) {
            return;
        }
        if (touchDragState.targetRow) {
            touchDragState.targetRow.classList.remove("drag-over");
        }
        var element = document.elementFromPoint(clientX, clientY);
        var row = element && element.closest ? element.closest(".board-layer-row") : null;
        if (!(row instanceof HTMLElement)) {
            touchDragState.targetParticipantId = touchDragState.participantId;
            touchDragState.targetRow = null;
            return;
        }
        row.classList.add("drag-over");
        touchDragState.targetRow = row;
        touchDragState.targetParticipantId = String(row.dataset.participantId || touchDragState.participantId || "").trim();
    }

    function bindLayerRowDrag(row, appState, session, allowDrag, onReordered) {
        if (allowDrag) {
            row.addEventListener("dragstart", function (event) {
                var target = event.currentTarget;
                if (!(target instanceof HTMLElement)) { return; }
                appState.boardUi.dragParticipantId = String(target.dataset.participantId || "").trim();
                target.classList.add("dragging");
                if (event.dataTransfer) {
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData("text/plain", appState.boardUi.dragParticipantId);
                }
            });
            row.addEventListener("dragover", function (event) {
                event.preventDefault();
                if (event.currentTarget instanceof HTMLElement) {
                    event.currentTarget.classList.add("drag-over");
                }
            });
            row.addEventListener("dragleave", function (event) {
                if (event.currentTarget instanceof HTMLElement) {
                    event.currentTarget.classList.remove("drag-over");
                }
            });
            row.addEventListener("drop", function (event) {
                event.preventDefault();
                var target = event.currentTarget;
                if (!(target instanceof HTMLElement)) { return; }
                target.classList.remove("drag-over");
                var targetId = String(target.dataset.participantId || "").trim();
                var sourceId = String(appState.boardUi.dragParticipantId || "").trim();
                if (!sourceId || !targetId || sourceId === targetId) { return; }
                BoardModel.reorderLayerPrefs(appState, session, sourceId, targetId);
                onReordered();
            });
            row.addEventListener("dragend", function (event) {
                if (event.currentTarget instanceof HTMLElement) {
                    event.currentTarget.classList.remove("dragging");
                    event.currentTarget.classList.remove("drag-over");
                }
            });
        }

        row.addEventListener("pointerdown", function (event) {
            if (event.pointerType !== "touch") { return; }
            var currentRow = event.currentTarget;
            var target = event.target;
            if (!(currentRow instanceof HTMLElement) || !(target instanceof HTMLElement)) { return; }
            if (target.closest("input, button")) { return; }
            clearTouchLayerDrag(appState);
            appState.boardUi.touchDragPending = {
                pointerId: event.pointerId,
                startX: event.clientX,
                startY: event.clientY
            };
            appState.boardUi.touchDragTimer = window.setTimeout(function () {
                startTouchLayerDrag(appState, currentRow, event.pointerId, event.clientX, event.clientY);
            }, 380);
        });

        row.addEventListener("pointermove", function (event) {
            if (event.pointerType !== "touch") { return; }
            var touchDragState = appState.boardUi && appState.boardUi.touchDragState ? appState.boardUi.touchDragState : null;
            if (!touchDragState) {
                if (
                    appState.boardUi
                    && appState.boardUi.touchDragTimer
                    && appState.boardUi.touchDragPending
                    && appState.boardUi.touchDragPending.pointerId === event.pointerId
                ) {
                    var moved = BoardModel.distanceBetweenScreenPoints(
                        { x: appState.boardUi.touchDragPending.startX, y: appState.boardUi.touchDragPending.startY },
                        { x: event.clientX, y: event.clientY }
                    );
                    if (moved > 10) {
                        clearTouchLayerDrag(appState);
                    }
                }
                return;
            }
            if (touchDragState.pointerId !== event.pointerId) { return; }
            event.preventDefault();
            touchDragState.lastX = event.clientX;
            touchDragState.lastY = event.clientY;
            if (touchDragState.row) {
                touchDragState.row.style.transform = "translateY(" + (event.clientY - touchDragState.startY) + "px)";
            }
            updateTouchDragTarget(touchDragState, event.clientX, event.clientY);
        });

        var onTouchEnd = function (event) {
            if (event.pointerType !== "touch") { return; }
            if (appState.boardUi && appState.boardUi.touchDragTimer) {
                window.clearTimeout(appState.boardUi.touchDragTimer);
                appState.boardUi.touchDragTimer = null;
            }
            var touchDragState = appState.boardUi && appState.boardUi.touchDragState ? appState.boardUi.touchDragState : null;
            if (!touchDragState || touchDragState.pointerId !== event.pointerId) { return; }
            var sourceId = String(touchDragState.participantId || "").trim();
            var targetId = String(touchDragState.targetParticipantId || "").trim();
            clearTouchLayerDrag(appState);
            if (!sourceId || !targetId || sourceId === targetId) {
                onReordered(false);
                return;
            }
            BoardModel.reorderLayerPrefs(appState, session, sourceId, targetId);
            onReordered(true);
        };
        row.addEventListener("pointerup", onTouchEnd);
        row.addEventListener("pointercancel", onTouchEnd);
    }

    // ── Canvas Pointer / Pinch / Wheel Gestures ──

    function shouldUsePanGesture(event, session) {
        if (session.tool === "pan") {
            return true;
        }
        if (event.pointerType === "touch") {
            return false;
        }
        return event.button === 2 || Boolean(event.ctrlKey);
    }

    function updatePointerRecord(pointerState, event, session, metrics) {
        pointerState.pointers[event.pointerId] = {
            x: event.clientX,
            y: event.clientY,
            world: BoardModel.screenToWorld(metrics, session.viewport, event.clientX, event.clientY)
        };
    }

    function startPinchGesture(pointerState, session, metrics) {
        var pointers = Object.keys(pointerState.pointers).slice(0, 2).map(function (pointerId) {
            return pointerState.pointers[pointerId];
        });
        if (pointers.length < 2) {
            return;
        }
        pointerState.gestureMode = "pinch";
        pointerState.panPointerId = null;
        pointerState.drawPointerId = null;
        pointerState.lastScreenPoint = null;
        pointerState.pinchBaseDistance = BoardModel.distanceBetweenScreenPoints(pointers[0], pointers[1]);
        pointerState.pinchBaseViewport = BoardModel.cloneViewport(session.viewport);
        pointerState.pinchBaseScreenCenter = {
            x: (pointers[0].x + pointers[1].x) / 2,
            y: (pointers[0].y + pointers[1].y) / 2
        };
        pointerState.pinchBaseCenterWorld = BoardModel.screenToWorld(
            metrics,
            session.viewport,
            pointerState.pinchBaseScreenCenter.x,
            pointerState.pinchBaseScreenCenter.y
        );
    }

    function updatePinchGesture(pointerState, session, metrics) {
        var pointers = Object.keys(pointerState.pointers).slice(0, 2).map(function (pointerId) {
            return pointerState.pointers[pointerId];
        });
        if (pointers.length < 2 || !pointerState.pinchBaseViewport || !pointerState.pinchBaseCenterWorld) {
            return;
        }
        var currentCenter = {
            x: (pointers[0].x + pointers[1].x) / 2,
            y: (pointers[0].y + pointers[1].y) / 2
        };
        var currentDistance = Math.max(1, BoardModel.distanceBetweenScreenPoints(pointers[0], pointers[1]));
        var scale = currentDistance / Math.max(1, pointerState.pinchBaseDistance);
        var newZoom = BoardModel.clampZoom(pointerState.pinchBaseViewport.zoom * scale);
        session.viewport.zoom = newZoom;
        session.viewport.centerX = pointerState.pinchBaseCenterWorld.x - ((currentCenter.x - metrics.width / 2) / newZoom);
        session.viewport.centerY = pointerState.pinchBaseCenterWorld.y - ((currentCenter.y - metrics.height / 2) / newZoom);
    }

    function appendPointToLiveStroke(stroke, point, zoom) {
        if (!stroke || !point) {
            return;
        }
        var points = stroke.points || [];
        if (!points.length) {
            points.push(point);
            return;
        }
        var last = points[points.length - 1];
        var dx = (point.x - last.x) * zoom;
        var dy = (point.y - last.y) * zoom;
        if (Math.sqrt(dx * dx + dy * dy) < BoardModel.MIN_POINT_DISTANCE_PX) {
            return;
        }
        points.push(point);
    }

    function handlePointerDown(event, appState, elements, session, hooks) {
        if (!appState.boardModalOpen) {
            return;
        }
        if (event && event.cancelable) {
            event.preventDefault();
        }
        var metrics = BoardRenderer.getCanvasMetrics(elements);
        if (!session || !metrics) {
            return;
        }
        var pointerState = appState.boardPointerState || createPointerState();
        appState.boardPointerState = pointerState;
        updatePointerRecord(pointerState, event, session, metrics);

        if (elements.boardCanvas && typeof elements.boardCanvas.setPointerCapture === "function") {
            try {
                elements.boardCanvas.setPointerCapture(event.pointerId);
            } catch (_error) {}
        }

        if (Object.keys(pointerState.pointers).length >= 2) {
            hooks.onBeforePinch(session);
            startPinchGesture(pointerState, session, metrics);
            return;
        }

        if (shouldUsePanGesture(event, session)) {
            if (session.viewMode === "follow") {
                hooks.exitFollowMode(session);
            }
            pointerState.gestureMode = "pan";
            pointerState.panPointerId = event.pointerId;
            pointerState.lastScreenPoint = { x: event.clientX, y: event.clientY };
            return;
        }

        if (session.tool === "laser") {
            pointerState.gestureMode = "laser";
            pointerState.drawPointerId = event.pointerId;
            hooks.updateLaser(
                session,
                BoardModel.screenToWorld(metrics, session.viewport, event.clientX, event.clientY),
                true,
                true
            );
            return;
        }

        pointerState.gestureMode = "draw";
        pointerState.drawPointerId = event.pointerId;
        hooks.startStroke(session, BoardModel.screenToWorld(metrics, session.viewport, event.clientX, event.clientY));
        hooks.requestRender(session);
    }

    function handlePointerMove(event, appState, elements, session, hooks) {
        if (!appState.boardModalOpen) {
            return;
        }
        var metrics = BoardRenderer.getCanvasMetrics(elements);
        if (!session || !metrics) {
            return;
        }
        var pointerState = appState.boardPointerState || createPointerState();
        appState.boardPointerState = pointerState;
        updatePointerRecord(pointerState, event, session, metrics);

        if (pointerState.gestureMode === "pinch" && Object.keys(pointerState.pointers).length >= 2) {
            event.preventDefault();
            updatePinchGesture(pointerState, session, metrics);
            hooks.onViewportChanged(session);
            return;
        }

        if (pointerState.gestureMode === "pan" && pointerState.panPointerId === event.pointerId) {
            event.preventDefault();
            if (!pointerState.lastScreenPoint) {
                pointerState.lastScreenPoint = { x: event.clientX, y: event.clientY };
            }
            var dx = event.clientX - pointerState.lastScreenPoint.x;
            var dy = event.clientY - pointerState.lastScreenPoint.y;
            pointerState.lastScreenPoint = { x: event.clientX, y: event.clientY };
            session.viewport.centerX -= dx / session.viewport.zoom;
            session.viewport.centerY -= dy / session.viewport.zoom;
            hooks.onViewportChanged(session);
            return;
        }

        if (pointerState.gestureMode === "laser" && pointerState.drawPointerId === event.pointerId) {
            event.preventDefault();
            hooks.updateLaser(
                session,
                BoardModel.screenToWorld(metrics, session.viewport, event.clientX, event.clientY),
                true,
                false
            );
            return;
        }

        if (pointerState.gestureMode === "draw" && pointerState.drawPointerId === event.pointerId && session.liveStroke) {
            event.preventDefault();
            appendPointToLiveStroke(
                session.liveStroke,
                BoardModel.screenToWorld(metrics, session.viewport, event.clientX, event.clientY),
                session.viewport.zoom
            );
            hooks.requestRender(session);
        }
    }

    function handlePointerUp(event, appState, elements, session, hooks) {
        if (!appState.boardModalOpen || !session) {
            return;
        }
        var pointerState = appState.boardPointerState || createPointerState();
        appState.boardPointerState = pointerState;

        if (pointerState.gestureMode === "laser" && pointerState.drawPointerId === event.pointerId) {
            var laserMetrics = BoardRenderer.getCanvasMetrics(elements);
            var point = laserMetrics ? BoardModel.screenToWorld(laserMetrics, session.viewport, event.clientX, event.clientY) : null;
            hooks.updateLaser(session, point, false, true);
        }

        if (pointerState.gestureMode === "draw" && pointerState.drawPointerId === event.pointerId && session.liveStroke) {
            var metrics = BoardRenderer.getCanvasMetrics(elements);
            if (metrics) {
                appendPointToLiveStroke(
                    session.liveStroke,
                    BoardModel.screenToWorld(metrics, session.viewport, event.clientX, event.clientY),
                    session.viewport.zoom
                );
            }
            hooks.finalizeStroke(session, true);
        }

        if (pointerState.panPointerId === event.pointerId) {
            pointerState.panPointerId = null;
            pointerState.lastScreenPoint = null;
        }
        if (pointerState.drawPointerId === event.pointerId) {
            pointerState.drawPointerId = null;
        }
        delete pointerState.pointers[event.pointerId];
        if (Object.keys(pointerState.pointers).length < 2 && pointerState.gestureMode === "pinch") {
            pointerState.gestureMode = "";
            pointerState.pinchBaseDistance = 0;
            pointerState.pinchBaseViewport = null;
        } else if (!pointerState.panPointerId && !pointerState.drawPointerId) {
            pointerState.gestureMode = "";
        }

        if (elements.boardCanvas && typeof elements.boardCanvas.releasePointerCapture === "function") {
            try {
                elements.boardCanvas.releasePointerCapture(event.pointerId);
            } catch (_error) {}
        }
    }

    function handleWheel(event, appState, elements, session, hooks) {
        if (!appState.boardModalOpen) {
            return;
        }
        event.preventDefault();
        var metrics = BoardRenderer.getCanvasMetrics(elements);
        if (!session || !metrics) {
            return;
        }
        if (session.viewMode === "follow") {
            hooks.exitFollowMode(session);
        }
        var anchor = BoardModel.screenToWorld(metrics, session.viewport, event.clientX, event.clientY);
        var factor = event.deltaY < 0 ? 1.12 : (1 / 1.12);
        BoardModel.zoomViewportAroundPoint(session.viewport, anchor, factor);
        hooks.onViewportChanged(session);
    }

    return {
        createPointerState: createPointerState,
        supportsFullscreen: supportsFullscreen,
        isFullscreenActive: isFullscreenActive,
        getNativeFullscreenElement: getNativeFullscreenElement,
        setPseudoFullscreen: setPseudoFullscreen,
        syncFullscreenButton: syncFullscreenButton,
        toggleFullscreen: toggleFullscreen,
        onFullscreenChanged: onFullscreenChanged,
        suppressCanvasNativeUi: suppressCanvasNativeUi,
        lockBoardViewportGestures: lockBoardViewportGestures,
        unlockBoardViewportGestures: unlockBoardViewportGestures,
        canUseDesktopLayerDrag: canUseDesktopLayerDrag,
        clearTouchLayerDrag: clearTouchLayerDrag,
        bindLayerRowDrag: bindLayerRowDrag,
        handlePointerDown: handlePointerDown,
        handlePointerMove: handlePointerMove,
        handlePointerUp: handlePointerUp,
        handleWheel: handleWheel
    };
})();

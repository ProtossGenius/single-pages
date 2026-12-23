/**
 * board-renderer.js - Canvas sizing, offscreen layer compositing, grid, strokes, and laser overlay rendering.
 *
 * Depends on: board-model.js
 */

var BoardRenderer = (function () {
    var layerBufferCanvas = null;
    var layerBufferCtx = null;

    function getOffscreenLayerContext(pixelWidth, pixelHeight) {
        if (!layerBufferCanvas) {
            layerBufferCanvas = document.createElement("canvas");
            layerBufferCtx = layerBufferCanvas.getContext("2d");
        }
        if (layerBufferCanvas.width !== pixelWidth) {
            layerBufferCanvas.width = pixelWidth;
        }
        if (layerBufferCanvas.height !== pixelHeight) {
            layerBufferCanvas.height = pixelHeight;
        }
        return {
            canvas: layerBufferCanvas,
            ctx: layerBufferCtx
        };
    }

    function resizeCanvasElement(canvas, width, height, dpr) {
        if (!canvas) {
            return;
        }
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
        canvas.style.width = width + "px";
        canvas.style.height = height + "px";
    }

    function resizeBoardCanvas(elements) {
        if (!elements || !elements.boardCanvas || !elements.boardStage) {
            return;
        }
        var rect = elements.boardStage.getBoundingClientRect();
        var width = Math.max(320, Math.round(rect.width || 0));
        var height = Math.max(240, Math.round(rect.height || 0));
        var dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
        resizeCanvasElement(elements.boardCanvas, width, height, dpr);
        if (elements.boardLaserCanvas) {
            resizeCanvasElement(elements.boardLaserCanvas, width, height, dpr);
        }
    }

    function getCanvasMetrics(elements) {
        if (!elements || !elements.boardCanvas) {
            return null;
        }
        var rect = elements.boardCanvas.getBoundingClientRect();
        var width = Math.max(1, rect.width || parseFloat(elements.boardCanvas.style.width) || 1);
        var height = Math.max(1, rect.height || parseFloat(elements.boardCanvas.style.height) || 1);
        var dpr = width > 0 ? (elements.boardCanvas.width / width) : 1;
        return {
            rect: rect,
            width: width,
            height: height,
            dpr: Math.max(1, dpr || 1)
        };
    }

    function isRemoteScreenBackgroundActive(appState, elements) {
        return Boolean(
            appState
            && appState.remoteMediaSourceMode === "screen"
            && elements
            && elements.remoteVideo
            && elements.remoteVideo.srcObject
            && elements.remoteVideo.readyState >= 2
        );
    }

    function renderBoard(appState, elements, session) {
        if (!appState.boardModalOpen || !session || !elements || !elements.boardCanvas) {
            return;
        }
        var metrics = getCanvasMetrics(elements);
        if (!metrics) {
            return;
        }
        var canvas = elements.boardCanvas;
        var ctx = canvas.getContext("2d");
        if (!ctx) {
            return;
        }
        ctx.setTransform(metrics.dpr, 0, 0, metrics.dpr, 0, 0);
        ctx.clearRect(0, 0, metrics.width, metrics.height);
        drawBoardBackground(ctx, appState, elements, session, metrics);

        var ordered = BoardModel.getOrderedParticipants(appState, session);
        var offscreen = getOffscreenLayerContext(canvas.width, canvas.height);
        if (!offscreen.ctx) {
            return;
        }
        for (var i = 0; i < ordered.length; i += 1) {
            var participant = ordered[i];
            var layerPrefs = BoardModel.getLayerPrefs(appState, session.conversationId, participant.id);
            if (layerPrefs.hidden) {
                continue;
            }
            renderParticipantLayer(offscreen.ctx, participant, session.liveStroke, session.viewport, metrics);
            ctx.save();
            ctx.globalAlpha = layerPrefs.opacity;
            ctx.drawImage(offscreen.canvas, 0, 0, metrics.width, metrics.height);
            ctx.restore();
        }
    }

    function renderLaserOverlay(appState, elements, session, metrics) {
        if (!appState.boardModalOpen || !session || !elements || !elements.boardLaserCanvas || !metrics) {
            return;
        }
        var ctx = elements.boardLaserCanvas.getContext("2d");
        if (!ctx) {
            return;
        }
        ctx.setTransform(metrics.dpr, 0, 0, metrics.dpr, 0, 0);
        ctx.clearRect(0, 0, metrics.width, metrics.height);

        var now = Date.now();
        var ordered = BoardModel.getOrderedParticipants(appState, session);
        for (var i = 0; i < ordered.length; i += 1) {
            var participant = ordered[i];
            var laser = participant && participant.laser ? participant.laser : null;
            if (!laser || !laser.point || typeof laser.point !== "object") {
                continue;
            }
            var updatedAt = Number(laser.updatedAt) || 0;
            var age = now - updatedAt;
            if (age > BoardModel.LASER_TTL_MS) {
                continue;
            }
            var alpha = Math.max(0, 1 - (age / BoardModel.LASER_TTL_MS));
            if (alpha <= 0) {
                continue;
            }

            var screen = BoardModel.worldToScreen(session.viewport, laser.point, metrics);
            ctx.save();
            ctx.globalAlpha = 0.95 * alpha;
            ctx.fillStyle = "rgba(239, 68, 68, 1)";
            ctx.shadowColor = "rgba(239, 68, 68, 1)";
            ctx.shadowBlur = 12 * alpha;
            ctx.beginPath();
            ctx.arc(screen.x, screen.y, 6, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
        }
    }

    function getNextLaserExpiryDelayMs(session) {
        if (!session || !session.participants) {
            return 0;
        }
        var now = Date.now();
        var ids = Object.keys(session.participants);
        var min = Infinity;
        for (var i = 0; i < ids.length; i += 1) {
            var participant = session.participants[ids[i]];
            var laser = participant && participant.laser ? participant.laser : null;
            if (!laser) {
                continue;
            }
            var updatedAt = Number(laser.updatedAt) || 0;
            if (!updatedAt) {
                continue;
            }
            var remaining = (updatedAt + BoardModel.LASER_TTL_MS) - now;
            if (remaining > 0) {
                min = Math.min(min, remaining);
            }
        }
        return Number.isFinite(min) ? min : 0;
    }

    function scheduleLaserAutoClear(session, onExpire) {
        if (!session) {
            return;
        }
        if (session.laserAutoClearTimer) {
            window.clearTimeout(session.laserAutoClearTimer);
            session.laserAutoClearTimer = null;
        }
        var delay = getNextLaserExpiryDelayMs(session);
        if (!delay) {
            return;
        }
        session.laserAutoClearTimer = window.setTimeout(function () {
            session.laserAutoClearTimer = null;
            if (typeof onExpire === "function") {
                onExpire();
            }
        }, Math.max(30, delay + 30));
    }

    function drawBoardBackground(ctx, appState, elements, session, metrics) {
        ctx.save();
        ctx.fillStyle = "#f8fafc";
        ctx.fillRect(0, 0, metrics.width, metrics.height);
        ctx.restore();
        drawRemoteScreenBackground(ctx, appState, elements, session.viewport, metrics);
        drawGrid(ctx, session.viewport, metrics);
    }

    function drawRemoteScreenBackground(ctx, appState, elements, viewport, metrics) {
        if (!isRemoteScreenBackgroundActive(appState, elements)) {
            return;
        }
        var video = elements.remoteVideo;
        var videoWidth = Math.max(320, Number(video.videoWidth || 0) || 1280);
        var videoHeight = Math.max(180, Number(video.videoHeight || 0) || 720);
        var screenCenter = BoardModel.worldToScreen(viewport, { x: 0, y: 0 }, metrics);
        var drawWidth = videoWidth * viewport.zoom;
        var drawHeight = videoHeight * viewport.zoom;
        ctx.save();
        ctx.drawImage(
            video,
            screenCenter.x - drawWidth / 2,
            screenCenter.y - drawHeight / 2,
            drawWidth,
            drawHeight
        );
        ctx.restore();
    }

    function drawGrid(ctx, viewport, metrics) {
        var base = viewport.zoom >= 4 ? 40 : (viewport.zoom >= 1 ? 80 : 160);
        var spacing = base * viewport.zoom;
        if (spacing < 18) {
            return;
        }
        var offsetX = ((-viewport.centerX * viewport.zoom) % spacing + spacing) % spacing;
        var offsetY = ((-viewport.centerY * viewport.zoom) % spacing + spacing) % spacing;
        ctx.save();
        ctx.strokeStyle = "rgba(148, 163, 184, 0.16)";
        ctx.lineWidth = 1;
        for (var x = offsetX; x <= metrics.width; x += spacing) {
            ctx.beginPath();
            ctx.moveTo(Math.round(x) + 0.5, 0);
            ctx.lineTo(Math.round(x) + 0.5, metrics.height);
            ctx.stroke();
        }
        for (var y = offsetY; y <= metrics.height; y += spacing) {
            ctx.beginPath();
            ctx.moveTo(0, Math.round(y) + 0.5);
            ctx.lineTo(metrics.width, Math.round(y) + 0.5);
            ctx.stroke();
        }
        ctx.restore();
    }

    function renderParticipantLayer(tempCtx, participant, liveStroke, viewport, metrics) {
        if (!tempCtx) {
            return;
        }
        tempCtx.setTransform(metrics.dpr, 0, 0, metrics.dpr, 0, 0);
        tempCtx.clearRect(0, 0, metrics.width, metrics.height);
        var strokes = participant && participant.strokes ? participant.strokes : [];
        for (var i = 0; i < strokes.length; i += 1) {
            drawStroke(tempCtx, strokes[i], viewport, metrics);
        }
        if (liveStroke && participant && liveStroke.participantId === participant.id) {
            drawStroke(tempCtx, liveStroke, viewport, metrics);
        }
    }

    function drawStroke(ctx, stroke, viewport, metrics) {
        if (!stroke || stroke.hidden || !stroke.points || stroke.points.length === 0) {
            return;
        }
        var points = stroke.points;
        var lineWidth = Math.max(0.5, Number(stroke.size || 0) * viewport.zoom);
        ctx.save();
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.lineWidth = lineWidth;
        ctx.globalCompositeOperation = stroke.tool === "eraser" ? "destination-out" : "source-over";
        ctx.strokeStyle = stroke.color || BoardModel.DEFAULT_BRUSH_COLOR;
        ctx.beginPath();
        var first = BoardModel.worldToScreen(viewport, points[0], metrics);
        ctx.moveTo(first.x, first.y);
        for (var i = 1; i < points.length; i += 1) {
            var next = BoardModel.worldToScreen(viewport, points[i], metrics);
            ctx.lineTo(next.x, next.y);
        }
        if (points.length === 1) {
            ctx.lineTo(first.x + 0.01, first.y + 0.01);
        }
        ctx.stroke();
        ctx.restore();
    }

    return {
        resizeBoardCanvas: resizeBoardCanvas,
        getCanvasMetrics: getCanvasMetrics,
        isRemoteScreenBackgroundActive: isRemoteScreenBackgroundActive,
        renderBoard: renderBoard,
        renderLaserOverlay: renderLaserOverlay,
        getNextLaserExpiryDelayMs: getNextLaserExpiryDelayMs,
        scheduleLaserAutoClear: scheduleLaserAutoClear,
        drawBoardBackground: drawBoardBackground,
        drawRemoteScreenBackground: drawRemoteScreenBackground,
        drawGrid: drawGrid,
        renderParticipantLayer: renderParticipantLayer,
        drawStroke: drawStroke
    };
})();

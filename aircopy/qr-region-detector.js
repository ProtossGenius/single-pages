/**
 * qr-region-detector.js - Dark-region connected-component ROI detector for QR fallback scanning.
 */

var QrRegionDetector = (function () {
    function captureFrame(canvasHolder, video, maxEdge) {
        if (!canvasHolder || !video) {
            return null;
        }
        var sourceW = video.videoWidth;
        var sourceH = video.videoHeight;
        if (!sourceW || !sourceH) {
            return null;
        }
        var scale = Math.min(1, maxEdge / Math.max(sourceW, sourceH));
        var width = Math.max(1, Math.floor(sourceW * scale));
        var height = Math.max(1, Math.floor(sourceH * scale));
        if (!canvasHolder.smartCanvas) {
            canvasHolder.smartCanvas = document.createElement("canvas");
            canvasHolder.smartCtx = canvasHolder.smartCanvas.getContext("2d", { willReadFrequently: true });
        }
        if (!canvasHolder.smartCtx) {
            return null;
        }
        canvasHolder.smartCanvas.width = width;
        canvasHolder.smartCanvas.height = height;
        canvasHolder.smartCtx.drawImage(video, 0, 0, width, height);
        var imageData = canvasHolder.smartCtx.getImageData(0, 0, width, height);
        return { imageData: imageData, width: width, height: height };
    }

    function detectDarkRegionCandidates(imageData, width, height) {
        if (!imageData || !imageData.data || width <= 0 || height <= 0) {
            return [];
        }
        var pixels = imageData.data;
        var cellSize = Math.max(10, Math.floor(Math.min(width, height) / 28));
        var cols = Math.max(1, Math.floor(width / cellSize));
        var rows = Math.max(1, Math.floor(height / cellSize));
        var darkRatio = new Float32Array(rows * cols);
        var flagged = new Uint8Array(rows * cols);
        var visited = new Uint8Array(rows * cols);
        var stride = width * 4;

        for (var gy = 0; gy < rows; gy += 1) {
            for (var gx = 0; gx < cols; gx += 1) {
                var startX = gx * cellSize;
                var startY = gy * cellSize;
                var endX = Math.min(width, startX + cellSize);
                var endY = Math.min(height, startY + cellSize);
                var samples = 0;
                var dark = 0;
                for (var y = startY; y < endY; y += 2) {
                    var rowOffset = y * stride;
                    for (var x = startX; x < endX; x += 2) {
                        var index = rowOffset + x * 4;
                        var lum = (pixels[index] * 38 + pixels[index + 1] * 75 + pixels[index + 2] * 15) >> 7;
                        samples += 1;
                        if (lum < 90) {
                            dark += 1;
                        }
                    }
                }
                var idx = gy * cols + gx;
                var ratio = samples ? dark / samples : 0;
                darkRatio[idx] = ratio;
                if (ratio > 0.28) {
                    flagged[idx] = 1;
                }
            }
        }

        var candidates = [];
        var queueX = [];
        var queueY = [];
        for (var gy2 = 0; gy2 < rows; gy2 += 1) {
            for (var gx2 = 0; gx2 < cols; gx2 += 1) {
                var startIdx = gy2 * cols + gx2;
                if (!flagged[startIdx] || visited[startIdx]) {
                    continue;
                }
                var head = 0;
                queueX.length = 0;
                queueY.length = 0;
                queueX.push(gx2);
                queueY.push(gy2);
                visited[startIdx] = 1;
                var minX = gx2;
                var maxX = gx2;
                var minY = gy2;
                var maxY = gy2;
                var cellCount = 0;
                var darkSum = 0;
                while (head < queueX.length) {
                    var cx = queueX[head];
                    var cy = queueY[head];
                    head += 1;
                    var cIdx = cy * cols + cx;
                    cellCount += 1;
                    darkSum += darkRatio[cIdx];
                    minX = Math.min(minX, cx);
                    maxX = Math.max(maxX, cx);
                    minY = Math.min(minY, cy);
                    maxY = Math.max(maxY, cy);
                    for (var oy = -1; oy <= 1; oy += 1) {
                        for (var ox = -1; ox <= 1; ox += 1) {
                            if (ox === 0 && oy === 0) {
                                continue;
                            }
                            var nx = cx + ox;
                            var ny = cy + oy;
                            if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) {
                                continue;
                            }
                            var nIdx = ny * cols + nx;
                            if (!flagged[nIdx] || visited[nIdx]) {
                                continue;
                            }
                            visited[nIdx] = 1;
                            queueX.push(nx);
                            queueY.push(ny);
                        }
                    }
                }
                var avgDark = darkSum / Math.max(1, cellCount);
                if (cellCount < 5 || avgDark < 0.3) {
                    continue;
                }
                var rect = expandToSquare(
                    (minX - 1) * cellSize,
                    (minY - 1) * cellSize,
                    (maxX - minX + 3) * cellSize,
                    (maxY - minY + 3) * cellSize,
                    width,
                    height
                );
                if (!rect) {
                    continue;
                }
                var aspect = rect.w / rect.h;
                if (aspect < 0.6 || aspect > 1.7) {
                    continue;
                }
                if (rect.w < 70 || rect.h < 70) {
                    continue;
                }
                candidates.push({
                    x: rect.x,
                    y: rect.y,
                    w: rect.w,
                    h: rect.h,
                    score: cellCount * avgDark
                });
            }
        }

        candidates.sort(function (a, b) {
            return b.score - a.score;
        });
        var deduped = [];
        for (var i = 0; i < candidates.length; i += 1) {
            var current = candidates[i];
            var overlap = false;
            for (var j = 0; j < deduped.length; j += 1) {
                if (rectIoU(current, deduped[j]) > 0.58) {
                    overlap = true;
                    break;
                }
            }
            if (!overlap) {
                deduped.push(current);
            }
            if (deduped.length >= 8) {
                break;
            }
        }
        return deduped;
    }

    function expandToSquare(x, y, w, h, maxW, maxH) {
        var cx = x + w / 2;
        var cy = y + h / 2;
        var side = Math.max(w, h) * 1.26;
        var half = side / 2;
        var left = Math.max(0, Math.floor(cx - half));
        var top = Math.max(0, Math.floor(cy - half));
        var right = Math.min(maxW, Math.ceil(cx + half));
        var bottom = Math.min(maxH, Math.ceil(cy + half));
        var rw = right - left;
        var rh = bottom - top;
        if (rw <= 0 || rh <= 0) {
            return null;
        }
        return { x: left, y: top, w: rw, h: rh };
    }

    function rectIoU(a, b) {
        var x1 = Math.max(a.x, b.x);
        var y1 = Math.max(a.y, b.y);
        var x2 = Math.min(a.x + a.w, b.x + b.w);
        var y2 = Math.min(a.y + a.h, b.y + b.h);
        var iw = Math.max(0, x2 - x1);
        var ih = Math.max(0, y2 - y1);
        var inter = iw * ih;
        if (inter <= 0) {
            return 0;
        }
        var union = a.w * a.h + b.w * b.h - inter;
        return union > 0 ? inter / union : 0;
    }

    return {
        captureFrame: captureFrame,
        detectDarkRegionCandidates: detectDarkRegionCandidates,
        expandToSquare: expandToSquare,
        rectIoU: rectIoU
    };
})();

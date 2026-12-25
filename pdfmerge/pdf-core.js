(function (global) {
  'use strict';

  var WORKER_SRC = './vendor/pdf.worker.min.js';
  var DEFAULT_PREVIEW_WIDTH = 680;
  var MAX_CONCURRENT_RENDERS = 2;

  var initialized = false;
  var sourceSeq = 0;

  // Cache rendered preview URLs by `${sourceId}:${pageIndex}`
  var previewUrlCache = new Map();
  // Track cache keys per sourceId for clean revocation
  var sourceCacheKeys = new Map();
  // Deduplicate in-flight page renders by `${sourceId}:${pageIndex}`
  var pendingRenders = new Map();
  // Track revoked sources to avoid caching/leaking in-flight results
  var revokedSourceIds = new Set();

  // Concurrency-limited FIFO queue for PDF.js page.render tasks
  var activeRenderCount = 0;
  var renderQueue = [];

  function init() {
    if (global.pdfjsLib && global.pdfjsLib.GlobalWorkerOptions) {
      if (global.pdfjsLib.GlobalWorkerOptions.workerSrc !== WORKER_SRC) {
        global.pdfjsLib.GlobalWorkerOptions.workerSrc = WORKER_SRC;
      }
      initialized = true;
    }
    return initialized;
  }

  function ensurePdfJs() {
    if (!global.pdfjsLib || typeof global.pdfjsLib.getDocument !== 'function') {
      throw new Error('PDF 渲染引擎（PDF.js）未加载');
    }
    if (!initialized || !global.pdfjsLib.GlobalWorkerOptions.workerSrc) {
      init();
    }
  }

  function toIndependentUint8Array(arrayBufferOrUint8) {
    if (arrayBufferOrUint8 instanceof Uint8Array) {
      return arrayBufferOrUint8.slice();
    }
    if (ArrayBuffer.isView(arrayBufferOrUint8)) {
      return new Uint8Array(
        arrayBufferOrUint8.buffer,
        arrayBufferOrUint8.byteOffset,
        arrayBufferOrUint8.byteLength
      ).slice();
    }
    if (arrayBufferOrUint8 instanceof ArrayBuffer) {
      return new Uint8Array(arrayBufferOrUint8).slice();
    }
    throw new Error('无效的 PDF 二进制数据');
  }

  function readBlobAsArrayBuffer(blob) {
    return new Promise(function (resolve, reject) {
      if (typeof FileReader === 'undefined') {
        reject(new Error('当前浏览器不支持读取文件内容'));
        return;
      }
      var reader = new FileReader();
      reader.onload = function () {
        resolve(reader.result);
      };
      reader.onerror = function () {
        reject(reader.error || new Error('读取文件失败'));
      };
      reader.readAsArrayBuffer(blob);
    });
  }

  function safeDestroyPdfDoc(pdfDoc) {
    if (!pdfDoc || typeof pdfDoc.destroy !== 'function') {
      return;
    }
    try {
      var res = pdfDoc.destroy();
      if (res && typeof res.catch === 'function') {
        res.catch(function () {});
      }
    } catch (_) {
      // Ignore cleanup errors
    }
  }

  function safeCleanupPage(page) {
    if (!page || typeof page.cleanup !== 'function') {
      return;
    }
    try {
      page.cleanup();
    } catch (_) {
      // Ignore cleanup errors
    }
  }

  async function loadPdfBytes(arrayBufferOrUint8, fileName) {
    ensurePdfJs();

    var rawBytes = toIndependentUint8Array(arrayBufferOrUint8);
    if (rawBytes.byteLength === 0) {
      throw new Error('PDF 文件内容为空');
    }

    // CRITICAL: PDF.js transfers and detaches the ArrayBuffer sent to its worker.
    // Pass a dedicated copy (`rawBytes.slice()`) so `rawBytes` remains intact for pdf-lib export.
    var loadingTask = global.pdfjsLib.getDocument({
      data: rawBytes.slice()
    });
    var pdfDoc = await loadingTask.promise;

    try {
      var numPages = pdfDoc.numPages;
      if (!numPages || numPages <= 0) {
        throw new Error('PDF 文件不包含任何页面');
      }

      var pagesMeta = [];
      for (var pageIndex = 0; pageIndex < numPages; pageIndex += 1) {
        var page = await pdfDoc.getPage(pageIndex + 1);
        var viewport = page.getViewport({ scale: 1 });
        var width = viewport.width > 0 ? viewport.width : 595;
        var height = viewport.height > 0 ? viewport.height : 842;
        pagesMeta.push({
          pageIndex: pageIndex,
          width: width,
          height: height,
          aspectRatio: width / height
        });
        safeCleanupPage(page);
      }

      var id = 'src_' + Date.now() + '_' + (++sourceSeq);
      return {
        id: id,
        name: String(fileName || 'document.pdf'),
        size: rawBytes.byteLength,
        rawBytes: rawBytes,
        pdfDoc: pdfDoc,
        numPages: numPages,
        pagesMeta: pagesMeta
      };
    } catch (err) {
      safeDestroyPdfDoc(pdfDoc);
      throw err;
    }
  }

  async function loadPdfFile(file) {
    if (!file) {
      throw new Error('未提供 PDF 文件');
    }
    var buf =
      typeof file.arrayBuffer === 'function'
        ? await file.arrayBuffer()
        : await readBlobAsArrayBuffer(file);
    return loadPdfBytes(buf, file.name);
  }

  function enqueueRender(taskFn) {
    return new Promise(function (resolve, reject) {
      renderQueue.push({
        taskFn: taskFn,
        resolve: resolve,
        reject: reject
      });
      drainRenderQueue();
    });
  }

  function drainRenderQueue() {
    while (activeRenderCount < MAX_CONCURRENT_RENDERS && renderQueue.length > 0) {
      var entry = renderQueue.shift();
      activeRenderCount += 1;
      Promise.resolve()
        .then(entry.taskFn)
        .then(
          function (result) {
            activeRenderCount -= 1;
            drainRenderQueue();
            entry.resolve(result);
          },
          function (err) {
            activeRenderCount -= 1;
            drainRenderQueue();
            entry.reject(err);
          }
        );
    }
  }

  function canvasToPreviewUrl(canvas) {
    return new Promise(function (resolve, reject) {
      if (
        typeof canvas.toBlob === 'function' &&
        global.URL &&
        typeof global.URL.createObjectURL === 'function'
      ) {
        try {
          canvas.toBlob(function (blob) {
            if (blob) {
              try {
                resolve(global.URL.createObjectURL(blob));
                return;
              } catch (_) {
                // Fall through to toDataURL fallback
              }
            }
            try {
              resolve(canvas.toDataURL('image/png'));
            } catch (e) {
              reject(e);
            }
          }, 'image/png');
          return;
        } catch (_) {
          // Fall through to toDataURL fallback
        }
      }
      try {
        resolve(canvas.toDataURL('image/png'));
      } catch (e) {
        reject(e);
      }
    });
  }

  function revokeBlobUrl(url) {
    if (
      typeof url === 'string' &&
      url.indexOf('blob:') === 0 &&
      global.URL &&
      typeof global.URL.revokeObjectURL === 'function'
    ) {
      try {
        global.URL.revokeObjectURL(url);
      } catch (_) {
        // Ignore revoke errors
      }
    }
  }

  async function renderPageToUrl(sourceObj, pageIndex, widthPx) {
    var sourceId = sourceObj.id;
    if (revokedSourceIds.has(sourceId)) {
      throw new Error('PDF 源已释放');
    }

    var page = await sourceObj.pdfDoc.getPage(pageIndex + 1);
    var canvas = null;
    try {
      if (revokedSourceIds.has(sourceId)) {
        throw new Error('PDF 源已释放');
      }

      var baseViewport = page.getViewport({ scale: 1 });
      var baseWidth = baseViewport.width > 0 ? baseViewport.width : 595;
      var scale = Math.max(0.5, Math.min(3, widthPx / baseWidth));
      var viewport = page.getViewport({ scale: scale });

      canvas = global.document.createElement('canvas');
      canvas.width = Math.max(1, Math.ceil(viewport.width));
      canvas.height = Math.max(1, Math.ceil(viewport.height));

      var ctx = canvas.getContext('2d', { alpha: false }) || canvas.getContext('2d');
      if (!ctx) {
        throw new Error('无法创建 Canvas 2D 渲染上下文');
      }

      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      var renderTask = page.render({
        canvasContext: ctx,
        viewport: viewport,
        background: '#ffffff'
      });
      await renderTask.promise;

      var url = await canvasToPreviewUrl(canvas);
      if (revokedSourceIds.has(sourceId)) {
        revokeBlobUrl(url);
        throw new Error('PDF 源已释放');
      }

      return url;
    } finally {
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
      safeCleanupPage(page);
    }
  }

  function getPagePreviewUrl(sourceObj, pageIndex, targetWidthPx) {
    if (!sourceObj || !sourceObj.id || !sourceObj.pdfDoc) {
      return Promise.reject(new Error('无效的 PDF 源对象'));
    }
    if (
      typeof pageIndex !== 'number' ||
      !isFinite(pageIndex) ||
      pageIndex < 0 ||
      pageIndex >= sourceObj.numPages
    ) {
      return Promise.reject(new Error('页码超出范围'));
    }

    var sourceId = sourceObj.id;
    if (revokedSourceIds.has(sourceId)) {
      return Promise.reject(new Error('PDF 源已释放'));
    }

    var widthPx =
      typeof targetWidthPx === 'number' && isFinite(targetWidthPx) && targetWidthPx > 0
        ? targetWidthPx
        : DEFAULT_PREVIEW_WIDTH;

    var cacheKey = sourceId + ':' + pageIndex;

    if (previewUrlCache.has(cacheKey)) {
      return Promise.resolve(previewUrlCache.get(cacheKey));
    }

    if (pendingRenders.has(cacheKey)) {
      return pendingRenders.get(cacheKey);
    }

    var promise = enqueueRender(function () {
      return renderPageToUrl(sourceObj, pageIndex, widthPx);
    }).then(
      function (url) {
        pendingRenders.delete(cacheKey);
        if (revokedSourceIds.has(sourceId)) {
          revokeBlobUrl(url);
          throw new Error('PDF 源已释放');
        }
        previewUrlCache.set(cacheKey, url);
        var keySet = sourceCacheKeys.get(sourceId);
        if (!keySet) {
          keySet = new Set();
          sourceCacheKeys.set(sourceId, keySet);
        }
        keySet.add(cacheKey);
        return url;
      },
      function (err) {
        pendingRenders.delete(cacheKey);
        throw err;
      }
    );

    pendingRenders.set(cacheKey, promise);
    return promise;
  }

  function revokeSource(sourceObj) {
    if (!sourceObj) {
      return;
    }
    var sourceId = typeof sourceObj === 'string' ? sourceObj : sourceObj.id;
    if (sourceId) {
      revokedSourceIds.add(sourceId);

      var keySet = sourceCacheKeys.get(sourceId);
      if (keySet) {
        keySet.forEach(function (key) {
          var url = previewUrlCache.get(key);
          if (url) {
            revokeBlobUrl(url);
            previewUrlCache.delete(key);
          }
        });
        sourceCacheKeys.delete(sourceId);
      }

      var prefix = sourceId + ':';
      previewUrlCache.forEach(function (url, key) {
        if (key.indexOf(prefix) === 0) {
          revokeBlobUrl(url);
          previewUrlCache.delete(key);
        }
      });

      pendingRenders.forEach(function (_promise, key) {
        if (key.indexOf(prefix) === 0) {
          pendingRenders.delete(key);
        }
      });
    }

    if (typeof sourceObj === 'object' && sourceObj.pdfDoc) {
      safeDestroyPdfDoc(sourceObj.pdfDoc);
    }
  }

  function lookupSource(sourcesLookup, sourceId) {
    if (!sourcesLookup) {
      return null;
    }
    if (typeof sourcesLookup.get === 'function') {
      return sourcesLookup.get(sourceId) || null;
    }
    return Object.prototype.hasOwnProperty.call(sourcesLookup, sourceId)
      ? sourcesLookup[sourceId]
      : null;
  }

  async function exportMergedPdf(sourcesLookup, targetPages) {
    if (!Array.isArray(targetPages) || targetPages.length === 0) {
      throw new Error('目标 PDF 为空，请先添加至少一页后再导出');
    }
    if (!global.PDFLib || !global.PDFLib.PDFDocument) {
      throw new Error('PDF 导出引擎（pdf-lib）未加载');
    }

    var outDoc = await global.PDFLib.PDFDocument.create();
    var parsedSources = new Map();

    for (var i = 0; i < targetPages.length; i += 1) {
      var item = targetPages[i];
      if (!item || item.sourceId == null) {
        throw new Error('第 ' + (i + 1) + ' 页缺少有效的来源信息');
      }

      var sourceId = item.sourceId;
      var pageIndex = item.sourcePageIndex;
      var srcLibDoc = parsedSources.get(sourceId);

      if (!srcLibDoc) {
        var src = lookupSource(sourcesLookup, sourceId);
        if (!src || !src.rawBytes || src.rawBytes.byteLength === 0) {
          throw new Error('找不到来源 PDF 的原始数据（' + sourceId + '）');
        }
        srcLibDoc = await global.PDFLib.PDFDocument.load(src.rawBytes, {
          ignoreEncryption: true
        });
        parsedSources.set(sourceId, srcLibDoc);
      }

      var pageCount = srcLibDoc.getPageCount();
      if (
        typeof pageIndex !== 'number' ||
        !isFinite(pageIndex) ||
        pageIndex < 0 ||
        pageIndex >= pageCount
      ) {
        throw new Error('来源 PDF 页码越界（第 ' + (pageIndex + 1) + ' 页）');
      }

      var copiedPages = await outDoc.copyPages(srcLibDoc, [pageIndex]);
      outDoc.addPage(copiedPages[0]);
    }

    return outDoc.save();
  }

  function downloadPdfBytes(bytes, filename) {
    if (!bytes) {
      throw new Error('没有可下载的 PDF 数据');
    }
    var safeName = String(filename || 'merged.pdf').trim() || 'merged.pdf';
    if (!/\.pdf$/i.test(safeName)) {
      safeName += '.pdf';
    }

    var blob = bytes instanceof Blob ? bytes : new Blob([bytes], { type: 'application/pdf' });
    var url = global.URL.createObjectURL(blob);

    var link = global.document.createElement('a');
    link.href = url;
    link.download = safeName;
    link.rel = 'noopener';
    link.style.display = 'none';

    global.document.body.appendChild(link);
    link.click();
    global.document.body.removeChild(link);

    setTimeout(function () {
      revokeBlobUrl(url);
    }, 10000);
  }

  global.PdfMergeCore = {
    init: init,
    loadPdfBytes: loadPdfBytes,
    loadPdfFile: loadPdfFile,
    getPagePreviewUrl: getPagePreviewUrl,
    revokeSource: revokeSource,
    exportMergedPdf: exportMergedPdf,
    downloadPdfBytes: downloadPdfBytes
  };
})(typeof window !== 'undefined' ? window : globalThis);

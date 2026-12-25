(function () {
  "use strict";

  var COLOR_PALETTE = [
    "#3b82f6",
    "#10b981",
    "#f59e0b",
    "#f43f5e",
    "#8b5cf6",
    "#06b6d4",
    "#f97316",
    "#84cc16",
    "#ec4899",
    "#6366f1"
  ];

  // Application State
  var openSourceIds = [];
  var sourcesById = new Map();
  var activeSourceId = null;
  var targetPages = [];
  var showLeftSourceOverlay = true;
  var colorPaletteIndex = 0;
  var uidCounter = 0;

  // Interaction & Overlay State
  var activeDrag = null;
  var pendingOutsideDecision = null;
  var colorTargetSourceId = null;
  var isSyncingPickr = false;
  var pickrInstance = null;
  var fileDragEnterDepth = 0;
  var isExporting = false;

  // Preview URL Cache (sourceId:pageIndex -> url) for zero-flicker re-renders
  var previewUrlMap = new Map();
  var previewLoadingKeys = new Set();
  var leftPreviewObserver = null;
  var rightPreviewObserver = null;

  // Cached DOM references
  var dom = {};

  function getSwal() {
    return window.Swal || window.Sweetalert2 || null;
  }

  function showToast(title, icon) {
    var SwalLib = getSwal();
    if (!SwalLib) return;
    SwalLib.fire({
      toast: true,
      position: "bottom-end",
      icon: icon || "info",
      title: title,
      showConfirmButton: false,
      timer: 2400,
      timerProgressBar: true
    });
  }

  function nextUid() {
    uidCounter += 1;
    return "tp_" + Date.now().toString(36) + "_" + uidCounter;
  }

  function normalizeHex(hex) {
    if (typeof hex !== "string") return "#3b82f6";
    var cleaned = hex.trim().replace(/^#/, "");
    if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
      cleaned =
        cleaned[0] + cleaned[0] +
        cleaned[1] + cleaned[1] +
        cleaned[2] + cleaned[2];
    } else if (/^[0-9a-fA-F]{8}$/.test(cleaned)) {
      cleaned = cleaned.slice(0, 6);
    }
    if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) {
      return "#3b82f6";
    }
    return "#" + cleaned.toLowerCase();
  }

  function hexToRgba(hex, alpha) {
    var a = typeof alpha === "number" ? alpha : 0.2;
    if (typeof hex !== "string") {
      return "rgba(59, 130, 246, " + a + ")";
    }
    var cleaned = hex.trim().replace(/^#/, "");
    if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
      cleaned =
        cleaned[0] + cleaned[0] +
        cleaned[1] + cleaned[1] +
        cleaned[2] + cleaned[2];
    } else if (/^[0-9a-fA-F]{8}$/.test(cleaned)) {
      cleaned = cleaned.slice(0, 6);
    }
    if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) {
      return "rgba(59, 130, 246, " + a + ")";
    }
    var r = parseInt(cleaned.slice(0, 2), 16);
    var g = parseInt(cleaned.slice(2, 4), 16);
    var b = parseInt(cleaned.slice(4, 6), 16);
    if (isNaN(r) || isNaN(g) || isNaN(b)) {
      return "rgba(59, 130, 246, " + a + ")";
    }
    return "rgba(" + r + ", " + g + ", " + b + ", " + a + ")";
  }

  function getPreviewKey(sourceId, pageIndex) {
    return sourceId + ":" + pageIndex;
  }

  function isPdfFile(file) {
    if (!file) return false;
    return file.type === "application/pdf" || /\.pdf$/i.test(file.name || "");
  }

  function hasFileTransfer(dataTransfer) {
    if (!dataTransfer || !dataTransfer.types) return false;
    if (typeof dataTransfer.types.contains === "function") {
      return dataTransfer.types.contains("Files");
    }
    return Array.prototype.indexOf.call(dataTransfer.types, "Files") !== -1;
  }

  function getSourcePageCountInTarget(sourceId, pageIndex) {
    var count = 0;
    for (var i = 0; i < targetPages.length; i += 1) {
      var item = targetPages[i];
      if (item.sourceId === sourceId && item.sourcePageIndex === pageIndex) {
        count += 1;
      }
    }
    if (
      activeDrag &&
      activeDrag.origin === "left" &&
      activeDrag.sourceId === sourceId &&
      activeDrag.pageIndex === pageIndex
    ) {
      count += 1;
    }
    if (
      pendingOutsideDecision &&
      pendingOutsideDecision.item &&
      pendingOutsideDecision.item.sourceId === sourceId &&
      pendingOutsideDecision.item.sourcePageIndex === pageIndex
    ) {
      count += 1;
    }
    return count;
  }

  function isSourceReferenced(sourceId) {
    if (openSourceIds.indexOf(sourceId) !== -1) return true;
    for (var i = 0; i < targetPages.length; i += 1) {
      if (targetPages[i].sourceId === sourceId) return true;
    }
    if (activeDrag && activeDrag.sourceId === sourceId) return true;
    if (
      pendingOutsideDecision &&
      pendingOutsideDecision.item &&
      pendingOutsideDecision.item.sourceId === sourceId
    ) {
      return true;
    }
    return false;
  }

  function cleanupUnreferencedSources() {
    var toRemove = [];
    sourcesById.forEach(function (src, id) {
      if (!isSourceReferenced(id)) {
        toRemove.push(src);
      }
    });
    for (var i = 0; i < toRemove.length; i += 1) {
      var src = toRemove[i];
      sourcesById.delete(src.id);
      previewUrlMap.forEach(function (_url, key) {
        if (key.indexOf(src.id + ":") === 0) {
          previewUrlMap.delete(key);
        }
      });
      if (window.PdfMergeCore && typeof window.PdfMergeCore.revokeSource === "function") {
        try {
          window.PdfMergeCore.revokeSource(src);
        } catch (_err) {
          // Ignore cleanup errors
        }
      }
    }
  }

  function requestPreviewForCard(card) {
    if (!card) return;
    var sourceId = card.dataset.sourceId;
    var pageIndex = Number(card.dataset.pageIndex);
    var src = sourcesById.get(sourceId);
    if (!src || isNaN(pageIndex)) return;

    var key = getPreviewKey(sourceId, pageIndex);
    if (previewUrlMap.has(key)) {
      applyPreviewUrlToCard(card, previewUrlMap.get(key));
      return;
    }
    if (previewLoadingKeys.has(key)) return;
    if (!window.PdfMergeCore || typeof window.PdfMergeCore.getPagePreviewUrl !== "function") {
      return;
    }

    previewLoadingKeys.add(key);
    window.PdfMergeCore.getPagePreviewUrl(src, pageIndex)
      .then(function (url) {
        previewLoadingKeys.delete(key);
        if (!url || !sourcesById.has(sourceId)) return;
        previewUrlMap.set(key, url);
        applyPreviewUrlAcrossDom(sourceId, pageIndex, url);
      })
      .catch(function () {
        previewLoadingKeys.delete(key);
      });
  }

  function applyPreviewUrlToCard(card, url) {
    var img = card.querySelector(".page-preview-img");
    if (img && img.getAttribute("src") !== url) {
      img.src = url;
      img.hidden = false;
    }
    var skeleton = card.querySelector(".page-preview-skeleton");
    if (skeleton) {
      skeleton.remove();
    }
  }

  function applyPreviewUrlAcrossDom(sourceId, pageIndex, url) {
    var escapedId =
      typeof CSS !== "undefined" && typeof CSS.escape === "function"
        ? CSS.escape(sourceId)
        : String(sourceId).replace(/"/g, '\\"');
    var selector =
      '.pdf-page-card[data-source-id="' +
      escapedId +
      '"][data-page-index="' +
      pageIndex +
      '"]';
    var cards = document.querySelectorAll(selector);
    for (var i = 0; i < cards.length; i += 1) {
      applyPreviewUrlToCard(cards[i], url);
    }
  }

  function setupPreviewObservers() {
    if (typeof window.IntersectionObserver !== "function") return;
    var handleEntries = function (entries, observer) {
      for (var i = 0; i < entries.length; i += 1) {
        var entry = entries[i];
        if (entry.isIntersecting) {
          observer.unobserve(entry.target);
          requestPreviewForCard(entry.target);
        }
      }
    };

    leftPreviewObserver = new window.IntersectionObserver(handleEntries, {
      root: dom.targetViewport,
      rootMargin: "320px 0px"
    });
    rightPreviewObserver = new window.IntersectionObserver(handleEntries, {
      root: dom.sourceViewport,
      rootMargin: "320px 0px"
    });
  }

  function createOverlayElement(color, badgeText) {
    var overlay = document.createElement("div");
    overlay.className = "page-source-overlay";
    overlay.style.setProperty("--source-color", color);
    overlay.style.setProperty("--source-overlay-bg", hexToRgba(color, 0.2));

    var badge = document.createElement("span");
    badge.className = "page-overlay-badge";
    badge.textContent = badgeText;
    overlay.appendChild(badge);
    return overlay;
  }

  function createPageCardElement(options) {
    var origin = options.origin;
    var src = options.src;
    var pageIndex = options.pageIndex;
    var displayIndex = options.displayIndex;
    var uid = options.uid || "";
    var overlayBadgeText = options.overlayBadgeText || "";

    var meta =
      src && src.pagesMeta && src.pagesMeta[pageIndex]
        ? src.pagesMeta[pageIndex]
        : null;
    var aspectRatio = meta && meta.aspectRatio ? meta.aspectRatio : 0.707;

    var card = document.createElement("article");
    card.className = "pdf-page-card";
    card.dataset.origin = origin;
    card.dataset.sourceId = src.id;
    card.dataset.pageIndex = String(pageIndex);
    if (uid) {
      card.dataset.uid = uid;
    }

    var frame = document.createElement("div");
    frame.className = "page-preview-frame";
    frame.style.aspectRatio = String(aspectRatio);

    var key = getPreviewKey(src.id, pageIndex);
    var cachedUrl = previewUrlMap.get(key);

    if (!cachedUrl) {
      var skeleton = document.createElement("div");
      skeleton.className = "page-preview-skeleton";
      frame.appendChild(skeleton);
    }

    var img = document.createElement("img");
    img.className = "page-preview-img";
    img.draggable = false;
    img.alt = src.name + " 第 " + (pageIndex + 1) + " 页";
    if (cachedUrl) {
      img.src = cachedUrl;
      img.hidden = false;
    } else {
      img.hidden = true;
    }
    frame.appendChild(img);

    if (overlayBadgeText) {
      frame.appendChild(createOverlayElement(src.color, overlayBadgeText));
    }

    card.appendChild(frame);

    var footer = document.createElement("div");
    footer.className = "page-card-footer";

    var indexLabel = document.createElement("span");
    indexLabel.className = "page-card-index";
    indexLabel.textContent = "第 " + (displayIndex + 1) + " 页";

    var sourceLabel = document.createElement("span");
    sourceLabel.className = "page-card-source";
    sourceLabel.title = src.name;
    if (origin === "left") {
      sourceLabel.textContent = src.name + " · P" + (pageIndex + 1);
    } else {
      sourceLabel.textContent = src.name;
    }

    footer.appendChild(indexLabel);
    footer.appendChild(sourceLabel);
    card.appendChild(footer);

    return card;
  }

  function updateLeftHeaderControls() {
    var count = targetPages.length;
    dom.targetPageCount.textContent = count + " 页";
    dom.btnClearTarget.disabled = count === 0;
    dom.btnExportPdf.disabled = count === 0 || isExporting;
  }

  function renderLeftPages() {
    var prevScrollTop = dom.targetViewport.scrollTop;
    if (leftPreviewObserver) {
      leftPreviewObserver.disconnect();
    }

    updateLeftHeaderControls();
    dom.targetPageList.textContent = "";

    if (targetPages.length === 0) {
      dom.targetEmptyState.hidden = false;
      dom.targetPageList.hidden = true;
      return;
    }

    dom.targetEmptyState.hidden = true;
    dom.targetPageList.hidden = false;

    var frag = document.createDocumentFragment();
    var cardsToLoad = [];

    for (var i = 0; i < targetPages.length; i += 1) {
      var item = targetPages[i];
      var src = sourcesById.get(item.sourceId);
      if (!src) continue;

      var badgeText = src.name + " · P" + (item.sourcePageIndex + 1);
      var card = createPageCardElement({
        origin: "left",
        src: src,
        pageIndex: item.sourcePageIndex,
        displayIndex: i,
        uid: item.uid,
        overlayBadgeText: badgeText
      });
      card.dataset.targetIndex = String(i);
      frag.appendChild(card);

      var key = getPreviewKey(src.id, item.sourcePageIndex);
      if (!previewUrlMap.has(key)) {
        cardsToLoad.push({ card: card, index: i });
      }
    }

    dom.targetPageList.appendChild(frag);
    dom.targetViewport.scrollTop = prevScrollTop;

    for (var j = 0; j < cardsToLoad.length; j += 1) {
      var entry = cardsToLoad[j];
      if (entry.index < 4 || !leftPreviewObserver) {
        requestPreviewForCard(entry.card);
      } else {
        leftPreviewObserver.observe(entry.card);
      }
    }
  }

  function renderTabs() {
    dom.sourceTabs.textContent = "";
    var frag = document.createDocumentFragment();

    for (var i = 0; i < openSourceIds.length; i += 1) {
      var id = openSourceIds[i];
      var src = sourcesById.get(id);
      if (!src) continue;

      var isActive = id === activeSourceId;
      var tab = document.createElement("div");
      tab.className = "source-tab" + (isActive ? " active" : "");
      tab.setAttribute("role", "tab");
      tab.setAttribute("tabindex", "0");
      tab.setAttribute("aria-selected", isActive ? "true" : "false");
      tab.dataset.sourceId = src.id;
      tab.title = "左键切换，右键设置标签颜色";
      tab.style.setProperty("--tab-color", src.color);

      var dot = document.createElement("span");
      dot.className = "tab-color-dot";
      dot.style.backgroundColor = src.color;

      var nameEl = document.createElement("span");
      nameEl.className = "tab-name";
      nameEl.textContent = src.name;

      var countEl = document.createElement("span");
      countEl.className = "tab-page-count";
      countEl.textContent = "(" + src.numPages + ")";

      var closeBtn = document.createElement("button");
      closeBtn.className = "tab-close";
      closeBtn.type = "button";
      closeBtn.title = "关闭标签页";
      closeBtn.setAttribute("aria-label", "关闭 " + src.name);
      closeBtn.textContent = "×";

      tab.appendChild(dot);
      tab.appendChild(nameEl);
      tab.appendChild(countEl);
      tab.appendChild(closeBtn);
      frag.appendChild(tab);
    }

    dom.sourceTabs.appendChild(frag);
  }

  function renderRightPages() {
    var prevScrollTop = dom.sourceViewport.scrollTop;
    if (rightPreviewObserver) {
      rightPreviewObserver.disconnect();
    }

    dom.sourcePageList.textContent = "";

    var activeSrc = activeSourceId ? sourcesById.get(activeSourceId) : null;
    if (!activeSrc || openSourceIds.indexOf(activeSourceId) === -1) {
      dom.sourceEmptyDropzone.hidden = false;
      dom.sourcePageList.hidden = true;
      return;
    }

    dom.sourceEmptyDropzone.hidden = true;
    dom.sourcePageList.hidden = false;

    var frag = document.createDocumentFragment();
    var cardsToLoad = [];

    for (var pageIndex = 0; pageIndex < activeSrc.numPages; pageIndex += 1) {
      var countInTarget = getSourcePageCountInTarget(activeSrc.id, pageIndex);
      var badgeText =
        countInTarget > 0
          ? countInTarget > 1
            ? "已加入 ×" + countInTarget
            : "已加入左侧"
          : "";

      var card = createPageCardElement({
        origin: "right",
        src: activeSrc,
        pageIndex: pageIndex,
        displayIndex: pageIndex,
        overlayBadgeText: badgeText
      });
      frag.appendChild(card);

      var key = getPreviewKey(activeSrc.id, pageIndex);
      if (!previewUrlMap.has(key)) {
        cardsToLoad.push({ card: card, index: pageIndex });
      }
    }

    dom.sourcePageList.appendChild(frag);
    dom.sourceViewport.scrollTop = prevScrollTop;

    for (var j = 0; j < cardsToLoad.length; j += 1) {
      var entry = cardsToLoad[j];
      if (entry.index < 4 || !rightPreviewObserver) {
        requestPreviewForCard(entry.card);
      } else {
        rightPreviewObserver.observe(entry.card);
      }
    }
  }

  function refreshAllOverlaysInPlace() {
    // Update left page cards' source color overlays
    var leftCards = dom.targetPageList.querySelectorAll(".pdf-page-card");
    for (var i = 0; i < leftCards.length; i += 1) {
      var card = leftCards[i];
      var src = sourcesById.get(card.dataset.sourceId);
      if (!src) continue;
      var overlay = card.querySelector(".page-source-overlay");
      if (overlay) {
        overlay.style.setProperty("--source-color", src.color);
        overlay.style.setProperty("--source-overlay-bg", hexToRgba(src.color, 0.2));
      }
    }

    // Update right page cards' source color overlays & counts
    var rightCards = dom.sourcePageList.querySelectorAll(".pdf-page-card");
    for (var j = 0; j < rightCards.length; j += 1) {
      var rCard = rightCards[j];
      var rSrc = sourcesById.get(rCard.dataset.sourceId);
      if (!rSrc) continue;
      var pageIndex = Number(rCard.dataset.pageIndex);
      var count = getSourcePageCountInTarget(rSrc.id, pageIndex);
      var frame = rCard.querySelector(".page-preview-frame");
      var existingOverlay = frame ? frame.querySelector(".page-source-overlay") : null;

      if (count > 0) {
        var badgeText = count > 1 ? "已加入 ×" + count : "已加入左侧";
        if (existingOverlay) {
          existingOverlay.style.setProperty("--source-color", rSrc.color);
          existingOverlay.style.setProperty(
            "--source-overlay-bg",
            hexToRgba(rSrc.color, 0.2)
          );
          var badge = existingOverlay.querySelector(".page-overlay-badge");
          if (badge) {
            badge.textContent = badgeText;
          }
        } else if (frame) {
          frame.appendChild(createOverlayElement(rSrc.color, badgeText));
        }
      } else if (existingOverlay) {
        existingOverlay.remove();
      }
    }
  }

  function renderAll() {
    renderTabs();
    renderLeftPages();
    renderRightPages();
  }

  function switchActiveSource(sourceId) {
    if (!sourcesById.has(sourceId) || openSourceIds.indexOf(sourceId) === -1) {
      return;
    }
    if (activeSourceId === sourceId) return;
    activeSourceId = sourceId;
    dom.sourceViewport.scrollTop = 0;
    renderTabs();
    renderRightPages();
  }

  function closeSourceTab(sourceId) {
    var idx = openSourceIds.indexOf(sourceId);
    if (idx === -1) return;

    openSourceIds.splice(idx, 1);
    if (colorTargetSourceId === sourceId) {
      closeColorPopover();
    }

    if (activeSourceId === sourceId) {
      if (openSourceIds.length > 0) {
        activeSourceId = openSourceIds[Math.min(idx, openSourceIds.length - 1)];
      } else {
        activeSourceId = null;
      }
      dom.sourceViewport.scrollTop = 0;
    }

    cleanupUnreferencedSources();
    renderTabs();
    renderRightPages();
  }

  function handleImportedFiles(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    if (files.length === 0) return Promise.resolve([]);
    var entries = files.map(function (file) {
      return { file: file };
    });
    return handleImportedEntries(entries);
  }

  async function handleImportedEntries(entries) {
    if (!entries || entries.length === 0) return [];
    if (!window.PdfMergeCore) {
      showToast("PDF 引擎尚未加载完成", "error");
      return [];
    }

    var wasCompletelyEmpty = openSourceIds.length === 0 && targetPages.length === 0;
    var newlyLoaded = [];
    var errors = [];

    for (var i = 0; i < entries.length; i += 1) {
      var entry = entries[i];
      if (!entry) continue;

      try {
        var coreSource = null;
        if (entry.file) {
          if (!isPdfFile(entry.file)) {
            errors.push("跳过非 PDF 文件：" + (entry.file.name || "未知文件"));
            continue;
          }
          coreSource = await window.PdfMergeCore.loadPdfFile(entry.file);
        } else if (entry.bytes) {
          var normalizedBytes =
            entry.bytes instanceof Uint8Array
              ? entry.bytes
              : entry.bytes instanceof ArrayBuffer
                ? new Uint8Array(entry.bytes)
                : new Uint8Array(entry.bytes);
          coreSource = await window.PdfMergeCore.loadPdfBytes(
            normalizedBytes,
            entry.name || "document.pdf"
          );
        }

        if (coreSource) {
          var color = COLOR_PALETTE[colorPaletteIndex % COLOR_PALETTE.length];
          colorPaletteIndex += 1;

          var srcObj = Object.assign({}, coreSource, { color: color });
          sourcesById.set(srcObj.id, srcObj);
          openSourceIds.push(srcObj.id);
          newlyLoaded.push(srcObj);
        }
      } catch (err) {
        var errName =
          (entry.file && entry.file.name) || entry.name || "PDF 文件";
        errors.push(
          "无法读取「" + errName + "」" + (err && err.message ? "：" + err.message : "")
        );
      }
    }

    if (newlyLoaded.length > 0) {
      activeSourceId = newlyLoaded[0].id;
      dom.sourceViewport.scrollTop = 0;
      renderAll();

      if (wasCompletelyEmpty) {
        var firstSrc = newlyLoaded[0];
        var SwalLib = getSwal();
        if (SwalLib) {
          // Invoke Swal.fire synchronously before returning so automated callers
          // awaiting importPdfBytes can immediately interact with the prompt.
          SwalLib.fire({
            title: "设为基础样本？",
            text:
              "是否以「" +
              firstSrc.name +
              "」（共 " +
              firstSrc.numPages +
              " 页）作为基础样本？选择“是”将把左侧目标 PDF 填充为该文件的全部页面。",
            icon: "question",
            showCancelButton: true,
            confirmButtonText: "是，作为基础样本",
            cancelButtonText: "否，保持空白",
            confirmButtonColor: "#2563eb"
          }).then(function (res) {
            if (res && res.isConfirmed) {
              var basePages = [];
              for (var p = 0; p < firstSrc.numPages; p += 1) {
                basePages.push({
                  uid: nextUid(),
                  sourceId: firstSrc.id,
                  sourcePageIndex: p
                });
              }
              targetPages = basePages;
              dom.targetViewport.scrollTop = 0;
              renderLeftPages();
              refreshAllOverlaysInPlace();
            }
            if (errors.length > 0) {
              showToast(errors.join("；"), "warning");
            }
          });
        } else if (errors.length > 0) {
          showToast(errors.join("；"), "warning");
        }
      } else if (errors.length > 0) {
        showToast(errors.join("；"), "warning");
      }
    } else if (errors.length > 0) {
      showToast(errors.join("；"), "warning");
    }

    return newlyLoaded;
  }

  // Right-Click Tab Color Popover (Pickr + Floating UI)
  function initColorPresetGrid() {
    dom.colorPresetGrid.textContent = "";
    var frag = document.createDocumentFragment();
    for (var i = 0; i < COLOR_PALETTE.length; i += 1) {
      var hex = COLOR_PALETTE[i];
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "color-swatch-btn";
      btn.dataset.color = hex;
      btn.title = hex;
      btn.setAttribute("aria-label", "选择颜色 " + hex);
      btn.style.backgroundColor = hex;
      frag.appendChild(btn);
    }
    dom.colorPresetGrid.appendChild(frag);
  }

  function updatePresetSwatchActive(colorHex) {
    var normalized = normalizeHex(colorHex);
    var btns = dom.colorPresetGrid.querySelectorAll(".color-swatch-btn");
    for (var i = 0; i < btns.length; i += 1) {
      var btn = btns[i];
      var match = normalizeHex(btn.dataset.color) === normalized;
      btn.classList.toggle("active", match);
    }
  }

  function initPickr() {
    if (!window.Pickr || !dom.pickrMount) return;
    try {
      pickrInstance = window.Pickr.create({
        el: "#pickr-mount",
        theme: "nano",
        default: "#3b82f6",
        components: {
          preview: true,
          opacity: false,
          hue: true,
          interaction: {
            hex: true,
            input: true,
            save: true
          }
        }
      });

      pickrInstance.on("change", function (color) {
        if (isSyncingPickr || !colorTargetSourceId || !color) return;
        var hex = normalizeHex(color.toHEXA().toString());
        applySourceColor(colorTargetSourceId, hex, { syncPickr: false });
      });

      pickrInstance.on("save", function (color) {
        if (!colorTargetSourceId || !color) return;
        var hex = normalizeHex(color.toHEXA().toString());
        applySourceColor(colorTargetSourceId, hex, { syncPickr: false });
        pickrInstance.hide();
      });
    } catch (_err) {
      pickrInstance = null;
    }
  }

  function applySourceColor(sourceId, hex, options) {
    var src = sourcesById.get(sourceId);
    if (!src) return;
    var normalized = normalizeHex(hex);
    src.color = normalized;

    updatePresetSwatchActive(normalized);

    if (options && options.syncPickr && pickrInstance) {
      isSyncingPickr = true;
      try {
        pickrInstance.setColor(normalized, true);
      } catch (_err) {
        // Ignore pickr sync error
      } finally {
        isSyncingPickr = false;
      }
    }

    renderTabs();
    refreshAllOverlaysInPlace();
  }

  function positionFloatingElement(reference, floatingEl, offsetPx) {
    floatingEl.style.position = "fixed";

    var refRect = reference.getBoundingClientRect();
    var fallbackLeft = Math.max(
      10,
      Math.min(window.innerWidth - floatingEl.offsetWidth - 10, refRect.left)
    );
    var fallbackTop = Math.max(
      10,
      Math.min(
        window.innerHeight - floatingEl.offsetHeight - 10,
        refRect.bottom + offsetPx
      )
    );
    floatingEl.style.left = Math.round(fallbackLeft) + "px";
    floatingEl.style.top = Math.round(fallbackTop) + "px";

    if (
      window.FloatingUIDOM &&
      typeof window.FloatingUIDOM.computePosition === "function"
    ) {
      var middleware = [];
      if (typeof window.FloatingUIDOM.offset === "function") {
        middleware.push(window.FloatingUIDOM.offset(offsetPx));
      }
      if (typeof window.FloatingUIDOM.flip === "function") {
        middleware.push(window.FloatingUIDOM.flip());
      }
      if (typeof window.FloatingUIDOM.shift === "function") {
        middleware.push(window.FloatingUIDOM.shift({ padding: 10 }));
      }
      window.FloatingUIDOM.computePosition(reference, floatingEl, {
        strategy: "fixed",
        placement: "bottom-start",
        middleware: middleware
      })
        .then(function (pos) {
          if (!floatingEl.hidden) {
            floatingEl.style.left = Math.round(pos.x) + "px";
            floatingEl.style.top = Math.round(pos.y) + "px";
          }
        })
        .catch(function () {
          // Fallback coordinates already applied
        });
    }
  }

  function openColorPopover(sourceId, anchorEl) {
    var src = sourcesById.get(sourceId);
    if (!src || !anchorEl) return;

    colorTargetSourceId = sourceId;
    dom.colorPopoverTitle.textContent = "设置颜色 · " + src.name;
    updatePresetSwatchActive(src.color);

    if (pickrInstance) {
      isSyncingPickr = true;
      try {
        pickrInstance.setColor(src.color, true);
      } catch (_err) {
        // Ignore pickr sync error
      } finally {
        isSyncingPickr = false;
      }
    }

    dom.tabColorPopover.hidden = false;
    positionFloatingElement(anchorEl, dom.tabColorPopover, 6);
  }

  function closeColorPopover() {
    colorTargetSourceId = null;
    if (pickrInstance) {
      try {
        pickrInstance.hide();
      } catch (_err) {
        // Ignore
      }
    }
    if (dom.tabColorPopover) {
      dom.tabColorPopover.hidden = true;
    }
  }

  // Toggle Left Source Overlay Visibility
  function toggleLeftSourceOverlay() {
    showLeftSourceOverlay = !showLeftSourceOverlay;
    dom.leftPane.classList.toggle("hide-source-overlay", !showLeftSourceOverlay);
    dom.btnToggleSourceOverlay.dataset.active = showLeftSourceOverlay
      ? "true"
      : "false";
    dom.btnToggleSourceOverlay.setAttribute(
      "aria-pressed",
      showLeftSourceOverlay ? "true" : "false"
    );

    var btnText = dom.btnToggleSourceOverlay.querySelector(".btn-text");
    if (btnText) {
      btnText.textContent = showLeftSourceOverlay
        ? "取消文件来源展示"
        : "显示文件来源展示";
    }
  }

  // Insertion Point Calculation & Drag Hover Feedback
  function computeTargetInsertion(clientX, clientY) {
    var vpRect = dom.targetViewport.getBoundingClientRect();
    var inside =
      clientX >= vpRect.left &&
      clientX <= vpRect.right &&
      clientY >= vpRect.top &&
      clientY <= vpRect.bottom;

    if (!inside) {
      return { inside: false, insertIndex: -1, indicatorTop: 0 };
    }

    var cards = Array.prototype.slice.call(
      dom.targetPageList.querySelectorAll(".pdf-page-card")
    );
    var vpBorderTop = dom.targetViewport.clientTop || 0;
    var scrollTop = dom.targetViewport.scrollTop;

    if (cards.length === 0) {
      return { inside: true, insertIndex: 0, indicatorTop: 20 };
    }

    var rects = cards.map(function (c) {
      return c.getBoundingClientRect();
    });

    var insertIndex = cards.length;
    if (clientY < rects[0].top) {
      insertIndex = 0;
    } else {
      for (var i = 0; i < cards.length; i += 1) {
        var r = rects[i];
        var mid = (r.top + r.bottom) / 2;
        if (clientY >= r.top && clientY <= r.bottom) {
          insertIndex = clientY < mid ? i : i + 1;
          break;
        }
        if (i < cards.length - 1 && clientY > r.bottom && clientY < rects[i + 1].top) {
          insertIndex = i + 1;
          break;
        }
      }
    }

    var indicatorTop;
    if (insertIndex === 0) {
      indicatorTop = Math.max(
        6,
        rects[0].top - vpRect.top - vpBorderTop + scrollTop - 12
      );
    } else if (insertIndex === cards.length) {
      indicatorTop =
        rects[cards.length - 1].bottom - vpRect.top - vpBorderTop + scrollTop + 10;
    } else {
      indicatorTop =
        (rects[insertIndex - 1].bottom + rects[insertIndex].top) / 2 -
        vpRect.top -
        vpBorderTop +
        scrollTop -
        2;
    }

    return {
      inside: true,
      insertIndex: insertIndex,
      indicatorTop: Math.round(indicatorTop)
    };
  }

  function updateDragCursorPosition(clientX, clientY) {
    dom.dragCursorIndicator.style.transform =
      "translate3d(" +
      Math.round(clientX) +
      "px, " +
      Math.round(clientY) +
      "px, 0) translate(-30%, -85%)";
  }

  function updateDragHover(clientX, clientY) {
    if (!activeDrag) return;

    var info = computeTargetInsertion(clientX, clientY);
    if (!info.inside) {
      dom.targetViewport.classList.remove("is-drag-over");
      dom.insertionIndicator.hidden = true;
      return;
    }

    dom.targetViewport.classList.add("is-drag-over");
    dom.insertionIndicator.hidden = false;
    dom.insertionIndicator.style.top = info.indicatorTop + "px";

    var totalCards = targetPages.length;
    var labelText;
    if (totalCards === 0) {
      labelText = "插入到第 1 页";
    } else if (info.insertIndex === 0) {
      labelText = "插入到第 1 页上方";
    } else if (info.insertIndex >= totalCards) {
      labelText = "插入到第 " + totalCards + " 页下方";
    } else {
      labelText =
        "插入到第 " + info.insertIndex + " 页与第 " + (info.insertIndex + 1) + " 页之间";
    }
    dom.insertionIndicatorLabel.textContent = labelText;
  }

  function clearDragVisuals() {
    document.body.classList.remove("is-dragging-page");
    dom.dragCursorIndicator.hidden = true;
    dom.insertionIndicator.hidden = true;
    dom.targetViewport.classList.remove("is-drag-over");
  }

  // Outside-Drop Popover ("删除该页面" / "放回原处")
  function openOutsideDropPopover(item, originalIndex, clientX, clientY) {
    pendingOutsideDecision = {
      item: item,
      originalIndex: originalIndex
    };

    var clampedX = Math.max(4, Math.min(window.innerWidth - 4, clientX));
    var clampedY = Math.max(4, Math.min(window.innerHeight - 4, clientY));
    var virtualRef = {
      getBoundingClientRect: function () {
        return {
          x: clampedX,
          y: clampedY,
          top: clampedY,
          left: clampedX,
          right: clampedX,
          bottom: clampedY,
          width: 0,
          height: 0
        };
      }
    };

    dom.outsideDropPopover.hidden = false;
    positionFloatingElement(virtualRef, dom.outsideDropPopover, 10);
  }

  function resolveOutsideDecision(action) {
    if (!pendingOutsideDecision) return;
    var decision = pendingOutsideDecision;
    pendingOutsideDecision = null;
    dom.outsideDropPopover.hidden = true;

    if (action === "restore") {
      var insertAt = Math.max(
        0,
        Math.min(decision.originalIndex, targetPages.length)
      );
      targetPages.splice(insertAt, 0, decision.item);
      renderLeftPages();
      refreshAllOverlaysInPlace();
    } else if (action === "delete") {
      cleanupUnreferencedSources();
      renderLeftPages();
      refreshAllOverlaysInPlace();
      showToast("已删除页面", "info");
    }
  }

  // interact.js Page Dragging
  function getEventClientCoords(event, fallbackX, fallbackY) {
    var hasX = typeof event.clientX === "number" && !isNaN(event.clientX);
    var hasY = typeof event.clientY === "number" && !isNaN(event.clientY);
    var x = hasX
      ? event.clientX
      : event.client && typeof event.client.x === "number"
        ? event.client.x
        : typeof fallbackX === "number"
          ? fallbackX
          : 0;
    var y = hasY
      ? event.clientY
      : event.client && typeof event.client.y === "number"
        ? event.client.y
        : typeof fallbackY === "number"
          ? fallbackY
          : 0;
    return { x: x, y: y };
  }

  function initPageDragging() {
    if (!window.interact) return;

    window.interact(".pdf-page-card").draggable({
      autoScroll: false,
      listeners: {
        start: function (event) {
          var card =
            event.target && event.target.closest
              ? event.target.closest(".pdf-page-card")
              : null;
          if (!card) return;

          var origin = card.dataset.origin;
          var sourceId = card.dataset.sourceId;
          var pageIndex = Number(card.dataset.pageIndex);
          var uid = card.dataset.uid || "";

          if (!sourcesById.has(sourceId) || isNaN(pageIndex)) return;

          // Safely restore any unresolved outside-drop page before starting a new drag
          if (pendingOutsideDecision) {
            resolveOutsideDecision("restore");
          }
          closeColorPopover();

          var coords = getEventClientCoords(event);

          if (origin === "left") {
            var originalIndex = -1;
            for (var i = 0; i < targetPages.length; i += 1) {
              if (targetPages[i].uid === uid) {
                originalIndex = i;
                break;
              }
            }
            if (originalIndex === -1) return;

            var draggedItem = targetPages[originalIndex];
            targetPages.splice(originalIndex, 1);

            activeDrag = {
              origin: "left",
              item: draggedItem,
              originalIndex: originalIndex,
              sourceId: sourceId,
              pageIndex: pageIndex,
              lastX: coords.x,
              lastY: coords.y
            };

            renderLeftPages();
            refreshAllOverlaysInPlace();
          } else if (origin === "right") {
            activeDrag = {
              origin: "right",
              sourceId: sourceId,
              pageIndex: pageIndex,
              lastX: coords.x,
              lastY: coords.y
            };
          } else {
            return;
          }

          document.body.classList.add("is-dragging-page");
          dom.dragCursorLabel.textContent = "P" + (pageIndex + 1);
          dom.dragCursorIndicator.hidden = false;
          updateDragCursorPosition(coords.x, coords.y);
          updateDragHover(coords.x, coords.y);
        },

        move: function (event) {
          if (!activeDrag) return;
          var coords = getEventClientCoords(event);
          activeDrag.lastX = coords.x;
          activeDrag.lastY = coords.y;
          updateDragCursorPosition(coords.x, coords.y);
          updateDragHover(coords.x, coords.y);
        },

        end: function (event) {
          if (!activeDrag) return;
          var drag = activeDrag;
          activeDrag = null;
          clearDragVisuals();

          // If pointer was cancelled unexpectedly, restore left card safely
          if (
            event &&
            event.originalEvent &&
            event.originalEvent.type === "pointercancel"
          ) {
            if (drag.origin === "left") {
              var restoreAt = Math.min(drag.originalIndex, targetPages.length);
              targetPages.splice(restoreAt, 0, drag.item);
              renderLeftPages();
              refreshAllOverlaysInPlace();
            }
            return;
          }

          var coords = getEventClientCoords(event, drag.lastX, drag.lastY);
          var dropX = coords.x;
          var dropY = coords.y;
          var drop = computeTargetInsertion(dropX, dropY);

          if (drop.inside) {
            if (drag.origin === "left") {
              var leftInsertIdx = Math.max(
                0,
                Math.min(drop.insertIndex, targetPages.length)
              );
              targetPages.splice(leftInsertIdx, 0, drag.item);
              renderLeftPages();
              refreshAllOverlaysInPlace();
            } else if (drag.origin === "right") {
              var exists = targetPages.some(function (p) {
                return (
                  p.sourceId === drag.sourceId &&
                  p.sourcePageIndex === drag.pageIndex
                );
              });
              var targetIdx = drop.insertIndex;

              if (!exists) {
                targetPages.splice(Math.min(targetIdx, targetPages.length), 0, {
                  uid: nextUid(),
                  sourceId: drag.sourceId,
                  sourcePageIndex: drag.pageIndex
                });
                renderLeftPages();
                refreshAllOverlaysInPlace();
              } else {
                var src = sourcesById.get(drag.sourceId);
                var srcName = src ? src.name : "源 PDF";
                var SwalLib = getSwal();
                if (SwalLib) {
                  SwalLib.fire({
                    title: "页面已存在",
                    text:
                      "该页面（" +
                      srcName +
                      " 第 " +
                      (drag.pageIndex + 1) +
                      " 页）已经拖入到目标 PDF 中了，是否继续插入？",
                    icon: "warning",
                    showCancelButton: true,
                    confirmButtonText: "继续插入",
                    cancelButtonText: "取消",
                    confirmButtonColor: "#2563eb"
                  }).then(function (res) {
                    if (res && res.isConfirmed) {
                      targetPages.splice(
                        Math.min(targetIdx, targetPages.length),
                        0,
                        {
                          uid: nextUid(),
                          sourceId: drag.sourceId,
                          sourcePageIndex: drag.pageIndex
                        }
                      );
                      renderLeftPages();
                      refreshAllOverlaysInPlace();
                    }
                  });
                } else {
                  targetPages.splice(
                    Math.min(targetIdx, targetPages.length),
                    0,
                    {
                      uid: nextUid(),
                      sourceId: drag.sourceId,
                      sourcePageIndex: drag.pageIndex
                    }
                  );
                  renderLeftPages();
                  refreshAllOverlaysInPlace();
                }
              }
            }
          } else {
            if (drag.origin === "left") {
              openOutsideDropPopover(drag.item, drag.originalIndex, dropX, dropY);
            }
            // If drag.origin === 'right', do nothing (right-side page is never deleted)
          }
        }
      }
    });
  }

  // Clear Target & Export Merged PDF
  function handleClearTarget() {
    if (targetPages.length === 0 && !pendingOutsideDecision) return;
    var SwalLib = getSwal();
    var performClear = function () {
      if (pendingOutsideDecision) {
        pendingOutsideDecision = null;
        dom.outsideDropPopover.hidden = true;
      }
      targetPages = [];
      cleanupUnreferencedSources();
      renderLeftPages();
      refreshAllOverlaysInPlace();
      showToast("已清空目标 PDF", "info");
    };

    if (SwalLib) {
      SwalLib.fire({
        title: "清空目标 PDF？",
        text: "确定清空目标 PDF 的所有页面吗？",
        icon: "warning",
        showCancelButton: true,
        confirmButtonText: "确定清空",
        cancelButtonText: "取消",
        confirmButtonColor: "#dc2626"
      }).then(function (res) {
        if (res && res.isConfirmed) {
          performClear();
        }
      });
    } else {
      performClear();
    }
  }

  function formatExportFilename() {
    var now = new Date();
    var pad = function (n) {
      return n < 10 ? "0" + n : String(n);
    };
    var stamp =
      now.getFullYear() +
      pad(now.getMonth() + 1) +
      pad(now.getDate()) +
      "-" +
      pad(now.getHours()) +
      pad(now.getMinutes()) +
      pad(now.getSeconds());
    return "merged-" + stamp + ".pdf";
  }

  async function handleExportPdf() {
    if (isExporting) return;
    if (pendingOutsideDecision) {
      resolveOutsideDecision("restore");
    }
    if (targetPages.length === 0) return;
    if (!window.PdfMergeCore) return;

    isExporting = true;
    dom.btnExportPdf.disabled = true;
    var labelSpan = dom.btnExportPdf.querySelector("span");
    var originalLabel = labelSpan ? labelSpan.textContent : "导出 PDF";
    if (labelSpan) {
      labelSpan.textContent = "导出中...";
    }

    try {
      var bytes = await window.PdfMergeCore.exportMergedPdf(
        sourcesById,
        targetPages
      );
      var filename = formatExportFilename();
      window.PdfMergeCore.downloadPdfBytes(bytes, filename);
      showToast(
        "导出成功：" + filename + "（共 " + targetPages.length + " 页）",
        "success"
      );
    } catch (err) {
      showToast(
        "导出失败：" + (err && err.message ? err.message : "未知错误"),
        "error"
      );
    } finally {
      isExporting = false;
      if (labelSpan) {
        labelSpan.textContent = originalLabel;
      }
      updateLeftHeaderControls();
    }
  }

  // Event Binding
  function bindEvents() {
    // Prevent native HTML5 dragging on page cards so interact.js handles it cleanly
    document.addEventListener("dragstart", function (e) {
      if (e.target && e.target.closest && e.target.closest(".pdf-page-card")) {
        e.preventDefault();
      }
    });

    // External OS file drop on right pane
    dom.rightPane.addEventListener("dragenter", function (e) {
      if (!hasFileTransfer(e.dataTransfer)) return;
      e.preventDefault();
      fileDragEnterDepth += 1;
      dom.fileDropOverlay.hidden = false;
    });

    dom.rightPane.addEventListener("dragover", function (e) {
      if (!hasFileTransfer(e.dataTransfer)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      dom.fileDropOverlay.hidden = false;
    });

    dom.rightPane.addEventListener("dragleave", function (e) {
      if (!hasFileTransfer(e.dataTransfer)) return;
      fileDragEnterDepth = Math.max(0, fileDragEnterDepth - 1);
      if (fileDragEnterDepth === 0) {
        dom.fileDropOverlay.hidden = true;
      }
    });

    dom.rightPane.addEventListener("drop", function (e) {
      if (!hasFileTransfer(e.dataTransfer)) return;
      e.preventDefault();
      fileDragEnterDepth = 0;
      dom.fileDropOverlay.hidden = true;
      var files = e.dataTransfer ? e.dataTransfer.files : null;
      if (files && files.length > 0) {
        handleImportedFiles(files);
      }
    });

    // Prevent browser from navigating away if OS files are dropped outside right pane
    window.addEventListener("dragover", function (e) {
      if (!hasFileTransfer(e.dataTransfer)) return;
      if (!dom.rightPane.contains(e.target)) {
        e.preventDefault();
        e.dataTransfer.dropEffect = "none";
      }
    });

    window.addEventListener("drop", function (e) {
      if (!hasFileTransfer(e.dataTransfer)) return;
      if (!dom.rightPane.contains(e.target)) {
        e.preventDefault();
      }
    });

    // File input triggers
    dom.btnAddPdf.addEventListener("click", function () {
      dom.pdfFileInput.click();
    });

    dom.sourceEmptyDropzone.addEventListener("click", function () {
      dom.pdfFileInput.click();
    });

    dom.sourceEmptyDropzone.addEventListener("keydown", function (e) {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        dom.pdfFileInput.click();
      }
    });

    dom.pdfFileInput.addEventListener("change", function () {
      var files = dom.pdfFileInput.files;
      if (files && files.length > 0) {
        handleImportedFiles(files);
      }
      dom.pdfFileInput.value = "";
    });

    // Source tabs: click to switch/close, right-click to open color popover
    dom.sourceTabs.addEventListener("click", function (e) {
      var closeBtn = e.target.closest(".tab-close");
      var tab = e.target.closest(".source-tab");
      if (!tab) return;
      var sourceId = tab.dataset.sourceId;
      if (closeBtn) {
        e.stopPropagation();
        closeSourceTab(sourceId);
      } else {
        switchActiveSource(sourceId);
      }
    });

    dom.sourceTabs.addEventListener("keydown", function (e) {
      if (e.key !== "Enter" && e.key !== " ") return;
      var tab = e.target.closest(".source-tab");
      if (!tab || e.target.closest(".tab-close")) return;
      e.preventDefault();
      switchActiveSource(tab.dataset.sourceId);
    });

    dom.sourceTabs.addEventListener("contextmenu", function (e) {
      var tab = e.target.closest(".source-tab");
      if (!tab) return;
      e.preventDefault();
      openColorPopover(tab.dataset.sourceId, tab);
    });

    // Tab color popover controls
    dom.colorPresetGrid.addEventListener("click", function (e) {
      var btn = e.target.closest(".color-swatch-btn");
      if (!btn || !colorTargetSourceId) return;
      applySourceColor(colorTargetSourceId, btn.dataset.color, { syncPickr: true });
    });

    dom.btnCloseColorPopover.addEventListener("click", function () {
      closeColorPopover();
    });

    document.addEventListener("mousedown", function (e) {
      if (dom.tabColorPopover.hidden) return;
      if (
        dom.tabColorPopover.contains(e.target) ||
        (e.target.closest && (e.target.closest(".pcr-app") || e.target.closest(".pickr")))
      ) {
        return;
      }
      closeColorPopover();
    });

    // Left header controls
    dom.btnToggleSourceOverlay.addEventListener("click", toggleLeftSourceOverlay);
    dom.btnClearTarget.addEventListener("click", handleClearTarget);
    dom.btnExportPdf.addEventListener("click", handleExportPdf);

    // Outside-drop popover actions
    dom.btnOutsideDelete.addEventListener("click", function () {
      resolveOutsideDecision("delete");
    });

    dom.btnOutsideRestore.addEventListener("click", function () {
      resolveOutsideDecision("restore");
    });

    // Keyboard shortcuts (Escape)
    document.addEventListener("keydown", function (e) {
      if (e.key !== "Escape") return;
      if (!dom.tabColorPopover.hidden) {
        closeColorPopover();
      }
      if (pendingOutsideDecision) {
        resolveOutsideDecision("restore");
      }
    });

    // Wheel scrolling during drag: recalculate insertion indicator immediately
    dom.targetViewport.addEventListener(
      "scroll",
      function () {
        if (activeDrag) {
          updateDragHover(activeDrag.lastX, activeDrag.lastY);
        }
      },
      { passive: true }
    );

    window.addEventListener(
      "wheel",
      function () {
        if (activeDrag) {
          window.requestAnimationFrame(function () {
            if (activeDrag) {
              updateDragHover(activeDrag.lastX, activeDrag.lastY);
            }
          });
        }
      },
      { passive: true }
    );

    // Safety cleanup if window loses focus mid-drag
    window.addEventListener("blur", function () {
      if (!activeDrag) return;
      var drag = activeDrag;
      activeDrag = null;
      clearDragVisuals();
      if (drag.origin === "left") {
        var restoreAt = Math.min(drag.originalIndex, targetPages.length);
        targetPages.splice(restoreAt, 0, drag.item);
        renderLeftPages();
        refreshAllOverlaysInPlace();
      }
    });
  }

  function exposeDebugHook() {
    window.__PDFMERGE_DEBUG__ = {
      getState: function () {
        return {
          openSourceIds: openSourceIds.slice(),
          activeSourceId: activeSourceId,
          sources: Array.from(sourcesById.values()).map(function (s) {
            return {
              id: s.id,
              name: s.name,
              color: s.color,
              numPages: s.numPages
            };
          }),
          targetPages: targetPages.map(function (p) {
            return {
              uid: p.uid,
              sourceId: p.sourceId,
              sourcePageIndex: p.sourcePageIndex
            };
          }),
          showLeftSourceOverlay: showLeftSourceOverlay,
          isDragging: Boolean(activeDrag),
          hasPendingOutsideDecision: Boolean(pendingOutsideDecision)
        };
      },
      importPdfBytes: function (uint8, fileName) {
        return handleImportedEntries([{ bytes: uint8, name: fileName }]);
      },
      exportCurrentPdfBytes: function () {
        return window.PdfMergeCore.exportMergedPdf(sourcesById, targetPages);
      },
      computeTargetInsertion: computeTargetInsertion
    };
  }

  function cacheDom() {
    dom.workspaceSplit = document.getElementById("workspace-split");
    dom.leftPane = document.getElementById("left-pane");
    dom.rightPane = document.getElementById("right-pane");

    dom.targetPageCount = document.getElementById("target-page-count");
    dom.btnToggleSourceOverlay = document.getElementById("btn-toggle-source-overlay");
    dom.btnClearTarget = document.getElementById("btn-clear-target");
    dom.btnExportPdf = document.getElementById("btn-export-pdf");

    dom.targetViewport = document.getElementById("target-pdf-viewport");
    dom.targetEmptyState = document.getElementById("target-empty-state");
    dom.targetPageList = document.getElementById("target-page-list");
    dom.insertionIndicator = document.getElementById("insertion-indicator");
    dom.insertionIndicatorLabel = document.getElementById("insertion-indicator-label");

    dom.sourceTabs = document.getElementById("source-tabs");
    dom.btnAddPdf = document.getElementById("btn-add-pdf");
    dom.pdfFileInput = document.getElementById("pdf-file-input");

    dom.sourceViewport = document.getElementById("source-pdf-viewport");
    dom.sourceEmptyDropzone = document.getElementById("source-empty-dropzone");
    dom.sourcePageList = document.getElementById("source-page-list");
    dom.fileDropOverlay = document.getElementById("file-drop-overlay");

    dom.dragCursorIndicator = document.getElementById("drag-cursor-indicator");
    dom.dragCursorLabel = document.getElementById("drag-cursor-label");

    dom.tabColorPopover = document.getElementById("tab-color-popover");
    dom.colorPopoverTitle = document.getElementById("color-popover-title");
    dom.btnCloseColorPopover = document.getElementById("btn-close-color-popover");
    dom.colorPresetGrid = document.getElementById("color-preset-grid");
    dom.pickrMount = document.getElementById("pickr-mount");

    dom.outsideDropPopover = document.getElementById("outside-drop-popover");
    dom.btnOutsideDelete = document.getElementById("btn-outside-delete");
    dom.btnOutsideRestore = document.getElementById("btn-outside-restore");
  }

  function init() {
    cacheDom();

    if (window.PdfMergeCore && typeof window.PdfMergeCore.init === "function") {
      window.PdfMergeCore.init();
    }

    if (typeof window.Split === "function" && dom.leftPane && dom.rightPane) {
      window.Split(["#left-pane", "#right-pane"], {
        sizes: [50, 50],
        minSize: 280,
        gutterSize: 8
      });
    }

    if (window.lucide && typeof window.lucide.createIcons === "function") {
      window.lucide.createIcons();
    }

    initColorPresetGrid();
    initPickr();
    setupPreviewObservers();
    bindEvents();
    initPageDragging();
    exposeDebugHook();
    renderAll();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();

(function () {
  var root = document.documentElement;
  var stage = document.getElementById('pjax-stage');
  var loader = document.getElementById('pjax-loader');
  var progressFill = document.getElementById('progress-fill');
  var ringProgress = document.getElementById('ring-progress');
  var nav = document.getElementById('primary-nav');
  var navSlider = document.getElementById('nav-slider');
  var themeBtn = document.getElementById('theme-toggle');
  var fxBtn = document.getElementById('fx-toggle');
  var backTop = document.getElementById('back-top');

  var reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var mobileMQ = window.matchMedia && window.matchMedia('(max-width: 680px)');
  var saveData = !!(navigator.connection && navigator.connection.saveData);
  var RING_CIRC = 119.38;
  var prefetchCache = new Map();
  var jsonCache = new Map();
  var searchIndexCache = null;
  var searchIndexPromise = null;
  var isNavigating = false;
  var navSeq = 0;
  var loaderTimer = null;
  var loaderDelayTimer = null;

  function runWhenIdle(fn, timeoutMs) {
    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(fn, { timeout: timeoutMs || 600 });
    } else {
      setTimeout(fn, 90);
    }
  }

  function fetchJsonCached(url, ttlMs, fetchOpts) {
    var now = Date.now();
    var ttl = typeof ttlMs === 'number' ? ttlMs : 30000;
    var entry = jsonCache.get(url);
    if (entry) {
      if (entry.data !== undefined && (now - entry.ts) < ttl) {
        return Promise.resolve(entry.data);
      }
      if (entry.promise) return entry.promise;
    }
    var p = fetch(url, fetchOpts || undefined)
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(function (data) {
        jsonCache.set(url, { ts: Date.now(), data: data, promise: null });
        return data;
      })
      .catch(function (err) {
        var cur = jsonCache.get(url);
        if (cur && cur.promise === p) jsonCache.delete(url);
        throw err;
      });
    jsonCache.set(url, { ts: now, data: entry ? entry.data : undefined, promise: p });
    return p;
  }

  function patchStatsCache(slug, d) {
    if (!slug || !d || typeof d !== 'object') return;
    var entry = jsonCache.get('/api/stats');
    if (!entry || !entry.data || !Array.isArray(entry.data.items)) return;
    var items = entry.data.items;
    var found = false;
    for (var i = 0; i < items.length; i++) {
      if (items[i] && items[i].slug === slug) {
        if (typeof d.views === 'number') items[i].views = d.views;
        if (typeof d.likes === 'number') items[i].likes = d.likes;
        found = true;
        break;
      }
    }
    if (!found) {
      items.push({ slug: slug, views: d.views || 0, likes: d.likes || 0 });
    }
    entry.ts = Date.now();
  }

  /* ---------------------------------------------------------
     1. Zero-Reflow GPU Scroll Progress + SVG Ring + TOC Spy (Single RAF)
     --------------------------------------------------------- */
  var maxScroll = 1;
  var scrollTicking = false;
  var metricsRaf = 0;
  var resizeRaf = 0;
  var lastScrollRatio = -1;
  var backTopShown = false;
  var fabsEl = null;
  var fabsShown = false;
  var tocEntries = [];
  var activeTocId = '';
  var tocSliderEl = null;
  var desktopTocEl = null;
  var toastEl = null;
  var toastTimer = null;
  var scrollMemo = new Map();
  var currentUrlKey = window.location.pathname + window.location.search;
  if ('scrollRestoration' in history) {
    try { history.scrollRestoration = 'manual'; } catch (_) {}
  }

  function showToast(msg) {
    if (typeof hideResumePill === 'function') hideResumePill();
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.id = 'sky-toast';
      toastEl.className = 'sky-toast';
      toastEl.setAttribute('role', 'status');
      toastEl.setAttribute('aria-live', 'polite');
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = msg;
    toastEl.classList.add('is-shown');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      if (toastEl) toastEl.classList.remove('is-shown');
    }, 1800);
  }

  function copyText(text, onOk) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        if (onOk) onOk();
      }).catch(function () { fallbackCopy(text, onOk); });
    } else {
      fallbackCopy(text, onOk);
    }
  }

  function fallbackCopy(text, onOk) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand('copy');
      document.body.removeChild(ta);
      if (ok && onOk) onOk();
    } catch (_) {}
  }

  function recalcTocOffsets() {
    if (!tocEntries.length) return;
    var sy = window.scrollY || root.scrollTop || 0;
    for (var i = 0; i < tocEntries.length; i++) {
      tocEntries[i].top = tocEntries[i].el.getBoundingClientRect().top + sy;
    }
  }

  function moveTocSlider(force) {
    if (!tocSliderEl || !desktopTocEl || !desktopTocEl.isConnected) return;
    var act = desktopTocEl.querySelector('.toc-link.is-active');
    if (!act) {
      tocSliderEl.style.opacity = '0';
      return;
    }
    var y = act.offsetTop;
    var h = act.offsetHeight;
    if (!h) return;
    tocSliderEl.style.height = h + 'px';
    tocSliderEl.style.transform = 'translate3d(0, ' + y + 'px, 0)';
    tocSliderEl.style.opacity = '1';
    if (!force && desktopTocEl.scrollHeight > desktopTocEl.clientHeight + 6) {
      var viewTop = desktopTocEl.scrollTop;
      var viewBot = viewTop + desktopTocEl.clientHeight;
      var linkTop = y + 36;
      if (linkTop < viewTop + 20) desktopTocEl.scrollTop = Math.max(0, linkTop - 28);
      else if (linkTop + h > viewBot - 20) desktopTocEl.scrollTop = linkTop + h - desktopTocEl.clientHeight + 28;
    }
  }

  function syncTocActive(y) {
    if (!tocEntries.length) return;
    var cur = tocEntries[0].id;
    var pivot = y + 110;
    for (var i = 0; i < tocEntries.length; i++) {
      if (tocEntries[i].top <= pivot) cur = tocEntries[i].id;
      else break;
    }
    if (cur === activeTocId) return;
    activeTocId = cur;
    for (var j = 0; j < tocEntries.length; j++) {
      var on = tocEntries[j].id === cur;
      var links = tocEntries[j].links;
      for (var k = 0; k < links.length; k++) {
        links[k].classList.toggle('is-active', on);
      }
    }
    moveTocSlider(false);
  }

  function recalcMetrics() {
    metricsRaf = 0;
    maxScroll = Math.max(1, root.scrollHeight - window.innerHeight);
    lastScrollRatio = -1;
    recalcTocOffsets();
    paintScroll();
    moveTocSlider(true);
  }

  function scheduleMetrics() {
    if (!metricsRaf) {
      metricsRaf = requestAnimationFrame(recalcMetrics);
    }
  }

  function paintScroll() {
    scrollTicking = false;
    var y = window.scrollY || root.scrollTop || 0;
    var ratio = Math.min(1, Math.max(0, y / maxScroll));
    var ratioChanged = Math.abs(ratio - lastScrollRatio) >= 0.0005;
    if (ratioChanged) {
      lastScrollRatio = ratio;
      if (progressFill) {
        progressFill.style.transform = 'scaleX(' + ratio.toFixed(4) + ')';
      }
    }
    var backTopJustShown = false;
    if (backTop) {
      var shouldShow = y > 340;
      if (shouldShow !== backTopShown) {
        backTopShown = shouldShow;
        backTopJustShown = shouldShow;
        backTop.classList.toggle('is-shown', shouldShow);
      }
    }
    if (ringProgress && backTopShown && (ratioChanged || backTopJustShown)) {
      ringProgress.style.strokeDashoffset = (RING_CIRC * (1 - ratio)).toFixed(2);
    }
    if (fabsEl && fabsEl.isConnected) {
      var showFabs = y > 260;
      if (showFabs !== fabsShown) {
        fabsShown = showFabs;
        fabsEl.classList.toggle('is-shown', showFabs);
      }
    }
    if (activeResumeSlug) {
      if (resumePillShown && y > 180) hideResumePill();
      if (y > 120) {
        clearTimeout(resumeSaveTimer);
        var rsl = activeResumeSlug;
        resumeSaveTimer = setTimeout(function () {
          if (activeResumeSlug === rsl) saveReadPosNow(rsl);
        }, 900);
      }
    }
    syncTocActive(y);
  }

  function onScroll() {
    if (!scrollTicking) {
      scrollTicking = true;
      requestAnimationFrame(paintScroll);
    }
  }

  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', function () {
    if (resizeRaf) return;
    resizeRaf = requestAnimationFrame(function () {
      resizeRaf = 0;
      lastSliderEl = null;
      recalcMetrics();
      updateNavState();
      syncCatBarFade();
      syncAllCatSliders(true);
    });
  }, { passive: true });
  window.addEventListener('load', scheduleMetrics, { passive: true });

  if (backTop) {
    backTop.addEventListener('click', function () {
      window.scrollTo({ top: 0, behavior: reducedMotion ? 'auto' : 'smooth' });
    });
  }

  /* ---------------------------------------------------------
     2. Dedicated Top PJAX Shimmer Loader (GPU scaleX + opacity)
     --------------------------------------------------------- */
  function startLoader(delayMs) {
    if (!loader) return;
    clearTimeout(loaderTimer);
    clearTimeout(loaderDelayTimer);
    var fire = function () {
      loader.classList.remove('is-done', 'is-loading');
      loader.style.transform = 'scaleX(0)';
      requestAnimationFrame(function () {
        if (!isNavigating) return;
        loader.classList.add('is-loading');
        loader.style.transform = 'scaleX(0.74)';
      });
    };
    if (delayMs > 0) {
      loaderDelayTimer = setTimeout(fire, delayMs);
    } else {
      fire();
    }
  }

  function finishLoader() {
    if (!loader) return;
    clearTimeout(loaderTimer);
    clearTimeout(loaderDelayTimer);
    if (!loader.classList.contains('is-loading')) return;
    loader.classList.remove('is-loading');
    loader.classList.add('is-done');
    loader.style.transform = 'scaleX(1)';
    loaderTimer = setTimeout(function () {
      loader.classList.remove('is-done');
      loader.style.transform = 'scaleX(0)';
    }, 340);
  }

  /* ---------------------------------------------------------
     3. Desktop Sliding Pill + Mobile Grid Active State
     --------------------------------------------------------- */
  var lastSliderEl = null;

  function matchNavKey(pathname) {
    var p = pathname || window.location.pathname;
    if (p.indexOf('/moments') === 0) return '/moments';
    if (p.indexOf('/gallery') === 0) return '/gallery';
    if (p.indexOf('/archive') === 0) return '/archive';
    if (p.indexOf('/tags') === 0 || p.indexOf('/tag/') === 0) return '/tags';
    if (p.indexOf('/about') === 0) return '/about';
    if (p.indexOf('/search') === 0) return '/search';
    return '/';
  }

  function moveSliderTo(el, force) {
    if (!nav || !navSlider || !el) return;
    if (mobileMQ && mobileMQ.matches) return;
    if (!force && el === lastSliderEl) return;
    var navRect = nav.getBoundingClientRect();
    var rect = el.getBoundingClientRect();
    if (!rect.width) return;
    lastSliderEl = el;
    navSlider.style.width = rect.width + 'px';
    navSlider.style.transform = 'translate3d(' + (rect.left - navRect.left).toFixed(1) + 'px, 0, 0)';
    navSlider.style.opacity = '1';
  }

  function updateNavState(pathname) {
    if (!nav) return;
    var key = matchNavKey(pathname);
    var active = null;
    nav.querySelectorAll('a[data-nav]').forEach(function (a) {
      var on = a.getAttribute('data-nav') === key;
      a.classList.toggle('is-active', on);
      if (on) active = a;
    });
    if (active) moveSliderTo(active, false);
  }

  if (nav) {
    nav.addEventListener('mouseover', function (e) {
      var a = e.target.closest('a[data-nav]');
      if (a) moveSliderTo(a, false);
    });
    nav.addEventListener('mouseleave', function () {
      updateNavState();
    });
  }

  /* ---------------------------------------------------------
     4. Silky Circular-Ripple Day/Night Theme Toggle
     --------------------------------------------------------- */
  function store(key, val) {
    try { localStorage.setItem(key, val); } catch (_) { /* storage disabled: keep in-memory state only */ }
  }

  function giscusThemeFor(mode) {
    return mode === 'dark' ? 'noborder_dark' : 'noborder_light';
  }

  function syncGiscusTheme(mode) {
    var iframe = document.querySelector('iframe.giscus-frame');
    if (!iframe || !iframe.contentWindow) return;
    try {
      iframe.contentWindow.postMessage(
        { giscus: { setConfig: { theme: giscusThemeFor(mode) } } },
        'https://giscus.app'
      );
    } catch (_) {}
  }

  function syncThemeColor(mode) {
    var tc = document.querySelector('meta[name="theme-color"]');
    if (tc) tc.setAttribute('content', mode === 'dark' ? '#0c1426' : '#f4f9ff');
  }

  function applyTheme(next) {
    root.setAttribute('data-theme', next);
    store('asmblog-theme', next);
    syncThemeColor(next);
    syncGiscusTheme(next);
  }

  if (themeBtn) {
    themeBtn.addEventListener('click', function (e) {
      var cur = root.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
      var next = cur === 'dark' ? 'light' : 'dark';

      if (!document.startViewTransition || reducedMotion) {
        applyTheme(next);
        return;
      }

      var rect = themeBtn.getBoundingClientRect();
      var x = e.clientX || (rect.left + rect.width / 2);
      var y = e.clientY || (rect.top + rect.height / 2);
      var maxR = Math.hypot(
        Math.max(x, window.innerWidth - x),
        Math.max(y, window.innerHeight - y)
      );

      root.classList.add('theme-ripple');
      var vt = document.startViewTransition(function () {
        applyTheme(next);
      });
      vt.ready.then(function () {
        document.documentElement.animate(
          {
            clipPath: [
              'circle(0px at ' + x + 'px ' + y + 'px)',
              'circle(' + maxR + 'px at ' + x + 'px ' + y + 'px)'
            ]
          },
          {
            duration: 460,
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
            pseudoElement: '::view-transition-new(root)'
          }
        );
      }).catch(function () {});
      vt.finished.finally(function () {
        root.classList.remove('theme-ripple');
      });
    });
  }

  if (fxBtn) {
    fxBtn.addEventListener('click', function () {
      var off = root.getAttribute('data-fx') === 'off';
      if (off) {
        root.removeAttribute('data-fx');
        store('asmblog-fx', 'on');
        showToast('已开启点击星光 ✦');
      } else {
        root.setAttribute('data-fx', 'off');
        store('asmblog-fx', 'off');
        showToast('已关闭点击星光');
      }
    });
  }

  /* ---------------------------------------------------------
     5. Lightweight Pastel Star Click Sparkles + Avatar Boing
     --------------------------------------------------------- */
  var sparkColors = ['#5cb8ff', '#ff94c2', '#ffd86b', '#b9a4ff'];
  var sparkGlyphs = ['✦', '✧', '★', '✦'];

  document.addEventListener('pointerdown', function (e) {
    if (reducedMotion || root.getAttribute('data-fx') === 'off') return;
    if (e.button !== 0) return;
    if (e.target && e.target.closest && e.target.closest('#img-lightbox, #cmd-search, #toc-sheet, #bgm-dock')) return;
    var count = 5;
    var frag = document.createDocumentFragment();
    var nodes = [];
    for (var i = 0; i < count; i++) {
      var sp = document.createElement('span');
      sp.className = 'click-spark';
      sp.textContent = sparkGlyphs[i % sparkGlyphs.length];
      sp.style.left = e.clientX + 'px';
      sp.style.top = e.clientY + 'px';
      sp.style.color = sparkColors[(i + Math.floor(Math.random() * 4)) % sparkColors.length];
      var angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.45;
      var dist = 20 + Math.random() * 20;
      sp.style.setProperty('--tx', (Math.cos(angle) * dist).toFixed(1) + 'px');
      sp.style.setProperty('--ty', (Math.sin(angle) * dist - 6).toFixed(1) + 'px');
      sp.style.setProperty('--rot', ((Math.random() - 0.5) * 120).toFixed(0) + 'deg');
      frag.appendChild(sp);
      nodes.push(sp);
    }
    document.body.appendChild(frag);
    setTimeout(function () {
      for (var j = 0; j < nodes.length; j++) {
        if (nodes[j].parentNode) nodes[j].parentNode.removeChild(nodes[j]);
      }
    }, 680);
  });

  function bindAvatarBoing() {
    var ring = document.querySelector('.avatar-ring');
    if (!ring || ring.dataset.boingBound) return;
    ring.dataset.boingBound = '1';
    ring.addEventListener('click', function () {
      if (reducedMotion) return;
      ring.classList.remove('is-boing');
      void ring.offsetWidth;
      ring.classList.add('is-boing');
      if (root.getAttribute('data-fx') === 'off') return;
      var pops = ['♡', '✦'];
      pops.forEach(function (ch, idx) {
        var el = document.createElement('span');
        el.className = 'avatar-pop';
        el.textContent = ch;
        el.style.setProperty('--px', (idx === 0 ? -16 : 16) + 'px');
        el.style.color = idx === 0 ? '#ff94c2' : '#5cb8ff';
        ring.appendChild(el);
        setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 740);
      });
    });
  }

  /* ---------------------------------------------------------
     6. Zero-Blur GPU Gallery Lightbox (HD Original + Pan + Pinch + Wheel + Swipe-Down)
     --------------------------------------------------------- */
  var lb = {
    el: null, img: null, cap: null, badge: null, orig: null, zoomBtn: null, prev: null, next: null,
    items: [], idx: 0, lastTap: 0, zoomed: false, loadSeq: 0,
    scale: 1, tx: 0, ty: 0, ptrs: new Map(),
    pinchDist: 0, pinchMidX: 0, pinchMidY: 0,
    dragAxis: '', startX: 0, startY: 0, startTx: 0, startTy: 0,
    moved: false, suppressClick: false
  };
  var loadedOrigs = new Set();

  function extractOrigUrl(urlStr) {
    if (!urlStr) return '';
    try {
      var u = new URL(urlStr, window.location.origin);
      var o = (u.searchParams.get('orig') || '').trim();
      if (o && (o.indexOf('/') === 0 || /^https?:\/\//i.test(o))) return o;
    } catch (_) {}
    return '';
  }

  function clampLightboxPan() {
    if (!lb.img) return;
    if (lb.scale <= 1.02) {
      lb.tx = 0;
      lb.ty = 0;
      return;
    }
    var bw = lb.img.offsetWidth || 0;
    var bh = lb.img.offsetHeight || 0;
    var maxX = Math.max(0, (bw * lb.scale - window.innerWidth * 0.92) / 2);
    var maxY = Math.max(0, (bh * lb.scale - window.innerHeight * 0.86) / 2);
    if (lb.tx > maxX) lb.tx = maxX;
    if (lb.tx < -maxX) lb.tx = -maxX;
    if (lb.ty > maxY) lb.ty = maxY;
    if (lb.ty < -maxY) lb.ty = -maxY;
  }

  function applyLightboxTransform(animate) {
    if (!lb.img) return;
    lb.zoomed = lb.scale > 1.04;
    lb.img.classList.toggle('is-anim', !!animate && !reducedMotion);
    lb.img.classList.toggle('is-zoomed', lb.zoomed);
    lb.img.style.transform =
      'translate3d(' + lb.tx.toFixed(1) + 'px,' + lb.ty.toFixed(1) + 'px,0) scale(' + lb.scale.toFixed(4) + ')';
    if (lb.zoomBtn) {
      lb.zoomBtn.classList.toggle('is-active', lb.zoomed);
      lb.zoomBtn.textContent = lb.zoomed ? ('🔍 ' + lb.scale.toFixed(1) + 'x 还原') : '🔍 放大';
    }
  }

  function zoomLightboxAt(nextScale, clientX, clientY, animate) {
    if (!lb.img) return;
    var clamped = Math.max(1, Math.min(4, nextScale));
    if (clamped <= 1.03) {
      lb.scale = 1;
      lb.tx = 0;
      lb.ty = 0;
      applyLightboxTransform(animate);
      return;
    }
    var oldScale = lb.scale || 1;
    if (typeof clientX === 'number' && typeof clientY === 'number') {
      var r = lb.img.getBoundingClientRect();
      var cx = r.left + r.width / 2 - lb.tx;
      var cy = r.top + r.height / 2 - lb.ty;
      var dx = (clientX - (cx + lb.tx)) / oldScale;
      var dy = (clientY - (cy + lb.ty)) / oldScale;
      lb.tx = clientX - cx - dx * clamped;
      lb.ty = clientY - cy - dy * clamped;
    }
    lb.scale = clamped;
    clampLightboxPan();
    applyLightboxTransform(animate);
  }

  function setLightboxZoom(on, clientX, clientY) {
    if (!lb.img) return;
    if (on) {
      zoomLightboxAt(2.2, clientX, clientY, true);
    } else {
      lb.scale = 1;
      lb.tx = 0;
      lb.ty = 0;
      applyLightboxTransform(true);
    }
  }

  function preloadAdjacent(idx) {
    if (lb.items.length <= 1) return;
    var neighbors = [(idx + 1) % lb.items.length, (idx - 1 + lb.items.length) % lb.items.length];
    neighbors.forEach(function (ni) {
      var it = lb.items[ni];
      if (!it || !it.src) return;
      var pre = new Image();
      pre.decoding = 'async';
      pre.src = it.src;
    });
  }

  function ensureLightbox() {
    if (lb.el) return;
    var wrap = document.createElement('div');
    wrap.id = 'img-lightbox';
    wrap.className = 'lightbox';
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-modal', 'true');
    wrap.setAttribute('aria-label', '图片预览');
    wrap.innerHTML =
      '<button class="lightbox-close" type="button" aria-label="关闭">✕</button>' +
      '<button class="lightbox-nav lightbox-prev" type="button" aria-label="上一张">‹</button>' +
      '<img class="lightbox-img" alt="" draggable="false">' +
      '<button class="lightbox-nav lightbox-next" type="button" aria-label="下一张">›</button>' +
      '<div class="lightbox-bar"><span class="lightbox-cap"></span><span class="lightbox-badge hidden"></span><button class="lightbox-zoom" type="button" aria-label="缩放预览">🔍 放大</button><a class="lightbox-orig" target="_blank" rel="noopener">原图 ↗</a></div>';
    document.body.appendChild(wrap);

    lb.el = wrap;
    lb.img = wrap.querySelector('.lightbox-img');
    lb.cap = wrap.querySelector('.lightbox-cap');
    lb.badge = wrap.querySelector('.lightbox-badge');
    lb.orig = wrap.querySelector('.lightbox-orig');
    lb.zoomBtn = wrap.querySelector('.lightbox-zoom');
    lb.prev = wrap.querySelector('.lightbox-prev');
    lb.next = wrap.querySelector('.lightbox-next');

    wrap.querySelector('.lightbox-close').addEventListener('click', closeLightbox);
    lb.prev.addEventListener('click', function (e) { e.stopPropagation(); stepLightbox(-1); });
    lb.next.addEventListener('click', function (e) { e.stopPropagation(); stepLightbox(1); });
    lb.zoomBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      setLightboxZoom(!lb.zoomed);
    });
    lb.img.addEventListener('dblclick', function (e) {
      e.preventDefault();
      e.stopPropagation();
      setLightboxZoom(!lb.zoomed, e.clientX, e.clientY);
    });
    wrap.addEventListener('click', function (e) {
      if (lb.suppressClick) { lb.suppressClick = false; return; }
      if (e.target === wrap) closeLightbox();
    });

    wrap.addEventListener('wheel', function (e) {
      if (!wrap.classList.contains('is-open')) return;
      e.preventDefault();
      var factor = e.deltaY < 0 ? 1.15 : 0.87;
      zoomLightboxAt(lb.scale * factor, e.clientX, e.clientY, false);
    }, { passive: false });

    wrap.addEventListener('pointerdown', function (e) {
      if (!wrap.classList.contains('is-open')) return;
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      if (e.target && e.target.closest && e.target.closest('button, a, .lightbox-bar')) return;
      if (e.target !== lb.img && lb.scale <= 1.04) return;
      if (e.pointerType !== 'mouse') e.preventDefault();
      lb.suppressClick = false;
      lb.ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY, captured: false });
      if (lb.ptrs.size === 1) {
        lb.startX = e.clientX;
        lb.startY = e.clientY;
        lb.startTx = lb.tx;
        lb.startTy = lb.ty;
        lb.moved = false;
        lb.dragAxis = lb.scale > 1.04 ? 'pan' : '';
      } else if (lb.ptrs.size === 2) {
        var pts = Array.from(lb.ptrs.values());
        lb.pinchDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        lb.pinchMidX = (pts[0].x + pts[1].x) / 2;
        lb.pinchMidY = (pts[0].y + pts[1].y) / 2;
        lb.dragAxis = 'pinch';
        lb.moved = true;
        lb.img.classList.remove('is-anim');
        try { wrap.setPointerCapture(e.pointerId); } catch (_) {}
      }
    });

    wrap.addEventListener('pointermove', function (e) {
      var curPtr = lb.ptrs.get(e.pointerId);
      if (!curPtr) return;
      e.preventDefault();
      curPtr.x = e.clientX;
      curPtr.y = e.clientY;
      if (lb.ptrs.size === 2) {
        var pts = Array.from(lb.ptrs.values());
        var dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        var mx = (pts[0].x + pts[1].x) / 2;
        var my = (pts[0].y + pts[1].y) / 2;
        if (lb.pinchDist > 10 && dist > 10) {
          lb.tx += (mx - lb.pinchMidX);
          lb.ty += (my - lb.pinchMidY);
          zoomLightboxAt(lb.scale * (dist / lb.pinchDist), mx, my, false);
        }
        lb.pinchDist = dist;
        lb.pinchMidX = mx;
        lb.pinchMidY = my;
        return;
      }
      if (lb.ptrs.size !== 1) return;
      var dx = e.clientX - lb.startX;
      var dy = e.clientY - lb.startY;
      if (Math.hypot(dx, dy) > 5) {
        lb.moved = true;
        if (!curPtr.captured) {
          curPtr.captured = true;
          try { wrap.setPointerCapture(e.pointerId); } catch (_) {}
        }
        if (lb.dragAxis === 'pan') lb.img.classList.add('is-dragging');
      }
      if (!lb.moved) return;

      if (lb.dragAxis === 'pan') {
        lb.tx = lb.startTx + dx;
        lb.ty = lb.startTy + dy;
        clampLightboxPan();
        applyLightboxTransform(false);
        return;
      }
      if (!lb.dragAxis && Math.hypot(dx, dy) > 10) {
        if (Math.abs(dx) > Math.abs(dy) && lb.items.length > 1) lb.dragAxis = 'x';
        else if (dy > 0) lb.dragAxis = 'y';
        else lb.dragAxis = 'none';
      }
      if (lb.dragAxis === 'x') {
        lb.tx = dx * 0.72;
        lb.ty = 0;
        applyLightboxTransform(false);
      } else if (lb.dragAxis === 'y') {
        var pull = Math.max(0, dy);
        lb.tx = dx * 0.25;
        lb.ty = pull;
        lb.el.classList.add('is-swiping');
        var sc = Math.max(0.82, 1 - pull / 950);
        lb.img.classList.remove('is-anim');
        lb.img.style.transform =
          'translate3d(' + lb.tx.toFixed(1) + 'px,' + pull.toFixed(1) + 'px,0) scale(' + sc.toFixed(4) + ')';
        lb.el.style.background = 'rgba(11, 18, 34, ' + Math.max(0.22, 0.92 - pull / 480).toFixed(3) + ')';
      }
    });

    function endLbPtr(e) {
      if (!lb.ptrs.has(e.pointerId)) return;
      lb.ptrs.delete(e.pointerId);
      if (lb.ptrs.size === 1) {
        var rem = lb.ptrs.values().next().value;
        lb.startX = rem.x;
        lb.startY = rem.y;
        lb.startTx = lb.tx;
        lb.startTy = lb.ty;
        lb.pinchDist = 0;
        lb.dragAxis = lb.scale > 1.04 ? 'pan' : '';
        return;
      }
      if (lb.ptrs.size > 0) return;

      lb.pinchDist = 0;
      lb.img.classList.remove('is-dragging');
      lb.el.classList.remove('is-swiping');
      lb.el.style.background = '';
      if (lb.moved) lb.suppressClick = true;

      var axis = lb.dragAxis;
      lb.dragAxis = '';
      if (!lb.moved && e.pointerType === 'touch') {
        var now = Date.now();
        if (now - lb.lastTap < 280) {
          lb.lastTap = 0;
          setLightboxZoom(!lb.zoomed, e.clientX, e.clientY);
        } else {
          lb.lastTap = now;
        }
      } else if (axis === 'x') {
        if (Math.abs(lb.tx) > 46 && lb.items.length > 1) {
          stepLightbox(lb.tx < 0 ? 1 : -1);
        } else {
          lb.tx = 0;
          applyLightboxTransform(true);
        }
      } else if (axis === 'y') {
        if (lb.ty > 92) {
          closeLightbox();
        } else {
          lb.tx = 0;
          lb.ty = 0;
          applyLightboxTransform(true);
        }
      } else if (axis === 'pan' || axis === 'pinch') {
        if (lb.scale <= 1.04) {
          setLightboxZoom(false);
        } else {
          clampLightboxPan();
          applyLightboxTransform(true);
        }
      }
    }
    wrap.addEventListener('pointerup', endLbPtr);
    wrap.addEventListener('pointercancel', endLbPtr);
  }

  function setLightboxBadge(text, isHd) {
    if (!lb.badge) return;
    if (!text) {
      lb.badge.textContent = '';
      lb.badge.className = 'lightbox-badge hidden';
      return;
    }
    lb.badge.textContent = text;
    lb.badge.className = 'lightbox-badge' + (isHd ? ' is-hd' : '');
  }

  function showLightboxIndex(i, skipTransform) {
    if (!lb.items.length) return;
    lb.scale = 1;
    lb.tx = 0;
    lb.ty = 0;
    lb.ptrs.clear();
    lb.dragAxis = '';
    if (!skipTransform) applyLightboxTransform(false);

    lb.idx = (i + lb.items.length) % lb.items.length;
    var item = lb.items[lb.idx];
    var seq = ++lb.loadSeq;
    var targetOrig = item.orig || '';
    lb.img.alt = item.alt || '';
    lb.orig.href = targetOrig || item.src;
    var countTxt = lb.items.length > 1 ? ('(' + (lb.idx + 1) + ' / ' + lb.items.length + ') ') : '';
    lb.cap.textContent = countTxt + (item.alt || '');
    var hideNav = lb.items.length <= 1;
    lb.prev.classList.toggle('hidden', hideNav);
    lb.next.classList.toggle('hidden', hideNav);

    if (targetOrig && targetOrig !== item.src) {
      if (loadedOrigs.has(targetOrig)) {
        lb.img.src = targetOrig;
        setLightboxBadge('✦ 完整高清原图', true);
      } else {
        // Show cached fast preview instantly, then upgrade seamlessly to full uncropped original
        lb.img.src = item.src;
        setLightboxBadge('⏳ 正在加载完整原图…', false);
        var hi = new Image();
        hi.decoding = 'async';
        hi.onload = function () {
          loadedOrigs.add(targetOrig);
          if (lb.loadSeq !== seq) return;
          lb.img.src = targetOrig;
          setLightboxBadge('✦ 完整高清原图', true);
        };
        hi.onerror = function () {
          if (lb.loadSeq !== seq) return;
          setLightboxBadge('', false);
        };
        hi.src = targetOrig;
      }
    } else {
      lb.img.src = item.src;
      setLightboxBadge('', false);
    }
    preloadAdjacent(lb.idx);
  }

  function openLightbox(items, startIdx) {
    ensureLightbox();
    closeTocSheet();
    closeCmdSearch();
    document.querySelectorAll('video').forEach(function (v) { try { v.pause(); } catch (_) {} });
    lb.items = items;
    lb.img.classList.remove('is-anim', 'lb-slide-next', 'lb-slide-prev');
    showLightboxIndex(startIdx, true);
    if (reducedMotion) {
      applyLightboxTransform(false);
      lb.el.classList.add('is-open');
    } else {
      lb.img.style.transform = 'translate3d(0, 14px, 0) scale(0.9)';
      lb.el.classList.add('is-open');
      requestAnimationFrame(function () {
        requestAnimationFrame(function () {
          if (!lb.el || !lb.el.classList.contains('is-open')) return;
          applyLightboxTransform(true);
        });
      });
    }
    syncBodyLock();
  }

  function closeLightbox() {
    if (!lb.el || !lb.el.classList.contains('is-open')) return;
    lb.loadSeq++;
    lb.ptrs.clear();
    lb.dragAxis = '';
    lb.scale = 1;
    lb.tx = 0;
    lb.ty = 0;
    lb.zoomed = false;
    lb.el.classList.remove('is-swiping');
    lb.el.style.background = '';
    lb.img.classList.remove('lb-slide-next', 'lb-slide-prev', 'is-zoomed', 'is-dragging');
    if (!reducedMotion) {
      lb.img.classList.add('is-anim');
      lb.img.style.transform = 'translate3d(0, 10px, 0) scale(0.92)';
    }
    lb.el.classList.remove('is-open');
    syncBodyLock();
  }

  function stepLightbox(delta) {
    if (lb.items.length <= 1) return;
    lb.img.classList.remove('lb-slide-next', 'lb-slide-prev');
    showLightboxIndex(lb.idx + delta, false);
    if (!reducedMotion) {
      var cls = delta > 0 ? 'lb-slide-next' : 'lb-slide-prev';
      requestAnimationFrame(function () {
        if (!lb.img) return;
        lb.img.classList.add(cls);
        lb.img.addEventListener('animationend', function () {
          lb.img.classList.remove('lb-slide-next', 'lb-slide-prev');
        }, { once: true });
      });
    }
  }

  function bindLightboxGroup(selector) {
    var imgs = Array.prototype.slice.call(document.querySelectorAll(selector));
    if (!imgs.length) return;
    var items = imgs.map(function (im) {
      var rawSrc = im.getAttribute('src') || im.currentSrc || im.src;
      return {
        src: im.currentSrc || im.src,
        orig: extractOrigUrl(rawSrc),
        alt: im.alt || ''
      };
    });
    imgs.forEach(function (im, idx) {
      if (im.dataset.lbBound) return;
      im.dataset.lbBound = '1';
      im.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        openLightbox(items, idx);
      });
    });
  }

  function initLightbox() {
    bindLightboxGroup('.article-cover, .prose img');
    bindLightboxGroup('.hero-banner-img');
    bindLightboxGroup('.about-avatar-img');
    bindLightboxGroup('.not-found-img');
  }

  /* ---------------------------------------------------------
     7. Smooth Image Fade-In + Captions + TOC + Code + Search + Archive
     --------------------------------------------------------- */
  function enhanceImages() {
    document.querySelectorAll('.prose img').forEach(function (im) {
      var alt = (im.getAttribute('alt') || '').trim();
      if (alt.length >= 2 && !/\.(jpg|jpeg|png|webp|gif|svg)$/i.test(alt) && !/^(img|image|photo|pic|插图|图片)$/i.test(alt)) {
        if (!im.closest('figure')) {
          var fig = document.createElement('figure');
          fig.className = 'prose-fig';
          var cap = document.createElement('figcaption');
          cap.className = 'prose-cap';
          cap.textContent = '✦ ' + alt;
          im.parentNode.insertBefore(fig, im);
          fig.appendChild(im);
          fig.appendChild(cap);
        }
      }
    });
    // Keep LCP .article-cover immediately visible (never fade from opacity:0!)
    document.querySelectorAll('.article-cover').forEach(function (im) {
      im.classList.remove('img-fade');
      if (!im.complete) {
        im.addEventListener('load', scheduleMetrics, { once: true });
      }
    });
    document.querySelectorAll('.post-cover, .prose img').forEach(function (im) {
      if (im.complete && im.naturalWidth > 0) {
        im.classList.remove('img-fade');
        return;
      }
      im.classList.add('img-fade');
      var done = function () {
        im.classList.add('is-loaded');
        scheduleMetrics();
      };
      im.addEventListener('load', done, { once: true });
      im.addEventListener('error', done, { once: true });
    });
  }

  function enhanceVideos() {
    document.querySelectorAll('.prose video.prose-video').forEach(function (vid) {
      if (vid.dataset.vidEnhanced) return;
      vid.dataset.vidEnhanced = '1';
      var rawSrc = vid.getAttribute('src') || '';
      if (rawSrc) {
        try {
          var u = new URL(rawSrc, window.location.origin);
          var poster = (u.searchParams.get('poster') || '').trim();
          if (poster && (poster.indexOf('/') === 0 || /^https?:\/\//i.test(poster))) {
            vid.setAttribute('poster', poster);
          }
        } catch (_) {}
      }
      // Mutual auto-pause so multi-video posts and BGM never overlap audio
      vid.addEventListener('play', function () {
        if (typeof pauseBgm === 'function') pauseBgm();
        document.querySelectorAll('video').forEach(function (other) {
          if (other !== vid && !other.paused) {
            try { other.pause(); } catch (_) {}
          }
        });
      });
      var title = (vid.getAttribute('title') || '').trim();
      if (title.length >= 2 && !/\.(mp4|webm|mov|m4v|ogg|ogv)$/i.test(title) && !/^(video|clip|视频)$/i.test(title)) {
        if (!vid.closest('figure')) {
          var fig = document.createElement('figure');
          fig.className = 'prose-video-fig';
          var cap = document.createElement('figcaption');
          cap.className = 'prose-cap';
          cap.textContent = '🎬 ' + title;
          vid.parentNode.insertBefore(fig, vid);
          fig.appendChild(vid);
          fig.appendChild(cap);
        }
      }
    });
  }

  /* ---------------------------------------------------------
     6b. 120fps One-Shot Scroll Reveal & Desktop Cursor Spotlight
     --------------------------------------------------------- */
  var scrollIO = null;

  function finishRevealNode(el) {
    el.classList.remove('sr-ready', 'sr-in', 'is-anim-in', 'is-article-enter');
    el.style.animationDelay = '';
  }

  function triggerArticleEnter(el) {
    if (!el || !el.isConnected) return;
    el.classList.add('is-article-enter');
    setTimeout(function () {
      if (el.isConnected) el.classList.remove('is-article-enter');
    }, 840);
  }

  function triggerRevealNode(el, delayMs, cls) {
    if (!el || !el.isConnected) return;
    if (delayMs > 0) el.style.animationDelay = delayMs + 'ms';
    el.classList.add(cls);
    var done = false;
    var cleanup = function () {
      if (done) return;
      done = true;
      finishRevealNode(el);
    };
    el.addEventListener('animationend', cleanup, { once: true });
    setTimeout(cleanup, delayMs + 760);
  }

  function ensureScrollIO() {
    if (scrollIO || !('IntersectionObserver' in window)) return scrollIO;
    scrollIO = new IntersectionObserver(function (entries) {
      var batchIdx = 0;
      for (var i = 0; i < entries.length; i++) {
        var en = entries[i];
        if (!en.isIntersecting) continue;
        var el = en.target;
        scrollIO.unobserve(el);
        if (!el.classList.contains('sr-ready')) continue;
        var delay = Math.min(batchIdx * 55, 220);
        batchIdx++;
        triggerRevealNode(el, delay, 'sr-in');
      }
    }, { rootMargin: '0px 0px 48px 0px', threshold: 0.01 });
    return scrollIO;
  }

  function observeRevealNodes(nodes, animateVisible) {
    if (reducedMotion || !nodes || !nodes.length) return;
    var vh = window.innerHeight || 800;
    var io = ensureScrollIO();
    var visIdx = 0;
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (!el || el.dataset.srSeen) continue;
      el.dataset.srSeen = '1';
      var rect = el.getBoundingClientRect();
      if (rect.bottom < 0) {
        // Already scrolled past above viewport: keep instantly visible without shifting stagger budget
        continue;
      } else if (rect.top < vh * 0.96) {
        if (animateVisible) {
          if (el.classList.contains('article-card')) {
            triggerArticleEnter(el);
          } else {
            triggerRevealNode(el, Math.min(visIdx * 48, 220), 'is-anim-in');
            visIdx++;
          }
        }
      } else if (io) {
        el.classList.add('sr-ready');
        io.observe(el);
      }
    }
  }

  function initScrollReveal(isPjax) {
    if (scrollIO) {
      scrollIO.disconnect();
      scrollIO = null;
    }
    if (reducedMotion || !stage) return;
    var items = stage.querySelectorAll('.reveal');
    if (!items.length) return;
    observeRevealNodes(items, !!isPjax);
  }

  function animateStageCards() {
    initScrollReveal(true);
  }

  /* Zero-Reflow Desktop Cursor Spotlight (hover:hover only, cached rect, single rAF) */
  var spotCard = null;
  var spotRect = null;
  var spotX = 0;
  var spotY = 0;
  var spotRaf = 0;
  var SPOT_SEL = '.post-card, .gal-card, .moment-card, .friend-card, .related-item, .post-nav-card';

  function initCardSpotlight() {
    if (reducedMotion || !window.matchMedia || !window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
    document.addEventListener('pointerover', function (e) {
      var card = e.target && e.target.closest ? e.target.closest(SPOT_SEL) : null;
      if (card && card !== spotCard) {
        spotCard = card;
        spotRect = card.getBoundingClientRect();
      }
    }, { passive: true });
    document.addEventListener('pointerout', function (e) {
      if (!spotCard) return;
      var to = e.relatedTarget;
      if (!to || !spotCard.contains(to)) {
        spotCard = null;
        spotRect = null;
      }
    }, { passive: true });
    window.addEventListener('scroll', function () {
      spotRect = null;
    }, { passive: true });
    document.addEventListener('pointermove', function (e) {
      if (!spotCard || root.getAttribute('data-fx') === 'off') return;
      spotX = e.clientX;
      spotY = e.clientY;
      if (spotRaf) return;
      spotRaf = requestAnimationFrame(function () {
        spotRaf = 0;
        if (!spotCard || !spotCard.isConnected) { spotCard = null; spotRect = null; return; }
        if (!spotRect) spotRect = spotCard.getBoundingClientRect();
        spotCard.style.setProperty('--mx', (spotX - spotRect.left).toFixed(1) + 'px');
        spotCard.style.setProperty('--my', (spotY - spotRect.top).toFixed(1) + 'px');
      });
    }, { passive: true });
  }
  initCardSpotlight();

  /* Zero-Dependency Lightweight Code Syntax Highlighter (~2KB, XSS-safe, lazy) */
  var HL_KW_RE = /^(?:as|async|await|break|case|catch|class|const|continue|def|default|del|delete|do|elif|else|enum|export|extends|false|finally|fn|for|from|func|function|goto|if|impl|import|in|inline|int|interface|is|lambda|let|long|loop|match|mod|mut|new|nil|None|not|null|or|package|pass|private|pub|public|raise|return|self|short|signed|sizeof|static|struct|super|switch|this|throw|trait|true|True|False|try|type|typedef|typeof|undefined|unsigned|use|var|void|while|with|yield)$/;
  var HL_ASM_KW_RE = /^(?:mov|movzx|movsx|movabs|lea|push|pop|call|ret|jmp|je|jne|jz|jnz|ja|jae|jb|jbe|jg|jge|jl|jle|js|jns|cmp|test|add|sub|imul|mul|div|idiv|inc|dec|xor|and|or|not|neg|shl|shr|sar|rol|ror|nop|syscall|rep|movsb|stosb|sete|setne|setz|setnz|cmove|cmovne|db|dw|dd|dq|section|global|globl|equ|ascii|asciz|quad|byte|word|long|skip|align|include)$/i;
  var HL_ASM_REG_RE = /^(?:r(?:ax|bx|cx|dx|si|di|bp|sp|ip|8|9|10|11|12|13|14|15)[dwb]?|e(?:ax|bx|cx|dx|si|di|bp|sp)|[abcd][hlx]|[sd]il?|[bs]pl?|xmm\d+)$/i;

  function highlightCodeEl(code, langRaw) {
    if (!code || code.dataset.hlDone) return;
    var src = code.textContent || '';
    if (!src || src.length > 40000) return;
    code.dataset.hlDone = '1';
    var lang = String(langRaw || '').toLowerCase();
    if (lang === 'text' || lang === 'txt' || lang === 'plain' || lang === 'plaintext') return;
    var isHtml = (lang === 'html' || lang === 'xml' || lang === 'svg');
    var isAsm = (lang === 'asm' || lang === 'x86' || lang === 'x86_64' || lang === 's' || lang === 'nasm' || lang === 'gas');
    var isShellOrPy = (lang === 'py' || lang === 'python' || lang === 'sh' || lang === 'bash' || lang === 'zsh' || lang === 'shell' || lang === 'yaml' || lang === 'yml' || lang === 'ini' || lang === 'toml' || isAsm);

    var out = '';
    if (isHtml) {
      var hre = /<!--[\s\S]*?-->|<\/?[a-zA-Z][\w:-]*|\/?>|\b[a-zA-Z_:][\w:.-]*(?=\s*=)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g;
      var hlast = 0, hm;
      while ((hm = hre.exec(src)) !== null) {
        if (hm.index > hlast) out += esc(src.slice(hlast, hm.index));
        var ht = hm[0];
        if (ht.indexOf('<!--') === 0) out += '<span class="hl-com">' + esc(ht) + '</span>';
        else if (ht[0] === '<' || ht === '>' || ht === '/>') out += '<span class="hl-tag">' + esc(ht) + '</span>';
        else if (ht[0] === '"' || ht[0] === "'") out += '<span class="hl-str">' + esc(ht) + '</span>';
        else out += '<span class="hl-attr">' + esc(ht) + '</span>';
        hlast = hre.lastIndex;
      }
      if (hlast < src.length) out += esc(src.slice(hlast));
      code.innerHTML = out;
      return;
    }

    var re = isShellOrPy
      ? /#[^\n]*|\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`|\b0x[0-9a-fA-F]+\b|\b\d+(?:\.\d+)?\b|\.?[A-Za-z_][A-Za-z0-9_]*\b/g
      : /\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`|\b0x[0-9a-fA-F]+\b|\b\d+(?:\.\d+)?\b|\b[A-Za-z_$][A-Za-z0-9_$]*\b/g;
    var last = 0, m;
    while ((m = re.exec(src)) !== null) {
      if (m.index > last) out += esc(src.slice(last, m.index));
      var tok = m[0];
      var ch = tok[0];
      if (ch === '/' || ch === '#') {
        out += '<span class="hl-com">' + esc(tok) + '</span>';
      } else if (ch === '"' || ch === "'" || ch === '`') {
        out += '<span class="hl-str">' + esc(tok) + '</span>';
      } else if (ch >= '0' && ch <= '9') {
        out += '<span class="hl-num">' + esc(tok) + '</span>';
      } else if (isAsm && HL_ASM_REG_RE.test(tok)) {
        out += '<span class="hl-reg">' + esc(tok) + '</span>';
      } else if (isAsm && (ch === '.' || HL_ASM_KW_RE.test(tok))) {
        out += '<span class="hl-kw">' + esc(tok) + '</span>';
      } else if (!isAsm && HL_KW_RE.test(tok)) {
        out += '<span class="hl-kw">' + esc(tok) + '</span>';
      } else if (src[re.lastIndex] === '(') {
        out += '<span class="hl-fn">' + esc(tok) + '</span>';
      } else {
        out += esc(tok);
      }
      last = re.lastIndex;
    }
    if (last < src.length) out += esc(src.slice(last));
    code.innerHTML = out;
  }

  function enhanceSpoilers() {
    document.querySelectorAll('.prose .md-spoiler').forEach(function (sp) {
      if (sp.dataset.spBound) return;
      sp.dataset.spBound = '1';
      sp.addEventListener('click', function () {
        sp.classList.toggle('is-revealed');
      });
      sp.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          sp.classList.toggle('is-revealed');
        }
      });
    });
  }

  function enhanceCodeBlocks() {
    document.querySelectorAll('.prose pre').forEach(function (pre) {
      if (pre.parentElement && pre.parentElement.classList.contains('code-wrap')) return;
      var wrap = document.createElement('div');
      wrap.className = 'code-wrap';
      pre.parentNode.insertBefore(wrap, pre);
      wrap.appendChild(pre);

      var code = pre.querySelector('code');
      var langMatch = code ? (code.className || '').match(/\b(?:lang|language)-([a-z0-9_+#.-]+)\b/i) : null;
      var langName = (langMatch && langMatch[1]) ? langMatch[1] : '';
      if (code) highlightCodeEl(code, langName);

      var bar = document.createElement('div');
      bar.className = 'code-bar';
      var left = document.createElement('span');
      left.className = 'code-left';
      left.innerHTML = '<span class="code-dots"><i></i><i></i><i></i></span>';
      if (langName) {
        var langTag = document.createElement('span');
        langTag.className = 'code-lang';
        langTag.textContent = langName;
        left.appendChild(langTag);
      }
      bar.appendChild(left);

      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'copy-btn';
      btn.textContent = '复制';
      btn.addEventListener('click', function () {
        var text = code ? code.textContent : pre.textContent;
        copyText(text, function () {
          btn.textContent = '已复制 ✦';
          btn.classList.add('is-copied');
          setTimeout(function () {
            btn.textContent = '复制';
            btn.classList.remove('is-copied');
          }, 1500);
        });
      });
      bar.appendChild(btn);
      wrap.appendChild(bar);
    });
  }

  var tocSheetEl = null;
  var tocSheetBody = null;
  var cmdEl = null;
  var cmdInput = null;
  var cmdBody = null;
  var cmdHits = [];
  var cmdActiveIdx = 0;

  function syncBodyLock() {
    var locked =
      (lb.el && lb.el.classList.contains('is-open')) ||
      (tocSheetEl && tocSheetEl.classList.contains('is-open')) ||
      (cmdEl && cmdEl.classList.contains('is-open'));
    document.body.style.overflow = locked ? 'hidden' : '';
  }

  function ensureTocSheet() {
    if (tocSheetEl) return;
    var el = document.createElement('div');
    el.id = 'toc-sheet';
    el.className = 'toc-sheet';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', '文章目录导航');
    el.innerHTML =
      '<div class="toc-sheet-panel">' +
      '<div class="toc-sheet-head"><span>✦ 本篇目录导航</span><button type="button" class="toc-sheet-close" aria-label="关闭目录">✕</button></div>' +
      '<div class="toc-sheet-body"></div>' +
      '</div>';
    document.body.appendChild(el);
    tocSheetEl = el;
    tocSheetBody = el.querySelector('.toc-sheet-body');
    el.querySelector('.toc-sheet-close').addEventListener('click', closeTocSheet);
    el.addEventListener('click', function (e) {
      if (e.target === el) closeTocSheet();
    });
    // Native-like touch swipe-down-to-dismiss on mobile TOC sheet header
    var panel = el.querySelector('.toc-sheet-panel');
    var head = el.querySelector('.toc-sheet-head');
    if (panel && head) {
      var dragStartY = 0;
      var dragDy = 0;
      var dragging = false;
      head.addEventListener('pointerdown', function (e) {
        if (e.target.closest('button')) return;
        dragging = true;
        dragStartY = e.clientY;
        dragDy = 0;
        panel.style.transition = 'none';
        try { head.setPointerCapture(e.pointerId); } catch (_) {}
      });
      head.addEventListener('pointermove', function (e) {
        if (!dragging) return;
        dragDy = Math.max(0, e.clientY - dragStartY);
        panel.style.transform = 'translate3d(0, ' + dragDy.toFixed(1) + 'px, 0)';
      });
      var endSheetDrag = function () {
        if (!dragging) return;
        dragging = false;
        panel.style.transition = '';
        panel.style.transform = '';
        if (dragDy > 68) closeTocSheet();
        dragDy = 0;
      };
      head.addEventListener('pointerup', endSheetDrag);
      head.addEventListener('pointercancel', endSheetDrag);
    }
  }

  function openTocSheet() {
    if (!tocSheetEl) return;
    tocSheetEl.classList.add('is-open');
    syncBodyLock();
    var act = tocSheetBody && tocSheetBody.querySelector('.toc-link.is-active');
    if (act && act.scrollIntoView) {
      try { act.scrollIntoView({ block: 'center', behavior: 'auto' }); } catch (_) {}
    }
  }

  function closeTocSheet() {
    if (!tocSheetEl || !tocSheetEl.classList.contains('is-open')) return;
    tocSheetEl.classList.remove('is-open');
    syncBodyLock();
  }

  function applyFontSize(sz, announce) {
    if (sz === 'sm' || sz === 'lg') {
      root.setAttribute('data-font', sz);
      store('asmblog-font', sz);
    } else {
      sz = 'md';
      root.removeAttribute('data-font');
      store('asmblog-font', 'md');
    }
    document.querySelectorAll('.font-btn[data-font-size]').forEach(function (b) {
      b.classList.toggle('is-active', b.getAttribute('data-font-size') === sz);
    });
    if (announce) {
      var label = sz === 'sm' ? '紧凑字号' : (sz === 'lg' ? '大字舒适模式' : '标准字号');
      showToast('已切换为' + label + ' ✦');
    }
    scheduleMetrics();
  }

  function initArticleExtras() {
    tocEntries = [];
    activeTocId = '';
    tocSliderEl = null;
    desktopTocEl = null;
    fabsEl = null;
    fabsShown = false;
    closeTocSheet();

    var shareBtn = document.getElementById('share-post-btn');
    if (shareBtn && !shareBtn.dataset.bound) {
      shareBtn.dataset.bound = '1';
      var shareResetTimer = null;
      shareBtn.addEventListener('click', function () {
        copyText(window.location.href, function () {
          shareBtn.textContent = '✓ 已复制 ✦';
          shareBtn.classList.remove('is-copied');
          void shareBtn.offsetWidth;
          shareBtn.classList.add('is-copied');
          clearTimeout(shareResetTimer);
          shareResetTimer = setTimeout(function () {
            if (shareBtn.isConnected) {
              shareBtn.textContent = '🔗 复制链接';
              shareBtn.classList.remove('is-copied');
            }
          }, 1600);
          showToast('文章链接已复制，快分享给同好吧 ✦');
        });
      });
    }

    // Reading font-size toggle (A- / A / A+)
    var curFont = root.getAttribute('data-font') || 'md';
    document.querySelectorAll('.font-btn[data-font-size]').forEach(function (b) {
      b.classList.toggle('is-active', b.getAttribute('data-font-size') === curFont);
      if (!b.dataset.bound) {
        b.dataset.bound = '1';
        b.addEventListener('click', function () {
          applyFontSize(b.getAttribute('data-font-size') || 'md', true);
        });
      }
    });

    var prose = document.querySelector('.article-card .prose');
    if (!prose) return;
    var feed = prose.closest('.feed-wrap');
    var headings = Array.prototype.slice.call(prose.querySelectorAll('h2, h3'));

    // Ensure unique IDs & append subtle heading anchor copy links
    headings.forEach(function (h, idx) {
      if (!h.id) h.id = 'sec-' + (idx + 1);
      if (!h.querySelector('.heading-anchor')) {
        var anc = document.createElement('a');
        anc.className = 'heading-anchor';
        anc.href = '#' + h.id;
        anc.setAttribute('data-no-pjax', 'true');
        anc.setAttribute('aria-label', '复制章节链接');
        anc.textContent = '#';
        anc.addEventListener('click', function (e) {
          e.preventDefault();
          var targetUrl = window.location.origin + window.location.pathname + '#' + h.id;
          history.replaceState(history.state, '', '#' + h.id);
          h.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth' });
          copyText(targetUrl, function () { showToast('章节链接已复制 ✦'); });
        });
        h.appendChild(anc);
      }
    });

    var hasToc = headings.length >= 2;
    var commentsCard = document.getElementById('comments-card');

    if (hasToc) {
      var slot = document.getElementById('article-toc-slot');
      if (slot && feed && !slot.dataset.tocBuilt) {
        slot.dataset.tocBuilt = '1';

        function makeTocList(onPick) {
          var ol = document.createElement('ol');
          ol.className = 'toc-list';
          headings.forEach(function (h, idx) {
            var li = document.createElement('li');
            li.className = 'toc-item' + (h.tagName === 'H3' ? ' is-sub' : '');
            var a = document.createElement('a');
            a.className = 'toc-link';
            a.href = '#' + h.id;
            a.setAttribute('data-no-pjax', 'true');
            var clone = h.cloneNode(true);
            var rm = clone.querySelector('.heading-anchor');
            if (rm) rm.remove();
            a.textContent = (clone.textContent || '').trim();
            a.addEventListener('click', function (e) {
              e.preventDefault();
              if (onPick) onPick();
              history.replaceState(history.state, '', '#' + h.id);
              h.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth' });
            });
            li.appendChild(a);
            ol.appendChild(li);
            if (!tocEntries[idx]) tocEntries[idx] = { el: h, id: h.id, top: 0, links: [] };
            tocEntries[idx].links.push(a);
          });
          return ol;
        }

        // Mobile / narrow collapsible TOC pill
        var det = document.createElement('details');
        det.className = 'toc-mobile';
        var sum = document.createElement('summary');
        sum.innerHTML = '<span>✦ 本篇目录</span><span class="toc-mobile-meta">' + headings.length + ' 节 <span class="toc-chevron" aria-hidden="true">▾</span></span>';
        det.appendChild(sum);
        det.appendChild(makeTocList(function () { det.open = false; }));
        slot.appendChild(det);

        // Wide desktop floating TOC card (lives inside #pjax-stage -> auto-cleaned on PJAX!)
        var aside = document.createElement('aside');
        aside.id = 'desktop-toc';
        aside.className = 'toc-desktop';
        aside.setAttribute('aria-label', '文章目录');
        aside.innerHTML = '<p class="toc-desktop-title">✦ 目录导航</p>';
        var desktopList = makeTocList(null);
        var slider = document.createElement('span');
        slider.className = 'toc-slider';
        slider.setAttribute('aria-hidden', 'true');
        desktopList.insertBefore(slider, desktopList.firstChild);
        aside.appendChild(desktopList);
        feed.appendChild(aside);
        desktopTocEl = aside;
        tocSliderEl = slider;

        // Mobile slide-up TOC sheet (synced with scroll-spy)
        ensureTocSheet();
        tocSheetBody.innerHTML = '';
        tocSheetBody.appendChild(makeTocList(closeTocSheet));
      }
    }

    // Floating mini-FAB stack inside #pjax-stage (mobile TOC drawer + comment quick-jump)
    if (feed && (hasToc || commentsCard) && !document.getElementById('article-fabs')) {
      var fabs = document.createElement('div');
      fabs.id = 'article-fabs';
      fabs.className = 'article-fabs';
      if (hasToc) {
        var tocBtn = document.createElement('button');
        tocBtn.type = 'button';
        tocBtn.className = 'fab-btn fab-btn-toc';
        tocBtn.title = '展开文章目录';
        tocBtn.setAttribute('aria-label', '展开文章目录');
        tocBtn.textContent = '☰';
        tocBtn.addEventListener('click', openTocSheet);
        fabs.appendChild(tocBtn);
      }
      if (commentsCard) {
        var cmtBtn = document.createElement('button');
        cmtBtn.type = 'button';
        cmtBtn.className = 'fab-btn fab-btn-comment';
        cmtBtn.title = '直达评论区';
        cmtBtn.setAttribute('aria-label', '直达评论区');
        cmtBtn.textContent = '💬';
        cmtBtn.addEventListener('click', function () {
          commentsCard.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth' });
        });
        fabs.appendChild(cmtBtn);
      }
      feed.appendChild(fabs);
    }
    fabsEl = document.getElementById('article-fabs');
  }

  function initArchiveYears() {
    var list = document.querySelector('.archive-timeline');
    if (!list || list.dataset.yearsGrouped) return;
    list.dataset.yearsGrouped = '1';
    var items = Array.prototype.slice.call(list.querySelectorAll('.archive-item'));
    if (!items.length) return;
    var counts = {};
    var years = [];
    items.forEach(function (li) {
      var t = li.querySelector('.archive-date');
      var m = t ? (t.textContent || '').trim().match(/^(\d{4})/) : null;
      var y = m ? m[1] : '';
      years.push(y);
      if (y) counts[y] = (counts[y] || 0) + 1;
    });
    var seen = {};
    items.forEach(function (li, idx) {
      var y = years[idx];
      if (!y || seen[y]) return;
      seen[y] = true;
      var hdr = document.createElement('li');
      hdr.className = 'archive-year';
      hdr.innerHTML = '<span>✦ ' + y + ' 年</span><small>' + counts[y] + ' 篇</small>';
      list.insertBefore(hdr, li);
    });
  }

  function esc(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function highlightText(raw, q) {
    var text = String(raw || '');
    if (!q) return esc(text);
    var low = text.toLowerCase();
    var needle = q.toLowerCase();
    var out = '';
    var pos = 0;
    var idx;
    while ((idx = low.indexOf(needle, pos)) !== -1) {
      out += esc(text.slice(pos, idx)) + '<mark class="search-hl">' + esc(text.slice(idx, idx + needle.length)) + '</mark>';
      pos = idx + needle.length;
    }
    out += esc(text.slice(pos));
    return out;
  }

  function getSearchIndex(cb) {
    if (searchIndexCache) { if (cb) cb(searchIndexCache); return; }
    if (!searchIndexPromise) {
      searchIndexPromise = fetch('/search-index.json')
        .then(function (r) {
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return r.json();
        })
        .then(function (data) {
          searchIndexCache = Array.isArray(data) ? data : [];
          return searchIndexCache;
        })
        .catch(function (err) {
          searchIndexPromise = null;
          throw err;
        });
    }
    searchIndexPromise.then(function (list) {
      if (cb) cb(list);
    }).catch(function () {});
  }

  function filterSearchPosts(list, q) {
    var needle = q.toLowerCase();
    return list.filter(function (p) {
      return (
        (p.title || '').toLowerCase().indexOf(needle) !== -1 ||
        (p.summary || '').toLowerCase().indexOf(needle) !== -1 ||
        (p.category || '').toLowerCase().indexOf(needle) !== -1 ||
        (p.tags || '').toLowerCase().indexOf(needle) !== -1
      );
    });
  }

  function topSearchKeywords(list, limit) {
    var freq = {};
    list.forEach(function (p) {
      (p.tags || '').split(',').forEach(function (raw) {
        var t = raw.trim();
        if (t) freq[t] = (freq[t] || 0) + 1;
      });
      if (p.category) freq[p.category] = (freq[p.category] || 0) + 1;
    });
    return Object.keys(freq).sort(function (a, b) { return freq[b] - freq[a]; }).slice(0, limit || 10);
  }

  /* Global Instant Command Search Modal (Ctrl/Cmd+K & /) */
  function ensureCmdSearch() {
    if (cmdEl) return;
    var wrap = document.createElement('div');
    wrap.id = 'cmd-search';
    wrap.className = 'cmd-modal';
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-modal', 'true');
    wrap.setAttribute('aria-label', '全站快捷搜索');
    wrap.innerHTML =
      '<div class="cmd-panel">' +
      '<div class="cmd-head">' +
      '<span class="cmd-icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="M20 20 L16.2 16.2"/></svg></span>' +
      '<input id="cmd-input" class="cmd-input" type="search" placeholder="快速搜索文章、标签、分类..." autocomplete="off">' +
      '<button type="button" class="cmd-esc">ESC</button>' +
      '</div>' +
      '<div id="cmd-body" class="cmd-body"><div class="cmd-empty">正在加载索引…</div></div>' +
      '<div class="cmd-foot"><span><kbd>↑</kbd> <kbd>↓</kbd> 选择 · <kbd>Enter</kbd> 直达 · <kbd>ESC</kbd> 关闭</span><span>✦ 即时检索</span></div>' +
      '</div>';
    document.body.appendChild(wrap);
    cmdEl = wrap;
    cmdInput = wrap.querySelector('#cmd-input');
    cmdBody = wrap.querySelector('#cmd-body');
    wrap.querySelector('.cmd-esc').addEventListener('click', closeCmdSearch);
    wrap.addEventListener('click', function (e) {
      if (e.target === wrap) closeCmdSearch();
    });
    cmdInput.addEventListener('input', function () {
      renderCmdSearch(cmdInput.value.trim());
    });
  }

  function updateCmdActive() {
    if (!cmdBody) return;
    var items = cmdBody.querySelectorAll('.cmd-item');
    items.forEach(function (el, idx) {
      var on = idx === cmdActiveIdx;
      el.classList.toggle('is-active', on);
      if (on && el.scrollIntoView) {
        try { el.scrollIntoView({ block: 'nearest' }); } catch (_) {}
      }
    });
  }

  function jumpCmdIndex(idx) {
    var p = cmdHits[idx];
    if (!p || !p.slug) return;
    closeCmdSearch();
    smoothNavigate(new URL('/post/' + p.slug + '/', window.location.origin), true);
  }

  function renderCmdSearch(q) {
    getSearchIndex(function (list) {
      if (!cmdBody) return;
      var hits = q ? filterSearchPosts(list, q) : list.slice(0, 6);
      cmdHits = hits.slice(0, 12);
      cmdActiveIdx = 0;

      var html = '';
      if (!q) {
        html +=
          '<div class="cmd-section-label">✦ 快捷直达</div>' +
          '<div class="cmd-quick-row">' +
          '<button type="button" class="cmd-quick-btn" data-cmd-nav="/moments/">💬 碎碎念</button>' +
          '<button type="button" class="cmd-quick-btn" data-cmd-nav="/gallery/">🖼️ 精选画廊</button>' +
          '<button type="button" class="cmd-quick-btn" data-cmd-nav="/about/">🎀 关于与友链</button>' +
          '<button type="button" class="cmd-quick-btn" data-cmd-nav="/archive/">📅 时间归档</button>' +
          '</div>';
        var top = topSearchKeywords(list, 8);
        if (top.length) {
          html += '<div class="cmd-section-label">✦ 热门标签快捷搜</div><div class="cmd-chips">' +
            top.map(function (k) {
              return '<button type="button" class="search-chip" data-cmd-q="' + esc(k) + '">#' + esc(k) + '</button>';
            }).join('') + '</div>';
        }
        html += '<div class="cmd-section-label">✦ 最新发布</div>';
      } else {
        html += '<div class="cmd-section-label">✦ 找到 ' + hits.length + ' 篇相关笔记</div>';
      }

      if (!cmdHits.length) {
        html += '<div class="cmd-empty">没有找到与「' + esc(q) + '」相关的内容呢，换个词试试吧～</div>';
      } else {
        html += '<div class="cmd-list">' + cmdHits.map(function (p, idx) {
          var sub = p.summary || (p.category ? ('✦ ' + p.category) : '');
          return (
            '<button type="button" class="cmd-item' + (idx === 0 ? ' is-active' : '') + '" data-cmd-idx="' + idx + '">' +
            '<div class="cmd-item-top"><span class="cmd-item-title">' + highlightText(p.title, q) + '</span>' +
            '<span class="cmd-item-date">' + esc(p.date) + '</span></div>' +
            (sub ? '<span class="cmd-item-sub">' + highlightText(sub, q) + '</span>' : '') +
            '</button>'
          );
        }).join('') + '</div>';
      }

      cmdBody.innerHTML = html;
      cmdBody.querySelectorAll('[data-cmd-nav]').forEach(function (navBtn) {
        navBtn.addEventListener('click', function () {
          var dest = navBtn.getAttribute('data-cmd-nav') || '/';
          closeCmdSearch();
          smoothNavigate(new URL(dest, window.location.origin), true);
        });
      });
      cmdBody.querySelectorAll('[data-cmd-q]').forEach(function (chip) {
        chip.addEventListener('click', function () {
          var kw = chip.getAttribute('data-cmd-q') || '';
          cmdInput.value = kw;
          cmdInput.focus();
          renderCmdSearch(kw);
        });
      });
      cmdBody.querySelectorAll('[data-cmd-idx]').forEach(function (btn) {
        btn.addEventListener('mouseenter', function () {
          cmdActiveIdx = parseInt(btn.getAttribute('data-cmd-idx') || '0', 10);
          updateCmdActive();
        });
        btn.addEventListener('click', function () {
          jumpCmdIndex(parseInt(btn.getAttribute('data-cmd-idx') || '0', 10));
        });
      });
    });
  }

  function openCmdSearch() {
    ensureCmdSearch();
    closeLightbox();
    closeTocSheet();
    cmdEl.classList.add('is-open');
    syncBodyLock();
    renderCmdSearch(cmdInput.value.trim());
    setTimeout(function () { if (cmdInput) { cmdInput.focus(); cmdInput.select(); } }, 20);
  }

  function closeCmdSearch() {
    if (!cmdEl || !cmdEl.classList.contains('is-open')) return;
    cmdEl.classList.remove('is-open');
    syncBodyLock();
  }

  var quickSearchBtn = document.getElementById('quick-search-btn');
  if (quickSearchBtn) {
    quickSearchBtn.addEventListener('click', openCmdSearch);
    var warmSearch = function () { getSearchIndex(); };
    quickSearchBtn.addEventListener('pointerenter', warmSearch, { once: true, passive: true });
    quickSearchBtn.addEventListener('focus', warmSearch, { once: true, passive: true });
  }

  function initSearch() {
    var searchInput = document.getElementById('search-input');
    var resultsBox = document.getElementById('search-results');
    var metaBox = document.getElementById('search-meta');
    var searchForm = document.getElementById('search-form');
    if (!searchInput || !resultsBox) return;

    function renderSuggestions(list) {
      if (!metaBox) return;
      var top = topSearchKeywords(list, 10);
      if (!top.length) {
        metaBox.innerHTML = '';
        return;
      }
      metaBox.innerHTML =
        '<div class="search-suggest">' +
        '<p class="search-suggest-title">✦ 热门关键词快捷搜</p>' +
        '<div class="search-chips">' +
        top.map(function (k) {
          return '<button type="button" class="search-chip" data-q="' + esc(k) + '">#' + esc(k) + '</button>';
        }).join('') +
        '</div></div>';
      metaBox.querySelectorAll('.search-chip').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var kw = btn.getAttribute('data-q') || '';
          searchInput.value = kw;
          history.replaceState({}, '', '/search/?q=' + encodeURIComponent(kw));
          runSearch(kw);
        });
      });
    }

    function renderHits(list, q) {
      if (!q) {
        resultsBox.innerHTML = '';
        renderSuggestions(list);
        scheduleMetrics();
        return;
      }
      var hits = filterSearchPosts(list, q);
      if (metaBox) {
        metaBox.innerHTML = '<span class="search-count">✦ 找到 ' + hits.length + ' 篇相关笔记</span>';
      }
      if (!hits.length) {
        resultsBox.innerHTML = '<div class="empty-state">没有找到与「' + esc(q) + '」相关的笔记呢，换个关键词试试吧～</div>';
        scheduleMetrics();
        return;
      }
      resultsBox.innerHTML = hits.map(function (p) {
        var tagsHtml = (p.tags || '')
          .split(',')
          .map(function (t) { return t.trim(); })
          .filter(Boolean)
          .map(function (t) {
            return '<a class="tag-chip" href="/tag/' + encodeURIComponent(t) + '/">#' + esc(t) + '</a>';
          })
          .join('');
        var hasCover = !!p.cover;
        var ribbonHtml = hasCover ? '' : '<div class="ribbon-corner" aria-hidden="true"><span>★</span></div>';
        var coverHtml = hasCover
          ? '<a class="post-cover-link" href="/post/' + esc(p.slug) + '/"><img class="post-cover" src="' + esc(p.cover) + '" alt="' + esc(p.title) + '" loading="lazy" decoding="async"></a>'
          : '';
        var catHtml = p.category
          ? '<a class="cat-badge" href="/category/' + encodeURIComponent(p.category) + '/">✦ ' + esc(p.category) + '</a>'
          : '';
        return (
          '<article class="post-card' + (hasCover ? ' has-cover' : '') + '">' +
          ribbonHtml +
          coverHtml +
          '<div class="post-body">' +
          '<div class="post-meta">' + catHtml + '<time>' + esc(p.date) + '</time></div>' +
          '<h2 class="post-card-title"><a href="/post/' + esc(p.slug) + '/">' + highlightText(p.title, q) + '</a></h2>' +
          '<p class="post-summary">' + highlightText(p.summary, q) + '</p>' +
          '<div class="post-card-foot"><div class="tag-row">' + tagsHtml + '</div>' +
          '<a class="read-more" href="/post/' + esc(p.slug) + '/">阅读全文 <span aria-hidden="true">&rarr;</span></a></div>' +
          '</div></article>'
        );
      }).join('');
      enhanceImages();
      observeRevealNodes(resultsBox.querySelectorAll('.post-card'), true);
      scheduleMetrics();
    }

    function runSearch(q) {
      getSearchIndex(function (list) { renderHits(list, q); });
    }

    searchInput.addEventListener('input', function () {
      runSearch(searchInput.value.trim());
    });

    if (searchForm) {
      searchForm.addEventListener('submit', function (e) {
        e.preventDefault();
        var q = searchInput.value.trim();
        var url = q ? ('/search/?q=' + encodeURIComponent(q)) : '/search/';
        history.replaceState({}, '', url);
        runSearch(q);
      });
    }

    var params = new URLSearchParams(window.location.search);
    var initQ = (params.get('q') || '').trim();
    if (initQ) {
      if (!searchInput.value) searchInput.value = initQ;
      runSearch(initQ);
    } else {
      runSearch('');
    }
  }

  function syncCatBarFade() {
    document.querySelectorAll('.cat-bar').forEach(function (bar) {
      var scrollable = bar.scrollWidth > bar.clientWidth + 4;
      bar.classList.toggle('is-scrollable', scrollable);
      if (scrollable) {
        var atEnd = bar.scrollLeft + bar.clientWidth >= bar.scrollWidth - 4;
        bar.classList.toggle('is-scroll-end', atEnd);
      } else {
        bar.classList.remove('is-scroll-end');
      }
    });
  }

  var catFilterSeq = 0;
  var homeAllSnapshot = null;

  function syncCatSlider(bar, instant) {
    if (!bar || !bar.isConnected) return;
    var act = bar.querySelector('.cat-pill.is-active');
    var slider = bar.querySelector(':scope > .cat-slider');
    if (!act || !act.offsetWidth) {
      bar.classList.remove('has-slider');
      if (slider) slider.style.opacity = '0';
      return;
    }
    var firstInit = !slider;
    if (!slider) {
      slider = document.createElement('span');
      slider.className = 'cat-slider';
      slider.setAttribute('aria-hidden', 'true');
      bar.insertBefore(slider, bar.firstChild);
    }
    bar.classList.add('has-slider');
    var noAnim = firstInit || !!instant || reducedMotion;
    if (noAnim) slider.style.transition = 'none';
    slider.style.width = act.offsetWidth + 'px';
    slider.style.height = act.offsetHeight + 'px';
    slider.style.transform = 'translate3d(' + act.offsetLeft + 'px, ' + act.offsetTop + 'px, 0)';
    slider.style.opacity = '1';
    if (noAnim) {
      requestAnimationFrame(function () {
        if (slider && slider.isConnected) slider.style.transition = '';
      });
    }
  }

  function syncAllCatSliders(instant) {
    document.querySelectorAll('.cat-bar').forEach(function (bar) {
      syncCatSlider(bar, instant);
    });
  }

  function updateCatBarState() {
    var cur = decodeURIComponent(window.location.pathname).replace(/\/+$/, '') || '/';
    var activePill = null;
    document.querySelectorAll('.cat-bar a.cat-pill').forEach(function (a) {
      var href = decodeURIComponent(new URL(a.href, window.location.origin).pathname).replace(/\/+$/, '') || '/';
      var on = cur === href;
      a.classList.toggle('is-active', on);
      if (on) activePill = a;
      var cntEl = a.querySelector('.cat-pill-cnt');
      if (cntEl && cntEl.textContent.trim() === '0') {
        a.classList.add('is-empty');
      }
    });
    if (activePill && activePill.scrollIntoView) {
      try { activePill.scrollIntoView({ inline: 'nearest', block: 'nearest' }); } catch (_) {}
    }
    document.querySelectorAll('.cat-bar').forEach(function (bar) {
      if (!bar.dataset.fadeBound) {
        bar.dataset.fadeBound = '1';
        bar.addEventListener('scroll', syncCatBarFade, { passive: true });
      }
      syncCatSlider(bar, true);
    });
    syncCatBarFade();
  }

  function filterHomeCategory(pill, bar, grid) {
    if (!pill || !bar || !grid) return;
    if (pill.classList.contains('is-active')) return;
    var targetUrl;
    try { targetUrl = new URL(pill.href, window.location.origin); } catch (_) { return; }

    var pager = bar.parentElement ? bar.parentElement.querySelector('.pager') : null;
    // Snapshot initial homepage "全部" list once so switching back is 0ms instant!
    if (!homeAllSnapshot || homeAllSnapshot.key !== currentUrlKey) {
      var initActive = bar.querySelector('a.cat-pill.is-active');
      var initPath = initActive ? new URL(initActive.href, window.location.origin).pathname : '';
      if (initPath === '/' && window.location.pathname === '/') {
        homeAllSnapshot = { key: currentUrlKey, gridHtml: grid.innerHTML };
      }
    }

    bar.querySelectorAll('a.cat-pill').forEach(function (a) {
      a.classList.toggle('is-active', a === pill);
    });
    syncCatSlider(bar, false);
    if (pill.scrollIntoView) {
      try { pill.scrollIntoView({ inline: 'nearest', block: 'nearest' }); } catch (_) {}
    }

    var seq = ++catFilterSeq;
    var isHomeRootAll = (targetUrl.pathname === '/' && window.location.pathname === '/' && homeAllSnapshot && homeAllSnapshot.key === currentUrlKey);

    var loadPromise = isHomeRootAll
      ? Promise.resolve({ gridHtml: homeAllSnapshot.gridHtml, showPager: true })
      : fetchHtml(targetUrl.href).then(function (html) {
          var doc = new DOMParser().parseFromString(html, 'text/html');
          var nextList = doc.querySelector('.post-list');
          if (!nextList) throw new Error('no post-list');
          return { gridHtml: nextList.innerHTML, showPager: targetUrl.pathname === '/' };
        });

    var fadeMs = reducedMotion ? 0 : 120;
    var fadeWait = fadeMs > 0
      ? new Promise(function (resolve) {
          grid.classList.add('is-filtering');
          setTimeout(resolve, fadeMs);
        })
      : Promise.resolve();

    Promise.all([loadPromise, fadeWait])
      .then(function (results) {
        if (seq !== catFilterSeq || !grid.isConnected) return;
        var res = results[0];
        grid.innerHTML = res.gridHtml;
        if (pager) pager.classList.toggle('hidden', !res.showPager);
        enhanceImages();
        hydrateCardStats();
        var cards = grid.querySelectorAll('.post-card, .empty-state');
        cards.forEach(function (c) {
          delete c.dataset.srSeen;
          c.classList.remove('sr-ready', 'sr-in', 'is-anim-in', 'is-opening');
        });
        if (reducedMotion) {
          grid.classList.remove('is-filtering');
        } else {
          requestAnimationFrame(function () {
            if (seq !== catFilterSeq || !grid.isConnected) return;
            grid.classList.remove('is-filtering');
            observeRevealNodes(cards, true);
          });
        }
        scheduleMetrics();
      })
      .catch(function () {
        if (seq !== catFilterSeq) return;
        grid.classList.remove('is-filtering');
        smoothNavigate(targetUrl, true);
      });
  }

  var giscusWarmed = false;
  var giscusScriptPreloaded = false;
  var giscusMsgBound = false;
  var activeGiscusOnReady = null;

  function warmGiscus(preloadScript) {
    var head = document.head || document.documentElement;
    if (!head) return;
    if (!giscusWarmed) {
      giscusWarmed = true;
      ['https://giscus.app', 'https://avatars.githubusercontent.com'].forEach(function (origin) {
        var pre = document.createElement('link');
        pre.rel = 'preconnect';
        pre.href = origin;
        pre.crossOrigin = 'anonymous';
        head.appendChild(pre);
      });
      var dns = document.createElement('link');
      dns.rel = 'dns-prefetch';
      dns.href = 'https://giscus.app';
      head.appendChild(dns);
    }
    if (preloadScript && !giscusScriptPreloaded && !saveData) {
      giscusScriptPreloaded = true;
      var pl = document.createElement('link');
      pl.rel = 'preload';
      pl.as = 'script';
      pl.href = 'https://giscus.app/client.js';
      pl.crossOrigin = 'anonymous';
      head.appendChild(pl);
    }
  }

  function ensureGiscusMessageListener() {
    if (giscusMsgBound) return;
    giscusMsgBound = true;
    window.addEventListener('message', function (e) {
      if (e.origin !== 'https://giscus.app' || !e.data || !e.data.giscus) return;
      if (typeof activeGiscusOnReady === 'function') {
        activeGiscusOnReady();
      }
      if (e.data.giscus.resizeHeight) scheduleMetrics();
    });
  }

  function initComments() {
    activeGiscusOnReady = null;
    var card = document.getElementById('comments-card');
    var mount = document.getElementById('giscus-mount');
    if (!card || !mount || card.dataset.giscusInit) return;
    var repo = (card.getAttribute('data-repo') || '').trim();
    var repoId = (card.getAttribute('data-repo-id') || '').trim();
    var cat = (card.getAttribute('data-category') || '').trim();
    var catId = (card.getAttribute('data-category-id') || '').trim();
    if (!repo || !repoId || !catId) {
      mount.innerHTML = '<p class="comments-loading">评论区尚未填写完整的 Giscus 仓库与分类 ID（请在后台「⚙️ 站点设置」补全）。</p>';
      return;
    }
    card.dataset.giscusInit = '1';
    warmGiscus(true);
    ensureGiscusMessageListener();

    var readyTimer = null;
    var timeoutTimer = null;
    var isReady = false;

    function markReady() {
      if (isReady || !mount.isConnected) return;
      isReady = true;
      clearTimeout(readyTimer);
      clearTimeout(timeoutTimer);
      mount.classList.add('is-ready');
      scheduleMetrics();
    }

    function showRetry(msg) {
      if (isReady || !mount.isConnected) return;
      var skel = mount.querySelector('.comments-skeleton');
      if (!skel) return;
      skel.innerHTML =
        '<p class="cmt-skel-hint">' + esc(msg || '评论区连接稍慢，可以点下面重新加载哦～') + '</p>' +
        '<button type="button" class="cmt-retry-btn">✦ 重新加载评论区</button>';
      var retryBtn = skel.querySelector('.cmt-retry-btn');
      if (retryBtn) {
        retryBtn.addEventListener('click', function () {
          card.dataset.giscusLoaded = '';
          loadGiscus();
        });
      }
    }

    function loadGiscus() {
      if (!card.isConnected || card.dataset.giscusLoaded) return;
      card.dataset.giscusLoaded = '1';
      isReady = false;
      clearTimeout(readyTimer);
      clearTimeout(timeoutTimer);
      mount.classList.remove('is-ready');
      mount.innerHTML =
        '<div class="comments-skeleton" aria-hidden="true">' +
          '<div class="cmt-skel-box"></div>' +
          '<div class="cmt-skel-row"><span class="cmt-skel-dot"></span><span class="cmt-skel-line"></span></div>' +
          '<div class="cmt-skel-row"><span class="cmt-skel-dot"></span><span class="cmt-skel-line is-short"></span></div>' +
          '<p class="cmt-skel-hint">✦ 正在连接 GitHub Discussions 评论区…</p>' +
        '</div>' +
        '<div class="giscus-host"></div>';
      var host = mount.querySelector('.giscus-host');
      activeGiscusOnReady = markReady;

      var sc = document.createElement('script');
      sc.src = 'https://giscus.app/client.js';
      sc.async = true;
      sc.crossOrigin = 'anonymous';
      sc.setAttribute('data-repo', repo);
      sc.setAttribute('data-repo-id', repoId);
      sc.setAttribute('data-category', cat || 'General');
      sc.setAttribute('data-category-id', catId);
      sc.setAttribute('data-mapping', 'pathname');
      sc.setAttribute('data-strict', '0');
      sc.setAttribute('data-reactions-enabled', '1');
      sc.setAttribute('data-emit-metadata', '0');
      sc.setAttribute('data-input-position', 'top');
      sc.setAttribute('data-theme', giscusThemeFor(root.getAttribute('data-theme')));
      sc.setAttribute('data-lang', 'zh-CN');
      sc.onload = function () {
        if (!mount.isConnected) return;
        var iframe = host.querySelector('iframe.giscus-frame');
        if (iframe) {
          iframe.addEventListener('load', function () {
            readyTimer = setTimeout(markReady, 180);
          }, { once: true });
        }
      };
      sc.onerror = function () {
        showRetry('评论区脚本连接失败，请检查网络后重试');
      };
      host.appendChild(sc);

      timeoutTimer = setTimeout(function () {
        if (!isReady && mount.isConnected) {
          var iframe = host.querySelector('iframe.giscus-frame');
          if (iframe && iframe.getBoundingClientRect().height > 60) {
            markReady();
          } else {
            showRetry('GitHub 评论区响应较慢，可继续等待或点击重试');
          }
        }
      }, 12000);
    }

    // Boot immediately in background right after post paints (zero scroll-wait!)
    setTimeout(loadGiscus, 30);
  }

  function isSafeFrontUrl(u) {
    var s = String(u || '').trim();
    return s.indexOf('/') === 0 || /^https?:\/\//i.test(s);
  }

  /* Curated Illustration Gallery (/gallery/) */
  function initGallery() {
    var grid = document.getElementById('gallery-grid');
    var bar = document.getElementById('gallery-filter-bar');
    if (!grid || grid.dataset.galInit) return;
    grid.dataset.galInit = '1';

    fetchJsonCached('/gallery.json', 45000)
      .then(function (data) {
        if (!grid.isConnected) return;
        var all = (Array.isArray(data) ? data : []).filter(function (it) {
          return it && isSafeFrontUrl(it.url);
        });
        if (!all.length) {
          if (bar) bar.innerHTML = '';
          grid.innerHTML = '<div class="empty-state">画廊里还没有放进精选作品哦～ 博主可以在创作后台「🖼️ 精选画廊」亲自挑选美图放进来 ✦</div>';
          scheduleMetrics();
          return;
        }

        var activeTag = '';
        var tagCounts = {};
        all.forEach(function (it) {
          var t = String(it.tag || '').trim();
          if (t) tagCounts[t] = (tagCounts[t] || 0) + 1;
        });
        var tagList = Object.keys(tagCounts);

        function renderBar() {
          if (!bar) return;
          if (!tagList.length) {
            bar.innerHTML = '<span class="cat-pill is-active">✦ 全部精选 <span class="cat-pill-cnt">' + all.length + '</span></span>';
            syncCatSlider(bar, true);
            return;
          }
          if (!bar.dataset.galBarBuilt) {
            bar.dataset.galBarBuilt = '1';
            var html = '<button type="button" class="cat-pill' + (!activeTag ? ' is-active' : '') + '" data-gal-tag="">✦ 全部 <span class="cat-pill-cnt">' + all.length + '</span></button>';
            tagList.forEach(function (t) {
              html += '<button type="button" class="cat-pill' + (activeTag === t ? ' is-active' : '') + '" data-gal-tag="' + esc(t) + '">#' + esc(t) + ' <span class="cat-pill-cnt">' + tagCounts[t] + '</span></button>';
            });
            bar.innerHTML = html;
            bar.querySelectorAll('[data-gal-tag]').forEach(function (btn) {
              btn.addEventListener('click', function () {
                var nextTag = btn.getAttribute('data-gal-tag') || '';
                if (nextTag === activeTag) return;
                activeTag = nextTag;
                renderBar();
                renderCards();
              });
            });
            syncCatBarFade();
            syncCatSlider(bar, true);
            return;
          }
          bar.querySelectorAll('[data-gal-tag]').forEach(function (btn) {
            btn.classList.toggle('is-active', (btn.getAttribute('data-gal-tag') || '') === activeTag);
          });
          syncCatSlider(bar, false);
        }

        function renderCards() {
          var shown = activeTag
            ? all.filter(function (it) { return String(it.tag || '').trim() === activeTag; })
            : all;
          if (!shown.length) {
            grid.innerHTML = '<div class="empty-state">这个分类下暂时没有精选作品～</div>';
            scheduleMetrics();
            return;
          }
          var lbItems = shown.map(function (it) {
            var cap = String(it.title || '').trim();
            var note = String(it.note || '').trim();
            return {
              src: it.url,
              orig: extractOrigUrl(it.url),
              alt: cap && note ? (cap + ' · ' + note) : (cap || note || '精选作品')
            };
          });
          grid.innerHTML = shown.map(function (it, idx) {
            var title = String(it.title || '').trim();
            var tag = String(it.tag || '').trim();
            var note = String(it.note || '').trim();
            var hasInfo = !!(title || tag || note);
            var infoHtml = hasInfo
              ? '<div class="gal-info">' +
                ((title || tag)
                  ? '<div class="gal-top">' + (title ? '<p class="gal-title">' + esc(title) + '</p>' : '<span></span>') + (tag ? '<span class="gal-tag">#' + esc(tag) + '</span>' : '') + '</div>'
                  : '') +
                (note ? '<p class="gal-note">' + esc(note) + '</p>' : '') +
                '</div>'
              : '';
            return (
              '<figure class="gal-card" data-gal-idx="' + idx + '">' +
              '<div class="gal-media">' +
              '<img class="gal-img" src="' + esc(it.url) + '" alt="' + esc(title || '精选作品') + '" loading="lazy" decoding="async">' +
              '<span class="gal-hd-pill" aria-hidden="true">✦ 欣赏原图</span>' +
              '</div>' +
              infoHtml +
              '</figure>'
            );
          }).join('');

          grid.querySelectorAll('.gal-card').forEach(function (card) {
            card.addEventListener('click', function () {
              var i = parseInt(card.getAttribute('data-gal-idx') || '0', 10);
              openLightbox(lbItems, i);
            });
          });
          grid.querySelectorAll('.gal-img').forEach(function (im) {
            if (im.complete && im.naturalWidth > 0) return;
            im.classList.add('img-fade');
            var done = function () { im.classList.add('is-loaded'); scheduleMetrics(); };
            im.addEventListener('load', done, { once: true });
            im.addEventListener('error', done, { once: true });
          });
          finishRevealNode(grid);
          observeRevealNodes(grid.querySelectorAll('.gal-card'), true);
          scheduleMetrics();
        }

        renderBar();
        renderCards();
      })
      .catch(function () {
        if (grid.isConnected) grid.innerHTML = '<div class="empty-state">画廊加载失败，请稍后刷新重试～</div>';
      });
  }

  /* About Me & Friends Wall (/about/) */
  function initAbout() {
    var bioEl = document.getElementById('about-bio');
    var friendsGrid = document.getElementById('friends-grid');
    if (!bioEl || !friendsGrid || bioEl.dataset.aboutInit) return;
    bioEl.dataset.aboutInit = '1';

    fetchJsonCached('/about.json', 45000)
      .then(function (data) {
        if (!bioEl.isConnected || !friendsGrid.isConnected) return;
        var cfg = (data && typeof data === 'object') ? data : {};
        var bio = String(cfg.bio || '').trim();
        if (bio) {
          bioEl.innerHTML = bio.split(/\n+/).map(function (line) {
            return line.trim() ? ('<p>' + esc(line.trim()) + '</p>') : '';
          }).join('');
        }
        var tagsEl = document.getElementById('about-tags');
        if (tagsEl) {
          var tags = Array.isArray(cfg.tags) ? cfg.tags : [];
          tagsEl.innerHTML = tags
            .map(function (t) { return String(t || '').trim(); })
            .filter(Boolean)
            .map(function (t) { return '<span class="tag-chip">#' + esc(t) + '</span>'; })
            .join('');
        }
        var socEl = document.getElementById('about-socials');
        if (socEl) {
          var socials = (Array.isArray(cfg.socials) ? cfg.socials : []).filter(function (s) {
            return s && s.label && isSafeFrontUrl(s.url);
          });
          socEl.innerHTML = socials.map(function (s) {
            return '<a class="social-pill" href="' + esc(s.url) + '" target="_blank" rel="noopener noreferrer">✦ ' + esc(s.label) + ' ↗</a>';
          }).join('');
        }
        var friends = (Array.isArray(cfg.friends) ? cfg.friends : []).filter(function (f) {
          return f && f.name && isSafeFrontUrl(f.url);
        });
        var cntEl = document.getElementById('friends-count');
        if (cntEl) cntEl.textContent = friends.length ? (friends.length + ' 位小伙伴') : '欢迎交换友链';
        if (!friends.length) {
          friendsGrid.innerHTML = '<div class="empty-state">友链星海等待点亮中～ 可在创作后台「🎀 关于与友链」添加小伙伴的站点 ✦</div>';
        } else {
          friendsGrid.innerHTML = friends.map(function (f) {
            var av = isSafeFrontUrl(f.avatar) ? f.avatar : '/static/avatar.webp?v=3&orig=/static/avatar.jpg';
            return (
              '<a class="friend-card" href="' + esc(f.url) + '" target="_blank" rel="noopener noreferrer">' +
              '<img class="friend-avatar" src="' + esc(av) + '" width="52" height="52" alt="' + esc(f.name) + '" loading="lazy" decoding="async">' +
              '<div class="friend-info">' +
              '<p class="friend-name">' + esc(f.name) + '</p>' +
              '<p class="friend-desc">' + esc(f.desc || f.url) + '</p>' +
              '</div></a>'
            );
          }).join('');
          observeRevealNodes(friendsGrid.querySelectorAll('.friend-card'), true);
        }
        scheduleMetrics();
      })
      .catch(function () {
        if (friendsGrid.isConnected) friendsGrid.innerHTML = '<div class="empty-state">暂时未能读取关于与友链信息～</div>';
      });
  }

  /* PJAX Continuous Mini BGM Player (mounted outside #pjax-stage; never auto-plays!) */
  var bgm = { el: null, audio: null, list: [], idx: 0, loopOne: false, playing: false, inited: false };

  function pauseBgm() {
    if (bgm.audio && !bgm.audio.paused) {
      try { bgm.audio.pause(); } catch (_) {}
    }
  }

  function fmtAudioTime(sec) {
    if (!sec || !isFinite(sec)) return '0:00';
    var m = Math.floor(sec / 60);
    var s = Math.floor(sec % 60);
    return m + ':' + (s < 10 ? '0' : '') + s;
  }

  function initBgmPlayer() {
    if (bgm.inited) return;
    bgm.inited = true;

    fetch('/bgm.json')
      .then(function (r) { return r.json(); })
      .then(function (data) {
        var tracks = (Array.isArray(data) ? data : []).filter(function (t) {
          return t && isSafeFrontUrl(t.url);
        });
        if (!tracks.length) return;
        bgm.list = tracks;

        var dock = document.createElement('div');
        dock.id = 'bgm-dock';
        dock.className = 'bgm-dock';
        dock.innerHTML =
          '<button type="button" class="bgm-disc" title="星梦唱片机 · 点击展开/收起" aria-label="展开音乐播放器"><span class="bgm-disc-glyph">♪</span></button>' +
          '<div class="bgm-panel" role="region" aria-label="站内音乐播放器">' +
          '<div class="bgm-head"><div class="bgm-meta"><p class="bgm-title"></p><p class="bgm-artist"></p></div><span class="bgm-eq" aria-hidden="true"><i></i><i></i><i></i></span><button type="button" class="bgm-close" aria-label="收起">✕</button></div>' +
          '<div class="bgm-bar" title="点击跳转播放进度"><div class="bgm-bar-fill"></div></div>' +
          '<div class="bgm-ctrl-row">' +
          '<div class="bgm-btns">' +
          '<button type="button" class="bgm-btn" data-bgm="prev" title="上一首">⏮</button>' +
          '<button type="button" class="bgm-btn bgm-btn-play" data-bgm="play" title="播放 / 暂停">▶</button>' +
          '<button type="button" class="bgm-btn" data-bgm="next" title="下一首">⏭</button>' +
          '<button type="button" class="bgm-btn" data-bgm="loop" title="切换列表循环 / 单曲循环">🔁</button>' +
          '</div>' +
          '<span class="bgm-time">0:00 / 0:00</span>' +
          '</div></div>';
        document.body.appendChild(dock);

        var audio = new Audio();
        audio.preload = 'none';
        bgm.el = dock;
        bgm.audio = audio;

        var discBtn = dock.querySelector('.bgm-disc');
        var closeBtn = dock.querySelector('.bgm-close');
        var titleEl = dock.querySelector('.bgm-title');
        var artistEl = dock.querySelector('.bgm-artist');
        var barEl = dock.querySelector('.bgm-bar');
        var fillEl = dock.querySelector('.bgm-bar-fill');
        var timeEl = dock.querySelector('.bgm-time');
        var playBtn = dock.querySelector('[data-bgm="play"]');
        var prevBtn = dock.querySelector('[data-bgm="prev"]');
        var nextBtn = dock.querySelector('[data-bgm="next"]');
        var loopBtn = dock.querySelector('[data-bgm="loop"]');

        function loadTrack(i, autoPlay) {
          bgm.idx = (i + bgm.list.length) % bgm.list.length;
          var tr = bgm.list[bgm.idx];
          titleEl.textContent = tr.title || ('曲目 ' + (bgm.idx + 1));
          artistEl.textContent = (tr.artist || 'BGM') + (bgm.list.length > 1 ? (' · ' + (bgm.idx + 1) + '/' + bgm.list.length) : '');
          fillEl.style.transform = 'scaleX(0)';
          timeEl.textContent = '0:00 / 0:00';
          audio.src = tr.url;
          if (autoPlay) {
            audio.play().catch(function () { showToast('请再点一下播放按钮启动音乐 ♪'); });
          }
        }

        if (bgm.list.length <= 1) {
          prevBtn.style.display = 'none';
          nextBtn.style.display = 'none';
        }

        function syncPlayState() {
          bgm.playing = !audio.paused && !audio.ended;
          dock.classList.toggle('is-playing', bgm.playing);
          playBtn.textContent = bgm.playing ? '⏸' : '▶';
        }

        discBtn.addEventListener('click', function () {
          dock.classList.toggle('is-open');
        });
        closeBtn.addEventListener('click', function () {
          dock.classList.remove('is-open');
        });
        playBtn.addEventListener('click', function () {
          if (!audio.src) loadTrack(bgm.idx, true);
          else if (audio.paused) audio.play().catch(function () {});
          else audio.pause();
        });
        prevBtn.addEventListener('click', function () { loadTrack(bgm.idx - 1, true); });
        nextBtn.addEventListener('click', function () { loadTrack(bgm.idx + 1, true); });
        loopBtn.addEventListener('click', function () {
          bgm.loopOne = !bgm.loopOne;
          loopBtn.classList.toggle('is-active', bgm.loopOne);
          loopBtn.textContent = bgm.loopOne ? '🔂' : '🔁';
          showToast(bgm.loopOne ? '已切换为单曲循环 🔂' : '已切换为列表循环 🔁');
        });
        barEl.addEventListener('click', function (e) {
          if (!audio.duration || !isFinite(audio.duration)) return;
          var rect = barEl.getBoundingClientRect();
          var ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
          audio.currentTime = ratio * audio.duration;
        });

        audio.addEventListener('play', function () {
          // Pause any playing post video so audio streams never clash
          document.querySelectorAll('video').forEach(function (v) {
            if (!v.paused) { try { v.pause(); } catch (_) {} }
          });
          syncPlayState();
        });
        audio.addEventListener('pause', syncPlayState);
        audio.addEventListener('timeupdate', function () {
          var dur = audio.duration || 0;
          var cur = audio.currentTime || 0;
          if (dur > 0 && isFinite(dur)) {
            var r = Math.min(1, Math.max(0, cur / dur));
            fillEl.style.transform = 'scaleX(' + r.toFixed(4) + ')';
            timeEl.textContent = fmtAudioTime(cur) + ' / ' + fmtAudioTime(dur);
          }
        });
        audio.addEventListener('ended', function () {
          if (bgm.loopOne || bgm.list.length === 1) {
            audio.currentTime = 0;
            audio.play().catch(function () {});
          } else {
            loadTrack(bgm.idx + 1, true);
          }
        });
        audio.addEventListener('error', function () {
          syncPlayState();
          showToast('当前音频无法加载，请检查链接');
        });

        loadTrack(0, false);
      })
      .catch(function () {});
  }

  /* Cute Pastel Heart & Star Burst for Like Button (GPU DocumentFragment) */
  function burstLikeHearts(anchorEl) {
    if (reducedMotion || root.getAttribute('data-fx') === 'off' || !anchorEl) return;
    var r = anchorEl.getBoundingClientRect();
    var cx = r.left + r.width / 2;
    var cy = r.top + r.height / 2;
    var glyphs = ['♥', '♡', '✦', '✧', '✿', '♥', '✦', '♡'];
    var colors = ['#ff6eb4', '#ff9ec7', '#5cb8ff', '#ffd86b', '#b9a4ff'];
    var frag = document.createDocumentFragment();
    var nodes = [];
    for (var i = 0; i < glyphs.length; i++) {
      var sp = document.createElement('span');
      sp.className = 'like-spark';
      sp.textContent = glyphs[i];
      sp.style.left = cx.toFixed(1) + 'px';
      sp.style.top = cy.toFixed(1) + 'px';
      sp.style.color = colors[i % colors.length];
      var angle = (Math.PI * 2 * i) / glyphs.length + (Math.random() - 0.5) * 0.4;
      var dist = 34 + Math.random() * 26;
      sp.style.setProperty('--lx', (Math.cos(angle) * dist).toFixed(1) + 'px');
      sp.style.setProperty('--ly', (Math.sin(angle) * dist - 14).toFixed(1) + 'px');
      sp.style.setProperty('--lr', ((Math.random() - 0.5) * 90).toFixed(0) + 'deg');
      frag.appendChild(sp);
      nodes.push(sp);
    }
    document.body.appendChild(frag);
    setTimeout(function () {
      for (var j = 0; j < nodes.length; j++) {
        if (nodes[j].parentNode) nodes[j].parentNode.removeChild(nodes[j]);
      }
    }, 800);
  }

  /* Zero-Tracker Article Views & Heart Likes (/api/stats/*) */
  function initArticleStats() {
    var art = document.querySelector('article[data-post-slug]');
    if (!art || art.dataset.statsInit) return;
    if (art.querySelector('.post-lock-card')) return;
    art.dataset.statsInit = '1';
    var slug = (art.getAttribute('data-post-slug') || '').trim();
    if (!slug) return;

    var viewsWrap = document.getElementById('post-views-wrap');
    var viewsNum = document.getElementById('post-views-num');
    var likeBtn = document.getElementById('like-post-btn');
    var likeNum = document.getElementById('like-post-num');
    var isDraft = !!art.querySelector('.draft-preview-banner');
    var viewKey = 'asmblog-viewed-' + slug;
    var likeKey = 'asmblog-liked-' + slug;

    function isLikedLocal() {
      try { return localStorage.getItem(likeKey) === '1'; } catch (_) { return false; }
    }
    function setLikedUI(liked) {
      if (!likeBtn) return;
      likeBtn.classList.toggle('is-liked', liked);
      likeBtn.setAttribute('aria-pressed', liked ? 'true' : 'false');
      var heart = likeBtn.querySelector('.like-heart');
      var lbl = likeBtn.querySelector('.like-label');
      if (heart) heart.textContent = liked ? '♥' : '♡';
      if (lbl) lbl.textContent = liked ? '已喜欢' : '喜欢';
    }
    function applyCounts(d) {
      if (!d || typeof d !== 'object') return;
      if (viewsNum && typeof d.views === 'number') {
        viewsNum.textContent = String(d.views);
        if (viewsWrap) viewsWrap.classList.remove('hidden');
      }
      if (likeNum && typeof d.likes === 'number') {
        likeNum.textContent = String(d.likes);
        if (likeBtn && !isDraft) likeBtn.classList.remove('hidden');
      }
    }

    setLikedUI(isLikedLocal());

    var alreadyViewed = false;
    try { alreadyViewed = sessionStorage.getItem(viewKey) === '1'; } catch (_) {}

    var req = (isDraft || alreadyViewed)
      ? fetch('/api/stats/' + encodeURIComponent(slug), { cache: 'no-store' })
      : fetch('/api/stats/view', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ slug: slug })
        });

    req
      .then(function (r) {
        if (!r.ok) throw new Error('stats unavailable');
        return r.json();
      })
      .then(function (d) {
        if (!isDraft && !alreadyViewed) {
          try { sessionStorage.setItem(viewKey, '1'); } catch (_) {}
        }
        patchStatsCache(slug, d);
        if (art.isConnected) applyCounts(d);
      })
      .catch(function () {
        /* Gracefully stay hidden on static-only hosting */
      });

    if (likeBtn && !isDraft) {
      var busy = false;
      likeBtn.addEventListener('click', function () {
        if (busy) return;
        if (isLikedLocal()) {
          likeBtn.classList.remove('is-popping');
          void likeBtn.offsetWidth;
          likeBtn.classList.add('is-popping');
          burstLikeHearts(likeBtn);
          showToast('已经给这篇文章比过心啦 ♥');
          return;
        }
        busy = true;
        fetch('/api/stats/like', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ slug: slug })
        })
          .then(function (r) {
            if (r.status === 429) {
              showToast('点赞太热情啦，稍等片刻再试哦～');
              return null;
            }
            if (!r.ok) throw new Error('like failed');
            return r.json();
          })
          .then(function (d) {
            if (!d) return;
            try { localStorage.setItem(likeKey, '1'); } catch (_) {}
            patchStatsCache(slug, d);
            if (!art.isConnected) return;
            setLikedUI(true);
            applyCounts(d);
            likeBtn.classList.remove('is-popping');
            void likeBtn.offsetWidth;
            likeBtn.classList.add('is-popping');
            burstLikeHearts(likeBtn);
            showToast('感谢你的喜欢 ♥');
          })
          .catch(function () {
            showToast('点赞请求失败，请稍后重试');
          })
          .finally(function () { busy = false; });
      });
    }
  }

  /* Warm Human-Friendly Relative Time (keeps exact timestamp in title attribute) */
  function formatRelativeTime(dateStr) {
    var raw = String(dateStr || '').trim();
    if (!raw) return '';
    var m = raw.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/);
    if (!m) return raw;
    var hasTime = !!(m[4] && m[5]);
    var dt = new Date(
      parseInt(m[1], 10),
      parseInt(m[2], 10) - 1,
      parseInt(m[3], 10),
      hasTime ? parseInt(m[4], 10) : 12,
      hasTime ? parseInt(m[5], 10) : 0
    );
    if (isNaN(dt.getTime())) return raw;
    var diffSec = Math.floor((Date.now() - dt.getTime()) / 1000);
    if (diffSec < 0) return raw;
    if (hasTime) {
      if (diffSec < 60) return '刚刚';
      if (diffSec < 3600) return Math.floor(diffSec / 60) + ' 分钟前';
      if (diffSec < 86400) return Math.floor(diffSec / 3600) + ' 小时前';
    }
    var today0 = new Date(); today0.setHours(0, 0, 0, 0);
    var target0 = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate());
    var dayDiff = Math.round((today0.getTime() - target0.getTime()) / 86400000);
    if (dayDiff === 0) return hasTime ? ('今天 ' + m[4] + ':' + m[5]) : '今天';
    if (dayDiff === 1) return hasTime ? ('昨天 ' + m[4] + ':' + m[5]) : '昨天';
    if (dayDiff > 1 && dayDiff <= 7) return dayDiff + ' 天前';
    return raw;
  }

  /* Moments / 碎碎念 Timeline (/moments/) */
  function formatMomentText(raw) {
    var s = String(raw || '');
    var re = /(https?:\/\/[^\s<>"'）)，。！？；：、\]》】]+)/gi;
    var out = '';
    var last = 0;
    var m;
    while ((m = re.exec(s)) !== null) {
      if (m.index > last) out += esc(s.slice(last, m.index));
      var u = m[0];
      var trail = '';
      while (/[.,;:!?]$/.test(u)) {
        trail = u.slice(-1) + trail;
        u = u.slice(0, -1);
      }
      if (/^https?:\/\/\S+/i.test(u)) {
        var su = esc(u);
        out += '<a href="' + su + '" target="_blank" rel="noopener noreferrer">' + su + '</a>' + esc(trail);
      } else {
        out += esc(m[0]);
      }
      last = re.lastIndex;
    }
    if (last < s.length) out += esc(s.slice(last));
    return out.replace(/\n/g, '<br>');
  }

  function initMoments() {
    var feed = document.getElementById('moments-feed');
    var bar = document.getElementById('moments-filter-bar');
    var moreWrap = document.getElementById('moments-more-wrap');
    if (!feed || feed.dataset.momInit) return;
    feed.dataset.momInit = '1';

    var author = feed.getAttribute('data-author') || '博主';
    var avatar = feed.getAttribute('data-avatar') || '/static/avatar.webp?v=3&orig=/static/avatar.jpg';
    if (!isSafeFrontUrl(avatar)) avatar = '/static/avatar.webp?v=3&orig=/static/avatar.jpg';

    fetchJsonCached('/moments.json', 30000)
      .then(function (data) {
        if (!feed.isConnected) return;
        var all = (Array.isArray(data) ? data : []).filter(function (m) {
          if (!m || typeof m !== 'object') return false;
          var hasTxt = String(m.text || '').trim().length > 0;
          var imgs = Array.isArray(m.images) ? m.images.filter(isSafeFrontUrl) : [];
          return hasTxt || imgs.length > 0;
        });
        // Sort pinned moments first while preserving relative chronological order
        all = all.filter(function (m) { return !!m.pinned; }).concat(all.filter(function (m) { return !m.pinned; }));

        if (!all.length) {
          if (bar) bar.innerHTML = '';
          if (moreWrap) moreWrap.innerHTML = '';
          feed.innerHTML = '<div class="empty-state">碎碎念还是空的～ 博主可以在创作后台「💬 碎碎念」随手发第一条动态 ✦</div>';
          scheduleMetrics();
          return;
        }

        var activeMood = '';
        var limit = 15;
        var moodCounts = {};
        all.forEach(function (m) {
          var md = String(m.mood || '').trim();
          if (md) moodCounts[md] = (moodCounts[md] || 0) + 1;
        });
        var moods = Object.keys(moodCounts);

        function renderBar() {
          if (!bar) return;
          if (!moods.length) { bar.innerHTML = ''; return; }
          if (!bar.dataset.momBarBuilt) {
            bar.dataset.momBarBuilt = '1';
            var html = '<button type="button" class="cat-pill' + (!activeMood ? ' is-active' : '') + '" data-mom-mood="">✦ 全部 <span class="cat-pill-cnt">' + all.length + '</span></button>';
            moods.forEach(function (md) {
              html += '<button type="button" class="cat-pill' + (activeMood === md ? ' is-active' : '') + '" data-mom-mood="' + esc(md) + '">' + esc(md) + ' <span class="cat-pill-cnt">' + moodCounts[md] + '</span></button>';
            });
            bar.innerHTML = html;
            bar.querySelectorAll('[data-mom-mood]').forEach(function (btn) {
              btn.addEventListener('click', function () {
                var nextMood = btn.getAttribute('data-mom-mood') || '';
                if (nextMood === activeMood) return;
                activeMood = nextMood;
                limit = 15;
                renderBar();
                renderFeed();
              });
            });
            syncCatBarFade();
            syncCatSlider(bar, true);
            return;
          }
          bar.querySelectorAll('[data-mom-mood]').forEach(function (btn) {
            btn.classList.toggle('is-active', (btn.getAttribute('data-mom-mood') || '') === activeMood);
          });
          syncCatSlider(bar, false);
        }

        function renderFeed() {
          var filtered = activeMood
            ? all.filter(function (m) { return String(m.mood || '').trim() === activeMood; })
            : all;
          var shown = filtered.slice(0, limit);
          feed.innerHTML = shown.map(function (m, idx) {
            var imgs = (Array.isArray(m.images) ? m.images : []).filter(isSafeFrontUrl).slice(0, 9);
            var gridCls = imgs.length === 1 ? 'photos-1' : ((imgs.length === 2 || imgs.length === 4) ? 'photos-2' : 'photos-3');
            var photosHtml = imgs.length
              ? '<div class="moment-photos ' + gridCls + '">' + imgs.map(function (u, pi) {
                  return '<button type="button" class="moment-photo-item" data-midx="' + idx + '" data-pidx="' + pi + '" aria-label="放大查看图片">' +
                    '<img class="moment-photo-img" src="' + esc(u) + '" alt="" loading="lazy" decoding="async">' +
                    '</button>';
                }).join('') + '</div>'
              : '';
            var pinHtml = m.pinned ? '<span class="pin-badge">📌 置顶</span>' : '';
            var moodHtml = m.mood ? '<span class="moment-mood">' + esc(m.mood) + '</span>' : '';
            var txtHtml = String(m.text || '').trim() ? '<p class="moment-text">' + formatMomentText(m.text) + '</p>' : '';
            return (
              '<article class="moment-card">' +
                '<div class="moment-head">' +
                  '<img class="moment-avatar" src="' + esc(avatar) + '" width="42" height="42" alt="' + esc(author) + '" loading="lazy" decoding="async">' +
                  '<div class="moment-meta">' +
                    '<div class="moment-author-row">' +
                      '<span class="moment-author">' + esc(author) + '</span>' +
                      pinHtml + moodHtml +
                    '</div>' +
                    '<div class="moment-time" title="' + esc(m.date || '') + '">' + esc(formatRelativeTime(m.date || '')) + '</div>' +
                  '</div>' +
                '</div>' +
                txtHtml + photosHtml +
              '</article>'
            );
          }).join('');

          feed.querySelectorAll('.moment-photo-item').forEach(function (btn) {
            btn.addEventListener('click', function () {
              var mi = parseInt(btn.getAttribute('data-midx') || '0', 10);
              var pi = parseInt(btn.getAttribute('data-pidx') || '0', 10);
              var m = shown[mi];
              if (!m) return;
              var imgs = (Array.isArray(m.images) ? m.images : []).filter(isSafeFrontUrl).slice(0, 9);
              var lbItems = imgs.map(function (u) {
                return { src: u, orig: extractOrigUrl(u), alt: (m.mood ? m.mood + ' · ' : '') + (m.date || '') };
              });
              openLightbox(lbItems, pi);
            });
          });
          feed.querySelectorAll('.moment-photo-img').forEach(function (im) {
            if (im.complete && im.naturalWidth > 0) return;
            im.classList.add('img-fade');
            var done = function () { im.classList.add('is-loaded'); scheduleMetrics(); };
            im.addEventListener('load', done, { once: true });
            im.addEventListener('error', done, { once: true });
          });
          finishRevealNode(feed);
          observeRevealNodes(feed.querySelectorAll('.moment-card'), true);

          if (moreWrap) {
            if (filtered.length > limit) {
              moreWrap.innerHTML = '<button type="button" class="moments-more-btn">展开更多碎碎念（还有 ' + (filtered.length - limit) + ' 条）</button>';
              moreWrap.querySelector('button').addEventListener('click', function () {
                limit += 15;
                renderFeed();
              });
            } else {
              moreWrap.innerHTML = '';
            }
          }
          scheduleMetrics();
        }

        renderBar();
        renderFeed();
      })
      .catch(function () {
        if (feed.isConnected) feed.innerHTML = '<div class="empty-state">碎碎念加载失败，请稍后刷新重试～</div>';
      });
  }

  function hydrateCardStats() {
    var statSlots = Array.prototype.slice.call(document.querySelectorAll('[data-card-stats]'));
    if (statSlots.some(function (el) { return !el.dataset.statsDone; })) {
      fetchJsonCached('/api/stats', 25000, { cache: 'no-store' })
        .then(function (data) {
          if (!data || !Array.isArray(data.items)) return;
          var bySlug = {};
          data.items.forEach(function (it) { if (it && it.slug) bySlug[it.slug] = it; });
          document.querySelectorAll('[data-card-stats]').forEach(function (el) {
            if (!el.isConnected) return;
            el.dataset.statsDone = '1';
            var sl = el.getAttribute('data-card-stats') || '';
            var st = bySlug[sl];
            if (!st || (!st.views && !st.likes)) return;
            var parts = [];
            if (st.views) parts.push('👁 ' + st.views);
            if (st.likes) parts.push('♥ ' + st.likes);
            el.innerHTML = '<span class="meta-dot">✦</span> ' + parts.join(' · ');
            el.classList.remove('hidden');
          });
        })
        .catch(function () {});
    }
  }

  /* Homepage Latest Moment Ticker & Lightweight Card View/Like Badges */
  function initHomeEnhancements() {
    var momBar = document.getElementById('home-moment-bar');
    if (momBar && !momBar.dataset.momBarInit) {
      momBar.dataset.momBarInit = '1';
      fetchJsonCached('/moments.json', 30000)
        .then(function (data) {
          if (!momBar.isConnected) return;
          var list = (Array.isArray(data) ? data : []).filter(function (m) {
            if (!m || typeof m !== 'object') return false;
            var imgs = Array.isArray(m.images) ? m.images.filter(isSafeFrontUrl) : [];
            return String(m.text || '').trim().length > 0 || imgs.length > 0;
          });
          if (!list.length) return;
          var top = list.find(function (m) { return !!m.pinned; }) || list[0];
          var txt = String(top.text || '').replace(/\s+/g, ' ').trim();
          var imgsCnt = Array.isArray(top.images) ? top.images.filter(isSafeFrontUrl).length : 0;
          if (!txt && imgsCnt) txt = '分享了 ' + imgsCnt + ' 张图片';
          else if (imgsCnt) txt = txt + ' [' + imgsCnt + ' 图]';
          var rel = formatRelativeTime(top.date || '');
          momBar.innerHTML =
            '<a class="home-moment-link" href="/moments/">' +
              '<span class="home-moment-badge">💬 ' + esc(top.mood || '最新碎碎念') + '</span>' +
              '<span class="home-moment-text">' + esc(txt) + '</span>' +
              (rel ? '<span class="home-moment-time" title="' + esc(top.date || '') + '">' + esc(rel) + '</span>' : '') +
              '<span class="home-moment-go">全部动态 →</span>' +
            '</a>';
          momBar.classList.remove('hidden');
          scheduleMetrics();
        })
        .catch(function () {});
    }
    hydrateCardStats();
  }

  /* Related Posts Recommendation (based on shared category & tags via cached search-index) */
  function initRelatedPosts() {
    var box = document.getElementById('related-posts');
    var art = document.querySelector('article[data-post-slug]');
    if (!box || !art || box.dataset.relInit) return;
    box.dataset.relInit = '1';
    var curSlug = (art.getAttribute('data-post-slug') || '').trim();
    var curCat = (art.getAttribute('data-post-cat') || '').trim().toLowerCase();
    var curTags = Array.prototype.slice.call(art.querySelectorAll('.tag-row .tag-chip'))
      .map(function (el) { return (el.textContent || '').replace(/^#/, '').trim().toLowerCase(); })
      .filter(Boolean);

    getSearchIndex(function (list) {
      if (!box.isConnected) return;
      var others = (Array.isArray(list) ? list : []).filter(function (p) {
        return p && p.slug && p.slug !== curSlug;
      });
      if (!others.length) return;
      var scored = others.map(function (p, idx) {
        var score = 0;
        if (curCat && (p.category || '').trim().toLowerCase() === curCat) score += 3;
        var pTags = (p.tags || '').split(',').map(function (t) { return t.trim().toLowerCase(); }).filter(Boolean);
        pTags.forEach(function (t) { if (curTags.indexOf(t) !== -1) score += 2; });
        return { post: p, score: score, idx: idx };
      });
      scored.sort(function (a, b) { return (b.score - a.score) || (a.idx - b.idx); });
      var picked = scored.filter(function (x) { return x.score > 0; }).slice(0, 3).map(function (x) { return x.post; });
      if (!picked.length) picked = others.slice(0, Math.min(3, others.length));
      if (!picked.length) return;

      box.innerHTML =
        '<div class="related-head"><h2 class="related-heading">✨ 猜你也喜欢</h2></div>' +
        '<div class="related-grid">' + picked.map(function (p) {
          var thumb = (p.cover && isSafeFrontUrl(p.cover))
            ? '<img class="related-thumb" src="' + esc(p.cover) + '" width="320" height="180" alt="' + esc(p.title) + '" loading="lazy" decoding="async">'
            : '';
          var meta = [p.category ? ('✦ ' + p.category) : '', p.date || ''].filter(Boolean).join(' · ');
          return (
            '<a class="related-item" href="/post/' + esc(p.slug) + '/">' +
              thumb +
              '<div class="related-body">' +
                '<p class="related-title">' + esc(p.title) + '</p>' +
                '<span class="related-meta">' + esc(meta) + '</span>' +
              '</div>' +
            '</a>'
          );
        }).join('') + '</div>';
      box.classList.remove('hidden');
      observeRevealNodes(box.querySelectorAll('.related-item'), true);
      scheduleMetrics();
    });
  }

  /* Gentle Resume-Reading Memory for Long Articles (non-intrusive clickable pill) */
  var READPOS_KEY = 'asmblog-readpos-v1';
  var resumePillEl = null;
  var resumePillShown = false;
  var resumeHideTimer = null;
  var resumeSaveTimer = null;
  var activeResumeSlug = '';

  function readPosMap() {
    try {
      var obj = JSON.parse(localStorage.getItem(READPOS_KEY) || '{}');
      return (obj && typeof obj === 'object') ? obj : {};
    } catch (_) { return {}; }
  }
  function saveReadPosNow(slug) {
    if (!slug) return;
    var ms = maxScroll > 1 ? maxScroll : Math.max(0, root.scrollHeight - window.innerHeight);
    if (ms < window.innerHeight * 1.15) return;
    var pct = Math.round(((window.scrollY || 0) / ms) * 100);
    var map = readPosMap();
    if (pct >= 15 && pct <= 88) {
      map[slug] = { pct: pct, y: Math.round(window.scrollY || 0), ts: Date.now() };
      var keys = Object.keys(map);
      if (keys.length > 20) {
        keys.sort(function (a, b) { return ((map[a] && map[a].ts) || 0) - ((map[b] && map[b].ts) || 0); });
        keys.slice(0, keys.length - 20).forEach(function (k) { delete map[k]; });
      }
    } else if (pct > 90 && map[slug]) {
      delete map[slug];
    }
    try { localStorage.setItem(READPOS_KEY, JSON.stringify(map)); } catch (_) {}
  }
  function hideResumePill() {
    clearTimeout(resumeHideTimer);
    resumePillShown = false;
    if (resumePillEl) resumePillEl.classList.remove('is-shown');
  }
  function showResumePill(pct, targetY) {
    if (!resumePillEl) {
      resumePillEl = document.createElement('div');
      resumePillEl.id = 'resume-pill';
      resumePillEl.className = 'resume-pill';
      resumePillEl.setAttribute('role', 'status');
      document.body.appendChild(resumePillEl);
    }
    resumePillEl.innerHTML =
      '<span>🔖 上次读到 ' + pct + '%</span>' +
      '<button type="button" class="resume-pill-go">继续阅读</button>' +
      '<button type="button" class="resume-pill-x" aria-label="关闭">✕</button>';
    resumePillEl.querySelector('.resume-pill-go').addEventListener('click', function () {
      hideResumePill();
      var maxY = maxScroll > 1 ? maxScroll : Math.max(0, root.scrollHeight - window.innerHeight);
      window.scrollTo({ top: Math.min(targetY, maxY), behavior: reducedMotion ? 'auto' : 'smooth' });
    });
    resumePillEl.querySelector('.resume-pill-x').addEventListener('click', hideResumePill);
    resumePillEl.classList.add('is-shown');
    resumePillShown = true;
    clearTimeout(resumeHideTimer);
    resumeHideTimer = setTimeout(hideResumePill, 6500);
  }
  /* Password-Protected Private Post Unlock Handler */
  function initPostUnlock() {
    var card = document.getElementById('post-lock-card');
    var form = document.getElementById('post-unlock-form');
    var inp = document.getElementById('post-unlock-input');
    var btn = document.getElementById('post-unlock-btn');
    var errEl = document.getElementById('post-unlock-err');
    if (!card || !form || !inp || form.dataset.ulBound) return;
    form.dataset.ulBound = '1';
    var slug = (card.getAttribute('data-lock-slug') || '').trim();
    if (!slug) return;

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var pw = inp.value.trim();
      if (!pw) {
        if (errEl) errEl.textContent = '请先输入访问密码哦～';
        inp.focus();
        return;
      }
      if (btn) { btn.disabled = true; btn.textContent = '验证中…'; }
      if (errEl) errEl.textContent = '';

      fetch('/api/post/unlock', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug: slug, password: pw })
      })
        .then(function (r) {
          return r.json().catch(function () { return {}; }).then(function (d) {
            return { ok: r.ok, status: r.status, data: d };
          });
        })
        .then(function (res) {
          if (!res.ok) {
            if (errEl) errEl.textContent = (res.data && res.data.error) || '访问密码不正确，再想想吧';
            if (btn) { btn.disabled = false; btn.textContent = '解锁阅读 ✦'; }
            if (!reducedMotion) {
              card.classList.remove('is-shake');
              void card.offsetWidth;
              card.classList.add('is-shake');
            }
            inp.select();
            inp.focus();
            return;
          }
          // Evict cached locked gate HTML and smoothly load unlocked full article
          prefetchCache.delete(window.location.href);
          try { prefetchCache.delete(new URL('/post/' + slug + '/', window.location.origin).href); } catch (_) {}
          return fetch(window.location.href, { credentials: 'same-origin', cache: 'no-store', headers: { 'X-AsmBlog-PJAX': '1' } })
            .then(function (r) { return r.text(); })
            .then(function (html) {
              var doc = new DOMParser().parseFromString(html, 'text/html');
              var nextStage = doc.getElementById('pjax-stage');
              if (nextStage && nextStage.querySelector('#post-lock-card')) {
                if (errEl) errEl.textContent = '浏览器似乎禁用了 Cookie，请允许本站 Cookie 后再试哦～';
                if (btn) { btn.disabled = false; btn.textContent = '解锁阅读 ✦'; }
                return;
              }
              showToast('解锁成功，欢迎阅读 ✦');
              if (nextStage && stage) {
                stage.innerHTML = nextStage.innerHTML;
                window.scrollTo(0, 0);
                hydratePage(true, false);
              } else {
                window.location.reload();
              }
            });
        })
        .catch(function () {
          if (errEl) errEl.textContent = '网络开小差了，请稍后重试';
          if (btn) { btn.disabled = false; btn.textContent = '解锁阅读 ✦'; }
        });
    });
  }

  function initReadingResume() {
    hideResumePill();
    clearTimeout(resumeSaveTimer);
    var art = document.querySelector('article[data-post-slug]');
    activeResumeSlug = art ? (art.getAttribute('data-post-slug') || '').trim() : '';
    if (!activeResumeSlug) return;
    if (art.querySelector('.draft-preview-banner') || art.querySelector('.post-lock-card')) { activeResumeSlug = ''; return; }
    var rec = readPosMap()[activeResumeSlug];
    if (rec && rec.pct >= 15 && rec.pct <= 88 && rec.y > 240 && (window.scrollY || 0) < 120) {
      var slugSnapshot = activeResumeSlug;
      setTimeout(function () {
        if (activeResumeSlug === slugSnapshot && (window.scrollY || 0) < 120) showResumePill(rec.pct, rec.y);
      }, 450);
    }
  }
  window.addEventListener('pagehide', function () {
    if (activeResumeSlug) saveReadPosNow(activeResumeSlug);
  });

  function hydratePage(animate, deferNonCritical) {
    initScrollReveal(!!animate);
    enhanceImages();
    enhanceVideos();
    enhanceCodeBlocks();
    enhanceSpoilers();
    initPostUnlock();
    initArticleExtras();
    initArticleStats();
    initReadingResume();
    initArchiveYears();
    initComments();
    initGallery();
    initAbout();
    initMoments();
    initLightbox();
    bindAvatarBoing();
    initSearch();
    updateNavState();
    updateCatBarState();
    if (deferNonCritical) {
      runWhenIdle(function () {
        initHomeEnhancements();
        initRelatedPosts();
      }, 500);
    } else {
      initHomeEnhancements();
      initRelatedPosts();
    }
    scheduleMetrics();
  }

  /* ---------------------------------------------------------
     8. 60fps Single-Layer Zero-Hard-Cut PJAX + Whole-Card Tap
     --------------------------------------------------------- */
  function isInternalPageLink(a) {
    if (!a || !a.href) return false;
    if (a.hasAttribute('data-no-pjax') || a.hasAttribute('download')) return false;
    if (a.target && a.target !== '_self') return false;
    var url;
    try { url = new URL(a.href, window.location.origin); } catch (_) { return false; }
    if (url.origin !== window.location.origin) return false;
    if (url.pathname.indexOf('/static/') === 0) return false;
    if (url.pathname.indexOf('/uploads/') === 0) return false;
    if (url.pathname.indexOf('/api/') === 0) return false;
    if (/\.(xml|json|ico|png|jpg|jpeg|webp|gif|svg|css|js|pdf|zip|mp4|webm|mov|ogg|mp3|m4a|flac|wav)$/i.test(url.pathname)) return false;
    return true;
  }

  var PREFETCH_TTL = 30000;
  var PREFETCH_MAX = 24;

  function fetchHtml(urlStr) {
    var now = Date.now();
    var cached = prefetchCache.get(urlStr);
    if (cached && now - cached.ts < PREFETCH_TTL) return cached.promise;
    if (cached) prefetchCache.delete(urlStr);
    var entry = { ts: now, promise: null, ready: false };
    var p = fetch(urlStr, { headers: { 'X-AsmBlog-PJAX': '1' } })
      .then(function (resp) {
        if (!resp.ok && resp.status !== 404) throw new Error('HTTP ' + resp.status);
        var ct = resp.headers.get('content-type') || '';
        if (ct.indexOf('text/html') === -1) throw new Error('Not HTML');
        var cc = (resp.headers.get('cache-control') || '').toLowerCase();
        var noStore = cc.indexOf('no-store') !== -1;
        return resp.text().then(function (html) {
          if (html.indexOf('id="comments-card"') !== -1) warmGiscus(true);
          if (noStore) {
            var cur = prefetchCache.get(urlStr);
            if (cur && cur.promise === p) prefetchCache.delete(urlStr);
          } else {
            entry.ready = true;
          }
          return html;
        });
      });
    entry.promise = p;
    // A failed (pre)fetch must never poison later navigations: evict it right away.
    p.catch(function () {
      var cur = prefetchCache.get(urlStr);
      if (cur && cur.promise === p) prefetchCache.delete(urlStr);
    });
    prefetchCache.set(urlStr, entry);
    // Bounded LRU-ish eviction (Map keeps insertion order -> oldest first).
    while (prefetchCache.size > PREFETCH_MAX) {
      prefetchCache.delete(prefetchCache.keys().next().value);
    }
    return p;
  }

  document.addEventListener('pointerenter', function (e) {
    if (saveData || !e.target || !e.target.closest) return;
    var a = e.target.closest('a');
    if (!isInternalPageLink(a)) return;
    var u = new URL(a.href, window.location.origin);
    if (u.pathname === window.location.pathname && u.search === window.location.search) return;
    fetchHtml(u.href).catch(function () {});
  }, true);

  // Mobile instant prefetch on touchstart (~100ms head-start before tap release!)
  document.addEventListener('touchstart', function (e) {
    if (!e.target || !e.target.closest) return;
    var a = e.target.closest('a');
    if (!a) {
      var card = e.target.closest('.post-card');
      if (card) a = card.querySelector('.post-card-title a');
    }
    if (!isInternalPageLink(a)) return;
    var u = new URL(a.href, window.location.origin);
    if (u.pathname === window.location.pathname && u.search === window.location.search) return;
    fetchHtml(u.href).catch(function () {});
  }, { passive: true, capture: true });

  function saveCurrentScroll(updateHistory) {
    var y = Math.max(0, Math.round(window.scrollY || root.scrollTop || 0));
    scrollMemo.set(currentUrlKey, y);
    while (scrollMemo.size > 60) {
      scrollMemo.delete(scrollMemo.keys().next().value);
    }
    if (updateHistory) {
      try {
        history.replaceState({ url: window.location.href, scrollY: y }, '', window.location.href);
      } catch (_) {}
    }
  }

  function smoothNavigate(urlObj, push, restoreY, clickedCardEl) {
    closeLightbox();
    closeTocSheet();
    closeCmdSearch();
    document.querySelectorAll('video').forEach(function (v) { try { v.pause(); } catch (_) {} });
    if (!stage) {
      window.location.href = urlObj.href;
      return;
    }
    if (urlObj.pathname === window.location.pathname && urlObj.search === window.location.search) {
      if (isNavigating) {
        navSeq++;
        isNavigating = false;
        finishLoader();
        stage.classList.remove('is-leaving');
        stage.querySelectorAll('.is-opening').forEach(function (el) { el.classList.remove('is-opening'); });
        updateNavState(window.location.pathname);
      }
      if (typeof restoreY === 'number') {
        window.scrollTo(0, restoreY);
      } else if (urlObj.hash) {
        var anchor = document.querySelector(urlObj.hash);
        if (anchor) anchor.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth' });
      } else {
        if (urlObj.pathname === '/') {
          var resetBar = document.querySelector('.feed-wrap .cat-bar');
          var resetGrid = resetBar && resetBar.parentElement ? resetBar.parentElement.querySelector('.post-list.is-home-grid') : null;
          var allPill = resetBar ? resetBar.querySelector('a.cat-pill[href="/"]') : null;
          if (allPill && resetGrid && !allPill.classList.contains('is-active')) {
            filterHomeCategory(allPill, resetBar, resetGrid);
          }
        }
        window.scrollTo({ top: 0, behavior: reducedMotion ? 'auto' : 'smooth' });
      }
      return;
    }

    saveCurrentScroll(!!push);
    if (activeResumeSlug) saveReadPosNow(activeResumeSlug);
    hideResumePill();
    var seq = ++navSeq;
    isNavigating = true;
    updateNavState(urlObj.pathname);

    var cached = prefetchCache.get(urlObj.href);
    var isWarm = !!(cached && cached.ready && (Date.now() - cached.ts) < PREFETCH_TTL);
    if (!isWarm) startLoader(160);
    else clearTimeout(loaderDelayTimer);

    var leaveMs = reducedMotion ? 0 : 165;
    if (leaveMs > 0 && clickedCardEl && clickedCardEl.isConnected) {
      clickedCardEl.classList.add('is-opening');
    }
    var leaveWait = leaveMs > 0
      ? new Promise(function (resolve) {
          stage.classList.add('is-leaving');
          setTimeout(resolve, leaveMs);
        })
      : Promise.resolve();

    Promise.all([fetchHtml(urlObj.href), leaveWait])
      .then(function (results) {
        if (seq !== navSeq) return;
        var html = results[0];
        var doc = new DOMParser().parseFromString(html, 'text/html');
        var nextStage = doc.getElementById('pjax-stage');
        if (!nextStage) {
          window.location.href = urlObj.href;
          return;
        }

        stage.innerHTML = nextStage.innerHTML;
        homeAllSnapshot = null;
        catFilterSeq++;
        document.title = doc.title || document.title;
        if (push) history.pushState({ url: urlObj.href, scrollY: 0 }, '', urlObj.href);
        currentUrlKey = urlObj.pathname + urlObj.search;

        if (typeof restoreY === 'number' && restoreY > 0) {
          window.scrollTo(0, restoreY);
        } else {
          window.scrollTo(0, 0);
        }

        finishLoader();
        isNavigating = false;
        hydratePage(true, false);

        if (reducedMotion) {
          stage.classList.remove('is-leaving');
        } else {
          requestAnimationFrame(function () {
            if (seq === navSeq) stage.classList.remove('is-leaving');
          });
        }

        if (typeof restoreY === 'number' && restoreY > 0) {
          requestAnimationFrame(function () {
            if (seq !== navSeq) return;
            window.scrollTo(0, restoreY);
            paintScroll();
          });
        } else if (urlObj.hash) {
          var targetEl = document.querySelector(urlObj.hash);
          if (targetEl) targetEl.scrollIntoView({ behavior: 'auto' });
        }
      })
      .catch(function () {
        if (seq !== navSeq) return;
        finishLoader();
        isNavigating = false;
        window.location.href = urlObj.href;
      });
  }

  document.addEventListener('click', function (e) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var a = e.target.closest('a');
    if (a) {
      if (!isInternalPageLink(a)) return;
      var urlObj = new URL(a.href, window.location.origin);
      // In-place category filtering right inside the homepage (never jumps away from Hero!)
      var homeCatBar = a.classList.contains('cat-pill') ? a.closest('.feed-wrap .cat-bar') : null;
      var homeGrid = homeCatBar && homeCatBar.parentElement ? homeCatBar.parentElement.querySelector('.post-list.is-home-grid') : null;
      if (homeCatBar && homeGrid) {
        e.preventDefault();
        filterHomeCategory(a, homeCatBar, homeGrid);
        return;
      }
      if (a.classList.contains('cat-badge')) {
        var feedWrap = a.closest('.feed-wrap');
        var barOnHome = feedWrap ? feedWrap.querySelector('.cat-bar') : null;
        var gridOnHome = feedWrap ? feedWrap.querySelector('.post-list.is-home-grid') : null;
        if (barOnHome && gridOnHome) {
          var targetNorm = decodeURIComponent(urlObj.pathname).replace(/\/+$/, '') || '/';
          var pills = barOnHome.querySelectorAll('a.cat-pill');
          for (var pi = 0; pi < pills.length; pi++) {
            var pNorm = decodeURIComponent(new URL(pills[pi].href, window.location.origin).pathname).replace(/\/+$/, '') || '/';
            if (pNorm === targetNorm) {
              e.preventDefault();
              filterHomeCategory(pills[pi], barOnHome, gridOnHome);
              return;
            }
          }
        }
      }
      var clickedCard = (a.classList.contains('tag-chip') || a.classList.contains('cat-badge'))
        ? null
        : a.closest('.post-card, .related-item, .post-nav-card, .archive-card');
      e.preventDefault();
      smoothNavigate(urlObj, true, undefined, clickedCard);
      return;
    }
    // Whole-card tap on .post-card (ignores buttons or active text selection)
    if (e.target.closest('button, input, textarea')) return;
    var sel = window.getSelection && window.getSelection();
    if (sel && sel.toString().length > 0) return;
    var card = e.target.closest('.post-card');
    if (card) {
      var titleLink = card.querySelector('.post-card-title a');
      if (titleLink && isInternalPageLink(titleLink)) {
        e.preventDefault();
        smoothNavigate(new URL(titleLink.href, window.location.origin), true, undefined, card);
      }
    }
  });

  window.addEventListener('popstate', function (e) {
    var dest = new URL(window.location.href);
    var destKey = dest.pathname + dest.search;
    var savedY = (e.state && typeof e.state.scrollY === 'number')
      ? e.state.scrollY
      : (scrollMemo.has(destKey) ? scrollMemo.get(destKey) : 0);
    smoothNavigate(dest, false, savedY);
  });

  document.addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) {
      e.preventDefault();
      if (cmdEl && cmdEl.classList.contains('is-open')) closeCmdSearch();
      else openCmdSearch();
      return;
    }
    if (cmdEl && cmdEl.classList.contains('is-open')) {
      if (e.key === 'Escape') { e.preventDefault(); closeCmdSearch(); }
      else if (e.key === 'ArrowDown' && cmdHits.length) {
        e.preventDefault();
        cmdActiveIdx = (cmdActiveIdx + 1) % cmdHits.length;
        updateCmdActive();
      } else if (e.key === 'ArrowUp' && cmdHits.length) {
        e.preventDefault();
        cmdActiveIdx = (cmdActiveIdx - 1 + cmdHits.length) % cmdHits.length;
        updateCmdActive();
      } else if (e.key === 'Enter' && cmdHits.length) {
        e.preventDefault();
        jumpCmdIndex(cmdActiveIdx);
      }
      return;
    }
    if (tocSheetEl && tocSheetEl.classList.contains('is-open')) {
      if (e.key === 'Escape') { e.preventDefault(); closeTocSheet(); }
      return;
    }
    if (lb.el && lb.el.classList.contains('is-open')) {
      if (e.key === 'Escape') { e.preventDefault(); closeLightbox(); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); stepLightbox(-1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); stepLightbox(1); }
      else if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomLightboxAt(lb.scale * 1.25, window.innerWidth / 2, window.innerHeight / 2, true); }
      else if (e.key === '-') { e.preventDefault(); zoomLightboxAt(lb.scale * 0.8, window.innerWidth / 2, window.innerHeight / 2, true); }
      else if (e.key === '0') { e.preventDefault(); setLightboxZoom(false); }
      return;
    }
    var tag = document.activeElement ? document.activeElement.tagName : '';
    var typing = tag === 'INPUT' || tag === 'TEXTAREA' || (document.activeElement && document.activeElement.isContentEditable);
    if (!typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (e.key === '/') {
        var inp = document.getElementById('search-input');
        if (inp) {
          e.preventDefault();
          inp.focus();
        } else {
          e.preventDefault();
          openCmdSearch();
        }
      } else if (e.key === '[') {
        var prevA = document.querySelector('.post-nav .post-nav-slot:first-child a');
        if (prevA && isInternalPageLink(prevA)) {
          e.preventDefault();
          smoothNavigate(new URL(prevA.href, window.location.origin), true);
        }
      } else if (e.key === ']') {
        var nextA = document.querySelector('.post-nav .post-nav-slot:last-child a');
        if (nextA && isInternalPageLink(nextA)) {
          e.preventDefault();
          smoothNavigate(new URL(nextA.href, window.location.origin), true);
        }
      }
    }
  });

  try {
    history.replaceState({ url: window.location.href, scrollY: window.scrollY || 0 }, '', window.location.href);
  } catch (_) {}
  hydratePage(false, true);
  runWhenIdle(function () {
    initBgmPlayer();
    if (!saveData) getSearchIndex();
  }, 800);
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(function () {
      lastSliderEl = null;
      updateNavState();
      syncAllCatSliders(true);
    });
  }
})();

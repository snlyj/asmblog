(function () {
  var gateView = document.getElementById('gate-view');
  var appView = document.getElementById('app-view');
  var loginForm = document.getElementById('login-form');
  var loginPass = document.getElementById('login-pass');
  var loginCode = document.getElementById('login-code');
  var loginErr = document.getElementById('login-err');

  var fTitle = document.getElementById('f-title');
  var fCat = document.getElementById('f-cat');
  var fTags = document.getElementById('f-tags');
  var fSlug = document.getElementById('f-slug');
  var fDate = document.getElementById('f-date');
  var fSummary = document.getElementById('f-summary');
  var fCover = document.getElementById('f-cover');
  var fContent = document.getElementById('f-content');
  var fDraft = document.getElementById('f-draft');
  var fPinned = document.getElementById('f-pinned');

  var coverDrop = document.getElementById('cover-drop');
  var coverFile = document.getElementById('cover-file');
  var coverPreview = document.getElementById('cover-preview');
  var coverPlaceholder = document.getElementById('cover-placeholder');
  var coverRecropBtn = document.getElementById('cover-recrop-btn');
  var coverClearBtn = document.getElementById('cover-clear-btn');
  var coverStatus = document.getElementById('cover-status');

  var cropModal = document.getElementById('crop-modal');
  var cropTitle = document.getElementById('crop-title');
  var cropStage = document.getElementById('crop-stage');
  var cropImg = document.getElementById('crop-img');
  var cropZoom = document.getElementById('crop-zoom');
  var cropZoomVal = document.getElementById('crop-zoom-val');
  var cropGifRawBtn = document.getElementById('crop-gif-raw-btn');
  var cropConfirmBtn = document.getElementById('crop-confirm-btn');

  var inlineFiles = document.getElementById('inline-files');
  var imgStatus = document.getElementById('img-status');
  var wordCountBadge = document.getElementById('word-count-badge');
  var uploadProgressWrap = document.getElementById('upload-progress-wrap');
  var uploadProgressFill = document.getElementById('upload-progress-fill');
  var draftSaveStatus = document.getElementById('draft-save-status');
  var draftRestoreBar = document.getElementById('draft-restore-bar');
  var draftRestoreMsg = document.getElementById('draft-restore-msg');
  var mdSplit = document.getElementById('md-split');
  var mdPreview = document.getElementById('md-preview');
  var tbPreview = document.getElementById('tb-preview');

  var editorModeLabel = document.getElementById('editor-mode-label');
  var editorSlugBadge = document.getElementById('editor-slug-badge');
  var saveBtn = document.getElementById('save-btn');
  var postSaveResult = document.getElementById('post-save-result');
  if (!postSaveResult) {
    postSaveResult = document.createElement('span');
    postSaveResult.id = 'post-save-result';
    postSaveResult.className = 'field-hint';
    postSaveResult.setAttribute('role', 'status');
    postSaveResult.setAttribute('aria-atomic', 'true');
    saveBtn.setAttribute('aria-describedby', postSaveResult.id);
    saveBtn.insertAdjacentElement('afterend', postSaveResult);
  }
  var pendingPost = null;
  var lastConfirmedSession = -1;
  var postRefreshId = 0;
  var postsList = document.getElementById('posts-list');
  var postsSearch = document.getElementById('posts-search');
  var postsCatFilter = document.getElementById('posts-cat-filter');
  var postsSort = document.getElementById('posts-sort');
  var postsMatchCount = document.getElementById('posts-match-count');
  var postsStatsBadge = document.getElementById('posts-stats-badge');
  var catsGrid = document.getElementById('cats-grid');
  var cntPosts = document.getElementById('cnt-posts');
  var cntGallery = document.getElementById('cnt-gallery');
  var cntMedia = document.getElementById('cnt-media');
  var cntBgm = document.getElementById('cnt-bgm');
  var cntCats = document.getElementById('cnt-cats');
  var toastEl = document.getElementById('toast');
  var studioThemeBtn = document.getElementById('studio-theme-btn');
  var gateThemeBtn = document.getElementById('gate-theme-btn');
  var fPostPass = document.getElementById('f-post-pass');
  var fLockState = document.getElementById('f-lock-state');
  var fClearPassBtn = document.getElementById('f-clear-pass-btn');
  var ovPosts = document.getElementById('ov-posts');
  var ovPostsSub = document.getElementById('ov-posts-sub');
  var ovGallery = document.getElementById('ov-gallery');
  var ovViews = document.getElementById('ov-views');
  var ovLikes = document.getElementById('ov-likes');
  var ovMediaSize = document.getElementById('ov-media-size');
  var ovMediaSub = document.getElementById('ov-media-sub');

  var DRAFT_KEY = 'asmblog-studio-draft-v1';
  var LOGOUT_KEY = 'asmblog-studio-logout-v1';
  var logoutMarker = currentLogoutMarker();
  var leavingStudio = false;
  var logoutChannel;
  var state = {
    authenticated: false,
    posts: [],
    cats: [],
    statsMap: {},
    statsTotal: { views: 0, likes: 0 },
    postSort: 'default',
    gallery: [],
    media: [],
    mediaFilter: 'all',
    bgm: [],
    editingSlug: '',
    editingDraft: false,
    editingLocked: false,
    clearPassPending: false,
    needsPassword: false,
    editorSession: 0,
    editRevision: 0,
    previewOn: false,
    toastTimer: null,
    activeTab: 'write',
    dirty: false,
    draftTimer: null,
    postFilterStatus: 'all'
  };

  function syncLockUI() {
    if (!fLockState) return;
    var typed = fPostPass ? fPostPass.value.trim() : '';
    if (fClearPassBtn) fClearPassBtn.textContent = state.editingLocked ? '🔓 解除加密' : '改为公开';
    if (typed) {
      fLockState.textContent = '🔒 保存后将使用新密码加密';
      fLockState.className = 'badge badge-pink';
      if (fClearPassBtn) fClearPassBtn.classList.toggle('hidden', !state.editingLocked);
    } else if (state.needsPassword) {
      fLockState.textContent = '请重新输入访问密码，或选择改为公开';
      fLockState.className = 'badge badge-draft';
      if (fClearPassBtn) fClearPassBtn.classList.remove('hidden');
    } else if (state.editingLocked && !state.clearPassPending) {
      fLockState.textContent = '🔒 已开启密码保护';
      fLockState.className = 'badge badge-lilac';
      if (fClearPassBtn) fClearPassBtn.classList.remove('hidden');
    } else if (state.editingLocked && state.clearPassPending) {
      fLockState.textContent = '🔓 保存后将解除密码保护';
      fLockState.className = 'badge badge-draft';
      if (fClearPassBtn) fClearPassBtn.classList.add('hidden');
    } else {
      fLockState.textContent = '🔓 公开文章';
      fLockState.className = 'badge';
      if (fClearPassBtn) fClearPassBtn.classList.add('hidden');
    }
  }
  if (fPostPass) {
    fPostPass.addEventListener('input', function () {
      if (fPostPass.value.trim()) state.clearPassPending = false;
      syncLockUI();
      markDirty();
    });
  }
  if (fClearPassBtn) {
    fClearPassBtn.addEventListener('click', function () {
      state.needsPassword = false;
      state.clearPassPending = state.editingLocked;
      if (fPostPass) fPostPass.value = '';
      syncLockUI();
      markDirty();
      showToast('已选择公开，保存文章后生效 ✦');
    });
  }

  function formatOverviewBytes(n) {
    if (!n || n <= 0) return '0 KB';
    if (n < 1024 * 1024) return Math.max(1, Math.round(n / 1024)) + ' KB';
    return (n / (1024 * 1024)).toFixed(1) + ' MB';
  }
  function renderOverview() {
    var totalPosts = state.posts.length;
    var drafts = 0, lockedCnt = 0;
    state.posts.forEach(function (p) {
      if (p.draft) drafts++;
      if (p.locked) lockedCnt++;
    });
    var pub = totalPosts - drafts;
    if (ovPosts) ovPosts.textContent = String(totalPosts);
    if (ovPostsSub) ovPostsSub.textContent = '已发 ' + pub + ' · 草稿 ' + drafts + (lockedCnt ? (' · 🔒' + lockedCnt) : '');
    if (ovGallery) ovGallery.textContent = String(state.gallery.length);
    if (ovViews) ovViews.textContent = String(state.statsTotal.views || 0);
    if (ovLikes) ovLikes.textContent = String(state.statsTotal.likes || 0);
    var mediaBytes = 0;
    state.media.forEach(function (m) { mediaBytes += (m && m.size) || 0; });
    if (ovMediaSize) ovMediaSize.textContent = formatOverviewBytes(mediaBytes);
    if (ovMediaSub) ovMediaSub.textContent = state.media.length + ' 个上传文件';
  }
  document.querySelectorAll('[data-ov-tab]').forEach(function (card) {
    card.addEventListener('click', function () {
      var tab = card.getAttribute('data-ov-tab');
      if (tab) switchTab(tab);
    });
  });

  /* Studio Day/Night Theme Toggle (shared with public site via asmblog-theme) */
  function syncStudioThemeUI() {
    var dark = document.documentElement.getAttribute('data-theme') === 'dark';
    if (studioThemeBtn) studioThemeBtn.textContent = dark ? '☀ 日间' : '☾ 夜间';
    if (gateThemeBtn) gateThemeBtn.textContent = dark ? '☀' : '☾';
    var tc = document.querySelector('meta[name="theme-color"]');
    if (tc) tc.setAttribute('content', dark ? '#0b1224' : '#f6fbff');
  }
  function toggleStudioTheme() {
    var next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    try { localStorage.setItem('asmblog-theme', next); } catch (_) {}
    syncStudioThemeUI();
  }
  if (studioThemeBtn) studioThemeBtn.addEventListener('click', toggleStudioTheme);
  if (gateThemeBtn) gateThemeBtn.addEventListener('click', toggleStudioTheme);
  syncStudioThemeUI();

  var togglePassBtn = document.getElementById('toggle-pass-btn');
  if (togglePassBtn && loginPass) {
    togglePassBtn.addEventListener('click', function () {
      var show = loginPass.type === 'password';
      loginPass.type = show ? 'text' : 'password';
      togglePassBtn.textContent = show ? '🙈' : '👁️';
      loginPass.focus();
    });
  }

  /* Live Word Count & Reading Estimate */
  function updateWordCount() {
    if (!wordCountBadge) return;
    var txt = (fContent.value || '').replace(/!\[[^\]]*\]\([^)]+\)/g, '').trim();
    if (!txt) { wordCountBadge.textContent = '0 字'; return; }
    var cjk = (txt.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) || []).length;
    var latin = (txt.replace(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g, ' ').match(/[A-Za-z0-9_]+/g) || []).length;
    var total = cjk + latin;
    var mins = Math.max(1, Math.round(total / 350));
    wordCountBadge.textContent = total.toLocaleString() + ' 字 · 约 ' + mins + ' 分钟';
  }

  /* Slim Visual Upload Progress Bar */
  var progressHideTimer = null;
  function setUploadProgress(pct) {
    if (!uploadProgressWrap || !uploadProgressFill) return;
    clearTimeout(progressHideTimer);
    if (pct === null || pct < 0) {
      uploadProgressWrap.classList.add('hidden');
      uploadProgressFill.style.width = '0%';
      return;
    }
    var p = Math.min(100, Math.max(2, Math.round(pct)));
    uploadProgressWrap.classList.remove('hidden');
    uploadProgressFill.style.width = p + '%';
    if (p >= 100) {
      progressHideTimer = setTimeout(function () {
        uploadProgressWrap.classList.add('hidden');
        uploadProgressFill.style.width = '0%';
      }, 650);
    }
  }

  /* Local Anti-Loss Draft Auto-Save + Recovery */
  function formatHHMM(ts) {
    var d = new Date(ts || Date.now());
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  function readLocalDraft() {
    if (!state.authenticated) return null;
    try {
      var raw = sessionStorage.getItem(DRAFT_KEY);
      if (!raw) {
        var legacy = localStorage.getItem(DRAFT_KEY);
        if (legacy) {
          var recovered = JSON.parse(legacy);
          recovered.logoutMarker = logoutMarker;
          raw = JSON.stringify(recovered);
          sessionStorage.setItem(DRAFT_KEY, raw);
          localStorage.removeItem(DRAFT_KEY);
        }
      }
      if (!raw) return null;
      var obj = JSON.parse(raw);
      if (!obj || typeof obj !== 'object') return null;
      if (obj.logoutMarker !== currentLogoutMarker()) {
        sessionStorage.removeItem(DRAFT_KEY);
        return null;
      }
      if (!((obj.title || '').trim() || (obj.content || '').trim() || (obj.cover || '').trim())) return null;
      return obj;
    } catch (_) { return null; }
  }

  function clearLocalDraft() {
    try { sessionStorage.removeItem(DRAFT_KEY); } catch (_) {}
    try { localStorage.removeItem(DRAFT_KEY); } catch (_) {}
    if (draftRestoreBar) draftRestoreBar.classList.add('hidden');
  }

  function setSaveStatus(text, isDirty) {
    if (!draftSaveStatus) return;
    if (!text) {
      draftSaveStatus.textContent = '';
      draftSaveStatus.classList.add('hidden');
      return;
    }
    draftSaveStatus.textContent = text;
    draftSaveStatus.className = 'save-status-pill' + (isDirty ? ' is-dirty' : '');
  }

  function writeLocalDraftNow() {
    if (!state.authenticated || leavingStudio || logoutMarker !== currentLogoutMarker()) return;
    var obj = {
      logoutMarker: logoutMarker,
      editingSlug: state.editingSlug || '',
      title: fTitle.value || '',
      category: fCat.value || '',
      tags: fTags.value || '',
      slug: fSlug.value || '',
      date: fDate.value || todayStr(),
      summary: fSummary.value || '',
      cover: fCover.value || '',
      draft: !!fDraft.checked,
      pinned: !!(fPinned && fPinned.checked),
      editingLocked: state.editingLocked,
      clearPassword: state.clearPassPending,
      needsPassword: state.needsPassword || !!(fPostPass && fPostPass.value.trim()),
      content: fContent.value || '',
      savedAt: Date.now()
    };
    if (!obj.title.trim() && !obj.content.trim() && !obj.cover.trim()) return;
    try {
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify(obj));
      setSaveStatus('已在此标签页暂存 ' + formatHHMM(obj.savedAt), true);
    } catch (_) {}
  }

  function markDirty() {
    if (!state.authenticated || leavingStudio) return;
    state.editRevision++;
    state.dirty = true;
    setSaveStatus('尚有未保存的修改', true);
    clearTimeout(state.draftTimer);
    state.draftTimer = setTimeout(writeLocalDraftNow, 750);
  }

  function checkDraftRecovery() {
    if (!draftRestoreBar) return;
    var d = readLocalDraft();
    if (!d) {
      draftRestoreBar.classList.add('hidden');
      return;
    }
    var name = (d.title || '').trim() || '未命名文章';
    if (name.length > 26) name = name.slice(0, 26) + '…';
    draftRestoreMsg.textContent = '✦ 此标签页有暂存草稿「' + name + '」（保存于 ' + formatHHMM(d.savedAt) + '）';
    draftRestoreBar.classList.remove('hidden');
  }

  function confirmDiscardDirty() {
    if (!state.dirty) return true;
    return confirm('当前编辑的内容尚未发布/保存，确定放弃当前修改并切换吗？');
  }

  document.getElementById('draft-restore-btn').addEventListener('click', function () {
    var d = readLocalDraft();
    if (!d) { draftRestoreBar.classList.add('hidden'); return; }
    state.editorSession++;
    clearTimeout(state.draftTimer);
    state.editingSlug = d.editingSlug || '';
    var savedPost = state.posts.find(function (p) { return p.slug === state.editingSlug; });
    state.editingDraft = !!(savedPost && savedPost.draft);
    state.editingLocked = !!(savedPost && savedPost.locked);
    state.clearPassPending = state.editingLocked && !!d.clearPassword;
    // Legacy new drafts did not record visibility. Ask the author to choose it.
    state.needsPassword = !!d.needsPassword || (!savedPost && d.needsPassword === undefined)
      || (!!d.editingLocked && !state.editingLocked && !d.clearPassword);
    if (fPostPass) fPostPass.value = '';
    syncLockUI();
    fTitle.value = d.title || '';
    fSlug.value = d.slug || '';
    fSlug.readOnly = !!state.editingSlug;
    fDate.value = d.date || todayStr();
    fCat.value = d.category || '';
    fTags.value = d.tags || '';
    fSummary.value = d.summary || '';
    fCover.value = d.cover || '';
    fContent.value = d.content || '';
    fDraft.checked = !!d.draft;
    if (fPinned) fPinned.checked = !!d.pinned;
    editorModeLabel.textContent = state.editingSlug ? '✏️ 编辑文章' : '✍️ 发布新文章';
    if (state.editingSlug) {
      editorSlugBadge.textContent = state.editingSlug;
      editorSlugBadge.classList.remove('hidden');
    } else {
      editorSlugBadge.classList.add('hidden');
    }
    setPostResult('');
    syncSaveButton();
    syncCoverUI();
    updateWordCount();
    if (typeof renderTagSuggestions === 'function') renderTagSuggestions();
    if (state.previewOn) renderPreview();
    state.dirty = true;
    draftRestoreBar.classList.add('hidden');
    setSaveStatus('已恢复本地草稿', true);
    showToast('本地草稿已恢复，可继续编辑 ✦');
  });

  document.getElementById('draft-discard-btn').addEventListener('click', function () {
    clearLocalDraft();
    showToast('已清除本地暂存草稿');
  });

  [fTitle, fCat, fTags, fSlug, fDate, fSummary, fCover, fDraft, fPinned, fContent].forEach(function (el) {
    if (!el) return;
    el.addEventListener('input', markDirty);
    el.addEventListener('change', markDirty);
  });
  fDraft.addEventListener('change', syncSaveButton);

  window.addEventListener('beforeunload', function (e) {
    if (!state.dirty) return;
    writeLocalDraftNow();
    e.preventDefault();
    e.returnValue = '';
  });
  document.addEventListener('visibilitychange', function () {
    if (document.hidden && state.dirty) writeLocalDraftNow();
  });

  function todayStr() {
    var d = new Date();
    var m = String(d.getMonth() + 1).padStart(2, '0');
    var day = String(d.getDate()).padStart(2, '0');
    return d.getFullYear() + '-' + m + '-' + day;
  }

  function esc(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function showToast(html, isErr) {
    clearTimeout(state.toastTimer);
    toastEl.innerHTML = html;
    toastEl.className = 'toast is-shown' + (isErr ? ' is-err' : '');
    state.toastTimer = setTimeout(function () {
      toastEl.classList.remove('is-shown');
    }, 3400);
  }

  function api(method, url, body, signal) {
    var opts = { method: method, credentials: 'same-origin', headers: {} };
    if (signal) opts.signal = signal;
    if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    return fetch(url, opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (data) {
        if (r.status === 401) {
          showGate();
          throw new Error(data.error || '请重新登录');
        }
        if (!r.ok) {
          var error = new Error((data && data.error) || ('请求失败 (' + r.status + ')'));
          error.status = r.status;
          throw error;
        }
        return data;
      });
    });
  }

  function showGate(expired) {
    if (expired !== false && state.authenticated) {
      endStudioSession(true);
      return;
    }
    if (expired !== false) {
      try { sessionStorage.removeItem(DRAFT_KEY); } catch (_) {}
    }
    appView.classList.add('hidden');
    gateView.classList.remove('hidden');
    if (loginPass) loginPass.type = 'password';
    if (togglePassBtn) togglePassBtn.textContent = '👁️';
    loginPass.focus();
  }

  function showApp() {
    if (leavingStudio) return;
    logoutMarker = currentLogoutMarker();
    state.authenticated = true;
    gateView.classList.add('hidden');
    appView.classList.remove('hidden');
  }

  function currentLogoutMarker() {
    try { return localStorage.getItem(LOGOUT_KEY) || ''; } catch (_) { return ''; }
  }

  function endStudioSession(notifyOtherTabs) {
    if (leavingStudio) return;
    leavingStudio = true;
    state.authenticated = false;
    state.dirty = false;
    state.editorSession++;
    clearTimeout(state.draftTimer);
    clearLocalDraft();
    try { sessionStorage.removeItem(TAB_STORE_KEY); } catch (_) {}
    if (notifyOtherTabs) {
      var marker = Date.now() + '-' + Math.random();
      try { localStorage.setItem(LOGOUT_KEY, marker); } catch (_) {}
      if (logoutChannel) logoutChannel.postMessage(marker);
    }
    // Discard hidden dialogs, private lists, preview DOM and pending closures together.
    document.body.replaceChildren();
    location.replace(location.pathname);
  }

  window.addEventListener('storage', function (e) {
    if (e.key !== LOGOUT_KEY || currentLogoutMarker() === logoutMarker) return;
    endStudioSession(false);
  });
  try {
    logoutChannel = new BroadcastChannel(LOGOUT_KEY);
    logoutChannel.onmessage = function (e) { if (e.data !== logoutMarker) endStudioSession(false); };
  } catch (_) {}

  window.addEventListener('pagehide', function (e) {
    if (e.persisted && state.authenticated) {
      if (state.dirty) writeLocalDraftNow();
      document.documentElement.style.visibility = 'hidden';
      state.dirty = false;
    }
  });
  window.addEventListener('pageshow', function (e) {
    if (e.persisted) location.reload();
  });

  /* Tabs (remembers last active tab across page refreshes) */
  var ALL_TABS = ['write', 'posts', 'gallery', 'media', 'bgm', 'cats', 'visitors', 'settings'];
  var TAB_STORE_KEY = 'asmblog-studio-tab';
  function switchTab(name) {
    if (ALL_TABS.indexOf(name) === -1) name = 'write';
    state.activeTab = name;
    try { sessionStorage.setItem(TAB_STORE_KEY, name); } catch (_) {}
    document.querySelectorAll('.tab-btn').forEach(function (b) {
      b.classList.toggle('is-active', b.getAttribute('data-tab') === name);
    });
    ALL_TABS.forEach(function (t) {
      var panel = document.getElementById('tab-' + t);
      if (panel) panel.classList.toggle('hidden', t !== name);
    });
    if (name === 'media' && typeof loadMedia === 'function') loadMedia();
    if (name === 'visitors') loadVisitors(visitorOffset);
    if (name === 'settings') updatePhone('GET');
    else phoneCode.value = '';
  }
  function restoreSavedTab() {
    var entry = new URL(window.location.href);
    if (entry.searchParams.get('setup') === 'phone') {
      switchTab('settings');
      phoneForm.scrollIntoView({ block: 'start' });
      entry.searchParams.delete('setup');
      history.replaceState(history.state, '', entry);
      return;
    }
    try {
      var saved = sessionStorage.getItem(TAB_STORE_KEY);
      if (saved && ALL_TABS.indexOf(saved) !== -1) switchTab(saved);
    } catch (_) {}
  }

  var visitorList = document.getElementById('visitor-list');
  var visitorSearch = document.getElementById('visitor-search');
  var visitorStatus = document.getElementById('visitor-status');
  var visitorPrev = document.getElementById('visitor-prev');
  var visitorNext = document.getElementById('visitor-next');
  var visitorFilter = '';
  var visitorOffset = 0, visitorLimit = 50, visitorRequest = 0;

  function visitorTime(seconds) {
    var date = new Date(seconds * 1000);
    return seconds > 0 && Number.isFinite(date.getTime()) ? date.toLocaleString('zh-CN') : '未知';
  }

  function visitorRow(row) {
    var banned = row.banned_until === -1;
    var device = { Phone: '手机', Tablet: '平板', Desktop: '电脑', TV: '电视' }[row.device] || '未知设备';
    var reasons = { studio: '作者后台口令连续验证失败', reader: '文章口令连续验证失败', migrated: '从原有封禁名单迁入' };
    var reason = banned ? '<p class="visitor-meta">' + esc(reasons[row.block_reason] || '已列入封禁名单') + '</p>' : '';
    var status = '<span class="badge ' + (banned ? 'badge-draft' : 'badge-ok') + '">' +
      (banned ? '永久封禁' : '正常') + '</span>';
    if (row.self) status += '<span class="badge badge-muted">当前浏览器</span>';
    return '<div class="visitor-row"><div class="visitor-details">' +
      '<code class="visitor-id">' + esc(row.id) + '</code><p class="visitor-meta">' +
      [row.browser, row.os, device].map(function (field) { return esc(field && field !== 'Unknown' ? field : '未知'); }).join(' · ') +
      '</p><p class="visitor-meta">最近访问 ' + esc(visitorTime(row.last_seen)) + '</p>' + reason + '</div>' +
      '<div class="visitor-badges">' + status + '</div></div>';
  }

  async function loadVisitors(offset) {
    var request = ++visitorRequest;
    visitorList.setAttribute('aria-busy', 'true');
    visitorPrev.disabled = true;
    visitorNext.disabled = true;
    visitorList.replaceChildren();
    visitorStatus.textContent = '正在读取访客记录…';
    try {
      var url = '/api/studio/visitors?offset=' + offset;
      if (visitorFilter) url += '&id=' + encodeURIComponent(visitorFilter);
      var page = await api('GET', url);
      if (request !== visitorRequest || leavingStudio) return;
      if (!Array.isArray(page.items) || !Number.isInteger(page.total) || !Number.isInteger(page.limit) ||
          page.limit < 1 || !Number.isInteger(page.offset) || page.offset < 0 || page.total < 0) {
        throw new Error('访客列表格式异常，请刷新重试。');
      }
      if (page.offset && !page.items.length && !visitorFilter) {
        return loadVisitors(page.total ? Math.floor((page.total - 1) / page.limit) * page.limit : 0);
      }
      visitorOffset = page.offset;
      visitorLimit = page.limit;
      var visitorRows = page.items;
      visitorList.innerHTML = visitorRows.map(visitorRow).join('');
      visitorPrev.disabled = visitorOffset === 0;
      visitorNext.disabled = visitorOffset + visitorRows.length >= page.total;
      visitorStatus.textContent = visitorRows.length
        ? '第 ' + (visitorOffset + 1) + '–' + (visitorOffset + visitorRows.length) + ' 条，共 ' + page.total + ' 条'
        : (visitorFilter ? '没有找到这个访客编号。' : '暂无访客记录。');
      if (Number.isInteger(page.blocked_ips) && Number.isInteger(page.blocked_browsers)) {
        visitorStatus.textContent += '　全站永久封禁 ' + page.blocked_ips + ' 个 IP、' + page.blocked_browsers + ' 个浏览器编号。';
      }
    } catch (err) {
      if (request === visitorRequest) visitorStatus.textContent = '读取失败。' + err.message;
    } finally {
      if (request === visitorRequest) visitorList.removeAttribute('aria-busy');
    }
  }

  document.getElementById('visitor-search-form').addEventListener('submit', function (event) {
    event.preventDefault();
    var query = visitorSearch.value.trim().toLowerCase();
    if (query && !/^[a-f0-9]{32}$/.test(query)) {
      visitorSearch.setCustomValidity('请输入完整的 32 位十六进制访客编号。');
      visitorSearch.reportValidity();
      return;
    }
    visitorFilter = query;
    loadVisitors(0);
  });
  visitorSearch.addEventListener('input', function () { visitorSearch.setCustomValidity(''); });
  document.getElementById('visitor-reset').addEventListener('click', function () {
    visitorSearch.value = visitorFilter = '';
    visitorSearch.setCustomValidity('');
    loadVisitors(0);
  });
  document.getElementById('visitor-refresh').addEventListener('click', function () { loadVisitors(visitorOffset); });
  visitorPrev.addEventListener('click', function () { loadVisitors(Math.max(0, visitorOffset - visitorLimit)); });
  visitorNext.addEventListener('click', function () { loadVisitors(visitorOffset + visitorLimit); });
  document.querySelectorAll('.tab-btn').forEach(function (b) {
    b.addEventListener('click', function () { switchTab(b.getAttribute('data-tab')); });
  });

  /* Cover Preview Sync */
  function syncCoverUI() {
    var u = fCover.value.trim();
    if (u) {
      coverPreview.src = u;
      coverPreview.classList.remove('hidden');
      coverPlaceholder.classList.add('hidden');
      coverRecropBtn.classList.remove('hidden');
      coverClearBtn.classList.remove('hidden');
    } else {
      coverPreview.src = '';
      coverPreview.classList.add('hidden');
      coverPlaceholder.classList.remove('hidden');
      coverRecropBtn.classList.add('hidden');
      coverClearBtn.classList.add('hidden');
    }
  }
  fCover.addEventListener('input', syncCoverUI);
  coverClearBtn.addEventListener('click', function () {
    fCover.value = '';
    syncCoverUI();
    markDirty();
  });

  /* Dual-Tier Image Pipeline: Fast WebP Preview + Full-Quality Original (?orig=...) */
  var MAX_UPLOAD_BYTES = 3850000;

  function extractOrigUrl(urlStr) {
    if (!urlStr) return '';
    try {
      var u = new URL(urlStr, window.location.origin);
      var o = (u.searchParams.get('orig') || '').trim();
      if (o && (o.indexOf('/') === 0 || /^https?:\/\//i.test(o))) return o;
    } catch (_) {}
    return '';
  }

  function canvasToBlob(canvas, mime, q) {
    return new Promise(function (resolve) {
      canvas.toBlob(function (b) { resolve(b || null); }, mime, q);
    });
  }

  function encodePreviewBlob(canvas, q) {
    return canvasToBlob(canvas, 'image/webp', q).then(function (b) {
      if (b && b.type === 'image/webp') return b;
      return canvasToBlob(canvas, 'image/jpeg', q);
    });
  }

  function renderScaledCanvas(img, sx, sy, sw, sh, targetW, targetH) {
    var c = document.createElement('canvas');
    c.width = targetW;
    c.height = targetH;
    var ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, targetW, targetH);
    return c;
  }

  async function isStillRaster(blob) {
    // Animation is signalled before the first raster in PNG and extended WebP.
    // Unknown or unusually large headers must not silently take the still path.
    var bytes = new DataView(await blob.slice(0, 131072).arrayBuffer());
    if (bytes.byteLength < 12) return false;
    if (bytes.getUint16(0) === 0xffd8) return true;
    var signature = bytes.getUint32(0);
    var png = signature === 0x89504e47 && bytes.getUint32(4) === 0x0d0a1a0a;
    var webp = signature === 0x52494646 && bytes.getUint32(8) === 0x57454250;
    if (!png && !webp) return false;
    var pos = png ? 8 : 12;
    while (pos + 8 <= bytes.byteLength) {
      var kind = bytes.getUint32(pos + (png ? 4 : 0));
      var size = bytes.getUint32(pos + (png ? 0 : 4), webp);
      if (kind === 0x6163544c || kind === 0x414e494d || kind === 0x414e4d46) return false;
      if (kind === 0x56503858 && (pos + 9 > bytes.byteLength || (bytes.getUint8(pos + 8) & 2))) return false;
      if (kind === 0x49444154 || kind === 0x56503820 || kind === 0x5650384c) return true;
      pos += png ? 12 + size : 8 + size + (size % 2);
    }
    return false;
  }

  async function isEightBitStillJpeg(blob) {
    // Stop at the first scan. Multi-picture JPEGs declare their extra images
    // in an APP2 MPF segment, and the frame header gives the sample precision.
    var bytes = new DataView(await blob.arrayBuffer());
    var pos = 2, hasFrame = false;
    while (pos + 4 <= bytes.byteLength && bytes.getUint8(pos) === 0xff) {
      while (pos < bytes.byteLength && bytes.getUint8(pos) === 0xff) pos++;
      if (pos + 3 > bytes.byteLength) return false;
      var marker = bytes.getUint8(pos++);
      var size = bytes.getUint16(pos);
      if (size < 2 || pos + size > bytes.byteLength) return false;
      if (marker === 0xda) return hasFrame;
      if (marker === 0xe2 && size >= 6 && bytes.getUint32(pos + 2) === 0x4d504600) return false;
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xcc) {
        if (marker > 0xc2 || size < 8 || bytes.getUint8(pos + 2) !== 8 || hasFrame) return false;
        hasFrame = true;
      }
      pos += size;
    }
    return false;
  }

  async function normalizeImageColor(blob, galleryFile) {
    if (!await isStillRaster(blob)) throw new Error('这张图片可能包含动画，请保留动画导出为标准 sRGB 后再上传。');
    var header = new DataView(await blob.slice(0, 25).arrayBuffer());
    if (header.byteLength === 25 && header.getUint32(0) === 0x89504e47 && header.getUint8(24) > 8) {
      throw new Error('请先将高位深图片导出为标准 sRGB，再上传以保留原始精度。');
    }
    var jpeg = header.byteLength >= 3 && header.getUint16(0) === 0xffd8 && header.getUint8(2) === 0xff;
    if (jpeg && !await isEightBitStillJpeg(blob)) {
      throw new Error('无法确认这是普通 8 位单图 JPEG。请保留原始精度和帧数，导出为标准 sRGB 后重试。');
    }
    var img = await loadStudioImage(blob);
    var width = img.naturalWidth, height = img.naturalHeight;
    if (!width || !height || width * height > 24000000) throw new Error('图片过大，请先导出为标准 sRGB 后重试。');
    var canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    var ctx = canvas.getContext('2d', { colorSpace: 'srgb' });
    if (!ctx) throw new Error('此浏览器无法安全转换图片颜色。');
    ctx.drawImage(img, 0, 0);
    var clean = await canvasToBlob(canvas, 'image/png').catch(function () { return null; });
    var validPng = clean && clean.type === 'image/png' && clean.size > 0;
    if (validPng && clean.size <= MAX_UPLOAD_BYTES) return clean;
    var reason = validPng
      ? '转换后的无损 sRGB PNG 为 ' + (clean.size / 1000000).toFixed(2) + ' MB，超过 3.85 MB 上传限制。'
      : '此浏览器未能生成无损 sRGB PNG。';
    if (!jpeg || blob !== galleryFile) throw new Error(reason + '请导出为标准 sRGB 后重试。');
    if (!window.confirm('「' + galleryFile.name + '」' + reason + '\n\n是否按原尺寸（' + width + ' × ' + height +
        ' 像素）重新编码并上传高质量 sRGB JPEG？JPEG 有损压缩可能改变细节。取消会停止本次上传。')) {
      throw new Error('已取消 JPEG 转换。');
    }
    var qualities = [0.95, 0.90, 0.85, 0.80];
    for (var i = 0; i < qualities.length; i++) {
      var candidate = await canvasToBlob(canvas, 'image/jpeg', qualities[i]);
      if (!candidate || candidate.type !== 'image/jpeg' || !candidate.size) {
        throw new Error('此浏览器未能生成 JPEG。请导出为标准 sRGB 后重试。');
      }
      if (candidate.size <= MAX_UPLOAD_BYTES) return candidate;
    }
    throw new Error('原尺寸高质量 JPEG 仍超过 3.85 MB。请自行选择导出质量后重试。');
  }

  async function uploadRawBlob(blob, options) {
    var normalized = false;
    while (true) {
      var r = await fetch('/api/studio/upload', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': blob.type || 'application/octet-stream' },
        body: blob
      });
      var d = await r.json().catch(function () { return {}; });
      if (r.status === 401) { showGate(); throw new Error('登录已过期'); }
      if (r.status === 422 && d.code === 'image_color_profile') {
        if (!normalized) {
          try {
            blob = await normalizeImageColor(blob, options && options.galleryFile);
          } catch (err) {
            if (options && options.previewFallback) return options.previewFallback;
            throw err;
          }
          normalized = true;
          continue;
        }
        if (options && options.previewFallback) return options.previewFallback;
      }
      if (!r.ok || !d.url) throw new Error(d.error || '图片上传失败');
      return d.url;
    }
  }

  async function uploadDualPair(previewBlob, origBlob, galleryFile) {
    var original = await uploadRawBlob(origBlob || previewBlob, { galleryFile: galleryFile });
    if (!previewBlob || !origBlob || previewBlob.size >= origBlob.size * 0.82) return original;
    var preview = await uploadRawBlob(previewBlob, { previewFallback: galleryFile && original });
    return preview === original ? original : preview + '?orig=' + original;
  }

  function loadStudioImage(source) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      var objUrl = typeof source === 'string' ? null : URL.createObjectURL(source);
      img.onload = function () {
        if (objUrl) URL.revokeObjectURL(objUrl);
        resolve(img);
      };
      img.onerror = function () {
        if (objUrl) URL.revokeObjectURL(objUrl);
        reject(new Error('无法读取图片'));
      };
      img.src = objUrl || source;
    });
  }

  async function uploadImageFile(file, decoded, galleryFile) {
    if (!file || !file.type || file.type.indexOf('image/') !== 0) {
      return Promise.reject(new Error('请选择图片文件（JPG / PNG / GIF / WebP）'));
    }
    if (file.size <= 140000 || !await isStillRaster(file)) {
      if (file.size > MAX_UPLOAD_BYTES) throw new Error('动图或无法确认帧数的图片超过 3.8MB 限制，请导出后再上传。');
      return uploadRawBlob(file, { galleryFile: galleryFile });
    }
    return (decoded ? Promise.resolve(decoded) : loadStudioImage(file)).then(function (img) {
      var natW = img.naturalWidth, natH = img.naturalHeight;
      var origPromise = Promise.resolve(file);
      if (file.size > MAX_UPLOAD_BYTES) {
        var ow = Math.min(2400, natW);
        var oh = Math.max(1, Math.round(natH * (ow / natW)));
        var oc = renderScaledCanvas(img, 0, 0, natW, natH, ow, oh);
        origPromise = canvasToBlob(oc, 'image/jpeg', 0.92).then(function (b) {
          if (b && b.size > MAX_UPLOAD_BYTES) return canvasToBlob(oc, 'image/jpeg', 0.80);
          if (!b) throw new Error('此浏览器无法处理原图，请重新导出。');
          return b;
        });
      }
      var pw = Math.min(1280, natW);
      var ph = Math.max(1, Math.round(natH * (pw / natW)));
      var pc = renderScaledCanvas(img, 0, 0, natW, natH, pw, ph);
      return Promise.all([encodePreviewBlob(pc, 0.82), origPromise])
        .then(function (pair) { return uploadDualPair(pair[0], pair[1], galleryFile); });
    });
  }

  /* =========================================================
     Interactive 16:9 Cover Cropper (Touch Drag + Pinch + Mouse)
     ========================================================= */
  var crop = {
    open: false,
    objUrl: '',
    rawFile: null,
    aspect: 16 / 9,
    maxW: 1280,
    onDone: null,
    natW: 0,
    natH: 0,
    stageW: 1,
    stageH: 1,
    minScale: 1,
    zoom: 1,
    ox: 0,
    oy: 0,
    ptrs: new Map(),
    pinchDist: 0
  };

  function clampCrop() {
    var scale = crop.minScale * crop.zoom;
    var dispW = crop.natW * scale;
    var dispH = crop.natH * scale;
    var minX = Math.min(0, crop.stageW - dispW);
    var minY = Math.min(0, crop.stageH - dispH);
    if (crop.ox > 0) crop.ox = 0;
    if (crop.ox < minX) crop.ox = minX;
    if (crop.oy > 0) crop.oy = 0;
    if (crop.oy < minY) crop.oy = minY;
  }

  function applyCropTransform() {
    clampCrop();
    var scale = crop.minScale * crop.zoom;
    cropImg.style.width = crop.natW + 'px';
    cropImg.style.height = crop.natH + 'px';
    cropImg.style.transform =
      'translate3d(' + crop.ox.toFixed(2) + 'px,' + crop.oy.toFixed(2) + 'px,0) scale(' + scale.toFixed(6) + ')';
    cropZoom.value = crop.zoom.toFixed(2);
    cropZoomVal.textContent = Math.round(crop.zoom * 100) + '%';
  }

  function setCropZoomAround(nextZoom, pivotX, pivotY) {
    nextZoom = Math.max(1, Math.min(3, nextZoom));
    var oldScale = crop.minScale * crop.zoom;
    var newScale = crop.minScale * nextZoom;
    if (oldScale > 0) {
      var imgX = (pivotX - crop.ox) / oldScale;
      var imgY = (pivotY - crop.oy) / oldScale;
      crop.ox = pivotX - imgX * newScale;
      crop.oy = pivotY - imgY * newScale;
    }
    crop.zoom = nextZoom;
    applyCropTransform();
  }

  function resetCropPosition(mode) {
    crop.stageW = cropStage.clientWidth || 1;
    crop.stageH = cropStage.clientHeight || 1;
    if (!crop.natW || !crop.natH) return;
    crop.minScale = Math.max(crop.stageW / crop.natW, crop.stageH / crop.natH);
    if (mode === 'reset' || mode === 'init') crop.zoom = 1;
    var scale = crop.minScale * crop.zoom;
    var dispW = crop.natW * scale;
    var dispH = crop.natH * scale;
    crop.ox = (crop.stageW - dispW) / 2;
    if (mode === 'top') {
      crop.oy = 0;
    } else if (mode === 'center') {
      crop.oy = (crop.stageH - dispH) / 2;
    } else {
      // Default top-biased framing (16% down) so vertical character heads stay framed
      crop.oy = (crop.stageH - dispH) * 0.16;
    }
    applyCropTransform();
  }

  function closeCropper() {
    crop.open = false;
    crop.ptrs.clear();
    crop.pinchDist = 0;
    cropModal.classList.add('hidden');
    document.body.style.overflow = '';
    if (crop.objUrl) {
      URL.revokeObjectURL(crop.objUrl);
      crop.objUrl = '';
    }
    crop.rawFile = null;
    crop.sourceOrigUrl = '';
    cropImg.removeAttribute('src');
  }

  function openCropper(source, rawFile, opts) {
    opts = opts || {};
    if (crop.objUrl) {
      URL.revokeObjectURL(crop.objUrl);
      crop.objUrl = '';
    }
    crop.rawFile = rawFile || null;
    crop.sourceOrigUrl = (typeof source === 'string') ? (extractOrigUrl(source) || source) : '';
    crop.aspect = opts.aspect || (16 / 9);
    crop.maxW = opts.maxW || 1600;
    crop.previewW = opts.previewW || 1080;
    crop.onDone = opts.onDone || function (url) {
      fCover.value = url;
      syncCoverUI();
      markDirty();
      coverStatus.textContent = '封面已裁剪上传 ✦';
      showToast('封面图裁剪并上传成功 ✦');
    };
    crop.ptrs.clear();
    crop.pinchDist = 0;
    var isSquare = Math.abs(crop.aspect - 1) < 0.05;
    cropStage.classList.toggle('is-square', isSquare);
    cropTitle.textContent = opts.title || (isSquare ? '✂️ 自由裁剪头像（1:1 圆形框）' : '✂️ 自由裁剪文章封面（16:9 封面框）');
    cropGifRawBtn.classList.toggle('hidden', !(rawFile && rawFile.type === 'image/gif'));
    cropConfirmBtn.disabled = false;
    cropConfirmBtn.textContent = '✂️ 确认裁剪并上传';

    var imgUrl = '';
    if (typeof source === 'string') {
      imgUrl = source;
      if (source.indexOf('/') === 0) cropImg.removeAttribute('crossorigin');
      else cropImg.crossOrigin = 'anonymous';
    } else {
      crop.objUrl = URL.createObjectURL(source);
      imgUrl = crop.objUrl;
      cropImg.removeAttribute('crossorigin');
    }

    crop.open = true;
    cropModal.classList.remove('hidden');
    document.body.style.overflow = 'hidden';

    cropImg.onload = function () {
      crop.natW = cropImg.naturalWidth || cropImg.width;
      crop.natH = cropImg.naturalHeight || cropImg.height;
      requestAnimationFrame(function () {
        resetCropPosition('init');
      });
    };
    cropImg.onerror = function () {
      closeCropper();
      showToast('无法加载该图片，请重新选择本地图片', true);
    };
    cropImg.src = imgUrl;
  }

  cropStage.addEventListener('pointerdown', function (e) {
    if (!crop.open) return;
    e.preventDefault();
    try { cropStage.setPointerCapture(e.pointerId); } catch (_) {}
    crop.ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    cropStage.classList.add('is-dragging');
    if (crop.ptrs.size === 2) {
      var pts = Array.from(crop.ptrs.values());
      crop.pinchDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
    }
  });

  cropStage.addEventListener('pointermove', function (e) {
    if (!crop.open || !crop.ptrs.has(e.pointerId)) return;
    e.preventDefault();
    var prev = crop.ptrs.get(e.pointerId);
    var cur = { x: e.clientX, y: e.clientY };
    crop.ptrs.set(e.pointerId, cur);

    if (crop.ptrs.size === 1) {
      crop.ox += cur.x - prev.x;
      crop.oy += cur.y - prev.y;
      applyCropTransform();
    } else if (crop.ptrs.size === 2) {
      var pts = Array.from(crop.ptrs.values());
      var dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      if (crop.pinchDist > 8 && dist > 8) {
        var rect = cropStage.getBoundingClientRect();
        var midX = (pts[0].x + pts[1].x) / 2 - rect.left;
        var midY = (pts[0].y + pts[1].y) / 2 - rect.top;
        setCropZoomAround(crop.zoom * (dist / crop.pinchDist), midX, midY);
      }
      crop.pinchDist = dist;
    }
  });

  function endCropPtr(e) {
    crop.ptrs.delete(e.pointerId);
    if (crop.ptrs.size < 2) crop.pinchDist = 0;
    if (crop.ptrs.size === 0) cropStage.classList.remove('is-dragging');
  }
  cropStage.addEventListener('pointerup', endCropPtr);
  cropStage.addEventListener('pointercancel', endCropPtr);

  cropStage.addEventListener('wheel', function (e) {
    if (!crop.open) return;
    e.preventDefault();
    var rect = cropStage.getBoundingClientRect();
    var px = e.clientX - rect.left;
    var py = e.clientY - rect.top;
    var factor = e.deltaY < 0 ? 1.09 : 0.92;
    setCropZoomAround(crop.zoom * factor, px, py);
  }, { passive: false });

  cropZoom.addEventListener('input', function () {
    setCropZoomAround(parseFloat(cropZoom.value) || 1, crop.stageW / 2, crop.stageH / 2);
  });

  window.addEventListener('resize', function () {
    if (!crop.open || !crop.natW) return;
    var oldScale = crop.minScale * crop.zoom;
    var centerImgX = (crop.stageW / 2 - crop.ox) / oldScale;
    var centerImgY = (crop.stageH / 2 - crop.oy) / oldScale;
    crop.stageW = cropStage.clientWidth || 1;
    crop.stageH = cropStage.clientHeight || 1;
    crop.minScale = Math.max(crop.stageW / crop.natW, crop.stageH / crop.natH);
    var newScale = crop.minScale * crop.zoom;
    crop.ox = crop.stageW / 2 - centerImgX * newScale;
    crop.oy = crop.stageH / 2 - centerImgY * newScale;
    applyCropTransform();
  });

  document.getElementById('crop-align-top').addEventListener('click', function () { resetCropPosition('top'); });
  document.getElementById('crop-align-center').addEventListener('click', function () { resetCropPosition('center'); });
  document.getElementById('crop-reset').addEventListener('click', function () { resetCropPosition('reset'); });
  document.getElementById('crop-close-btn').addEventListener('click', closeCropper);
  document.getElementById('crop-cancel-btn').addEventListener('click', closeCropper);
  cropModal.addEventListener('click', function (e) {
    if (e.target === cropModal) closeCropper();
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && crop.open) {
      e.preventDefault();
      closeCropper();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
      if (appView.classList.contains('hidden')) return;
      e.preventDefault();
      if (state.activeTab === 'write' && !saveBtn.disabled) saveBtn.click();
      else if (state.activeTab === 'settings' && !saveSettingsBtn.disabled) saveSettingsBtn.click();
      else if (state.activeTab === 'gallery') document.getElementById('save-gallery-btn').click();
      else if (state.activeTab === 'bgm') document.getElementById('save-bgm-btn').click();
    }
  });

  cropGifRawBtn.addEventListener('click', function () {
    if (!crop.rawFile) return;
    var file = crop.rawFile;
    var doneCb = crop.onDone;
    cropConfirmBtn.disabled = true;
    coverStatus.textContent = '上传 GIF 动图中...';
    uploadImageFile(file)
      .then(function (url) {
        closeCropper();
        if (doneCb) doneCb(url);
      })
      .catch(function (err) {
        cropConfirmBtn.disabled = false;
        coverStatus.textContent = '';
        showToast(esc(err.message), true);
      });
  });

  cropConfirmBtn.addEventListener('click', function () {
    if (!crop.natW || !crop.natH) return;
    var doneCb = crop.onDone;
    cropConfirmBtn.disabled = true;
    cropConfirmBtn.textContent = '裁剪上传中...';

    var scale = crop.minScale * crop.zoom;
    var sx = Math.max(0, Math.min(crop.natW - 1, -crop.ox / scale));
    var sy = Math.max(0, Math.min(crop.natH - 1, -crop.oy / scale));
    var sw = Math.min(crop.natW - sx, crop.stageW / scale);
    var sh = Math.min(crop.natH - sy, crop.stageH / scale);

    var prevW = Math.min(crop.previewW || 1080, Math.max(Math.abs(crop.aspect - 1) < 0.05 ? 256 : 512, Math.round(sw)));
    var prevH = Math.round(prevW / crop.aspect);
    var prevQ = Math.abs(crop.aspect - 1) < 0.05 ? 0.86 : 0.82;
    try {
      // 1) Cropped lightweight WebP preview (for card/banner framing & fast loading)
      var prevCanvas = renderScaledCanvas(cropImg, sx, sy, sw, sh, prevW, prevH);
      var prevUrlP = encodePreviewBlob(prevCanvas, prevQ).then(function (b) {
        if (!b) throw new Error('图片裁剪失败，请重试');
        return uploadRawBlob(b);
      });

      // 2) Full UNCROPPED original image (loaded when reader clicks to view full image, or when re-cropping!)
      var origUrlP;
      var rawFile = crop.rawFile;
      if (rawFile) {
        var directOk = rawFile.size <= MAX_UPLOAD_BYTES &&
          (rawFile.type === 'image/jpeg' || rawFile.type === 'image/png' || rawFile.type === 'image/webp' || rawFile.type === 'image/gif');
        if (directOk) {
          origUrlP = uploadRawBlob(rawFile);
        } else {
          var ow = Math.min(2400, crop.natW);
          var oh = Math.round(crop.natH * (ow / crop.natW));
          var fullCanvas = renderScaledCanvas(cropImg, 0, 0, crop.natW, crop.natH, ow, oh);
          origUrlP = canvasToBlob(fullCanvas, 'image/jpeg', 0.92).then(function (b) {
            if (b && b.size > MAX_UPLOAD_BYTES) return canvasToBlob(fullCanvas, 'image/jpeg', 0.80);
            return b;
          }).then(function (b) {
            if (!b) throw new Error('原图处理失败，请重试');
            return uploadRawBlob(b);
          });
        }
      } else if (crop.sourceOrigUrl) {
        // Re-cropping an already uploaded original: keep the existing uncropped original URL untouched!
        origUrlP = Promise.resolve(crop.sourceOrigUrl);
      } else {
        origUrlP = Promise.resolve('');
      }

      Promise.all([prevUrlP, origUrlP])
        .then(function (urls) {
          var finalUrl = urls[1] ? (urls[0] + '?orig=' + urls[1]) : urls[0];
          closeCropper();
          if (doneCb) doneCb(finalUrl);
        })
        .catch(function (err) {
          cropConfirmBtn.disabled = false;
          cropConfirmBtn.textContent = '✂️ 确认裁剪并上传';
          showToast(esc(err.message), true);
        });
    } catch (e) {
      cropConfirmBtn.disabled = false;
      cropConfirmBtn.textContent = '✂️ 确认裁剪并上传';
      showToast('外链图片因跨域限制无法裁剪，请从本地重新选择上传', true);
    }
  });

  /* Cover Upload Events */
  document.getElementById('cover-upload-btn').addEventListener('click', function () { coverFile.click(); });
  coverRecropBtn.addEventListener('click', function () {
    var u = fCover.value.trim();
    if (!u) return;
    openCropper(extractOrigUrl(u) || u, null);
  });
  function handleCoverPick(file) {
    if (!file) return;
    if (!file.type || file.type.indexOf('image/') !== 0) {
      showToast('请选择图片文件（JPG / PNG / GIF / WebP）', true);
      return;
    }
    openCropper(file, file);
  }
  coverFile.addEventListener('change', function () {
    if (coverFile.files && coverFile.files[0]) handleCoverPick(coverFile.files[0]);
    coverFile.value = '';
  });
  coverDrop.addEventListener('dragover', function (e) { e.preventDefault(); coverDrop.classList.add('is-drag'); });
  coverDrop.addEventListener('dragleave', function () { coverDrop.classList.remove('is-drag'); });
  coverDrop.addEventListener('drop', function (e) {
    e.preventDefault();
    coverDrop.classList.remove('is-drag');
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
      handleCoverPick(e.dataTransfer.files[0]);
    }
  });

  /* Inline Textarea Helpers & Image Upload */
  function insertAtCursor(before, after) {
    var start = fContent.selectionStart || 0;
    var end = fContent.selectionEnd || 0;
    var sel = fContent.value.slice(start, end);
    var text = before + sel + (after || '');
    fContent.setRangeText(text, start, end, 'end');
    fContent.focus();
    markDirty();
    updateWordCount();
    if (state.previewOn) renderPreview();
  }

  function isVideoFile(f) {
    if (!f) return false;
    if (f.type && f.type.indexOf('video/') === 0) return true;
    return /\.(mp4|webm|mov|m4v|ogg|ogv)$/i.test(f.name || '');
  }

  function isVideoUrl(u) {
    var path = String(u || '').split(/[?#]/)[0];
    return /\.(mp4|webm|mov|m4v|ogg|ogv)$/i.test(path);
  }

  function captureVideoPoster(file) {
    return new Promise(function (resolve) {
      var done = false;
      var finish = function (blob) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (objUrl) URL.revokeObjectURL(objUrl);
        resolve(blob || null);
      };
      var objUrl = URL.createObjectURL(file);
      var timer = setTimeout(function () { finish(null); }, 3000);
      var v = document.createElement('video');
      v.muted = true;
      v.playsInline = true;
      v.preload = 'auto';
      v.onloadeddata = function () {
        try {
          var target = (v.duration && isFinite(v.duration) && v.duration > 0.4) ? 0.25 : 0;
          if (target > 0) v.currentTime = target;
          else drawFrame();
        } catch (_) { drawFrame(); }
      };
      v.onseeked = drawFrame;
      v.onerror = function () { finish(null); };
      function drawFrame() {
        try {
          var vw = v.videoWidth || 0;
          var vh = v.videoHeight || 0;
          if (!vw || !vh) { finish(null); return; }
          var pw = Math.min(960, vw);
          var ph = Math.round(vh * (pw / vw));
          var c = renderScaledCanvas(v, 0, 0, vw, vh, pw, ph);
          encodePreviewBlob(c, 0.80).then(finish, function () { finish(null); });
        } catch (_) { finish(null); }
      }
      v.src = objUrl;
    });
  }

  function uploadVideoFile(file, onProgress) {
    var MAX_VID = 104857600;
    var CHUNK = 1048576; // 1 MiB chunk -> tiny server RAM + live progress bar
    if (!file || !file.size) return Promise.reject(new Error('请选择有效的视频文件'));
    if (file.size > MAX_VID) return Promise.reject(new Error('视频超过 100MB 限制，请适当压缩后再上传'));

    var total = file.size;
    var posterP = captureVideoPoster(file).then(function (b) {
      return b ? uploadRawBlob(b).catch(function () { return ''; }) : '';
    });

    function sendChunk(offset, vidId) {
      var end = Math.min(total, offset + CHUNK);
      var isDone = end >= total ? 1 : 0;
      var qs = '?done=' + isDone + (vidId ? ('&id=' + encodeURIComponent(vidId)) : '');
      var slice = file.slice(offset, end);
      return fetch('/api/studio/upload-video' + qs, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: slice
      }).then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (d) {
          if (r.status === 401) { showGate(); throw new Error('登录已过期'); }
          if (!r.ok) throw new Error(d.error || '视频上传失败');
          if (onProgress) onProgress(end, total);
          if (isDone) {
            if (!d.url) throw new Error('视频上传完成但未返回地址');
            return d.url;
          }
          if (!d.id) throw new Error('视频分片上传会话异常');
          return sendChunk(end, d.id);
        });
      });
    }

    return Promise.all([sendChunk(0, ''), posterP]).then(function (res) {
      var vidUrl = res[0];
      var posterUrl = res[1];
      return posterUrl ? (vidUrl + '?poster=' + posterUrl) : vidUrl;
    });
  }

  function uploadInlineVideos(fileList) {
    var arr = Array.prototype.slice.call(fileList || []).filter(isVideoFile);
    if (!arr.length) return;
    var chain = Promise.resolve();
    var okCount = 0;
    setUploadProgress(3);
    arr.forEach(function (file, idx) {
      chain = chain.then(function () {
        var mbAll = (file.size / 1048576).toFixed(1);
        imgStatus.textContent = '🎬 正在上传视频 (' + (idx + 1) + '/' + arr.length + ') 0% · ' + mbAll + 'MB';
        return uploadVideoFile(file, function (sent, total) {
          var pct = Math.min(100, Math.round((sent / total) * 100));
          var overall = ((idx + sent / total) / arr.length) * 100;
          setUploadProgress(overall);
          var mbSent = (sent / 1048576).toFixed(1);
          imgStatus.textContent = '🎬 上传视频中 ' + pct + '% (' + mbSent + ' / ' + mbAll + ' MB)...';
        }).then(function (url) {
          var alt = (file.name || '视频').replace(/\.[^.]+$/, '').replace(/[\[\]]/g, '') || '视频';
          insertAtCursor('\n![' + alt + '](' + url + ')\n', '');
          okCount++;
        });
      });
    });
    chain
      .then(function () {
        setUploadProgress(100);
        imgStatus.textContent = '已插入 ' + okCount + ' 个视频 ✦';
        showToast('视频已上传并插入文章，支持在线流畅播放 ✦');
      })
      .catch(function (err) {
        setUploadProgress(-1);
        imgStatus.textContent = '';
        showToast(esc(err.message), true);
      });
  }

  function uploadInlineFiles(fileList) {
    var all = Array.prototype.slice.call(fileList || []);
    var imgs = all.filter(function (f) { return f && f.type && f.type.indexOf('image/') === 0; });
    var vids = all.filter(isVideoFile);
    if (imgs.length) {
      imgStatus.textContent = '正在上传 ' + imgs.length + ' 张图片...';
      setUploadProgress(8);
      var chain = Promise.resolve();
      var okCount = 0;
      imgs.forEach(function (file, idx) {
        chain = chain.then(function () {
          return uploadImageFile(file).then(function (url) {
            var alt = (file.name || '图片').replace(/\.[^.]+$/, '').replace(/[\[\]]/g, '') || '图片';
            insertAtCursor('\n![' + alt + '](' + url + ')\n', '');
            okCount++;
            setUploadProgress(((idx + 1) / imgs.length) * 100);
          });
        });
      });
      chain
        .then(function () {
          setUploadProgress(100);
          imgStatus.textContent = '已插入 ' + okCount + ' 张图片 ✦';
          showToast('已上传并插入 ' + okCount + ' 张图片 ✦');
          if (vids.length) uploadInlineVideos(vids);
        })
        .catch(function (err) {
          setUploadProgress(-1);
          imgStatus.textContent = '';
          showToast(esc(err.message), true);
        });
    } else if (vids.length) {
      uploadInlineVideos(vids);
    }
  }

  var inlineVidFile = document.getElementById('inline-vid-file');
  document.getElementById('tb-img').addEventListener('click', function () { inlineFiles.click(); });
  document.getElementById('tb-vid').addEventListener('click', function () { inlineVidFile.click(); });
  inlineFiles.addEventListener('change', function () {
    uploadInlineFiles(inlineFiles.files);
    inlineFiles.value = '';
  });
  inlineVidFile.addEventListener('change', function () {
    uploadInlineVideos(inlineVidFile.files);
    inlineVidFile.value = '';
  });

  fContent.addEventListener('dragover', function (e) { e.preventDefault(); fContent.classList.add('is-drag'); });
  fContent.addEventListener('dragleave', function () { fContent.classList.remove('is-drag'); });
  fContent.addEventListener('drop', function (e) {
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
      e.preventDefault();
      fContent.classList.remove('is-drag');
      uploadInlineFiles(e.dataTransfer.files);
    }
  });
  fContent.addEventListener('paste', function (e) {
    var items = e.clipboardData && e.clipboardData.items;
    var media = [];
    if (items) {
      for (var i = 0; i < items.length; i++) {
        var f = items[i].kind === 'file' ? items[i].getAsFile() : null;
        if (f && ((f.type && f.type.indexOf('image/') === 0) || isVideoFile(f))) {
          media.push(f);
        }
      }
    }
    if (media.length) {
      e.preventDefault();
      uploadInlineFiles(media);
      return;
    }
    // Notion-style smart paste: pasting an http(s) URL while text is selected wraps as [text](url)!
    var s = fContent.selectionStart || 0;
    var en = fContent.selectionEnd || 0;
    if (en > s && e.clipboardData && e.clipboardData.getData) {
      var pasted = (e.clipboardData.getData('text/plain') || '').trim();
      if (/^https?:\/\/\S+$/i.test(pasted)) {
        var sel = fContent.value.slice(s, en);
        if (sel.indexOf('\n') === -1 && sel.indexOf('](') === -1) {
          e.preventDefault();
          insertAtCursor('[', '](' + pasted + ')');
          showToast('已自动将选中文字转为链接 🔗');
        }
      }
    }
  });

  /* Auto-Extract Clean Excerpt from Markdown Content */
  var autoSummaryBtn = document.getElementById('auto-summary-btn');
  if (autoSummaryBtn) {
    autoSummaryBtn.addEventListener('click', function () {
      var raw = (fContent.value || '')
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/!\[[^\]]*\]\([^)]+\)/g, ' ')
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/^#{1,6}\s+/gm, '')
        .replace(/^>\s?/gm, '')
        .replace(/[`*_~]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (!raw) { showToast('正文还是空的哦，先写一点内容吧～', true); return; }
      fSummary.value = raw.length > 90 ? (raw.slice(0, 90).trim() + '…') : raw;
      markDirty();
      showToast('已从正文自动提取摘要 ✦');
    });
  }

  /* Markdown Editor Keyboard Shortcuts (Ctrl+B / Ctrl+I / Ctrl+K / Tab) */
  fContent.addEventListener('keydown', function (e) {
    if (e.key === 'Tab') {
      e.preventDefault();
      insertAtCursor('  ', '');
      return;
    }
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    var k = (e.key || '').toLowerCase();
    if (k === 'b') { e.preventDefault(); insertAtCursor('**', '**'); }
    else if (k === 'i') { e.preventDefault(); insertAtCursor('*', '*'); }
    else if (k === 'k') {
      e.preventDefault();
      var s = fContent.selectionStart || 0;
      var en = fContent.selectionEnd || 0;
      var sel = fContent.value.slice(s, en).trim();
      if (/^(https?:\/\/|\/)/i.test(sel)) insertAtCursor('[链接文字](', ')');
      else insertAtCursor('[', '](https://)');
    }
  });

  document.querySelectorAll('.tb-btn[data-md]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var kind = btn.getAttribute('data-md');
      if (kind === 'h2') insertAtCursor('\n## ', '\n');
      else if (kind === 'bold') insertAtCursor('**', '**');
      else if (kind === 'italic') insertAtCursor('*', '*');
      else if (kind === 'del') insertAtCursor('~~', '~~');
      else if (kind === 'spoiler') insertAtCursor('||', '||');
      else if (kind === 'task') insertAtCursor('\n- [ ] ', '\n');
      else if (kind === 'callout') insertAtCursor('\n> [!TIP]\n> ', '\n');
      else if (kind === 'table') insertAtCursor('\n| 项目 | 说明 | 备注 |\n| --- | --- | --- |\n| ', ' | 内容 | ✦ |\n');
      else if (kind === 'quote') insertAtCursor('\n> ', '\n');
      else if (kind === 'code') insertAtCursor('\n```\n', '\n```\n');
      else if (kind === 'link') insertAtCursor('[链接文字](', ')');
    });
  });

  /* Safe Lightweight Markdown Preview (1:1 synced with x86-64 markdown.s) */
  function safeUrl(u) {
    u = (u || '').trim();
    if (/^(https?:\/\/|\/|#)/i.test(u)) return u;
    return '#';
  }
  function mdInline(s) {
    var out = esc(s);
    out = out.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, function (_, alt, url) {
      var su = safeUrl(url);
      if (isVideoUrl(su)) {
        var posterAttr = '';
        try {
          var u = new URL(su, window.location.origin);
          var p = (u.searchParams.get('poster') || '').trim();
          if (p && /^(https?:\/\/|\/)/i.test(p)) posterAttr = ' poster="' + esc(p) + '"';
        } catch (_) {}
        return '<video class="prose-video" src="' + esc(su) + '" title="' + alt + '"' + posterAttr + ' controls playsinline preload="metadata"></video>';
      }
      return '<img src="' + esc(su) + '" alt="' + alt + '">';
    });
    out = out.replace(/\[([^\]]+)\]\(([^)]+)\)/g, function (_, txt, url) {
      return '<a href="' + esc(safeUrl(url)) + '" target="_blank">' + txt + '</a>';
    });
    out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
    out = out.replace(/~~((?:(?!~~).)+)~~/g, '<del>$1</del>');
    out = out.replace(/\|\|((?:(?!\|\|).)+)\|\|/g, '<span class="md-spoiler" title="防剧透黑幕">$1</span>');
    out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    out = out.replace(/\*([^*]+)\*/g, '<em>$1</em>');
    return out;
  }
  function splitTableRow(line) {
    var s = line.trim();
    if (s[0] === '|') s = s.slice(1);
    if (s.length && s[s.length - 1] === '|' && (s.length < 2 || s[s.length - 2] !== '|' || (s.length >= 3 && s[s.length - 3] === '|'))) {
      s = s.slice(0, -1);
    }
    var cells = [], cur = '', inCode = false;
    for (var i = 0; i < s.length; i++) {
      var ch = s[i];
      if (ch === '`') { inCode = !inCode; cur += ch; continue; }
      if (!inCode && ch === '|') {
        if (s[i + 1] === '|') { cur += '||'; i++; continue; }
        cells.push(cur.trim());
        cur = '';
        continue;
      }
      cur += ch;
    }
    cells.push(cur.trim());
    return cells;
  }
  function isTableSepLine(line) {
    var t = (line || '').trim();
    return t.length >= 3 && t.indexOf('|') !== -1 && t.indexOf('-') !== -1 && /^[\|\-:\s]+$/.test(t);
  }
  var CALLOUT_META = {
    NOTE: { cls: 'is-note', title: '✦ 笔记' },
    TIP: { cls: 'is-tip', title: '💡 小贴士' },
    IMPORTANT: { cls: 'is-important', title: '📌 重要' },
    WARNING: { cls: 'is-warning', title: '⚠️ 注意' },
    CAUTION: { cls: 'is-caution', title: '🔥 警示' }
  };
  function renderPreview() {
    clearTimeout(previewTimer);
    var lines = (fContent.value || '').replace(/\r\n/g, '\n').split('\n');
    var html = [];
    var inCode = false;
    var codeBuf = [];
    var listTag = '';
    var inTable = false;
    var calloutOpen = false;
    var calloutHasBody = false;
    function closeAll() {
      if (listTag) { html.push('</' + listTag + '>'); listTag = ''; }
      if (inTable) { html.push('</tbody></table></div>'); inTable = false; }
      if (calloutOpen) { html.push('</p></div>'); calloutOpen = false; calloutHasBody = false; }
    }

    for (var i = 0; i < lines.length; i++) {
      var ln = lines[i];
      if (/^```/.test(ln)) {
        closeAll();
        if (!inCode) { inCode = true; codeBuf = []; }
        else { html.push('<pre><code>' + esc(codeBuf.join('\n')) + '</code></pre>'); inCode = false; }
        continue;
      }
      if (inCode) { codeBuf.push(ln); continue; }
      if (!ln.trim()) { closeAll(); continue; }
      if (/^(\*{3,}|-{3,}|_{3,})\s*$/.test(ln.trim())) { closeAll(); html.push('<hr>'); continue; }
      var hm = ln.match(/^(#{1,4})\s+(.*)$/);
      if (hm) { closeAll(); var lvl = hm[1].length; html.push('<h' + lvl + '>' + mdInline(hm[2]) + '</h' + lvl + '>'); continue; }
      if (/^>\s?/.test(ln)) {
        var bqTxt = ln.replace(/^>\s?/, '').trim();
        if (calloutOpen) {
          if (bqTxt) {
            if (calloutHasBody) html.push('<br>');
            html.push(mdInline(bqTxt));
            calloutHasBody = true;
          }
          continue;
        }
        var cm = bqTxt.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i);
        if (cm) {
          closeAll();
          var meta = CALLOUT_META[cm[1].toUpperCase()] || CALLOUT_META.NOTE;
          html.push('<div class="md-callout ' + meta.cls + '"><div class="md-callout-title">' + meta.title + '</div><p>');
          calloutOpen = true;
          calloutHasBody = false;
          if (cm[2]) { html.push(mdInline(cm[2])); calloutHasBody = true; }
          continue;
        }
        closeAll();
        html.push('<blockquote>' + mdInline(bqTxt) + '</blockquote>');
        continue;
      }
      if (inTable && ln.indexOf('|') !== -1) {
        html.push('<tr>' + splitTableRow(ln).map(function (c) { return '<td>' + mdInline(c) + '</td>'; }).join('') + '</tr>');
        continue;
      }
      if (!inTable && ln.indexOf('|') !== -1 && i + 1 < lines.length && isTableSepLine(lines[i + 1])) {
        closeAll();
        html.push('<div class="md-table-wrap"><table class="md-table"><thead><tr>' +
          splitTableRow(ln).map(function (c) { return '<th>' + mdInline(c) + '</th>'; }).join('') +
          '</tr></thead><tbody>');
        inTable = true;
        i++;
        continue;
      }
      if (/^\s*[-*]\s+/.test(ln)) {
        if (listTag !== 'ul') { closeAll(); html.push('<ul>'); listTag = 'ul'; }
        var item = ln.replace(/^\s*[-*]\s+/, '');
        var tm = item.match(/^\[([ xX])\]\s+(.*)$/);
        if (tm) {
          var done = tm[1].toLowerCase() === 'x';
          html.push('<li class="task-item' + (done ? ' is-done' : '') + '"><span class="task-box">' + (done ? '✓' : '') + '</span>' + mdInline(tm[2]) + '</li>');
        } else {
          html.push('<li>' + mdInline(item) + '</li>');
        }
        continue;
      }
      if (/^\s*\d+\.\s+/.test(ln)) {
        if (listTag !== 'ol') { closeAll(); html.push('<ol>'); listTag = 'ol'; }
        html.push('<li>' + mdInline(ln.replace(/^\s*\d+\.\s+/, '')) + '</li>');
        continue;
      }
      closeAll();
      html.push('<p>' + mdInline(ln) + '</p>');
    }
    closeAll();
    if (inCode) html.push('<pre><code>' + esc(codeBuf.join('\n')) + '</code></pre>');
    mdPreview.innerHTML = html.join('') || '<p style="color:var(--muted)">预览区为空，开始输入正文吧～</p>';
  }

  var previewTimer = null;
  var wordCountRaf = 0;
  var previewScrollRaf = 0;
  function schedulePreview() {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(function () {
      if (state.previewOn) renderPreview();
    }, 80);
  }
  function scheduleWordCount() {
    if (wordCountRaf) return;
    wordCountRaf = requestAnimationFrame(function () {
      wordCountRaf = 0;
      updateWordCount();
    });
  }

  tbPreview.addEventListener('click', function () {
    state.previewOn = !state.previewOn;
    mdSplit.classList.toggle('show-preview', state.previewOn);
    mdPreview.classList.toggle('hidden', !state.previewOn);
    tbPreview.textContent = state.previewOn ? '👁️ 关闭预览' : '👁️ 开启预览';
    if (state.previewOn) {
      clearTimeout(previewTimer);
      renderPreview();
    }
  });
  fContent.addEventListener('input', function () {
    scheduleWordCount();
    if (state.previewOn) schedulePreview();
  });
  fContent.addEventListener('scroll', function () {
    if (!state.previewOn || previewScrollRaf) return;
    previewScrollRaf = requestAnimationFrame(function () {
      previewScrollRaf = 0;
      if (!state.previewOn) return;
      var maxSrc = fContent.scrollHeight - fContent.clientHeight;
      var maxDst = mdPreview.scrollHeight - mdPreview.clientHeight;
      if (maxSrc > 0 && maxDst > 0) {
        mdPreview.scrollTop = (fContent.scrollTop / maxSrc) * maxDst;
      }
    });
  }, { passive: true });

  /* Reset Editor for New Post */
  function resetEditor() {
    state.editorSession++;
    state.editingSlug = '';
    state.editingDraft = false;
    state.editingLocked = false;
    state.clearPassPending = false;
    state.needsPassword = false;
    state.dirty = false;
    clearTimeout(state.draftTimer);
    fTitle.value = '';
    fSlug.value = '';
    fSlug.readOnly = false;
    fDate.value = todayStr();
    fCat.value = '';
    fTags.value = '';
    fSummary.value = '';
    fCover.value = '';
    fContent.value = '';
    if (fPostPass) fPostPass.value = '';
    fDraft.checked = false;
    if (fPinned) fPinned.checked = false;
    syncLockUI();
    coverStatus.textContent = '';
    imgStatus.textContent = '';
    setUploadProgress(-1);
    setSaveStatus('', false);
    editorModeLabel.textContent = '✍️ 发布新文章';
    editorSlugBadge.classList.add('hidden');
    setPostResult('');
    syncSaveButton();
    syncCoverUI();
    updateWordCount();
    if (typeof renderTagSuggestions === 'function') renderTagSuggestions();
    if (state.previewOn) renderPreview();
  }
  document.getElementById('new-post-btn').addEventListener('click', function () {
    if (!confirmDiscardDirty()) return;
    resetEditor();
    showToast('已切换为新建空白文章 ✦');
  });

  function generateSlug() {
    var d = todayStr().replace(/-/g, '');
    var rand = Math.random().toString(36).slice(2, 6);
    return 'post-' + d + '-' + rand;
  }

  /* Save / Publish Post */
  function setPostResult(message, isError) {
    postSaveResult.textContent = message;
    postSaveResult.classList.toggle('is-err', !!isError);
  }

  function syncSaveButton() {
    saveBtn.disabled = !!pendingPost;
    fSlug.readOnly = !!state.editingSlug || !!(pendingPost && pendingPost.session === state.editorSession);
    if (pendingPost) {
      saveBtn.textContent = pendingPost.session === state.editorSession ? pendingPost.label : '正在等待上次提交…';
    } else if (fDraft.checked) {
      saveBtn.textContent = '✦ 保存草稿';
    } else {
      saveBtn.textContent = !state.editingSlug || state.editingDraft ? '✦ 发布文章' : '✦ 保存修改';
    }
  }

  function showInvalidPostField(field, message) {
    setPostResult(message, true);
    showToast(esc(message), true);
    field.setCustomValidity(message);
    field.reportValidity();
    field.focus();
    field.setCustomValidity('');
  }

  saveBtn.addEventListener('click', async function () {
    if (pendingPost || !state.authenticated || leavingStudio) return;
    if (lastConfirmedSession === state.editorSession && !state.dirty) return;
    var title = fTitle.value.trim();
    if (!title) { showInvalidPostField(fTitle, '请先填写文章标题。'); return; }
    var slug = fSlug.value.trim();
    if (!slug) {
      slug = generateSlug();
      fSlug.value = slug;
    }
    if (!/^[a-zA-Z0-9_-]{1,120}$/.test(slug)) {
      showInvalidPostField(fSlug, '文章网址标识限 1 至 120 个英文字母、数字、连字符或下划线。');
      return;
    }
    var newPostPw = fPostPass ? fPostPass.value.trim() : '';
    if (state.needsPassword && !newPostPw) {
      showInvalidPostField(fPostPass, '请重新输入访问密码，或选择「改为公开」再保存。');
      return;
    }
    var session = state.editorSession;
    var revision = state.editRevision;
    var normTags = (fTags.value || '')
      .split(/[,，、]/)
      .map(function (t) { return t.trim(); })
      .filter(Boolean)
      .filter(function (t, i, arr) { return arr.indexOf(t) === i; })
      .join(', ');
    fTags.value = normTags;
    var payload = {
      title: title,
      slug: slug,
      date: fDate.value.trim() || todayStr(),
      category: fCat.value.trim(),
      tags: normTags,
      summary: fSummary.value.trim(),
      cover: fCover.value.trim(),
      draft: fDraft.checked ? 'true' : 'false',
      pinned: (fPinned && fPinned.checked) ? 'true' : 'false',
      content: fContent.value
    };
    if (newPostPw) payload.password = newPostPw;
    else if (state.clearPassPending) payload.clear_password = 'true';

    var draft = payload.draft === 'true';
    var publishing = !draft && (!state.editingSlug || state.editingDraft);
    pendingPost = { session: session, label: draft ? '正在保存草稿…' : (publishing ? '正在发布文章…' : '正在保存修改…') };
    syncSaveButton();
    setPostResult(pendingPost.label);
    clearTimeout(state.draftTimer);
    writeLocalDraftNow();

    var controller = typeof AbortController === 'function' ? new AbortController() : null;
    var timer;
    var unconfirmed = '未能确认文章是否已保存。请先查看文章列表，如需重试请沿用当前网址标识。';
    try {
      var deadline = new Promise(function (_, reject) {
        timer = setTimeout(function () {
          if (controller) controller.abort();
          reject(new Error('等待服务器确认超时。' + unconfirmed));
        }, 30000);
      });
      var res = await Promise.race([api('POST', '/api/studio/posts', payload, controller && controller.signal), deadline]);
      if (!res || res.ok !== true || res.slug !== slug) throw new Error(unconfirmed);
    } catch (err) {
      if (!leavingStudio && session === state.editorSession) {
        var message = err.message;
        if (controller && controller.signal.aborted) message = '等待服务器确认超时。' + unconfirmed;
        else if (err instanceof TypeError) message = '网络连接中断。' + unconfirmed;
        else if (err.status >= 500) message += '。' + unconfirmed;
        setPostResult(message, true);
      }
      return;
    } finally {
      clearTimeout(timer);
      pendingPost = null;
      if (!leavingStudio) syncSaveButton();
    }

    if (leavingStudio) return;
    if (state.editorSession === session) {
      state.editingSlug = slug;
      state.editingDraft = draft;
      if (newPostPw) state.editingLocked = true;
      else if (payload.clear_password) state.editingLocked = false;
      if (fPostPass.value.trim() === newPostPw && state.clearPassPending === !!payload.clear_password) {
        fPostPass.value = '';
        state.clearPassPending = false;
        state.needsPassword = false;
      }
      syncLockUI();
      syncSaveButton();
      clearTimeout(state.draftTimer);
      editorModeLabel.textContent = '✏️ 编辑文章';
      editorSlugBadge.textContent = slug;
      editorSlugBadge.classList.remove('hidden');
      var confirmation = draft ? '草稿已保存。' : (publishing ? '文章已发布。' : '文章修改已保存。');
      if (revision !== state.editRevision) {
        writeLocalDraftNow();
        setPostResult(confirmation + '提交之后的修改仍需保存。');
      } else {
        state.dirty = false;
        lastConfirmedSession = session;
        clearLocalDraft();
        setSaveStatus('已保存同步 ' + formatHHMM(Date.now()) + ' ✦', false);
        setPostResult(confirmation);
        var link = document.createElement('a');
        link.href = '/post/' + slug + '/';
        link.target = '_blank';
        link.rel = 'noopener';
        link.textContent = draft ? '前台预览 ↗' : '立即查看 ↗';
        postSaveResult.appendChild(link);
      }
    }
    refreshPostData().catch(function () {
      if (!leavingStudio && session === state.editorSession) showToast('文章列表暂时无法刷新。', true);
    });
  });

  /* Load Categories into Select & Category Manager */
  function renderCats() {
    cntCats.textContent = String(state.cats.length);
    var prevVal = fCat.value;
    var opts = '<option value="">（未分类）</option>';
    state.cats.forEach(function (c) {
      opts += '<option value="' + esc(c.name) + '">' + esc(c.name) + ' (' + c.count + ')</option>';
    });
    if (prevVal && !state.cats.some(function (c) { return c.name === prevVal; })) {
      opts += '<option value="' + esc(prevVal) + '">' + esc(prevVal) + '</option>';
    }
    fCat.innerHTML = opts;
    fCat.value = prevVal;

    if (postsCatFilter) {
      var prevFilter = postsCatFilter.value;
      var fOpts = '<option value="">全部分类</option>';
      state.cats.forEach(function (c) {
        fOpts += '<option value="' + esc(c.name) + '">' + esc(c.name) + ' (' + c.count + ')</option>';
      });
      postsCatFilter.innerHTML = fOpts;
      postsCatFilter.value = prevFilter;
    }

    if (!state.cats.length) {
      catsGrid.innerHTML = '<p style="color:var(--muted)">还没有任何分类，在上方添加一个吧～</p>';
      return;
    }
    catsGrid.innerHTML = state.cats.map(function (c) {
      return (
        '<div class="cat-card">' +
          '<div>' +
            '<div class="cat-card-name">✦ ' + esc(c.name) + '</div>' +
            '<span class="field-hint">' + c.count + ' 篇文章</span>' +
          '</div>' +
          '<button class="btn btn-danger btn-sm" type="button" data-del-cat="' + esc(c.name) + '" data-cat-cnt="' + c.count + '">删除</button>' +
        '</div>'
      );
    }).join('');
  }

  /* Load Posts into Management List (with Search, Status, Category Filter, Stats Sort + Draft Preview) */
  function renderPosts() {
    cntPosts.textContent = String(state.posts.length);
    if (postsStatsBadge) {
      postsStatsBadge.textContent = '👁 ' + (state.statsTotal.views || 0) + ' 阅读 · ♥ ' + (state.statsTotal.likes || 0) + ' 喜欢';
    }
    if (!state.posts.length) {
      if (postsMatchCount) postsMatchCount.textContent = '0 篇';
      postsList.innerHTML = '<p style="color:var(--muted);text-align:center;padding:24px 0">还没有发布过文章，去「写文章」创作第一篇吧～</p>';
      return;
    }
    var q = postsSearch ? postsSearch.value.trim().toLowerCase() : '';
    var catF = postsCatFilter ? postsCatFilter.value : '';
    var stF = state.postFilterStatus || 'all';
    var filtered = state.posts.filter(function (p) {
      if (stF === 'pub' && p.draft) return false;
      if (stF === 'draft' && !p.draft) return false;
      if (catF && (p.category || '') !== catF) return false;
      if (q) {
        var hay = ((p.title || '') + ' ' + (p.slug || '') + ' ' + (p.tags || '') + ' ' + (p.category || '')).toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    });
    if (state.postSort === 'views') {
      filtered = filtered.slice().sort(function (a, b) {
        var sa = (state.statsMap[a.slug] || {}).views || 0;
        var sb = (state.statsMap[b.slug] || {}).views || 0;
        return sb - sa;
      });
    } else if (state.postSort === 'likes') {
      filtered = filtered.slice().sort(function (a, b) {
        var sa = (state.statsMap[a.slug] || {}).likes || 0;
        var sb = (state.statsMap[b.slug] || {}).likes || 0;
        return sb - sa;
      });
    }
    if (postsMatchCount) {
      postsMatchCount.textContent = filtered.length === state.posts.length
        ? ('共 ' + state.posts.length + ' 篇')
        : ('筛选 ' + filtered.length + ' / ' + state.posts.length + ' 篇');
    }
    if (!filtered.length) {
      postsList.innerHTML = '<p style="color:var(--muted);text-align:center;padding:24px 0">没有符合筛选条件的文章，换个关键词或分类试试吧～</p>';
      return;
    }
    postsList.innerHTML = filtered.map(function (p) {
      var st = state.statsMap[p.slug] || { views: 0, likes: 0 };
      var thumb = p.cover
        ? '<img class="post-row-thumb" src="' + esc(p.cover) + '" alt="" loading="lazy">'
        : '';
      var catBadge = p.category ? '<span class="badge badge-lilac">✦ ' + esc(p.category) + '</span>' : '';
      var pinBadge = p.pinned ? '<span class="badge badge-pink">📌 置顶</span>' : '';
      var lockBadge = p.locked ? '<span class="badge badge-lilac">🔒 加密</span>' : '';
      var draftBadge = p.draft ? '<span class="badge badge-draft">草稿</span>' : '<span class="badge">已发布</span>';
      var toggleLabel = p.draft ? '立即发布' : '转草稿';
      var pinToggleLabel = p.pinned ? '取消置顶' : '📌 置顶';
      var viewBtn = p.draft
        ? '<a class="btn btn-soft btn-sm" href="/post/' + esc(p.slug) + '/" target="_blank" title="以已登录博主身份预览真实前台效果">👁️ 预览</a>'
        : '<a class="btn btn-sm" href="/post/' + esc(p.slug) + '/" target="_blank">查看</a>';
      return (
        '<div class="post-row">' +
          thumb +
          '<div class="post-row-info">' +
            '<div class="post-row-title">' + esc(p.title) + '</div>' +
            '<div class="post-row-meta">' +
              pinBadge + lockBadge + draftBadge + catBadge +
              '<span>' + esc(p.date) + '</span>' +
              '<span>👁 ' + (st.views || 0) + ' · ♥ ' + (st.likes || 0) + '</span>' +
              '<span>/' + esc(p.slug) + '</span>' +
            '</div>' +
          '</div>' +
          '<div class="post-row-ops">' +
            '<button class="btn btn-soft btn-sm" type="button" data-edit-post="' + esc(p.slug) + '">编辑</button>' +
            '<button class="btn btn-sm" type="button" data-toggle-pin="' + esc(p.slug) + '">' + pinToggleLabel + '</button>' +
            '<button class="btn btn-sm" type="button" data-toggle-draft="' + esc(p.slug) + '">' + toggleLabel + '</button>' +
            viewBtn +
            '<button class="btn btn-danger btn-sm" type="button" data-del-post="' + esc(p.slug) + '" data-post-title="' + esc(p.title) + '">删除</button>' +
          '</div>' +
        '</div>'
      );
    }).join('');
  }

  if (postsSearch) postsSearch.addEventListener('input', renderPosts);
  if (postsCatFilter) postsCatFilter.addEventListener('change', renderPosts);
  if (postsSort) postsSort.addEventListener('change', function () {
    state.postSort = postsSort.value || 'default';
    renderPosts();
  });
  document.querySelectorAll('.filter-pill[data-post-status]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      state.postFilterStatus = btn.getAttribute('data-post-status') || 'all';
      document.querySelectorAll('.filter-pill[data-post-status]').forEach(function (b) {
        b.classList.toggle('is-active', b === btn);
      });
      renderPosts();
    });
  });

  postsList.addEventListener('click', function (e) {
    var editBtn = e.target.closest('[data-edit-post]');
    if (editBtn) {
      if (!confirmDiscardDirty()) return;
      var slug = editBtn.getAttribute('data-edit-post');
      var session = ++state.editorSession;
      syncSaveButton();
      var revision = state.editRevision;
      api('GET', '/api/studio/posts/' + encodeURIComponent(slug))
        .then(function (p) {
          if (session !== state.editorSession || revision !== state.editRevision) return;
          state.editingSlug = p.slug;
          state.editingDraft = !!p.draft;
          state.editingLocked = !!p.locked;
          state.clearPassPending = false;
          state.needsPassword = false;
          state.dirty = false;
          clearTimeout(state.draftTimer);
          fTitle.value = p.title || '';
          fSlug.value = p.slug || '';
          fSlug.readOnly = true;
          fDate.value = p.date || todayStr();
          fTags.value = p.tags || '';
          fSummary.value = p.summary || '';
          fCover.value = p.cover || '';
          fContent.value = p.content || '';
          if (fPostPass) fPostPass.value = '';
          fDraft.checked = !!p.draft;
          if (fPinned) fPinned.checked = !!p.pinned;
          syncLockUI();
          renderCats();
          fCat.value = p.category || '';
          syncCoverUI();
          updateWordCount();
          if (typeof renderTagSuggestions === 'function') renderTagSuggestions();
          setSaveStatus('', false);
          editorModeLabel.textContent = '✏️ 编辑文章';
          editorSlugBadge.textContent = p.slug;
          editorSlugBadge.classList.remove('hidden');
          setPostResult('');
          syncSaveButton();
          if (state.previewOn) renderPreview();
          switchTab('write');
          window.scrollTo({ top: 0, behavior: 'smooth' });
        })
        .catch(function (err) { showToast(esc(err.message), true); });
      return;
    }

    var pinBtn = e.target.closest('[data-toggle-pin]');
    if (pinBtn) {
      var pSlug = pinBtn.getAttribute('data-toggle-pin');
      pinBtn.disabled = true;
      api('GET', '/api/studio/posts/' + encodeURIComponent(pSlug))
        .then(function (p) {
          var nextPin = !p.pinned;
          return api('POST', '/api/studio/posts', {
            title: p.title || '',
            slug: p.slug,
            date: p.date || todayStr(),
            category: p.category || '',
            tags: p.tags || '',
            summary: p.summary || '',
            cover: p.cover || '',
            draft: p.draft ? 'true' : 'false',
            pinned: nextPin ? 'true' : 'false',
            content: p.content || ''
          }).then(function () { return nextPin; });
        })
        .then(function (nextPin) {
          if (state.editingSlug === pSlug && fPinned) fPinned.checked = nextPin;
          showToast(nextPin ? '文章已置顶到首页最前 📌' : '已取消文章置顶 ✦');
          return refreshAll();
        })
        .catch(function (err) {
          pinBtn.disabled = false;
          showToast(esc(err.message), true);
        });
      return;
    }

    var toggleBtn = e.target.closest('[data-toggle-draft]');
    if (toggleBtn) {
      var tSlug = toggleBtn.getAttribute('data-toggle-draft');
      toggleBtn.disabled = true;
      api('GET', '/api/studio/posts/' + encodeURIComponent(tSlug))
        .then(function (p) {
          var nextDraft = !p.draft;
          return api('POST', '/api/studio/posts', {
            title: p.title || '',
            slug: p.slug,
            date: p.date || todayStr(),
            category: p.category || '',
            tags: p.tags || '',
            summary: p.summary || '',
            cover: p.cover || '',
            draft: nextDraft ? 'true' : 'false',
            pinned: p.pinned ? 'true' : 'false',
            content: p.content || ''
          }).then(function () { return nextDraft; });
        })
        .then(function (nextDraft) {
          if (state.editingSlug === tSlug) {
            state.editingDraft = nextDraft;
            fDraft.checked = nextDraft;
            setPostResult(nextDraft ? '草稿已保存。' : '文章已发布。');
            syncSaveButton();
          }
          showToast(nextDraft ? '已转为草稿（前台已隐藏）✦' : '已发布到前台 ✦');
          return refreshAll();
        })
        .catch(function (err) {
          toggleBtn.disabled = false;
          showToast(esc(err.message), true);
        });
      return;
    }

    var delBtn = e.target.closest('[data-del-post]');
    if (delBtn) {
      var slug = delBtn.getAttribute('data-del-post');
      var title = delBtn.getAttribute('data-post-title') || slug;
      if (!confirm('确定要永久删除文章「' + title + '」吗？此操作无法撤销。')) return;
      api('DELETE', '/api/studio/posts/' + encodeURIComponent(slug))
        .then(function () {
          if (state.editingSlug === slug) resetEditor();
          showToast('文章已删除 ✦');
          return refreshAll();
        })
        .catch(function (err) { showToast(esc(err.message), true); });
    }
  });

  document.getElementById('cat-add-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var inp = document.getElementById('new-cat-name');
    var name = inp.value.trim();
    if (!name) return;
    api('POST', '/api/studio/categories', { name: name })
      .then(function (res) {
        inp.value = '';
        showToast(res.exists ? '该分类已存在啦～' : '已添加分类「' + esc(name) + '」✦');
        return refreshAll();
      })
      .catch(function (err) { showToast(esc(err.message), true); });
  });

  catsGrid.addEventListener('click', function (e) {
    var delBtn = e.target.closest('[data-del-cat]');
    if (!delBtn) return;
    var name = delBtn.getAttribute('data-del-cat');
    var cnt = parseInt(delBtn.getAttribute('data-cat-cnt') || '0', 10);
    var msg = cnt > 0
      ? '确定删除分类「' + name + '」吗？（该分类下有 ' + cnt + ' 篇文章，删除后这些文章将变为未分类，文章本身不会删除）'
      : '确定删除分类「' + name + '」吗？';
    if (!confirm(msg)) return;
    api('POST', '/api/studio/categories/delete', { name: name })
      .then(function () {
        if (fCat.value === name) fCat.value = '';
        showToast('已删除分类「' + esc(name) + '」✦');
        return refreshAll();
      })
      .catch(function (err) { showToast(esc(err.message), true); });
  });

  document.getElementById('refresh-posts-btn').addEventListener('click', function () {
    refreshAll().then(function () { showToast('列表已刷新 ✦'); });
  });

  /* Site Appearance & Security Settings */
  var sSiteName = document.getElementById('s-site-name');
  var sAuthor = document.getElementById('s-author');
  var sSubtitle = document.getElementById('s-subtitle');
  var sFooter = document.getElementById('s-footer');
  var sSiteUrl = document.getElementById('s-site-url');
  var sPerPage = document.getElementById('s-per-page');
  var sAvatarUrl = document.getElementById('s-avatar-url');
  var sAvatarPrev = document.getElementById('s-avatar-preview');
  var sAvatarFile = document.getElementById('s-avatar-file');
  var sBannerUrl = document.getElementById('s-banner-url');
  var sBannerPrev = document.getElementById('s-banner-preview');
  var sBannerFile = document.getElementById('s-banner-file');
  var sStudioPath = document.getElementById('s-studio-path');
  var sNewPass = document.getElementById('s-new-pass');
  var sCurrentPass = document.getElementById('s-current-pass');
  var sCurrentPassField = document.getElementById('s-current-pass-field');
  sNewPass.addEventListener('input', function () {
    sCurrentPassField.classList.toggle('hidden', !sNewPass.value);
    if (!sNewPass.value) sCurrentPass.value = '';
  });
  var sGiscusSnippet = document.getElementById('s-giscus-snippet');
  var sGRepo = document.getElementById('s-g-repo');
  var sGRid = document.getElementById('s-g-rid');
  var sGCat = document.getElementById('s-g-cat');
  var sGCid = document.getElementById('s-g-cid');
  var saveSettingsBtn = document.getElementById('save-settings-btn');
  var topBrandName = document.getElementById('top-brand-name');
  var topAvatar = document.getElementById('top-avatar');
  var gateAvatar = document.getElementById('gate-avatar');

  var phoneForm = document.getElementById('phone-form');
  var phoneControls = document.getElementById('phone-controls');
  var phoneCode = document.getElementById('phone-code');
  var phoneEnroll = document.getElementById('phone-enroll');
  var phoneForget = document.getElementById('phone-forget');
  var phoneStatus = document.getElementById('phone-status');
  var phoneRetry = document.getElementById('phone-retry');
  var phoneBusy = false;
  var phoneTrusted = null;

  async function phoneRequest(method) {
    var options = { method: method, credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store' };
    if (method === 'POST') {
      options.headers = { 'X-AsmBlog-Studio-Code': phoneCode.value };
      phoneCode.value = '';
    }
    var response = await fetch('/api/studio/phone', options).catch(function () {
      throw new Error('无法连接写作室，请检查网络后刷新状态。');
    });
    if (response.status === 429) throw new Error('尝试次数过多，请稍后再试。');
    if (method === 'POST' && [400, 401, 403].includes(response.status)) {
      throw new Error('验证未通过。请确认登录仍然有效，并输入验证器刷新的下一组动态码。');
    }
    if (response.status === 401) throw new Error('请保存手头的工作，重新登录后再试。');
    if (!response.ok) throw new Error('无法确认浏览器的信任状态，请稍后刷新状态。');
    return response;
  }

  async function updatePhone(method) {
    if (phoneBusy || !state.authenticated || leavingStudio) return;
    if (method === 'POST' && !phoneForm.reportValidity()) return;
    phoneBusy = true;
    phoneControls.disabled = true;
    phoneRetry.classList.add('hidden');
    phoneStatus.textContent = '正在确认信任状态…';
    try {
      if (method !== 'GET') await phoneRequest(method);
      phoneTrusted = null;
      // Read the cookie-backed status to confirm the browser actually accepted the change.
      var response = await phoneRequest('GET');
      var data = await response.json().catch(function () { return null; });
      if (!data || typeof data.trusted !== 'boolean') throw new Error('无法读取信任状态，请稍后刷新状态。');
      phoneTrusted = data.trusted;
      phoneForget.classList.toggle('hidden', !phoneTrusted);
      phoneEnroll.textContent = phoneTrusted ? '续期 90 天' : '信任此浏览器';
      phoneStatus.textContent = phoneTrusted ? '此浏览器已受信任。' : '此浏览器尚未受信任。';
      if (method === 'POST') {
        phoneStatus.textContent = phoneTrusted ? '已信任此浏览器，有效期为 90 天。' : '浏览器未能保存信任状态，请检查本站 Cookie 设置后重试。';
      } else if (method === 'DELETE' && !phoneTrusted) {
        phoneStatus.textContent = '已取消对此浏览器的信任。';
      }
    } catch (err) {
      phoneStatus.textContent = err.message;
      phoneRetry.classList.remove('hidden');
    } finally {
      phoneControls.disabled = phoneTrusted === null;
      phoneBusy = false;
    }
  }

  phoneForm.addEventListener('submit', function (event) {
    event.preventDefault();
    updatePhone('POST');
  });
  phoneForget.addEventListener('click', function () {
    phoneCode.value = '';
    updatePhone('DELETE');
  });
  phoneRetry.addEventListener('click', function () { updatePhone('GET'); });

  function applySettingsUI(cfg) {
    if (!cfg) return;
    sSiteName.value = cfg.site_name || '';
    sAuthor.value = cfg.author || '';
    sSubtitle.value = cfg.subtitle || '';
    sFooter.value = cfg.footer_text || '';
    sSiteUrl.value = cfg.site_url || '';
    sPerPage.value = String(cfg.per_page || 6);
    sAvatarUrl.value = cfg.avatar_url || '/static/avatar.webp?v=3&orig=/static/avatar.jpg';
    sBannerUrl.value = cfg.banner_url || '/static/hero-banner.webp?v=3&orig=/static/hero-banner.jpg';
    sStudioPath.value = cfg.studio_path || '/studio';
    sGRepo.value = cfg.giscus_repo || '';
    sGRid.value = cfg.giscus_repo_id || '';
    sGCat.value = cfg.giscus_category || '';
    sGCid.value = cfg.giscus_category_id || '';
    sAvatarPrev.src = sAvatarUrl.value;
    sBannerPrev.src = sBannerUrl.value;
    if (cfg.site_name) {
      topBrandName.textContent = '✦ ' + cfg.site_name + ' · 写作室';
      document.title = '✦ ' + cfg.site_name + ' · Author Studio';
    }
    if (cfg.avatar_url) {
      topAvatar.src = cfg.avatar_url;
      gateAvatar.src = cfg.avatar_url;
    }
  }

  sAvatarUrl.addEventListener('input', function () {
    if (sAvatarUrl.value.trim()) sAvatarPrev.src = sAvatarUrl.value.trim();
  });
  sBannerUrl.addEventListener('input', function () {
    if (sBannerUrl.value.trim()) sBannerPrev.src = sBannerUrl.value.trim();
  });

  function openAvatarCropper(src, file) {
    openCropper(src, file, {
      aspect: 1,
      maxW: 1024,
      previewW: 256,
      title: '✂️ 自由裁剪博主头像（1:1 圆形框）',
      onDone: function (url) {
        sAvatarUrl.value = url;
        sAvatarPrev.src = url;
        showToast('头像已裁剪上传（自动生成轻巧预览 + 高清原图），点击「保存站点设置」生效 ✦');
      }
    });
  }
  function openBannerCropper(src, file) {
    openCropper(src, file, {
      aspect: 16 / 9,
      maxW: 1600,
      previewW: 1080,
      title: '✂️ 自由裁剪首页头图（16:9 宽屏框）',
      onDone: function (url) {
        sBannerUrl.value = url;
        sBannerPrev.src = url;
        showToast('头图已裁剪上传（自动生成轻巧预览 + 高清原图），点击「保存站点设置」生效 ✦');
      }
    });
  }

  document.getElementById('s-avatar-btn').addEventListener('click', function () { sAvatarFile.click(); });
  document.getElementById('s-avatar-recrop').addEventListener('click', function () {
    var u = sAvatarUrl.value.trim();
    if (u) openAvatarCropper(extractOrigUrl(u) || u, null);
  });
  sAvatarFile.addEventListener('change', function () {
    if (sAvatarFile.files && sAvatarFile.files[0]) openAvatarCropper(sAvatarFile.files[0], sAvatarFile.files[0]);
    sAvatarFile.value = '';
  });

  document.getElementById('s-banner-btn').addEventListener('click', function () { sBannerFile.click(); });
  document.getElementById('s-banner-recrop').addEventListener('click', function () {
    var u = sBannerUrl.value.trim();
    if (u) openBannerCropper(extractOrigUrl(u) || u, null);
  });
  sBannerFile.addEventListener('change', function () {
    if (sBannerFile.files && sBannerFile.files[0]) openBannerCropper(sBannerFile.files[0], sBannerFile.files[0]);
    sBannerFile.value = '';
  });

  document.getElementById('s-giscus-parse').addEventListener('click', function () {
    var raw = (sGiscusSnippet.value || '').trim();
    if (!raw) { showToast('请先粘贴 giscus.app 的 <script> 代码片段', true); return; }
    function pick(attr) {
      var m = raw.match(new RegExp(attr + '\\s*=\\s*["\']([^"\']+)["\']', 'i'));
      return m ? m[1].trim() : '';
    }
    var r = pick('data-repo'), rid = pick('data-repo-id'), c = pick('data-category'), cid = pick('data-category-id');
    if (!r && !rid && !cid) {
      showToast('未识别到 data-repo / data-repo-id 参数，请检查粘贴内容', true);
      return;
    }
    if (r) sGRepo.value = r;
    if (rid) sGRid.value = rid;
    if (c) sGCat.value = c;
    if (cid) sGCid.value = cid;
    sGiscusSnippet.value = '';
    showToast('已自动识别 Giscus 参数，点击「保存站点设置」立即生效 ✦');
  });

  document.getElementById('s-giscus-clear').addEventListener('click', function () {
    sGiscusSnippet.value = '';
    sGRepo.value = '';
    sGRid.value = '';
    sGCat.value = '';
    sGCid.value = '';
    showToast('已清空评论区配置，点击「保存站点设置」即可关闭评论');
  });

  saveSettingsBtn.addEventListener('click', function () {
    var payload = {
      site_name: sSiteName.value.trim(),
      author: sAuthor.value.trim(),
      subtitle: sSubtitle.value.trim(),
      footer_text: sFooter.value.trim(),
      site_url: sSiteUrl.value.trim(),
      per_page: String(sPerPage.value || '6').trim(),
      avatar_url: sAvatarUrl.value.trim(),
      banner_url: sBannerUrl.value.trim(),
      studio_path: sStudioPath.value.trim(),
      giscus_repo: sGRepo.value.trim(),
      giscus_repo_id: sGRid.value.trim(),
      giscus_category: sGCat.value.trim(),
      giscus_category_id: sGCid.value.trim()
    };
    var np = sNewPass.value;
    if (np) {
      var passBytes = new TextEncoder().encode(np).length;
      if (passBytes < 12 || passBytes > 255) {
        showToast('新口令需为 12 至 255 个 UTF-8 字节', true);
        sNewPass.focus();
        return;
      }
      sCurrentPassField.classList.remove('hidden');
      if (!sCurrentPass.value) {
        showToast('请输入当前后台口令以确认修改', true);
        sCurrentPass.focus();
        return;
      }
      payload.new_password = np;
      payload.current_password = sCurrentPass.value;
    }
    saveSettingsBtn.disabled = true;
    api('POST', '/api/studio/settings', payload)
      .then(function (res) {
        sNewPass.value = '';
        sCurrentPass.value = '';
        sCurrentPassField.classList.add('hidden');
        var newPath = res.studio_path || payload.studio_path;
        if (newPath && window.location.pathname !== newPath) {
          history.replaceState({}, '', newPath);
          showToast('设置已生效 ✦ 新后台地址：' + esc(newPath));
        } else {
          showToast('站点设置已保存并实时生效 ✦');
        }
        return refreshAll();
      })
      .catch(function (err) { showToast(esc(err.message), true); })
      .finally(function () { saveSettingsBtn.disabled = false; });
  });

  /* =========================================================
     Shared URL Normalization, Unsaved Button Indicator & Dual-Tier Pairing
     ========================================================= */
  function normalizeStudioUrl(raw, allowRelative) {
    var s = String(raw || '').trim();
    if (!s) return { ok: true, url: '' };
    if (/^(javascript|data|vbscript|file):/i.test(s)) return { ok: false, url: '' };
    if (allowRelative && s.indexOf('/') === 0 && s.indexOf('//') !== 0) return { ok: true, url: s };
    if (/^https?:\/\//i.test(s)) return { ok: true, url: s };
    if (/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}(\/|$|\?|#)/i.test(s)) return { ok: true, url: 'https://' + s };
    return { ok: false, url: '' };
  }

  function setBtnDirty(btn, baseLabel, dirty) {
    if (!btn) return;
    btn.textContent = dirty ? (baseLabel + ' *') : baseLabel;
  }

  function findPairedGalleryUrl(baseUrl) {
    var candidates = [];
    if (sAvatarUrl && sAvatarUrl.value) candidates.push(sAvatarUrl.value.trim());
    if (sBannerUrl && sBannerUrl.value) candidates.push(sBannerUrl.value.trim());
    (state.posts || []).forEach(function (p) { if (p && p.cover) candidates.push(p.cover); });
    (state.gallery || []).forEach(function (g) { if (g && g.url) candidates.push(g.url); });
    for (var i = 0; i < candidates.length; i++) {
      var u = candidates[i];
      if (u && u.split('?')[0] === baseUrl && extractOrigUrl(u)) return u;
    }
    return baseUrl;
  }

  /* =========================================================
     Curated Illustration Gallery (100% Author-Picked)
     ========================================================= */
  var galDrop = document.getElementById('gal-drop');
  var galFiles = document.getElementById('gal-files');
  var galStatus = document.getElementById('gal-status');
  var galAdminList = document.getElementById('gal-admin-list');
  var saveGalleryBtn = document.getElementById('save-gallery-btn');
  var SAVE_GAL_LABEL = '✦ 保存画廊';

  function makeGalleryThumb(img, bytes) {
    var w = img.naturalWidth, h = img.naturalHeight;
    var scale = Math.min(1, 480 / w, 720 / h);
    if (scale === 1 && bytes > 0 && bytes <= 32000) return Promise.resolve(null);
    var canvas = renderScaledCanvas(img, 0, 0, w, h,
      Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)));
    return encodePreviewBlob(canvas, 0.72).then(function (blob) {
      if (!blob) throw new Error('无法生成画廊缩略图，请重试');
      return scale === 1 && bytes > 0 && blob.size >= bytes ? null : blob;
    });
  }

  async function addGalleryImage(source, existingUrl, bytes) {
    var img = await loadStudioImage(source);
    var thumbBlob = await makeGalleryThumb(img, bytes);
    var url = existingUrl || await uploadImageFile(source, img, source);
    var fallback = url.split('?')[0];
    var thumb = thumbBlob ? await uploadRawBlob(thumbBlob, { previewFallback: fallback }) : fallback;
    state.gallery.unshift({
      id: 'g-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
      url: url, thumb: thumb, width: img.naturalWidth, height: img.naturalHeight,
      title: '', tag: '', note: '', date: todayStr()
    });
    setBtnDirty(saveGalleryBtn, SAVE_GAL_LABEL, true);
    renderGalleryAdmin();
  }

  function renderGalleryAdmin() {
    if (cntGallery) cntGallery.textContent = String(state.gallery.length);
    renderOverview();
    if (!galAdminList) return;
    if (!state.gallery.length) {
      galAdminList.innerHTML = '<p style="color:var(--muted);grid-column:1/-1;text-align:center;padding:24px 0">精选画廊还是空的～ 点击上方上传高质量美图，或去「🗂️ 媒体库」挑图加进来吧 ✦</p>';
      return;
    }
    galAdminList.innerHTML = state.gallery.map(function (it, idx) {
      var fullHref = extractOrigUrl(it.url) || it.url;
      return (
        '<div class="gal-admin-card" data-gidx="' + idx + '">' +
          '<a href="' + esc(fullHref) + '" target="_blank" rel="noopener" title="新窗口查看完整原图">' +
            '<img class="gal-admin-thumb" src="' + esc(it.thumb || it.url) + '" alt="' + esc(it.title || '') + '" loading="lazy">' +
          '</a>' +
          '<div class="gal-admin-body">' +
            '<input class="inp" type="text" data-gfield="title" value="' + esc(it.title || '') + '" placeholder="公开作品标题（选填）" title="旧标题仅自己可见；编辑此栏后公开">' +
            '<input class="inp" type="text" data-gfield="tag" value="' + esc(it.tag || '') + '" placeholder="分类标签（如：原画 / 壁纸 / 摄影）">' +
            '<input class="inp" type="text" data-gfield="note" value="' + esc(it.note || '') + '" placeholder="配文或画师出处（选填）">' +
            '<div class="gal-admin-ops">' +
              '<div style="display:flex;gap:5px">' +
                '<button class="btn btn-sm" type="button" data-gact="up" title="前移">↑</button>' +
                '<button class="btn btn-sm" type="button" data-gact="down" title="后移">↓</button>' +
              '</div>' +
              '<button class="btn btn-danger btn-sm" type="button" data-gact="del">移出画廊</button>' +
            '</div>' +
          '</div>' +
        '</div>'
      );
    }).join('');
  }

  function saveGalleryNow(silentToast) {
    if (saveGalleryBtn) saveGalleryBtn.disabled = true;
    return api('POST', '/api/studio/gallery', state.gallery)
      .then(function () {
        setBtnDirty(saveGalleryBtn, SAVE_GAL_LABEL, false);
        if (!silentToast) showToast('精选画廊已保存并同步到前台 ✦ <a href="/gallery/" target="_blank">查看画廊 ↗</a>');
        if (cntGallery) cntGallery.textContent = String(state.gallery.length);
        return true;
      })
      .catch(function (err) { showToast(esc(err.message), true); return false; })
      .finally(function () { if (saveGalleryBtn) saveGalleryBtn.disabled = false; });
  }

  function handleGalleryUpload(fileList) {
    var imgs = Array.prototype.slice.call(fileList || []).filter(function (f) {
      return f && f.type && f.type.indexOf('image/') === 0;
    });
    if (!imgs.length) return;
    galStatus.textContent = '正在上传 ' + imgs.length + ' 张高清美图...';
    var chain = Promise.resolve();
    var added = 0;
    var currentFile;
    imgs.forEach(function (file, idx) {
      chain = chain.then(function () {
        currentFile = file;
        galStatus.textContent = '上传中 (' + (idx + 1) + '/' + imgs.length + ')...';
        return addGalleryImage(file, '', file.size).then(function () { added++; });
      });
    });
    chain
      .then(async function () {
        var saved = await saveGalleryNow(false);
        galStatus.textContent = saved ? '已保存 ' + added + ' 张作品 ✦' : '作品已添加，画廊保存失败，请点击「保存画廊」重试。';
      })
      .catch(async function (err) {
        var message = '「' + currentFile.name + '」' + err.message;
        galStatus.textContent = message;
        showToast(esc(err.message), true);
        if (added) {
          var saved = await saveGalleryNow(true);
          galStatus.textContent = message + (saved ? ' 之前的 ' + added + ' 张作品已保存。' : ' 之前的作品尚未保存，请点击「保存画廊」重试。');
        }
      });
  }

  if (galAdminList) {
    galAdminList.addEventListener('input', function (e) {
      var fld = e.target.getAttribute('data-gfield');
      var card = e.target.closest('[data-gidx]');
      if (!fld || !card) return;
      var i = parseInt(card.getAttribute('data-gidx'), 10);
      if (state.gallery[i]) {
        state.gallery[i][fld] = e.target.value;
        if (fld === 'title') state.gallery[i].publicTitle = e.target.value;
        setBtnDirty(saveGalleryBtn, SAVE_GAL_LABEL, true);
      }
    });
    galAdminList.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-gact]');
      var card = e.target.closest('[data-gidx]');
      if (!btn || !card) return;
      var i = parseInt(card.getAttribute('data-gidx'), 10);
      var act = btn.getAttribute('data-gact');
      if (act === 'up' && i > 0) {
        var tmp = state.gallery[i - 1]; state.gallery[i - 1] = state.gallery[i]; state.gallery[i] = tmp;
        renderGalleryAdmin();
        setBtnDirty(saveGalleryBtn, SAVE_GAL_LABEL, true);
      } else if (act === 'down' && i < state.gallery.length - 1) {
        var tmp2 = state.gallery[i + 1]; state.gallery[i + 1] = state.gallery[i]; state.gallery[i] = tmp2;
        renderGalleryAdmin();
        setBtnDirty(saveGalleryBtn, SAVE_GAL_LABEL, true);
      } else if (act === 'del') {
        state.gallery.splice(i, 1);
        renderGalleryAdmin();
        saveGalleryNow(true).then(function (saved) { if (saved) showToast('已从画廊移出（原图仍保留在媒体库）'); });
      }
    });
  }
  document.getElementById('gal-upload-btn').addEventListener('click', function () { galFiles.click(); });
  document.getElementById('gal-pick-media-btn').addEventListener('click', function () { switchTab('media'); });
  galFiles.addEventListener('change', function () {
    handleGalleryUpload(galFiles.files);
    galFiles.value = '';
  });
  galDrop.addEventListener('dragover', function (e) { e.preventDefault(); galDrop.classList.add('is-drag'); });
  galDrop.addEventListener('dragleave', function () { galDrop.classList.remove('is-drag'); });
  galDrop.addEventListener('drop', function (e) {
    e.preventDefault();
    galDrop.classList.remove('is-drag');
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
      handleGalleryUpload(e.dataTransfer.files);
    }
  });
  saveGalleryBtn.addEventListener('click', function () { saveGalleryNow(false); });

  /* =========================================================
     Media Library & Safe Unused / Orphan Cleanup
     ========================================================= */
  var mediaGrid = document.getElementById('media-grid');
  var mediaSearch = document.getElementById('media-search');
  var mediaStatsBadge = document.getElementById('media-stats-badge');
  var mediaCleanBtn = document.getElementById('media-clean-btn');

  function fmtBytes(n) {
    n = Number(n || 0);
    if (n >= 1048576) return (n / 1048576).toFixed(2) + ' MB';
    if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
    return n + ' B';
  }
  function isImgName(name) { return /\.(jpg|jpeg|png|webp|gif)$/i.test(name || ''); }
  function isAudioName(name) { return /\.(mp3|m4a|flac|wav|oga)$/i.test(name || ''); }
  function isVidName(name) { return /\.(mp4|webm|mov|m4v|ogg|ogv)$/i.test(name || ''); }

  function renderMedia() {
    if (!mediaGrid) return;
    if (cntMedia) cntMedia.textContent = String(state.media.length);
    renderOverview();
    var totalBytes = 0, unusedCnt = 0, unusedBytes = 0;
    state.media.forEach(function (m) {
      totalBytes += (m.size || 0);
      if (!m.used || m.part) { unusedCnt++; unusedBytes += (m.size || 0); }
    });
    if (mediaStatsBadge) {
      mediaStatsBadge.textContent = '共 ' + state.media.length + ' 项 · ' + fmtBytes(totalBytes) +
        (unusedCnt ? (' · 可清理 ' + unusedCnt + ' 项 (' + fmtBytes(unusedBytes) + ')') : ' · 全部在使用');
    }
    if (!state.media.length) {
      mediaGrid.innerHTML = '<p style="color:var(--muted);grid-column:1/-1;text-align:center;padding:24px 0">媒体库目前空空如也～</p>';
      return;
    }
    var q = mediaSearch ? mediaSearch.value.trim().toLowerCase() : '';
    var mf = state.mediaFilter || 'all';
    var items = state.media.slice().sort(function (a, b) { return (b.mtime || 0) - (a.mtime || 0); }).filter(function (m) {
      if (mf === 'img' && (!isImgName(m.name) || m.part)) return false;
      if (mf === 'av' && (!(isVidName(m.name) || isAudioName(m.name)) || m.part)) return false;
      if (mf === 'unused' && m.used && !m.part) return false;
      if (q && (m.name || '').toLowerCase().indexOf(q) === -1) return false;
      return true;
    });
    if (!items.length) {
      mediaGrid.innerHTML = '<p style="color:var(--muted);grid-column:1/-1;text-align:center;padding:24px 0">当前筛选下没有匹配的媒体文件～</p>';
      return;
    }
    mediaGrid.innerHTML = items.map(function (m) {
      var prevHtml;
      if (m.part) {
        prevHtml = '<div class="media-icon-box"><span>⚠️ 残留分片</span><small>.part 临时文件</small></div>';
      } else if (isImgName(m.name)) {
        prevHtml = '<a href="' + esc(m.url) + '" target="_blank" rel="noopener"><img class="media-thumb" src="' + esc(m.url) + '" alt="" loading="lazy"></a>';
      } else if (isAudioName(m.name)) {
        prevHtml = '<div class="media-icon-box"><span>🎵 音频文件</span><small>' + esc(m.name.split('.').pop().toUpperCase()) + '</small></div>';
      } else if (isVidName(m.name)) {
        prevHtml = '<div class="media-icon-box"><span>🎬 视频文件</span><small>' + esc(m.name.split('.').pop().toUpperCase()) + '</small></div>';
      } else {
        prevHtml = '<div class="media-icon-box"><span>📄 文件</span></div>';
      }
      var statusBadge = m.part
        ? '<span class="badge badge-draft">⚠️ 残留碎片</span>'
        : (m.used ? '<span class="badge badge-ok">✅ 使用中</span>' : '<span class="badge badge-muted">⚪ 未使用</span>');
      var galBtn = (!m.part && isImgName(m.name))
        ? '<button class="btn btn-pink btn-sm" type="button" data-mact="addgal" data-murl="' + esc(m.url) + '" data-mname="' + esc(m.name) + '">🖼️ 加画廊</button>'
        : '';
      var copyBtn = !m.part
        ? '<button class="btn btn-soft btn-sm" type="button" data-mact="copy" data-murl="' + esc(m.url) + '">复制</button>'
        : '';
      return (
        '<div class="media-card">' +
          prevHtml +
          '<div class="media-body">' +
            '<div class="media-name">' + esc(m.name) + '</div>' +
            '<div class="media-meta">' + statusBadge + '<span>' + fmtBytes(m.size) + '</span></div>' +
            '<div class="media-ops">' +
              copyBtn + galBtn +
              '<button class="btn btn-danger btn-sm" type="button" data-mact="del" data-mname="' + esc(m.name) + '" data-mused="' + (m.used ? '1' : '0') + '">删除</button>' +
            '</div>' +
          '</div>' +
        '</div>'
      );
    }).join('');
  }

  function loadMedia() {
    return api('GET', '/api/studio/media')
      .then(function (list) {
        state.media = Array.isArray(list) ? list : [];
        renderMedia();
      })
      .catch(function (err) { showToast(esc(err.message), true); });
  }

  if (mediaSearch) mediaSearch.addEventListener('input', renderMedia);
  document.querySelectorAll('.filter-pill[data-media-filter]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      state.mediaFilter = btn.getAttribute('data-media-filter') || 'all';
      document.querySelectorAll('.filter-pill[data-media-filter]').forEach(function (b) {
        b.classList.toggle('is-active', b === btn);
      });
      renderMedia();
    });
  });
  document.getElementById('media-refresh-btn').addEventListener('click', function () {
    loadMedia().then(function () { showToast('媒体库扫描已刷新 ✦'); });
  });
  mediaCleanBtn.addEventListener('click', function () {
    var targets = state.media.filter(function (m) { return !m.used || m.part; });
    if (!targets.length) { showToast('太棒了，当前没有任何未使用文件或残留分片 ✦'); return; }
    var sumB = targets.reduce(function (acc, m) { return acc + (m.size || 0); }, 0);
    if (!confirm('确定要永久清理 ' + targets.length + ' 个未使用文件/残留碎片（预计释放 ' + fmtBytes(sumB) + '）吗？所有文章、画廊、头像、头图和歌单正在使用的文件都会完好保留。')) return;
    mediaCleanBtn.disabled = true;
    var chain = Promise.resolve();
    var ok = 0;
    targets.forEach(function (m) {
      chain = chain.then(function () {
        return api('POST', '/api/studio/media/delete', { name: m.name }).then(function () { ok++; }).catch(function () {});
      });
    });
    chain
      .then(function () {
        showToast('已清理 ' + ok + ' 个冗余文件，释放 ' + fmtBytes(sumB) + ' ✦');
        return loadMedia();
      })
      .finally(function () { mediaCleanBtn.disabled = false; });
  });
  if (mediaGrid) {
    mediaGrid.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-mact]');
      if (!btn) return;
      var act = btn.getAttribute('data-mact');
      if (act === 'copy') {
        var u = btn.getAttribute('data-murl') || '';
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(u).then(function () { showToast('链接已复制：' + esc(u)); });
        } else {
          showToast('地址：' + esc(u));
        }
      } else if (act === 'addgal') {
        var gurl = btn.getAttribute('data-murl') || '';
        var isDup = state.gallery.some(function (it) {
          if (!it || !it.url) return false;
          var base = it.url.split('?')[0];
          var orig = extractOrigUrl(it.url);
          return it.url === gurl || base === gurl || it.thumb === gurl || (orig && orig === gurl);
        });
        if (isDup) {
          showToast('这张图片已经在精选画廊里啦～');
          return;
        }
        var item = state.media.find(function (m) { return m.url === gurl; });
        btn.disabled = true;
        addGalleryImage(gurl, findPairedGalleryUrl(gurl), item && item.size)
          .then(function () { return saveGalleryNow(true); })
          .then(function (saved) {
            if (saved) showToast('已挑选加入精选画廊 ✦');
            return loadMedia();
          })
          .catch(function (err) { showToast(esc(err.message), true); })
          .finally(function () { btn.disabled = false; });
      } else if (act === 'del') {
        var name = btn.getAttribute('data-mname') || '';
        var used = btn.getAttribute('data-mused') === '1';
        var msg = used
          ? '⚠️ 文件「' + name + '」目前仍被文章、画廊或站点设置引用！删除后前台可能出现裂图，确定仍要删除吗？'
          : '确定永久删除文件「' + name + '」吗？';
        if (!confirm(msg)) return;
        api('POST', '/api/studio/media/delete', { name: name })
          .then(function () {
            showToast('已删除文件 ' + esc(name) + ' ✦');
            return loadMedia();
          })
          .catch(function (err) { showToast(esc(err.message), true); });
      }
    });
  }

  /* =========================================================
     BGM Playlist Admin (PJAX Continuous Mini Vinyl Player)
     ========================================================= */
  var bgmFiles = document.getElementById('bgm-files');
  var bgmStatus = document.getElementById('bgm-status');
  var bgmAdminList = document.getElementById('bgm-admin-list');
  var saveBgmBtn = document.getElementById('save-bgm-btn');
  var SAVE_BGM_LABEL = '✦ 保存歌单';

  function uploadAudioChunked(file, onProgress) {
    var MAX_AUD = 104857600;
    var CHUNK = 1048576;
    if (!file || !file.size) return Promise.reject(new Error('请选择有效的音频文件'));
    if (file.size > MAX_AUD) return Promise.reject(new Error('音频超过 100MB 限制'));
    var total = file.size;
    function sendChunk(offset, aid) {
      var end = Math.min(total, offset + CHUNK);
      var isDone = end >= total ? 1 : 0;
      var qs = '?done=' + isDone + (aid ? ('&id=' + encodeURIComponent(aid)) : '');
      return fetch('/api/studio/upload-audio' + qs, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: file.slice(offset, end)
      }).then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (d) {
          if (r.status === 401) { showGate(); throw new Error('登录已过期'); }
          if (!r.ok) throw new Error(d.error || '音频上传失败');
          if (onProgress) onProgress(end, total);
          if (isDone) {
            if (!d.url) throw new Error('音频上传完成但未返回地址');
            return d.url;
          }
          return sendChunk(end, d.id);
        });
      });
    }
    return sendChunk(0, '');
  }

  function renderBgmAdmin() {
    if (cntBgm) cntBgm.textContent = String(state.bgm.length);
    if (!bgmAdminList) return;
    if (!state.bgm.length) {
      bgmAdminList.innerHTML = '<p class="field-hint" style="text-align:center;padding:18px 0">当前歌单为空（前台自动隐藏唱片机）。上传喜欢的二次元纯音乐 / OST 即可开启！</p>';
      return;
    }
    bgmAdminList.innerHTML = state.bgm.map(function (t, idx) {
      return (
        '<div class="dyn-row" data-bidx="' + idx + '">' +
          '<input class="inp" type="text" data-bfield="title" value="' + esc(t.title || '') + '" placeholder="曲目名称">' +
          '<input class="inp" type="text" data-bfield="artist" value="' + esc(t.artist || '') + '" placeholder="歌手 / 出处（选填）">' +
          '<input class="inp" type="text" data-bfield="url" value="' + esc(t.url || '') + '" placeholder="/uploads/...mp3 或外链">' +
          '<div class="dyn-row-ops">' +
            '<button class="btn btn-sm" type="button" data-bact="up">↑</button>' +
            '<button class="btn btn-sm" type="button" data-bact="down">↓</button>' +
            '<button class="btn btn-danger btn-sm" type="button" data-bact="del">删除</button>' +
          '</div>' +
          (t.url ? '<audio class="bgm-audio-mini" style="grid-column:1/-1" controls preload="none" src="' + esc(t.url) + '"></audio>' : '') +
        '</div>'
      );
    }).join('');
  }

  function saveBgmNow() {
    var clean = [];
    for (var bi = 0; bi < (state.bgm || []).length; bi++) {
      var t = state.bgm[bi];
      if (!t) continue;
      var rawU = (t.url || '').trim();
      var title = (t.title || '').trim();
      var artist = (t.artist || '').trim();
      if (!rawU && !title && !artist) continue;
      if (!rawU) {
        showToast('请填写第 ' + (bi + 1) + ' 首曲目的音频链接', true);
        return Promise.resolve();
      }
      var norm = normalizeStudioUrl(rawU, true);
      if (!norm.ok) {
        showToast('曲目「' + esc(title || ('第 ' + (bi + 1) + ' 首')) + '」的音频链接无效', true);
        return Promise.resolve();
      }
      clean.push({ title: title, artist: artist, url: norm.url });
    }
    state.bgm = clean;
    saveBgmBtn.disabled = true;
    return api('POST', '/api/studio/bgm', state.bgm)
      .then(function () {
        setBtnDirty(saveBgmBtn, SAVE_BGM_LABEL, false);
        renderBgmAdmin();
        showToast(state.bgm.length ? '音乐歌单已保存生效 ♪（前台左下角唱片机已就绪）' : '歌单已清空，前台已隐藏唱片机');
      })
      .catch(function (err) { showToast(esc(err.message), true); })
      .finally(function () { saveBgmBtn.disabled = false; });
  }

  document.getElementById('bgm-upload-btn').addEventListener('click', function () { bgmFiles.click(); });
  document.getElementById('bgm-add-row').addEventListener('click', function () {
    state.bgm.push({ title: '', artist: '', url: '' });
    renderBgmAdmin();
    setBtnDirty(saveBgmBtn, SAVE_BGM_LABEL, true);
  });
  bgmFiles.addEventListener('change', function () {
    var arr = Array.prototype.slice.call(bgmFiles.files || []);
    bgmFiles.value = '';
    if (!arr.length) return;
    var chain = Promise.resolve();
    var added = 0;
    arr.forEach(function (file, idx) {
      chain = chain.then(function () {
        bgmStatus.textContent = '🎵 上传中 (' + (idx + 1) + '/' + arr.length + ') 0%...';
        return uploadAudioChunked(file, function (sent, total) {
          bgmStatus.textContent = '🎵 上传中 (' + (idx + 1) + '/' + arr.length + ') ' + Math.round((sent / total) * 100) + '%...';
        }).then(function (url) {
          var title = (file.name || 'BGM').replace(/\.[^.]+$/, '').trim();
          state.bgm.push({ title: title, artist: '', url: url });
          added++;
          renderBgmAdmin();
        });
      });
    });
    chain
      .then(function () {
        bgmStatus.textContent = '已上传 ' + added + ' 首曲目 ♪';
        return saveBgmNow();
      })
      .catch(function (err) {
        bgmStatus.textContent = '';
        showToast(esc(err.message), true);
      });
  });
  bgmAdminList.addEventListener('input', function (e) {
    var row = e.target.closest('[data-bidx]');
    var fld = e.target.getAttribute('data-bfield');
    if (!row || !fld) return;
    var i = parseInt(row.getAttribute('data-bidx'), 10);
    if (state.bgm[i]) {
      state.bgm[i][fld] = e.target.value;
      setBtnDirty(saveBgmBtn, SAVE_BGM_LABEL, true);
    }
  });
  bgmAdminList.addEventListener('click', function (e) {
    var btn = e.target.closest('[data-bact]');
    var row = e.target.closest('[data-bidx]');
    if (!btn || !row) return;
    var i = parseInt(row.getAttribute('data-bidx'), 10);
    var act = btn.getAttribute('data-bact');
    if (act === 'up' && i > 0) {
      var t = state.bgm[i - 1]; state.bgm[i - 1] = state.bgm[i]; state.bgm[i] = t;
      renderBgmAdmin();
      setBtnDirty(saveBgmBtn, SAVE_BGM_LABEL, true);
    } else if (act === 'down' && i < state.bgm.length - 1) {
      var t2 = state.bgm[i + 1]; state.bgm[i + 1] = state.bgm[i]; state.bgm[i] = t2;
      renderBgmAdmin();
      setBtnDirty(saveBgmBtn, SAVE_BGM_LABEL, true);
    } else if (act === 'del') {
      state.bgm.splice(i, 1);
      renderBgmAdmin();
      setBtnDirty(saveBgmBtn, SAVE_BGM_LABEL, true);
    }
  });
  saveBgmBtn.addEventListener('click', saveBgmNow);

  /* =========================================================
     Full site backup download
     ========================================================= */
  var backupDownloadBtn = document.getElementById('backup-download-btn');
  var backupStatus = document.getElementById('backup-status');
  if (backupDownloadBtn) {
    backupDownloadBtn.addEventListener('click', function () {
      backupDownloadBtn.disabled = true;
      if (backupStatus) backupStatus.textContent = '正在校验会话…';
      // Let the browser stream the attachment and use the filename supplied by the server.
      api('GET', '/api/studio/session')
        .then(function () {
          var a = document.createElement('a');
          a.href = '/api/studio/backup';
          a.download = '';
          a.rel = 'noopener';
          document.body.appendChild(a);
          a.click();
          a.remove();
          if (backupStatus) backupStatus.textContent = '已请求下载备份。';
        })
        .catch(function (err) {
          if (backupStatus) backupStatus.textContent = '';
          showToast(esc(err.message), true);
        })
        .finally(function () {
          setTimeout(function () { backupDownloadBtn.disabled = false; }, 1200);
        });
    });
  }

  /* =========================================================
     Tag Suggestions Chips & Visual Media Library Picker Modal
     ========================================================= */
  var tagSuggestBox = document.getElementById('tag-suggest-chips');
  function parseTagList(str) {
    return String(str || '').split(/[,，、]/).map(function (t) { return t.trim(); }).filter(Boolean);
  }
  function renderTagSuggestions() {
    if (!tagSuggestBox) return;
    var freq = {};
    (state.posts || []).forEach(function (p) {
      parseTagList(p && p.tags).forEach(function (t) { freq[t] = (freq[t] || 0) + 1; });
    });
    var top = Object.keys(freq).sort(function (a, b) { return freq[b] - freq[a]; }).slice(0, 12);
    if (!top.length) { tagSuggestBox.innerHTML = ''; return; }
    var active = parseTagList(fTags.value);
    tagSuggestBox.innerHTML = top.map(function (t) {
      var picked = active.indexOf(t) !== -1;
      return '<button type="button" class="tag-sug-chip' + (picked ? ' is-picked' : '') + '" data-sug-tag="' + esc(t) + '">#' + esc(t) + '</button>';
    }).join('');
  }
  if (tagSuggestBox) {
    tagSuggestBox.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-sug-tag]');
      if (!btn) return;
      var tag = btn.getAttribute('data-sug-tag') || '';
      var list = parseTagList(fTags.value);
      var idx = list.indexOf(tag);
      if (idx === -1) list.push(tag);
      else list.splice(idx, 1);
      fTags.value = list.join(', ');
      markDirty();
      renderTagSuggestions();
    });
  }
  if (fTags) fTags.addEventListener('input', renderTagSuggestions);

  var mpModal = document.getElementById('media-picker-modal');
  var mpTitle = document.getElementById('mp-title');
  var mpSearch = document.getElementById('mp-search');
  var mpGrid = document.getElementById('mp-grid');
  var mpCloseBtn = document.getElementById('mp-close-btn');
  var mpMode = 'inline';

  function renderMediaPicker() {
    if (!mpGrid) return;
    var q = mpSearch ? mpSearch.value.trim().toLowerCase() : '';
    var imgs = (state.media || [])
      .filter(function (m) { return m && !m.part && isImgName(m.name); })
      .sort(function (a, b) { return (b.mtime || 0) - (a.mtime || 0); })
      .filter(function (m) { return !q || (m.name || '').toLowerCase().indexOf(q) !== -1; });
    if (!imgs.length) {
      mpGrid.innerHTML = '<p class="field-hint" style="grid-column:1/-1;text-align:center;padding:24px 0">媒体库里暂无匹配的图片～</p>';
      return;
    }
    mpGrid.innerHTML = imgs.map(function (m) {
      return (
        '<button type="button" class="mp-item" data-mp-url="' + esc(m.url) + '" title="' + esc(m.name) + '">' +
          '<img src="' + esc(m.url) + '" alt="" loading="lazy">' +
          '<span>' + esc(m.name) + '</span>' +
        '</button>'
      );
    }).join('');
  }
  function openMediaPicker(mode) {
    mpMode = mode || 'inline';
    if (mpTitle) mpTitle.textContent = mpMode === 'cover' ? '🗂️ 从媒体库选择文章封面' : '🗂️ 从媒体库插入图片到正文';
    if (mpSearch) mpSearch.value = '';
    if (mpModal) mpModal.classList.remove('hidden');
    if (state.media && state.media.length) renderMediaPicker();
    else if (mpGrid) mpGrid.innerHTML = '<p class="field-hint" style="grid-column:1/-1;text-align:center;padding:24px 0">正在扫描媒体库…</p>';
    loadMedia().then(renderMediaPicker);
    if (mpSearch) mpSearch.focus();
  }
  function closeMediaPicker() {
    if (mpModal) mpModal.classList.add('hidden');
  }
  var coverPickMediaBtn = document.getElementById('cover-pick-media-btn');
  var tbMediaPick = document.getElementById('tb-media-pick');
  if (coverPickMediaBtn) coverPickMediaBtn.addEventListener('click', function () { openMediaPicker('cover'); });
  if (tbMediaPick) tbMediaPick.addEventListener('click', function () { openMediaPicker('inline'); });
  if (mpCloseBtn) mpCloseBtn.addEventListener('click', closeMediaPicker);
  if (mpModal) mpModal.addEventListener('click', function (e) { if (e.target === mpModal) closeMediaPicker(); });
  if (mpSearch) mpSearch.addEventListener('input', renderMediaPicker);
  if (mpGrid) mpGrid.addEventListener('click', function (e) {
    var item = e.target.closest('[data-mp-url]');
    if (!item) return;
    var rawUrl = item.getAttribute('data-mp-url') || '';
    var fullUrl = findPairedGalleryUrl(rawUrl);
    if (mpMode === 'cover') {
      fCover.value = fullUrl;
      syncCoverUI();
      markDirty();
      showToast('已从媒体库选定文章封面 ✦');
    } else {
      insertAtCursor('\n![](' + fullUrl + ')\n', '');
      showToast('已从媒体库插入图片到正文 ✦');
    }
    closeMediaPicker();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && mpModal && !mpModal.classList.contains('hidden')) {
      e.preventDefault();
      closeMediaPicker();
    }
  });

  function refreshPostData() {
    var requestId = ++postRefreshId;
    return Promise.all([api('GET', '/api/studio/posts'), api('GET', '/api/studio/categories')])
      .then(function (res) {
        if (leavingStudio || requestId !== postRefreshId) return;
        state.posts = res[0];
        state.cats = res[1];
        renderPosts();
        renderTagSuggestions();
        renderCats();
        renderOverview();
      }).catch(function (err) {
        if (requestId === postRefreshId && !leavingStudio) throw err;
      });
  }

  function refreshAll() {
    var requestId = ++postRefreshId;
    return Promise.all([
      api('GET', '/api/studio/posts'),
      api('GET', '/api/studio/categories'),
      api('GET', '/api/studio/settings'),
      api('GET', '/api/studio/gallery'),
      fetch('/bgm.json', { credentials: 'same-origin', cache: 'no-store' }).then(function (r) { return r.json(); }).catch(function () { return []; }),
      api('GET', '/api/studio/media').catch(function () { return []; }),
      fetch('/api/stats', { credentials: 'same-origin', cache: 'no-store' }).then(function (r) { return r.json(); }).catch(function () { return {}; })
    ]).then(function (res) {
      if (requestId === postRefreshId) {
        state.posts = Array.isArray(res[0]) ? res[0] : [];
        state.cats = Array.isArray(res[1]) ? res[1] : [];
      }
      state.gallery = Array.isArray(res[3]) ? res[3] : [];
      state.bgm = Array.isArray(res[4]) ? res[4] : [];
      state.media = Array.isArray(res[5]) ? res[5] : [];
      var stObj = (res[6] && typeof res[6] === 'object') ? res[6] : {};
      state.statsTotal = { views: stObj.total_views || 0, likes: stObj.total_likes || 0 };
      state.statsMap = {};
      (Array.isArray(stObj.items) ? stObj.items : []).forEach(function (it) {
        if (it && it.slug) state.statsMap[it.slug] = { views: it.views || 0, likes: it.likes || 0 };
      });
      setBtnDirty(saveGalleryBtn, SAVE_GAL_LABEL, false);
      setBtnDirty(saveBgmBtn, SAVE_BGM_LABEL, false);
      renderPosts();
      renderTagSuggestions();
      renderCats();
      renderGalleryAdmin();
      renderBgmAdmin();
      renderMedia();
      renderOverview();
      applySettingsUI(res[2]);
    });
  }

  /* Auth Login & Logout */
  function openStudio() {
    if (leavingStudio) return;
    state.authenticated = true;
    return refreshAll().then(function () {
      if (leavingStudio) return;
      showApp();
      resetEditor();
      checkDraftRecovery();
      restoreSavedTab();
    });
  }

  loginForm.addEventListener('submit', function (e) {
    e.preventDefault();
    loginErr.textContent = '';
    var pw = loginPass.value;
    var code = loginCode.value.trim();
    if (!pw || !/^[0-9]{6}$/.test(code)) return;
    fetch('/api/studio/login', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-AsmBlog-Studio-Code': code },
      body: JSON.stringify({ password: pw })
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok || d.ok !== true) throw new Error(d.error || '未收到登录确认，请重试');
        loginPass.value = '';
        loginCode.value = '';
        return openStudio();
      });
    }).catch(function (err) {
      loginErr.textContent = err.message || '口令错误';
      loginCode.value = '';
      loginCode.focus();
    });
  });

  document.getElementById('logout-btn').addEventListener('click', function () {
    if (!confirm('退出会清除当前浏览器各写作室标签页的暂存草稿。请先保存需要保留的内容。确定退出吗？')) return;
    appView.inert = true;
    var pending = new AbortController();
    var timeout = setTimeout(function () { pending.abort(); }, 10000);
    fetch('/api/studio/logout', { method: 'POST', credentials: 'same-origin', cache: 'no-store', signal: pending.signal })
      .then(function (response) {
        if (response.status === 401) return endStudioSession(true);
        if (!response.ok) throw new Error();
        return response.json().then(function (data) {
          if (!data || data.ok !== true) throw new Error();
          endStudioSession(true);
        });
      })
      .catch(function () {
        appView.inert = false;
        showToast('未能确认退出。当前编辑内容已保留，请检查网络后重试。', true);
      }).finally(function () { clearTimeout(timeout); });
  });

  /* Auto-check existing 30-day session on open */
  fDate.value = todayStr();
  api('GET', '/api/studio/session')
    .then(function (data) { if (data.ok === true) return openStudio(); })
    .catch(function () { if (!leavingStudio) showGate(false); });
})();

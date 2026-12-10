(function(){
  var d = document.documentElement, t = null, fx = null, fs = null;
  try {
    t = localStorage.getItem('asmblog-theme');
    fx = localStorage.getItem('asmblog-fx');
    fs = localStorage.getItem('asmblog-font');
  } catch (_) {}
  if (!t && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) t = 'dark';
  var mode = t || 'light';
  d.setAttribute('data-theme', mode);
  var tc = document.querySelector('meta[name="theme-color"]');
  if (tc && mode === 'dark') tc.setAttribute('content', document.currentScript.dataset.darkColor);
  if (fx === 'off') d.setAttribute('data-fx', 'off');
  if (fs === 'sm' || fs === 'lg') d.setAttribute('data-font', fs);
})();

(function(){
  var t = null;
  try { t = localStorage.getItem('asmblog-theme'); } catch (_) {}
  if (!t && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) t = 'dark';
  if (t) document.documentElement.setAttribute('data-theme', t);
})();

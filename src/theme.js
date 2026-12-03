// Açık/koyu tema düğmesi. İlk açılışta sistem ayarı geçerlidir; seçim localStorage'da saklanır.
// Sayfa açılırken yanıp sönmemesi için kayıtlı tema <head> içindeki küçük betikle önceden uygulanır.
(function () {
  'use strict';

  var root = document.documentElement;
  var button = document.getElementById('theme-toggle');
  if (!button) return;
  var media = window.matchMedia('(prefers-color-scheme: dark)');

  function current() {
    return root.getAttribute('data-theme') || (media.matches ? 'dark' : 'light');
  }

  function sync() {
    var label = current() === 'dark' ? 'Açık temaya geç' : 'Koyu temaya geç';
    button.setAttribute('aria-label', label);
    button.setAttribute('title', label);
  }

  button.addEventListener('click', function () {
    var next = current() === 'dark' ? 'light' : 'dark';
    root.setAttribute('data-theme', next);
    try { localStorage.setItem('theme', next); } catch (e) { /* gizli mod vb. */ }
    sync();
  });

  if (media.addEventListener) media.addEventListener('change', sync);
  sync();
})();

// Tüm sayfalar: açık/koyu tema düğmesi ve kod bloklarındaki "Kopyala" düğmesi.
(function () {
  'use strict';

  // --- Tema ---------------------------------------------------------------
  // İlk açılışta sistem ayarı geçerlidir; seçim localStorage'da saklanır.
  // Sayfa açılırken yanıp sönmemesi için kayıtlı tema <head> içindeki küçük betikle önceden uygulanır.
  var root = document.documentElement;
  var button = document.getElementById('theme-toggle');
  var media = window.matchMedia('(prefers-color-scheme: dark)');

  function current() {
    return root.getAttribute('data-theme') || (media.matches ? 'dark' : 'light');
  }

  function sync() {
    if (!button) return;
    var label = current() === 'dark' ? 'Açık temaya geç' : 'Koyu temaya geç';
    button.setAttribute('aria-label', label);
    button.setAttribute('title', label);
  }

  if (button) {
    button.addEventListener('click', function () {
      var next = current() === 'dark' ? 'light' : 'dark';
      root.setAttribute('data-theme', next);
      try { localStorage.setItem('theme', next); } catch (e) { /* gizli mod vb. */ }
      sync();
    });
    if (media.addEventListener) media.addEventListener('change', sync);
    sync();
  }

  // --- Kodu kopyala -------------------------------------------------------
  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
    return new Promise(function (resolve, reject) {
      var area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      try { document.execCommand('copy') ? resolve() : reject(new Error('copy')); } catch (e) { reject(e); }
      document.body.removeChild(area);
    });
  }

  document.addEventListener('click', function (e) {
    var btn = e.target.closest && e.target.closest('.code-copy');
    if (!btn) return;
    var code = btn.closest('.code-block').querySelector('pre code');
    var label = btn.querySelector('.code-copy-text');
    copyText(code.textContent).then(function () {
      btn.classList.add('is-copied');
      btn.setAttribute('aria-label', 'Kopyalandı');
      if (label) label.textContent = 'Kopyalandı';
      clearTimeout(btn._t);
      btn._t = setTimeout(function () {
        btn.classList.remove('is-copied');
        btn.setAttribute('aria-label', 'Kodu kopyala');
        if (label) label.textContent = 'Kopyala';
      }, 1600);
    }, function () {
      if (label) label.textContent = 'Kopyalanamadı';
    });
  });
})();

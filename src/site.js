// Tüm sayfalar: açık/koyu tema düğmesi, kod bloklarındaki "Kopyala" düğmesi ve ana sayfadaki konu dökümü.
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

  // --- Ana sayfa: konulara göre döküm ---------------------------------------
  // Fareyle üzerine gelince kısa gecikmeyle açılır; tıklama/dokunma açık tutar ya da kapatır.
  // Esc, dışarı tıklama ve odağın dışarı çıkması kapatır.
  var wrap = document.querySelector('.count-wrap');
  var countBtn = wrap && wrap.querySelector('.count');
  if (countBtn) {
    var pinned = false;
    var openTimer;
    var closeTimer;
    var setOpen = function (open) {
      clearTimeout(openTimer);
      clearTimeout(closeTimer);
      if (!open) pinned = false;
      wrap.classList.toggle('is-open', open);
      countBtn.setAttribute('aria-expanded', String(open));
    };
    // Fareyle/dokunarak tıklanınca odak halkası gösterilmesin; klavye kullanılınca geri gelsin.
    countBtn.addEventListener('pointerdown', function () { countBtn.classList.add('is-pointer'); });
    countBtn.addEventListener('keydown', function () { countBtn.classList.remove('is-pointer'); });
    countBtn.addEventListener('blur', function () { countBtn.classList.remove('is-pointer'); });
    countBtn.addEventListener('click', function () {
      if (pinned) { setOpen(false); return; }
      pinned = true;
      setOpen(true);
    });
    wrap.addEventListener('pointerenter', function (e) {
      if (e.pointerType !== 'mouse') return;
      clearTimeout(closeTimer);
      openTimer = setTimeout(function () { setOpen(true); }, 120);
    });
    wrap.addEventListener('pointerleave', function (e) {
      if (e.pointerType !== 'mouse' || pinned) return;
      clearTimeout(openTimer);
      closeTimer = setTimeout(function () { setOpen(false); }, 220);
    });
    wrap.addEventListener('focusout', function (e) {
      if (e.relatedTarget && !wrap.contains(e.relatedTarget)) setOpen(false);
    });
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape' || !wrap.classList.contains('is-open')) return;
      var inside = wrap.contains(document.activeElement);
      setOpen(false);
      if (inside) countBtn.focus();
    });
    document.addEventListener('pointerdown', function (e) {
      if (!wrap.contains(e.target)) setOpen(false);
    });
  }
})();

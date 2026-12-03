// Liste sayfaları: tüm sorularda istemci tarafı arama, konu filtresi ve sonuç sayfalama.
// Arama dizini (search-index.json) ilk etkileşimde yüklenir.
(function () {
  'use strict';

  var PAGE_SIZE = 20;
  var script = document.currentScript || document.querySelector('script[data-index]');
  var input = document.getElementById('q');
  if (!script || !input) return;

  var root = document.body.getAttribute('data-root') || '';
  var indexUrl = script.getAttribute('data-index');
  var status = document.getElementById('status');
  var browse = document.getElementById('browse');
  var featured = document.getElementById('featured');
  var results = document.getElementById('results');
  var resultList = document.getElementById('result-list');
  var resultPager = document.getElementById('result-pager');
  var empty = document.getElementById('empty');
  var emptyAsk = document.getElementById('empty-ask');
  var askBase = emptyAsk ? emptyAsk.getAttribute('href') : '';
  var chips = Array.prototype.slice.call(document.querySelectorAll('.chip'));
  var defaultStatus = status.getAttribute('data-default') || status.textContent;

  var TR_MAP = { 'ı': 'i', 'İ': 'i', 'ğ': 'g', 'Ğ': 'g', 'ş': 's', 'Ş': 's', 'ç': 'c', 'Ç': 'c', 'ö': 'o', 'Ö': 'o', 'ü': 'u', 'Ü': 'u' };

  // scripts/build.mjs içindeki fold() ile aynı olmalı.
  function fold(s) {
    return String(s)
      .replace(/[ıİğĞşŞçÇöÖüÜ]/g, function (c) { return TR_MAP[c]; })
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase();
  }

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // scripts/build.mjs içindeki pageNumbers() ile aynı mantık.
  function pageNumbers(current, total) {
    var set = {};
    [1, total, current - 1, current, current + 1].forEach(function (n) { set[n] = 1; });
    if (current <= 3) [2, 3, 4].forEach(function (n) { set[n] = 1; });
    if (current >= total - 2) [total - 1, total - 2, total - 3].forEach(function (n) { set[n] = 1; });
    var nums = Object.keys(set).map(Number).filter(function (n) { return n >= 1 && n <= total; }).sort(function (a, b) { return a - b; });
    var out = [];
    nums.forEach(function (n, i) {
      if (i && n - nums[i - 1] > 1) out.push(null);
      out.push(n);
    });
    return out;
  }

  var params = new URLSearchParams(location.search);
  var state = {
    q: params.get('q') || '',
    topic: params.get('konu') || '',
    page: Math.max(1, parseInt(params.get('s'), 10) || 1),
  };
  if (state.topic && !chips.some(function (c) { return c.getAttribute('data-topic') === state.topic; })) state.topic = '';
  input.value = state.q;

  var records = null;
  var loading = null;

  function load() {
    if (!loading) {
      loading = fetch(indexUrl)
        .then(function (r) {
          if (!r.ok) throw new Error(r.status);
          return r.json();
        })
        .then(function (data) {
          data.forEach(function (r, i) {
            r.order = i;
            r.lf = fold(r.l.join(' '));
          });
          records = data;
        })
        .catch(function () {
          loading = null;
          status.textContent = 'Arama dizini yüklenemedi. Sayfayı yenileyip tekrar deneyin.';
        });
    }
    return loading;
  }

  function score(r, terms) {
    var s = 0;
    for (var i = 0; i < terms.length; i++) {
      var t = terms[i];
      if (r.t.indexOf(t) !== -1) s += 3;
      else if (r.lf.indexOf(t) !== -1) s += 2;
      else if (r.b.indexOf(t) !== -1) s += 1;
      else return 0;
    }
    return s || 1;
  }

  function queryString(page) {
    var p = new URLSearchParams();
    if (state.q) p.set('q', state.q);
    if (state.topic) p.set('konu', state.topic);
    if (page > 1) p.set('s', String(page));
    var qs = p.toString();
    return qs ? '?' + qs : location.pathname;
  }

  function itemHtml(r) {
    return '<li class="q-item">' +
      '<h2 class="q-title"><a href="' + esc(root + r.p) + '">' + r.h + '</a></h2>' +
      (r.e ? '<p class="q-excerpt">' + esc(r.e) + '</p>' : '') +
      '<p class="q-meta">' + r.l.map(function (t) { return '<span class="tag">' + esc(t) + '</span>'; }).join('') +
      '<time datetime="' + esc(r.d) + '">' + esc(r.dt) + '</time></p>' +
      '</li>';
  }

  function pagerHtml(current, total) {
    if (total <= 1) return '';
    var step = function (n, label, rel) {
      return n >= 1 && n <= total
        ? '<a class="pager-step" href="' + esc(queryString(n)) + '" data-page="' + n + '" rel="' + rel + '" aria-label="' + (rel === 'prev' ? 'Önceki' : 'Sonraki') + ' sayfa">' + label + '</a>'
        : '<span class="pager-step" aria-disabled="true">' + label + '</span>';
    };
    var nums = pageNumbers(current, total).map(function (n) {
      if (n === null) return '<span class="pager-gap" aria-hidden="true">…</span>';
      return '<a class="pager-num" href="' + esc(queryString(n)) + '" data-page="' + n + '"' +
        (n === current ? ' aria-current="page"' : ' aria-label="Sayfa ' + n + '"') + '>' + n + '</a>';
    }).join('');
    return step(current - 1, '← <span class="pager-label">Önceki</span>', 'prev') + '<span class="pager-nums">' + nums + '</span>' + step(current + 1, '<span class="pager-label">Sonraki</span> →', 'next');
  }

  function syncChips() {
    chips.forEach(function (c) {
      c.setAttribute('aria-pressed', String(c.getAttribute('data-topic') === state.topic));
    });
  }

  function render() {
    syncChips();
    history.replaceState(null, '', queryString(state.page));

    var active = state.q.trim() || state.topic;
    if (featured) featured.hidden = !!active;
    if (!active) {
      browse.hidden = false;
      results.hidden = true;
      status.textContent = defaultStatus;
      return;
    }
    if (!records) {
      status.textContent = 'Aranıyor…';
      load().then(function () { if (records) render(); });
      return;
    }

    var terms = fold(state.q).split(/[\s,.;:!?()"']+/).filter(Boolean);
    var matches = [];
    records.forEach(function (r) {
      if (state.topic && r.l.indexOf(state.topic) === -1) return;
      var s = score(r, terms);
      if (s) { r.score = s; matches.push(r); }
    });
    matches.sort(function (a, b) { return (terms.length ? b.score - a.score : 0) || a.order - b.order; });

    var total = Math.max(1, Math.ceil(matches.length / PAGE_SIZE));
    if (state.page > total) state.page = total;
    var slice = matches.slice((state.page - 1) * PAGE_SIZE, state.page * PAGE_SIZE);

    browse.hidden = true;
    results.hidden = false;
    resultList.innerHTML = slice.map(itemHtml).join('');
    resultPager.innerHTML = pagerHtml(state.page, total);
    resultPager.hidden = total <= 1;
    empty.hidden = matches.length !== 0;
    if (emptyAsk && askBase) {
      emptyAsk.setAttribute('href', state.q ? askBase + '&title=' + encodeURIComponent(state.q) : askBase);
    }

    var label = matches.length + ' sonuç';
    if (state.topic) label += ' · ' + state.topic;
    if (total > 1) label += ' · Sayfa ' + state.page + ' / ' + total;
    status.textContent = label;
    history.replaceState(null, '', queryString(state.page));
  }

  input.addEventListener('focus', load);
  input.addEventListener('input', function () {
    state.q = input.value;
    state.page = 1;
    render();
  });

  input.form.addEventListener('submit', function (e) {
    e.preventDefault();
    var first = results.hidden ? null : resultList.querySelector('a');
    if (first) first.focus();
  });

  input.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && input.value) {
      e.preventDefault();
      input.value = '';
      state.q = '';
      state.page = 1;
      render();
    }
  });

  chips.forEach(function (c) {
    c.addEventListener('pointerenter', load);
    c.addEventListener('click', function () {
      var t = c.getAttribute('data-topic');
      state.topic = state.topic === t ? '' : t;
      state.page = 1;
      render();
    });
  });

  resultPager.addEventListener('click', function (e) {
    var a = e.target.closest('a[data-page]');
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    state.page = parseInt(a.getAttribute('data-page'), 10) || 1;
    render();
    var finder = document.querySelector('.finder');
    var top = status.getBoundingClientRect().top + window.scrollY - (finder ? finder.offsetHeight : 0) - 8;
    if (window.scrollY > top) window.scrollTo(0, top);
    var first = resultList.querySelector('a');
    if (first) first.focus({ preventScroll: true });
  });

  document.addEventListener('keydown', function (e) {
    if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
    var el = document.activeElement;
    var tag = el && el.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (el && el.isContentEditable)) return;
    e.preventDefault();
    input.focus();
    input.select();
  });

  if (state.q || state.topic) render();
})();

// Ana sayfa: istemci tarafı arama ve konu filtresi.
(function () {
  'use strict';

  var dataEl = document.getElementById('search-data');
  var list = document.getElementById('list');
  if (!dataEl || !list) return;

  var TR_MAP = { 'ı': 'i', 'İ': 'i', 'ğ': 'g', 'Ğ': 'g', 'ş': 's', 'Ş': 's', 'ç': 'c', 'Ç': 'c', 'ö': 'o', 'Ö': 'o', 'ü': 'u', 'Ü': 'u' };

  // scripts/build.mjs içindeki fold() ile aynı olmalı.
  function fold(s) {
    return String(s)
      .replace(/[ıİğĞşŞçÇöÖüÜ]/g, function (c) { return TR_MAP[c]; })
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase();
  }

  var input = document.getElementById('q');
  var status = document.getElementById('status');
  var empty = document.getElementById('empty');
  var emptyAsk = document.getElementById('empty-ask');
  var chips = Array.prototype.slice.call(document.querySelectorAll('.chip'));
  var askBase = emptyAsk ? emptyAsk.getAttribute('href') : '';

  var records = JSON.parse(dataEl.textContent);
  var byNumber = {};
  Array.prototype.forEach.call(list.children, function (li) { byNumber[li.getAttribute('data-n')] = li; });
  records.forEach(function (r, i) {
    r.el = byNumber[String(r.n)];
    r.order = i;
    r.lf = fold(r.l.join(' '));
  });

  var params = new URLSearchParams(location.search);
  var state = { q: params.get('q') || '', topic: params.get('konu') || '' };
  if (state.topic && !chips.some(function (c) { return c.getAttribute('data-topic') === state.topic; })) state.topic = '';
  input.value = state.q;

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

  function apply() {
    var terms = fold(state.q).split(/[\s,.;:!?()"']+/).filter(Boolean);
    var shown = [];
    records.forEach(function (r) {
      var inTopic = !state.topic || r.l.indexOf(state.topic) !== -1;
      var s = inTopic ? score(r, terms) : 0;
      r.score = s;
      r.el.hidden = s === 0;
      if (s) shown.push(r);
    });

    if (terms.length) shown.sort(function (a, b) { return b.score - a.score || a.order - b.order; });
    else shown.sort(function (a, b) { return a.order - b.order; });
    shown.forEach(function (r) { list.appendChild(r.el); });

    chips.forEach(function (c) {
      c.setAttribute('aria-pressed', String(c.getAttribute('data-topic') === state.topic));
    });

    var n = shown.length;
    var label = n + (terms.length || state.topic ? ' sonuç' : ' soru');
    if (state.topic) label += ' · ' + state.topic;
    status.textContent = label;

    empty.hidden = n !== 0;
    if (emptyAsk && askBase) {
      emptyAsk.setAttribute('href', state.q ? askBase + '&title=' + encodeURIComponent(state.q) : askBase);
    }

    var p = new URLSearchParams();
    if (state.q) p.set('q', state.q);
    if (state.topic) p.set('konu', state.topic);
    var qs = p.toString();
    history.replaceState(null, '', qs ? '?' + qs : location.pathname);
  }

  input.addEventListener('input', function () {
    state.q = input.value;
    apply();
  });

  input.form.addEventListener('submit', function (e) {
    e.preventDefault();
    var first = list.querySelector('li:not([hidden]) a');
    if (first && state.q) first.focus();
  });

  input.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && input.value) {
      e.preventDefault();
      input.value = '';
      state.q = '';
      apply();
    }
  });

  chips.forEach(function (c) {
    c.addEventListener('click', function () {
      var t = c.getAttribute('data-topic');
      state.topic = state.topic === t ? '' : t;
      apply();
    });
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

  if (state.q || state.topic) apply();
})();

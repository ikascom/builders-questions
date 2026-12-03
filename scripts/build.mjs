#!/usr/bin/env node
// GitHub Discussions (Q&A) -> statik site (dist/).
//
// Ortam değişkenleri:
//   GITHUB_TOKEN       Discussions okuma yetkili token (zorunlu, --offline hariç)
//   GITHUB_REPOSITORY  owner/repo (varsayılan: ikascom/builders-questions)
//   QA_CATEGORY        Gösterilecek kategori slug'ı (varsayılan: q-a)
//   SITE_URL           Yayın adresi (ör. https://ikascom.github.io/builders-questions/).
//                      Verilirse canonical, sitemap.xml ve 404 sayfası için kullanılır.
//
// Bayraklar:
//   --offline          GitHub'a gitmeden .cache/discussions.json'dan üretir.

import { mkdir, readFile, rm, writeFile, copyFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Marked } from 'marked';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const CACHE = path.join(ROOT, '.cache', 'discussions.json');

const REPO = process.env.GITHUB_REPOSITORY || 'ikascom/builders-questions';
const CATEGORY = process.env.QA_CATEGORY || 'q-a';
const SITE_URL = normalizeSiteUrl(process.env.SITE_URL);
const OFFLINE = process.argv.includes('--offline');

const REPO_URL = `https://github.com/${REPO}`;
const NEW_QUESTION_URL = `${REPO_URL}/discussions/new?category=${encodeURIComponent(CATEGORY)}`;
const SITE_NAME = 'ikas Builders Soruları';

// GitHub'ın her repoya eklediği varsayılan etiketler konu sayılmaz.
const DEFAULT_LABELS = new Set([
  'bug', 'documentation', 'duplicate', 'enhancement', 'good first issue',
  'help wanted', 'invalid', 'question', 'wontfix',
]);
const LAST_TOPIC = 'Diğer';

// ---------------------------------------------------------------------------
// Veri

const QUERY = `
query($owner: String!, $name: String!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    labels(first: 100) { nodes { name description } }
    discussions(first: 50, after: $cursor, orderBy: { field: CREATED_AT, direction: DESC }) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number title body url createdAt updatedAt
        category { slug }
        labels(first: 20) { nodes { name } }
        answer { body url createdAt updatedAt }
      }
    }
  }
}`;

async function fetchFromGitHub() {
  const token = process.env.GITHUB_TOKEN;
  if (!token) {
    throw new Error('GITHUB_TOKEN tanımlı değil. Örnek: GITHUB_TOKEN=$(gh auth token) npm run build');
  }
  const [owner, name] = REPO.split('/');
  const discussions = [];
  let labels = [];
  let cursor = null;
  do {
    const res = await fetch('https://api.github.com/graphql', {
      method: 'POST',
      headers: {
        authorization: `bearer ${token}`,
        'content-type': 'application/json',
        'user-agent': 'builders-questions-site-build',
      },
      body: JSON.stringify({ query: QUERY, variables: { owner, name, cursor } }),
    });
    if (!res.ok) throw new Error(`GitHub GraphQL ${res.status}: ${await res.text()}`);
    const json = await res.json();
    if (json.errors?.length) throw new Error(`GitHub GraphQL: ${JSON.stringify(json.errors)}`);
    const repo = json.data.repository;
    if (!repo) throw new Error(`${REPO} bulunamadı ya da token erişemiyor.`);
    if (!cursor) labels = repo.labels.nodes;
    discussions.push(...repo.discussions.nodes);
    cursor = repo.discussions.pageInfo.hasNextPage ? repo.discussions.pageInfo.endCursor : null;
  } while (cursor);
  return { fetchedAt: new Date().toISOString(), labels, discussions };
}

async function loadData() {
  if (OFFLINE) return JSON.parse(await readFile(CACHE, 'utf8'));
  const data = await fetchFromGitHub();
  await mkdir(path.dirname(CACHE), { recursive: true });
  await writeFile(CACHE, JSON.stringify(data, null, 2));
  return data;
}

// ---------------------------------------------------------------------------
// Yardımcılar

const TR_MAP = { ı: 'i', İ: 'i', ğ: 'g', Ğ: 'g', ş: 's', Ş: 's', ç: 'c', Ç: 'c', ö: 'o', Ö: 'o', ü: 'u', Ü: 'u' };

// Arama için: Türkçe karakterleri ve aksanları sadeleştirip küçük harfe çevirir.
// src/app.js içindeki fold() ile aynı olmalı.
function fold(s) {
  return String(s)
    .replace(/[ıİğĞşŞçÇöÖüÜ]/g, (c) => TR_MAP[c])
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();
}

function slugify(s, max = 60) {
  const slug = fold(s).replace(/['’‘]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (slug.length <= max) return slug;
  const cut = slug.slice(0, max);
  return cut.slice(0, cut.lastIndexOf('-') > 20 ? cut.lastIndexOf('-') : max).replace(/-+$/, '');
}

function esc(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Başlıklardaki `kod` parçaları <code> olarak gösterilir.
function titleHtml(title) {
  return esc(title).replace(/`([^`]+)`/g, '<code>$1</code>');
}

function stripHtml(html) {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function excerpt(text, max = 170) {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  return cut.slice(0, cut.lastIndexOf(' ') > 80 ? cut.lastIndexOf(' ') : max).replace(/[\s,.;:–-]+$/, '') + '…';
}

const dateFmt = new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Istanbul' });
const fmtDate = (iso) => dateFmt.format(new Date(iso));

function normalizeSiteUrl(url) {
  if (!url) return '';
  return url.endsWith('/') ? url : `${url}/`;
}

function hashOf(s) {
  return createHash('sha256').update(s).digest('hex').slice(0, 10);
}

// ---------------------------------------------------------------------------
// Markdown

const SAFE_URL = /^(https?:|mailto:|#|\/|\.{0,2}\/)/i;

const md = new Marked({ gfm: true, breaks: true });
md.use({
  renderer: {
    // Ham HTML çalıştırılmaz, metin olarak gösterilir.
    html({ text }) {
      return esc(text);
    },
    // Başlıklar sayfa hiyerarşisini bozmasın: # -> h3.
    heading({ tokens, depth }) {
      const level = Math.min(depth + 2, 6);
      return `<h${level}>${this.parser.parseInline(tokens)}</h${level}>\n`;
    },
    link({ href, title, tokens }) {
      const text = this.parser.parseInline(tokens);
      if (!SAFE_URL.test(href)) return text;
      const external = /^https?:/i.test(href);
      const attrs = [`href="${esc(href)}"`];
      if (title) attrs.push(`title="${esc(title)}"`);
      if (external) attrs.push('rel="noopener noreferrer"');
      return `<a ${attrs.join(' ')}>${text}</a>`;
    },
    image({ href, title, text }) {
      if (!/^https?:/i.test(href)) return esc(text);
      const t = title ? ` title="${esc(title)}"` : '';
      return `<img src="${esc(href)}" alt="${esc(text)}"${t} loading="lazy" decoding="async">`;
    },
  },
});

function renderMarkdown(src) {
  return md.parse(String(src || '').replace(/\r\n?/g, '\n')).trim();
}

// ---------------------------------------------------------------------------
// Şablonlar

const ICON_CHECK = '<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16"><path fill="currentColor" d="M13.78 4.22a.75.75 0 0 1 0 1.06l-7.25 7.25a.75.75 0 0 1-1.06 0L2.22 9.28a.75.75 0 1 1 1.06-1.06L6 10.94l6.72-6.72a.75.75 0 0 1 1.06 0Z"/></svg>';
const ICON_GITHUB = '<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16"><path fill="currentColor" d="M8 0c4.42 0 8 3.58 8 8a8.01 8.01 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z"/></svg>';
const ICON_SEARCH = '<svg aria-hidden="true" viewBox="0 0 16 16" width="18" height="18"><path fill="currentColor" d="M10.68 11.74a6 6 0 1 1 1.06-1.06l3.04 3.04a.75.75 0 1 1-1.06 1.06l-3.04-3.04ZM11.5 7a4.5 4.5 0 1 0-9 0 4.5 4.5 0 0 0 9 0Z"/></svg>';
const FAVICON = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%231f2328'/%3E%3Ctext x='16' y='23' font-family='system-ui,sans-serif' font-size='20' font-weight='700' text-anchor='middle' fill='%23fff'%3E%3F%3C/text%3E%3C/svg%3E";

function layout({ title, description, root, canonicalPath, body, assets, bodyClass = '', baseHref = '' }) {
  const fullTitle = title ? `${title} · ${SITE_NAME}` : SITE_NAME;
  const canonical = SITE_URL && canonicalPath != null ? SITE_URL + canonicalPath : '';
  return `<!doctype html>
<html lang="tr" class="no-js">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${baseHref ? `<base href="${esc(baseHref)}">\n` : ''}<title>${esc(fullTitle)}</title>
<meta name="description" content="${esc(description)}">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#111317" media="(prefers-color-scheme: dark)">
${canonical ? `<link rel="canonical" href="${esc(canonical)}">\n` : ''}<meta property="og:type" content="website">
<meta property="og:site_name" content="${esc(SITE_NAME)}">
<meta property="og:title" content="${esc(title || SITE_NAME)}">
<meta property="og:description" content="${esc(description)}">
${canonical ? `<meta property="og:url" content="${esc(canonical)}">\n` : ''}<link rel="icon" href="${FAVICON}">
<link rel="stylesheet" href="${root}assets/style.css?v=${assets.css}">
<script>document.documentElement.classList.replace('no-js','js')</script>
</head>
<body${bodyClass ? ` class="${bodyClass}"` : ''}>
<a class="skip-link" href="#main">İçeriğe geç</a>
<header class="site-header">
  <div class="wrap header-inner">
    <a class="brand" href="${root || './'}"><span class="brand-mark" aria-hidden="true">?</span><span>ikas Builders <span class="brand-sub">Soru &amp; Yanıt</span></span></a>
    <a class="btn btn-small" href="${esc(NEW_QUESTION_URL)}">Soru sor</a>
  </div>
</header>
${body}
<footer class="site-footer">
  <div class="wrap">
    <p>Bu sayfalar <a href="${esc(REPO_URL)}/discussions">GitHub Discussions</a>'taki yanıtlanmış sorulardan otomatik üretilir. Yeni bir sorunuz varsa <a href="${esc(NEW_QUESTION_URL)}">Q&amp;A kategorisinde sorun</a>.</p>
  </div>
</footer>
</body>
</html>
`;
}

function topicLink(root, topic) {
  return `${root}?konu=${encodeURIComponent(topic)}`;
}

function renderHome(questions, topics, assets) {
  const searchData = questions.map((q) => ({
    n: q.number,
    t: fold(q.title),
    b: fold(`${q.bodyText} ${q.answerText}`),
    l: q.topics,
  }));
  const json = JSON.stringify(searchData).replace(/</g, '\\u003c');

  const items = questions.map((q) => `
      <li class="q-item" data-n="${q.number}">
        <h2 class="q-title"><a href="${q.path}">${titleHtml(q.rawTitle)}</a></h2>
        ${q.excerpt ? `<p class="q-excerpt">${esc(q.excerpt)}</p>` : ''}
        <p class="q-meta">${q.topics.map((t) => `<span class="tag">${esc(t)}</span>`).join('')}<time datetime="${q.createdAt}">${fmtDate(q.createdAt)}</time></p>
      </li>`).join('');

  const chips = [`<button type="button" class="chip" data-topic="" aria-pressed="true">Tümü <span class="chip-count">${questions.length}</span></button>`]
    .concat(topics.map((t) => `<button type="button" class="chip" data-topic="${esc(t.name)}" aria-pressed="false"${t.description ? ` title="${esc(t.description)}"` : ''}>${esc(t.name)} <span class="chip-count">${t.count}</span></button>`))
    .join('\n        ');

  const body = `
<main id="main" class="wrap">
  <section class="intro">
    <h1>ikas geliştirici soruları</h1>
    <p>ikas Admin API, Studio, tema, uygulama ve webhook konularında sorulmuş ve yanıtlanmış sorular. Aradığınızı bulamazsanız <a href="${esc(NEW_QUESTION_URL)}">GitHub'da sorun</a>.</p>
  </section>

  <div class="finder needs-js">
    <form class="search" role="search" action="./" method="get">
      <label for="q" class="visually-hidden">Sorularda ara</label>
      <span class="search-icon">${ICON_SEARCH}</span>
      <input id="q" name="q" type="search" placeholder="Ara: webhook, OAuth, createBlog…" autocomplete="off" spellcheck="false" enterkeyhint="search">
      <kbd class="search-kbd" aria-hidden="true">/</kbd>
    </form>
    <div class="topics" role="group" aria-label="Konuya göre filtrele">
        ${chips}
    </div>
  </div>

  <p id="status" class="status" role="status" aria-live="polite">${questions.length} soru</p>

  <ol id="list" class="q-list" role="list">${items}
  </ol>

  <div id="empty" class="empty" hidden>
    <p><strong>Sonuç bulunamadı.</strong> Farklı bir kelime deneyin ya da sorunuzu toplulukla paylaşın.</p>
    <a id="empty-ask" class="btn" href="${esc(NEW_QUESTION_URL)}">${ICON_GITHUB} GitHub'da soru sor</a>
  </div>
</main>
<script type="application/json" id="search-data">${json}</script>
<script src="assets/app.js?v=${assets.js}" defer></script>`;

  return layout({
    title: '',
    description: 'ikas geliştiricileri ve partnerleri için yanıtlanmış sorular: Admin API, Studio, tema yayınlama, uygulama, OAuth ve webhook.',
    root: '',
    canonicalPath: '',
    body,
    assets,
    bodyClass: 'page-home',
  });
}

function renderQuestion(q, related, assets) {
  const root = '../../';
  const askUrl = NEW_QUESTION_URL;
  const body = `
<main id="main" class="wrap">
  <nav class="crumbs" aria-label="Gezinti"><a href="${root}">← Tüm sorular</a></nav>
  <article class="question">
    <header class="q-head">
      ${q.topics.length ? `<p class="q-topics">${q.topics.map((t) => `<a class="tag" href="${topicLink(root, t)}">${esc(t)}</a>`).join('')}</p>` : ''}
      <h1>${titleHtml(q.rawTitle)}</h1>
      <p class="q-meta"><time datetime="${q.createdAt}">${fmtDate(q.createdAt)}</time> tarihinde soruldu</p>
    </header>

    ${q.bodyHtml ? `<section class="context" aria-labelledby="ctx-h">
      <h2 id="ctx-h" class="section-label">Soru</h2>
      <div class="prose">${q.bodyHtml}</div>
    </section>` : ''}

    <section class="answer" aria-labelledby="ans-h">
      <h2 id="ans-h" class="section-label answer-label">${ICON_CHECK} Kabul edilen yanıt</h2>
      <div class="prose">${q.answerHtml}</div>
    </section>

    <div class="actions">
      <a class="btn" href="${esc(q.url)}">${ICON_GITHUB} GitHub'da gör</a>
      <a class="btn btn-ghost" href="${esc(askUrl)}">Yeni soru sor</a>
    </div>
    <p class="hint">Yanıt eksik ya da güncel değil mi? <a href="${esc(q.url)}">GitHub'daki tartışmaya</a> yorum yazın.</p>
  </article>

  ${related.length ? `<aside class="related" aria-labelledby="rel-h">
    <h2 id="rel-h">Aynı konudaki sorular</h2>
    <ul role="list">
      ${related.map((r) => `<li><a href="${root}${r.path}">${titleHtml(r.rawTitle)}</a></li>`).join('\n      ')}
    </ul>
  </aside>` : ''}
</main>`;

  return layout({
    title: q.title,
    description: excerpt(q.answerText || q.bodyText, 155),
    root,
    canonicalPath: q.path,
    body,
    assets,
    bodyClass: 'page-question',
  });
}

function renderRedirect(target) {
  return `<!doctype html>
<html lang="tr">
<head>
<meta charset="utf-8">
<title>Yönlendiriliyor…</title>
<meta name="robots" content="noindex">
<link rel="canonical" href="${esc(target)}">
<meta http-equiv="refresh" content="0; url=${esc(target)}">
</head>
<body><p><a href="${esc(target)}">Soruya git</a></p></body>
</html>
`;
}

function render404(assets) {
  const base = SITE_URL ? new URL(SITE_URL).pathname : '/';
  const body = `
<main id="main" class="wrap">
  <section class="intro">
    <h1>Sayfa bulunamadı</h1>
    <p>Aradığınız soru taşınmış ya da kaldırılmış olabilir. <a href="./">Tüm sorulara</a> göz atın ya da <a href="${esc(NEW_QUESTION_URL)}">GitHub'da sorun</a>.</p>
  </section>
</main>`;
  return layout({ title: 'Sayfa bulunamadı', description: 'Sayfa bulunamadı.', root: '', canonicalPath: null, body, assets, baseHref: base });
}

function renderSitemap(questions) {
  const urls = [''].concat(questions.map((q) => q.path));
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((u) => `  <url><loc>${esc(SITE_URL + u)}</loc></url>`).join('\n')}
</urlset>
`;
}

// ---------------------------------------------------------------------------
// Ana akış

async function write(rel, content) {
  const file = path.join(DIST, rel);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);
}

async function main() {
  const data = await loadData();
  const labelInfo = new Map(data.labels.map((l) => [l.name, l]));

  const questions = data.discussions
    .filter((d) => d.category?.slug === CATEGORY && d.answer)
    .map((d) => {
      const bodyHtml = renderMarkdown(d.body);
      const answerHtml = renderMarkdown(d.answer.body);
      const bodyText = stripHtml(bodyHtml);
      const answerText = stripHtml(answerHtml);
      const slug = slugify(d.title.replace(/`/g, ''));
      return {
        number: d.number,
        rawTitle: d.title.trim(),
        title: d.title.replace(/`/g, '').trim(),
        url: d.url,
        createdAt: d.createdAt,
        topics: d.labels.nodes.map((l) => l.name).filter((n) => !DEFAULT_LABELS.has(n)),
        bodyHtml,
        answerHtml,
        bodyText,
        answerText,
        excerpt: excerpt(bodyText || answerText),
        path: `q/${d.number}${slug ? `-${slug}` : ''}/`,
      };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  // Konular: repo etiket sırası korunur, "Diğer" sona alınır.
  const counts = new Map();
  for (const q of questions) for (const t of q.topics) counts.set(t, (counts.get(t) || 0) + 1);
  const labelOrder = data.labels.map((l) => l.name);
  const topics = [...counts.keys()]
    .sort((a, b) => {
      if (a === LAST_TOPIC) return 1;
      if (b === LAST_TOPIC) return -1;
      const ia = labelOrder.indexOf(a), ib = labelOrder.indexOf(b);
      return (ia < 0 ? 1e9 : ia) - (ib < 0 ? 1e9 : ib) || a.localeCompare(b, 'tr');
    })
    .map((name) => ({ name, count: counts.get(name), description: labelInfo.get(name)?.description || '' }));

  const css = await readFile(path.join(ROOT, 'src', 'style.css'), 'utf8');
  const js = await readFile(path.join(ROOT, 'src', 'app.js'), 'utf8');
  const assets = { css: hashOf(css), js: hashOf(js) };

  await rm(DIST, { recursive: true, force: true });
  await mkdir(DIST, { recursive: true });
  await write('.nojekyll', '');
  await write('assets/style.css', css);
  await write('assets/app.js', js);
  await write('index.html', renderHome(questions, topics, assets));
  await write('404.html', render404(assets));

  for (const q of questions) {
    const related = questions
      .filter((o) => o !== q && o.topics.some((t) => q.topics.includes(t)))
      .slice(0, 5);
    await write(`${q.path}index.html`, renderQuestion(q, related, assets));
    // Başlık değişse bile çalışan kısa adres: q/<numara>/
    if (q.path !== `q/${q.number}/`) {
      await write(`q/${q.number}/index.html`, renderRedirect(`../../${q.path}`));
    }
  }

  if (SITE_URL) {
    await write('sitemap.xml', renderSitemap(questions));
    await write('robots.txt', `User-agent: *\nAllow: /\nSitemap: ${SITE_URL}sitemap.xml\n`);
  }

  const skipped = data.discussions.length - questions.length;
  console.log(`${questions.length} soru yazıldı (${skipped} tartışma atlandı: Q&A değil ya da kabul edilmiş yanıtı yok) -> ${path.relative(ROOT, DIST)}/`);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});

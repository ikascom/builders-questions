#!/usr/bin/env node
// GitHub Discussions (Soru-Cevap kategorisi) -> statik site (dist/).
//
// Ortam değişkenleri:
//   GITHUB_TOKEN       Discussions okuma yetkili token (zorunlu, --offline hariç)
//   GITHUB_REPOSITORY  owner/repo (varsayılan: ikascom/builders-questions)
//   QA_CATEGORY        Gösterilecek kategori slug'ı (varsayılan: soru-cevap). Kategori bulunamazsa
//                      ya da hiç soru çıkmazsa derleme hata verir; boş site yayınlanmaz.
//   SITE_URL           Yayın adresi (ör. https://ikascom.github.io/builders-questions/).
//                      Verilirse canonical, sitemap.xml ve 404 sayfası için kullanılır.
//
// Güvenlik: tartışma içeriği (başlık, gövde, yanıt, etiket) güvenilmeyen kullanıcı girdisidir.
//   - Markdown'daki ham HTML metin olarak kaçışlanır, üretilen HTML ayrıca sanitize-html ile
//     izin listesine göre temizlenir (sanitizeProse).
//   - Yalnızca repo sahibi/üyesi/katkıcısının yazdığı kabul edilmiş yanıtlar yayınlanır;
//     soru sahibi kendi yorumunu "yanıt" seçerek siteye içerik koyamaz.
//   - Her sayfada sıkı Content-Security-Policy vardır; satır içi stil/betik yoktur
//     (tema betiği hash ile izinlidir).
//
// Bayraklar:
//   --offline          GitHub'a gitmeden .cache/discussions.json'dan üretir.
//   --data <dosya>     GitHub yerine verilen JSON dosyasından üretir (testler için; --offline gibi).
//   --out <klasör>     dist/ yerine bu klasöre yazar (testler için).

import { cp, mkdir, readFile, rm, writeFile, copyFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Marked } from 'marked';
import sanitizeHtml from 'sanitize-html';
import { highlight, languageOf } from './highlight.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argValue = (flag) => {
  const i = process.argv.indexOf(flag);
  return i > 0 && process.argv[i + 1] ? path.resolve(process.argv[i + 1]) : '';
};
const DIST = argValue('--out') || path.join(ROOT, 'dist');
const DATA_FILE = argValue('--data');
const CACHE = path.join(ROOT, '.cache', 'discussions.json');

const REPO = process.env.GITHUB_REPOSITORY || 'ikascom/builders-questions';
const CATEGORY = process.env.QA_CATEGORY || 'soru-cevap';
// Bağlantı metinlerinde kullanılan kategori adı; veride kategori listesi varsa oradan alınır.
let CATEGORY_NAME = 'Soru-Cevap';
const SITE_URL = normalizeSiteUrl(process.env.SITE_URL);
const OFFLINE = process.argv.includes('--offline');

const REPO_URL = `https://github.com/${REPO}`;
const NEW_QUESTION_URL = `${REPO_URL}/discussions/new?category=${encodeURIComponent(CATEGORY)}`;

// İçerikteki bu reponun tartışma bağlantıları sitenin kendi soru sayfalarına çevrilir (repoLink).
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const REPO_DISCUSSION_LINK = new RegExp(`^https?://(?:www\\.)?github\\.com/${escapeRe(REPO)}/discussions/(\\d+)(?:[/?#]|$)`, 'i');
const SITE_NAME = 'ikas Builders Soruları';

// GitHub'ın her repoya eklediği varsayılan etiketler konu sayılmaz.
const DEFAULT_LABELS = new Set([
  'bug', 'documentation', 'duplicate', 'enhancement', 'good first issue',
  'help wanted', 'invalid', 'question', 'wontfix',
]);
const LAST_TOPIC = 'Diğer';

// Yanıtı yayınlanabilecek yazar ilişkileri (GitHub CommentAuthorAssociation).
const TRUSTED_ANSWER_AUTHORS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);

// ---------------------------------------------------------------------------
// Veri

const QUERY = `
query($owner: String!, $name: String!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    labels(first: 100) { nodes { name description } }
    discussionCategories(first: 50) { nodes { name slug } }
    discussions(first: 50, after: $cursor, orderBy: { field: CREATED_AT, direction: DESC }) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number title body url createdAt updatedAt
        category { slug }
        labels(first: 20) { nodes { name } }
        answer { body createdAt updatedAt authorAssociation }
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
  let categories = [];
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
    if (!cursor) {
      labels = repo.labels.nodes;
      categories = repo.discussionCategories.nodes;
    }
    discussions.push(...repo.discussions.nodes);
    cursor = repo.discussions.pageInfo.hasNextPage ? repo.discussions.pageInfo.endCursor : null;
  } while (cursor);
  return { fetchedAt: new Date().toISOString(), labels, categories, discussions };
}

async function loadData() {
  if (DATA_FILE) return JSON.parse(await readFile(DATA_FILE, 'utf8'));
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
    .replace(/<figcaption[\s\S]*?<\/figcaption>/g, ' ')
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

// JSON'u HTML içine ya da ayrı dosyaya güvenle koymak için: <, >, &, U+2028/2029 kaçışlanır
// (ör. başlıktaki </script> hiçbir bağlamda etiketi kapatamaz).
export function safeJson(value) {
  return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

// Tartışma adresi yalnızca bu reponun tartışma adresi olabilir; değilse numaradan üretilir.
function discussionUrl(url, number) {
  const prefix = `${REPO_URL}/discussions/`;
  return typeof url === 'string' && url.startsWith(prefix) && /^\d+$/.test(url.slice(prefix.length))
    ? url
    : `${prefix}${number}`;
}

// GitHub'ın ISO 8601 tarihleri olduğu gibi kullanılır; başka bir değer derlemeyi durdurur.
function isoDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:\d{2})$/.test(value) || Number.isNaN(Date.parse(value))) {
    throw new Error(`Geçersiz tarih: ${value}`);
  }
  return value;
}

// ---------------------------------------------------------------------------
// Markdown

// Markdown bağlantıları: http(s), mailto, sayfa içi (#) ve göreli yollar. "//host" ve "/\host"
// (protokole göreli, başka siteye gider) ile javascript:/data:/vbscript: vb. bağlantı olmaz.
const SAFE_HREF = /^(?:https?:\/\/|mailto:|#|\.{0,2}\/(?![\/\\]))/i;
const SAFE_IMG = /^https:\/\//i;
const LINK_REL = 'noopener noreferrer nofollow';

// Kod blokları sanitize-html'den geçmez (düğme ve SVG içerir): yerlerine tahmin edilemez bir
// yer tutucu konur, temizlikten sonra derleyicinin ürettiği (tamamı kaçışlanmış) blokla değiştirilir.
const CODE_NONCE = createHash('sha256').update(`${process.pid}:${Date.now()}:${Math.random()}`).digest('hex').slice(0, 16);
let codeBlocks = [];

// Soru numarası -> sitedeki yol (q/12-slug/). Soru sayfaları kökün iki altında olduğundan '../../' eklenir.
let questionPaths = new Map();

// Sitede karşılığı olan bir tartışmanın bağlantısıysa sitedeki göreli yolu döner, değilse undefined
// (bağlantı olduğu gibi kalır: repo public olduğundan GitHub'daki sayfa açılabilir).
export function repoLink(href) {
  const m = REPO_DISCUSSION_LINK.exec(href);
  const target = m && questionPaths.get(Number(m[1]));
  return target ? `../../${target}` : undefined;
}
const hasScheme = (href) => /^[a-z][a-z0-9+.-]*:/i.test(href);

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
    link({ href, title, text: raw, tokens }) {
      let text = this.parser.parseInline(tokens);
      const internal = repoLink(href);
      if (internal !== undefined) {
        const m = REPO_DISCUSSION_LINK.exec(href);
        // Çıplak adres (otomatik bağlantı) ise adres yerine #numara gösterilir.
        if (m && raw === href) text = `#${m[1]}`;
        return `<a href="${esc(internal)}">${text}</a>`;
      }
      if (!SAFE_HREF.test(href)) return text;
      const attrs = [`href="${esc(href)}"`];
      if (title) attrs.push(`title="${esc(title)}"`);
      if (hasScheme(href)) attrs.push(`rel="${LINK_REL}"`);
      return `<a ${attrs.join(' ')}>${text}</a>`;
    },
    image({ href, title, text }) {
      if (!SAFE_IMG.test(href)) return esc(text);
      const t = title ? ` title="${esc(title)}"` : '';
      return `<img src="${esc(href)}" alt="${esc(text)}"${t} loading="lazy" decoding="async">`;
    },
    // Kod blokları: dil etiketi, kopyala düğmesi ve derleme sırasında sözdizimi vurgusu.
    code({ text, lang }) {
      const label = String(lang || '').trim().split(/\s+/)[0].slice(0, 20);
      const known = languageOf(label);
      const cls = known ? ` class="language-${known}"` : '';
      codeBlocks.push(`<figure class="code-block">
<figcaption class="code-head"><span class="code-lang">${label ? esc(label) : 'kod'}</span><button type="button" class="code-copy needs-js" aria-label="Kodu kopyala">${ICON_COPY}${ICON_CHECK}<span class="code-copy-text">Kopyala</span></button></figcaption>
<pre tabindex="0"><code${cls}>${highlight(text.replace(/\n$/, ''), label)}</code></pre>
</figure>`);
      return `<div data-code-block="${CODE_NONCE}-${codeBlocks.length - 1}"></div>\n`;
    },
  },
});

// Markdown çıktısı için izin listesi. Betik, stil, iframe, form vb. hiçbir etiket; on* ya da
// style özniteliği; javascript:/data:/vbscript: adresi geçmez. Görseller yalnızca https.
const PROSE_POLICY = {
  allowedTags: [
    'p', 'br', 'hr', 'h3', 'h4', 'h5', 'h6', 'strong', 'em', 'del', 's', 'code', 'pre', 'blockquote',
    'ul', 'ol', 'li', 'a', 'img', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'input', 'div',
  ],
  allowedAttributes: {
    a: ['href', 'title', 'rel'],
    img: ['src', 'alt', 'title', 'loading', 'decoding'],
    ol: ['start'],
    th: ['align'],
    td: ['align'],
    input: ['type', 'checked', 'disabled'],
    div: ['data-code-block'],
  },
  allowedClasses: {},
  allowedSchemes: ['http', 'https', 'mailto'],
  allowedSchemesByTag: { img: ['https'] },
  allowedSchemesAppliedToAttributes: ['href', 'src'],
  allowProtocolRelative: false,
  disallowedTagsMode: 'discard',
  transformTags: {
    a(tagName, attribs) {
      const href = attribs.href || '';
      const out = { ...attribs };
      if (href && !SAFE_HREF.test(href)) delete out.href;
      if (out.href && hasScheme(out.href)) out.rel = LINK_REL;
      else delete out.rel;
      return { tagName, attribs: out };
    },
    img(tagName, attribs) {
      const out = { alt: attribs.alt || '', loading: 'lazy', decoding: 'async' };
      if (SAFE_IMG.test(attribs.src || '')) out.src = attribs.src;
      if (attribs.title) out.title = attribs.title;
      return { tagName, attribs: out };
    },
    // Yalnızca GFM görev listesi kutucuğu: işaretlenemez.
    input(tagName, attribs) {
      const out = { type: 'checkbox', disabled: '' };
      if ('checked' in attribs) out.checked = '';
      return { tagName, attribs: out };
    },
    th: alignOnly,
    td: alignOnly,
  },
  exclusiveFilter: (frame) => frame.tag === 'img' && !frame.attribs.src,
};

function alignOnly(tagName, attribs) {
  return { tagName, attribs: /^(left|center|right)$/.test(attribs.align || '') ? { align: attribs.align } : {} };
}

const CODE_PLACEHOLDER = /<div data-code-block="([0-9a-f]{16})-(\d+)"><\/div>/g;

export function sanitizeProse(html, blocks = []) {
  return sanitizeHtml(html, PROSE_POLICY)
    .replace(CODE_PLACEHOLDER, (_, nonce, i) => (nonce === CODE_NONCE ? blocks[Number(i)] ?? '' : ''))
    // Yer tutucu dışında kalan div'ler (olmamalı) atılır.
    .replace(/<\/?div\b[^>]*>/g, '');
}

export function renderMarkdown(src) {
  codeBlocks = [];
  const html = md.parse(String(src || '').replace(/\r\n?/g, '\n')).trim();
  const blocks = codeBlocks;
  codeBlocks = [];
  return sanitizeProse(html, blocks);
}

// ---------------------------------------------------------------------------
// Şablonlar

const PAGE_SIZE = 20;

// src/assets (resmi ikas Builders logoları, Geist yazı tipi) olduğu gibi dist/assets'e kopyalanır.

const ICON_GITHUB = '<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16"><path fill="currentColor" d="M8 0c4.42 0 8 3.58 8 8a8.01 8.01 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z"/></svg>';
const ICON_SEARCH = '<svg aria-hidden="true" viewBox="0 0 16 16" width="18" height="18"><path fill="currentColor" d="M10.68 11.74a6 6 0 1 1 1.06-1.06l3.04 3.04a.75.75 0 1 1-1.06 1.06l-3.04-3.04ZM11.5 7a4.5 4.5 0 1 0-9 0 4.5 4.5 0 0 0 9 0Z"/></svg>';
const ICON_BUILDER = '<svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m8 7-5 5 5 5"/><path d="m16 7 5 5-5 5"/><path d="m13.5 4-3 16"/></svg>';
const ICON_MOON = '<svg class="i-moon" aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M20.5 14.1A8.5 8.5 0 0 1 9.9 3.5a8.5 8.5 0 1 0 10.6 10.6Z"/></svg>';
const ICON_SUN = '<svg class="i-sun" aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6 6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4"/></svg>';
const ICON_COPY = '<svg class="i-copy" aria-hidden="true" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5V3.75c0-.69-.56-1.25-1.25-1.25h-5.5c-.69 0-1.25.56-1.25 1.25v5.5c0 .69.56 1.25 1.25 1.25H5.5"/></svg>';
const ICON_CHECK = '<svg class="i-check" aria-hidden="true" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="m3.5 8.5 3 3 6-7"/></svg>';
const ICON_CARET = '<svg class="count-caret needs-js" aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="m4.5 6.5 3.5 3.5 3.5-3.5"/></svg>';
const ICON_ARROW_UP = '<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M8 13V3M3.5 7.5 8 3l4.5 4.5"/></svg>';
const ICON_ARROW = '<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16"><path fill="currentColor" d="M8.22 2.97a.75.75 0 0 1 1.06 0l4.25 4.25a.75.75 0 0 1 0 1.06l-4.25 4.25a.75.75 0 0 1-1.06-1.06l2.97-2.97H3.75a.75.75 0 0 1 0-1.5h7.44L8.22 4.03a.75.75 0 0 1 0-1.06Z"/></svg>';

// Sayfa açılırken temanın yanıp sönmemesi için <head> içinde çalışan tek satır içi betik.
// CSP'de yalnızca bu betiğin SHA-256 özetine izin verilir; içerik değişirse özet de değişir.
export const THEME_SCRIPT = "(function(d){d.classList.replace('no-js','js');try{var t=localStorage.getItem('theme');if(t==='light'||t==='dark')d.setAttribute('data-theme',t)}catch(e){}})(document.documentElement)";
export const THEME_SCRIPT_HASH = `'sha256-${createHash('sha256').update(THEME_SCRIPT).digest('base64')}'`;

// GitHub Pages başlık ayarlamaya izin vermediği için politika <meta> ile verilir
// (frame-ancestors meta ile çalışmaz). 404 sayfası <base> kullandığı için base-uri 'self' alır.
function cspMeta({ allowBase = false } = {}) {
  const policy = [
    "default-src 'self'",
    `script-src 'self' ${THEME_SCRIPT_HASH}`,
    "style-src 'self'",
    "img-src 'self' https: data:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    `base-uri ${allowBase ? "'self'" : "'none'"}`,
    "form-action 'none'",
  ].join('; ');
  return `<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="referrer" content="strict-origin-when-cross-origin">`;
}

function layout({ title, description, root, canonicalPath, body, assets, bodyClass = '', baseHref = '', extraHead = '' }) {
  const fullTitle = title ? `${title} · ${SITE_NAME}` : SITE_NAME;
  const canonical = SITE_URL && canonicalPath != null ? SITE_URL + canonicalPath : '';
  const a = `${root}assets/`;
  return `<!doctype html>
<html lang="tr" class="no-js">
<head>
<meta charset="utf-8">
${cspMeta({ allowBase: !!baseHref })}
<meta name="viewport" content="width=device-width, initial-scale=1">
<script>${THEME_SCRIPT}</script>
${baseHref ? `<base href="${esc(baseHref)}">\n` : ''}<title>${esc(fullTitle)}</title>
<meta name="description" content="${esc(description)}">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0b0b0e" media="(prefers-color-scheme: dark)">
${canonical ? `<link rel="canonical" href="${esc(canonical)}">\n` : ''}<meta property="og:type" content="website">
<meta property="og:site_name" content="${esc(SITE_NAME)}">
<meta property="og:title" content="${esc(title || SITE_NAME)}">
<meta property="og:description" content="${esc(description)}">
${canonical ? `<meta property="og:url" content="${esc(canonical)}">\n` : ''}<link rel="icon" href="${root}favicon.ico" sizes="any">
<link rel="icon" type="image/png" href="${a}ikas-builders-mark.png">
<link rel="apple-touch-icon" href="${a}ikas-builders-mark.png">
<link rel="preload" href="${a}fonts/geist-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${a}style.css?v=${assets.css}">
${extraHead}</head>
<body${bodyClass ? ` class="${bodyClass}"` : ''} data-root="${root}">
<a class="skip-link" href="#main">İçeriğe geç</a>
<header class="site-header">
  <div class="wrap header-inner">
    <a class="brand" href="${root || './'}">
      <img class="logo logo-light" src="${a}ikas-builders-logo-light.png" alt="ikas Builders" width="1790" height="448">
      <img class="logo logo-dark" src="${a}ikas-builders-logo-dark.png" alt="ikas Builders" width="1790" height="448">
      <span class="brand-sub">Soru &amp; Yanıt</span>
    </a>
    <div class="header-actions">
      <button type="button" id="theme-toggle" class="icon-btn needs-js" aria-label="Temayı değiştir" title="Temayı değiştir">${ICON_MOON}${ICON_SUN}</button>
      <a class="btn btn-small" href="${esc(NEW_QUESTION_URL)}">Soru sor</a>
    </div>
  </div>
</header>
${body}
<footer class="site-footer">
  <div class="wrap">
    <p>Bu sayfalar <a href="${esc(REPO_URL)}/discussions">GitHub Discussions</a>'taki yanıtlanmış sorulardan otomatik üretilir. Yeni bir sorunuz varsa <a href="${esc(NEW_QUESTION_URL)}">${esc(CATEGORY_NAME)} kategorisinde sorun</a>. Dokümantasyon: <a href="https://builders.ikas.com/">builders.ikas.com</a></p>
  </div>
</footer>
<script src="${a}site.js?v=${assets.site}" defer></script>
</body>
</html>
`;
}

function topicLink(root, topic) {
  return esc(`${root}?konu=${encodeURIComponent(topic)}`);
}

function pagePath(n) {
  return n <= 1 ? '' : `sayfa/${n}/`;
}

// Sayfa numaraları: 1 … 4 5 [6] 7 8 … 20
// src/app.js içindeki pageNumbers() ile aynı mantık.
function pageNumbers(current, total) {
  const set = new Set([1, total, current - 1, current, current + 1]);
  if (current <= 3) [2, 3, 4].forEach((n) => set.add(n));
  if (current >= total - 2) [total - 1, total - 2, total - 3].forEach((n) => set.add(n));
  const nums = [...set].filter((n) => n >= 1 && n <= total).sort((a, b) => a - b);
  const out = [];
  nums.forEach((n, i) => {
    if (i && n - nums[i - 1] > 1) out.push(null);
    out.push(n);
  });
  return out;
}

function renderPager(current, total, root) {
  if (total <= 1) return '';
  const href = (n) => (n <= 1 ? root || './' : `${root}${pagePath(n)}`);
  const prev = current > 1
    ? `<a class="pager-step" href="${href(current - 1)}" rel="prev" aria-label="Önceki sayfa">← <span class="pager-label">Önceki</span></a>`
    : '<span class="pager-step" aria-disabled="true">← <span class="pager-label">Önceki</span></span>';
  const next = current < total
    ? `<a class="pager-step" href="${href(current + 1)}" rel="next" aria-label="Sonraki sayfa"><span class="pager-label">Sonraki</span> →</a>`
    : '<span class="pager-step" aria-disabled="true"><span class="pager-label">Sonraki</span> →</span>';
  const nums = pageNumbers(current, total)
    .map((n) => (n === null
      ? '<span class="pager-gap" aria-hidden="true">…</span>'
      : n === current
        ? `<a class="pager-num" href="${href(n)}" aria-current="page">${n}</a>`
        : `<a class="pager-num" href="${href(n)}" aria-label="Sayfa ${n}">${n}</a>`))
    .join('');
  return `<nav class="pager" aria-label="Sayfalar">${prev}<span class="pager-nums">${nums}</span>${next}</nav>`;
}

function renderItem(q, root) {
  return `
      <li class="q-item">
        <h2 class="q-title"><a href="${root}${q.path}">${titleHtml(q.rawTitle)}</a></h2>
        ${q.excerpt ? `<p class="q-excerpt">${esc(q.excerpt)}</p>` : ''}
        <p class="q-meta">${q.topics.map((t) => `<span class="tag">${esc(t)}</span>`).join('')}<time datetime="${esc(q.createdAt)}">${esc(fmtDate(q.createdAt))}</time></p>
      </li>`;
}

function renderFeatured(featured, root) {
  if (!featured.length) return '';
  const items = featured.map((q) => `
      <li><a href="${root}${q.path}">${q.topics[0] ? `<span class="featured-topic">${esc(q.topics[0])}</span>` : ''}<span class="featured-title">${titleHtml(q.rawTitle)}</span></a></li>`).join('');
  return `
  <section id="featured" class="featured" aria-labelledby="featured-h">
    <h2 id="featured-h">Öne çıkan sorular</h2>
    <ul role="list">${items}
    </ul>
  </section>
`;
}

// Konu dağılımı: soru sayısına göre sıralı konular.
function rankTopics(topics) {
  return topics
    .map((t, i) => ({ ...t, i }))
    .filter((t) => t.count > 0)
    .sort((a, b) => b.count - a.count || a.i - b.i);
}

// Dağılım çubuklarının oranları. CSP satır içi style özniteliğine izin vermediği için
// derleme sırasında sınıf olarak üretilip style.css'in sonuna eklenir.
function countCss(ranked) {
  const max = ranked.length ? ranked[0].count : 1;
  // Çubuk tek renkli bir doku: en büyük konu lime, diğerleri giderek silikleşen nötr ton.
  const opacity = (r) => (0.42 - (0.28 * (r - 1)) / Math.max(1, ranked.length - 2)).toFixed(2);
  const rules = ranked.map((t, r) => [
    `.count-bar .seg-${r} { flex-grow: ${Number(t.count)};${r ? ` --o: ${opacity(r)};` : ''} }`,
    `.tp-bar .seg-${r} { width: ${Math.max(3, Math.round((t.count / max) * 100))}%; }`,
  ].join('\n'));
  return rules.length ? `\n/* Derleme sırasında üretildi: konu dağılımı (scripts/build.mjs countCss) */\n${rules.join('\n')}\n` : '';
}

// Ana sayfadaki soru sayısı: çerçeveli sayı + altında konu dağılımı çubuğu; tıklayınca konulara göre döküm açılır.
function renderCount(n, topics, root) {
  const ranked = rankTopics(topics);
  const segment = (t, r) => (r === 0 ? `<i class="lead seg-0"></i>` : `<i class="seg-${r}"></i>`);
  return `<span class="count-wrap">
      <button type="button" class="count" aria-expanded="false" aria-controls="topic-pop" aria-label="${n} soru. Konulara göre dağılımı göster"><span class="count-num">${n}</span>${ICON_CARET}</button>
      <span class="count-bar" aria-hidden="true">${ranked.map(segment).join('')}</span>
      <span id="topic-pop" class="topic-pop needs-js" role="group" aria-labelledby="topic-pop-title">
        <span class="topic-pop-head" id="topic-pop-title">Konulara göre <span aria-hidden="true">·</span> ${n} soru</span>
        ${ranked.map((t, r) => `<a class="tp-row" href="${topicLink(root, t.name)}"><span class="tp-name">${esc(t.name)}</span><span class="tp-bar" aria-hidden="true"><span class="seg-${r}"></span></span><span class="tp-num">${t.count}</span></a>`).join('\n        ')}
      </span>
    </span>`;
}

function renderListPage({ questions, pageQuestions, page, totalPages, topics, featured = [], assets }) {
  const root = page <= 1 ? '' : '../../';
  const chips = [`<button type="button" class="chip" data-topic="" aria-pressed="true">Tümü <span class="chip-count">${questions.length}</span></button>`]
    .concat(topics.map((t) => `<button type="button" class="chip" data-topic="${esc(t.name)}" aria-pressed="false"${t.description ? ` title="${esc(t.description)}"` : ''}>${esc(t.name)} <span class="chip-count">${t.count}</span></button>`))
    .join('\n        ');

  const status = totalPages > 1
    ? `${questions.length} soru · Sayfa ${page} / ${totalPages}`
    : `${questions.length} soru`;

  const body = `
<main id="main" class="wrap">
  <section class="intro">
    <h1>ikas Builders soruları</h1>
    <p class="intro-lead">Builders topluluğunda yanıtlanmış ${renderCount(questions.length, topics, root)} soruyu inceleyin.</p>
    <p class="intro-sub"><span class="needs-js">Sayıya tıklayıp konulara göre dağılımı görebilirsiniz. </span>Aradığınızı bulamazsanız <a href="${esc(NEW_QUESTION_URL)}">GitHub'da sorun</a>.</p>
  </section>

  <div class="finder needs-js">
    <form class="search" role="search" action="${root || './'}" method="get">
      <label for="q" class="visually-hidden">Tüm sorularda ara</label>
      <span class="search-icon">${ICON_SEARCH}</span>
      <input id="q" name="q" type="search" placeholder="Ara: webhook, OAuth, createBlog…" autocomplete="off" spellcheck="false" enterkeyhint="search">
      <kbd class="search-kbd" aria-hidden="true">/</kbd>
    </form>
    <div class="topics" role="group" aria-label="Konuya göre filtrele">
        ${chips}
    </div>
  </div>

${page === 1 ? renderFeatured(featured, root) : ''}
  <p id="status" class="status" role="status" aria-live="polite" data-default="${esc(status)}">${esc(status)}</p>

  <div id="browse">
    <ol class="q-list" role="list">${pageQuestions.map((q) => renderItem(q, root)).join('')}
    </ol>
    ${renderPager(page, totalPages, root)}
  </div>

  <div id="results" hidden>
    <ol id="result-list" class="q-list" role="list"></ol>
    <nav id="result-pager" class="pager" aria-label="Sonuç sayfaları" hidden></nav>
    <div id="empty" class="empty" hidden>
      <p><strong>Sonuç bulunamadı.</strong> Farklı bir kelime deneyin ya da sorunuzu toplulukla paylaşın.</p>
      <a id="empty-ask" class="btn" href="${esc(NEW_QUESTION_URL)}">${ICON_GITHUB} GitHub'da soru sor</a>
    </div>
  </div>
</main>
<script src="${root}assets/app.js?v=${assets.js}" data-index="${root}search-index.json?v=${assets.index}" defer></script>`;

  return layout({
    title: page > 1 ? `Sayfa ${page}` : '',
    description: 'ikas Builders topluluğunda yanıtlanmış sorular: Admin API, Studio, tema yayınlama, uygulama, OAuth ve webhook.',
    root,
    canonicalPath: pagePath(page),
    body,
    assets,
    bodyClass: 'page-home',
    extraHead: [
      page > 1 ? `<link rel="prev" href="${root}${pagePath(page - 1) || ''}">\n` : '',
      page < totalPages ? `<link rel="next" href="${root}${pagePath(page + 1)}">\n` : '',
    ].join(''),
  });
}

function renderQuestion(q, related, assets) {
  const root = '../../';
  const a = `${root}assets/`;
  const body = `
<main id="main" class="wrap wrap-thread">
  <nav class="crumbs" aria-label="Gezinti">
    <a href="${root}">← Tüm sorular</a>
    ${q.topics.map((t) => `<a class="tag" href="${topicLink(root, t)}">${esc(t)}</a>`).join('')}
  </nav>

  <article class="conversation">
    <div class="msg msg-user">
      <p class="msg-head">
        <span class="msg-name">Builder</span>
        <time datetime="${esc(q.createdAt)}">${esc(fmtDate(q.createdAt))}</time>
        <span class="avatar avatar-builder" aria-hidden="true">${ICON_BUILDER}</span>
      </p>
      <div class="bubble">
        <h1 class="msg-title">${titleHtml(q.rawTitle)}</h1>
        ${q.bodyHtml ? `<div class="prose">${q.bodyHtml}</div>` : ''}
      </div>
    </div>

    <div class="msg msg-ikas">
      <p class="msg-head">
        <img class="avatar avatar-ikas" src="${a}ikas-builders-mark.png" alt="" width="128" height="128">
        <span class="msg-name">ikas</span>
        <time datetime="${esc(q.answeredAt)}">${esc(fmtDate(q.answeredAt))}</time>
      </p>
      <h2 class="visually-hidden">Yanıt</h2>
      <div class="prose">${q.answerHtml}</div>
      <p class="msg-actions">
        <a class="btn btn-ghost btn-xs" href="${esc(q.url)}">${ICON_GITHUB}<span>GitHub'da gör</span></a>
        <span class="msg-ref">#${q.number}</span>
      </p>
    </div>
  </article>

  <a class="prompt" href="${esc(q.url)}">
    <span class="prompt-text">Bu soruya eklemek istediğiniz bir şey mi var? Tartışmaya GitHub'da yazın…</span>
    <span class="prompt-bar">
      <span class="prompt-hint">${ICON_GITHUB}<span>GitHub Discussions</span></span>
      <span class="prompt-send" aria-hidden="true">${ICON_ARROW_UP}</span>
    </span>
  </a>
  <p class="after-chat">Farklı bir sorunuz mu var? <a href="${esc(NEW_QUESTION_URL)}">Yeni soru sorun ${ICON_ARROW}</a></p>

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
${cspMeta()}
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

function renderSitemap(paths) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${paths.map((u) => `  <url><loc>${esc(SITE_URL + u)}</loc></url>`).join('\n')}
</urlset>
`;
}

// İstemci tarafı arama dizini: tüm sorular, sayfalamadan bağımsız.
function buildSearchIndex(questions) {
  return questions.map((q) => ({
    n: q.number,
    p: q.path,
    // Ham başlık metni: istemci DOM API'leriyle (textContent) yerleştirir, HTML olarak yorumlamaz.
    h: q.rawTitle,
    e: q.excerpt,
    l: q.topics,
    d: q.createdAt,
    dt: fmtDate(q.createdAt),
    t: fold(q.title),
    b: fold(`${q.bodyText} ${q.answerText}`),
  }));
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

  // Kategori yeniden adlandırılırsa ya da yanlış ayarlanırsa boş site yayınlanmasın.
  if (Array.isArray(data.categories)) {
    const category = data.categories.find((c) => c.slug === CATEGORY);
    if (!category) {
      throw new Error(`Tartışma kategorisi bulunamadı: "${CATEGORY}". Mevcut kategoriler: ${data.categories.map((c) => c.slug).join(', ')}. QA_CATEGORY ayarını kontrol edin.`);
    }
    CATEGORY_NAME = category.name;
  }

  const untrusted = data.discussions.filter((d) => d.category?.slug === CATEGORY && d.answer
    && !TRUSTED_ANSWER_AUTHORS.has(d.answer.authorAssociation));
  if (untrusted.length) {
    console.warn(`Yanıtı repo ekibinden olmayan ${untrusted.length} tartışma yayınlanmadı: ${untrusted.map((d) => `#${d.number}`).join(', ')}`);
  }

  const questions = data.discussions
    .filter((d) => d.category?.slug === CATEGORY && d.answer && TRUSTED_ANSWER_AUTHORS.has(d.answer.authorAssociation))
    .filter((d) => Number.isSafeInteger(d.number) && d.number > 0)
    .map((d) => {
      const title = d.title.replace(/`/g, '').trim();
      const slug = slugify(title);
      return {
        source: d,
        number: d.number,
        rawTitle: d.title.trim(),
        title,
        url: discussionUrl(d.url, d.number),
        createdAt: isoDate(d.createdAt),
        answeredAt: isoDate(d.answer.createdAt),
        topics: d.labels.nodes.map((l) => String(l.name)).filter((n) => n && !DEFAULT_LABELS.has(n)),
        path: `q/${d.number}${slug ? `-${slug}` : ''}/`,
      };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.number - a.number);

  if (!questions.length) {
    throw new Error(`"${CATEGORY}" kategorisinde yayınlanacak soru yok (ekipten kabul edilmiş yanıtı olan tartışma bulunamadı). Boş site yayınlanmaz.`);
  }

  // Metinler, tartışma bağlantıları sitedeki sayfalara çevrilebilsin diye yollar belli olduktan sonra işlenir.
  questionPaths = new Map(questions.map((q) => [q.number, q.path]));
  for (const q of questions) {
    q.bodyHtml = renderMarkdown(q.source.body);
    q.answerHtml = renderMarkdown(q.source.answer.body);
    q.bodyText = stripHtml(q.bodyHtml);
    q.answerText = stripHtml(q.answerHtml);
    q.excerpt = excerpt(q.bodyText || q.answerText);
    delete q.source;
  }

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

  const css = (await readFile(path.join(ROOT, 'src', 'style.css'), 'utf8')) + countCss(rankTopics(topics));
  const js = await readFile(path.join(ROOT, 'src', 'app.js'), 'utf8');
  const siteJs = await readFile(path.join(ROOT, 'src', 'site.js'), 'utf8');
  const index = safeJson(buildSearchIndex(questions));
  const assets = { css: hashOf(css), js: hashOf(js), site: hashOf(siteJs), index: hashOf(index) };

  await rm(DIST, { recursive: true, force: true });
  await mkdir(DIST, { recursive: true });
  await write('.nojekyll', '');
  await write('assets/style.css', css);
  await write('assets/app.js', js);
  await write('assets/site.js', siteJs);
  await write('search-index.json', index);
  await cp(path.join(ROOT, 'src', 'assets'), path.join(DIST, 'assets'), { recursive: true });
  await copyFile(path.join(ROOT, 'src', 'assets', 'favicon.ico'), path.join(DIST, 'favicon.ico'));

  const featured = await loadFeatured(questions);
  const totalPages = Math.max(1, Math.ceil(questions.length / PAGE_SIZE));
  const listPaths = [];
  for (let page = 1; page <= totalPages; page++) {
    const pageQuestions = questions.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
    await write(`${pagePath(page)}index.html`, renderListPage({ questions, pageQuestions, page, totalPages, topics, featured, assets }));
    listPaths.push(pagePath(page));
  }
  // sayfa/1/ -> ana sayfa
  await write('sayfa/1/index.html', renderRedirect('../../'));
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
    await write('sitemap.xml', renderSitemap(listPaths.concat(questions.map((q) => q.path))));
    await write('robots.txt', `User-agent: *\nAllow: /\nSitemap: ${SITE_URL}sitemap.xml\n`);
  }

  const skipped = data.discussions.length - questions.length;
  console.log(`${questions.length} soru, ${totalPages} liste sayfası yazıldı (${skipped} tartışma atlandı: ${CATEGORY_NAME} kategorisinde değil, kabul edilmiş yanıtı yok ya da yanıt repo ekibinden değil) -> ${path.relative(ROOT, DIST)}/`);
}

// featured.json: ana sayfada "Öne çıkan sorular" olarak gösterilecek tartışma numaraları (en çok 4).
// Dosya yoksa ya da liste boşsa bölüm gösterilmez.
async function loadFeatured(questions) {
  let numbers = [];
  try {
    numbers = JSON.parse(await readFile(path.join(ROOT, 'featured.json'), 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') throw new Error(`featured.json okunamadı: ${err.message}`);
  }
  if (!Array.isArray(numbers)) throw new Error('featured.json bir sayı listesi olmalı, ör. [12, 37]');
  const byNumber = new Map(questions.map((q) => [q.number, q]));
  const missing = numbers.filter((n) => !byNumber.has(Number(n)));
  if (missing.length) console.warn(`featured.json: bulunamayan ya da yanıtsız tartışmalar atlandı: ${missing.join(', ')}`);
  return [...new Set(numbers.map(Number))].map((n) => byNumber.get(n)).filter(Boolean).slice(0, 4);
}

// Doğrudan çalıştırıldığında derle; içe aktarıldığında (ör. test) yalnızca dışa aktarımları sun.
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
}

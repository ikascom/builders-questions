#!/usr/bin/env node
// Güvenlik testi: XSS yükleri içeren örnek tartışmalardan siteyi derler ve çıktının temiz
// olduğunu doğrular.  npm run test:security
//
//   1. scripts/build.mjs, test/fixtures/xss-discussions.json ile geçici bir klasöre derlenir.
//   2. Her HTML dosyası ayrıştırılır: izin verilmeyen etiket, on* / style özniteliği,
//      tehlikeli adres (javascript:, data:, vbscript:, //host), eksik CSP vb. aranır.
//   3. search-index.json'da ham < > & olmadığı ve başlıkların düz metin kaldığı denetlenir.
//   4. İstemci betiklerinde innerHTML / eval benzeri kullanım olmadığı denetlenir.
//   5. Chrome bulunursa sayfalar gerçek tarayıcıda zararlı ?q= / ?konu= ile açılır ve
//      hiçbir yükün çalışmadığı denetlenir (Chrome yoksa bu adım atlanır).

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Parser } from 'htmlparser2';

const run = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE = path.join(ROOT, 'test', 'fixtures', 'xss-discussions.json');

const failures = [];
let checks = 0;
function check(ok, message) {
  checks++;
  if (!ok) failures.push(message);
}

// ---------------------------------------------------------------------------
// Kurallar

// Düzen (layout) ve kod bloğu kabuğu dışında, kullanıcı içeriğinin bulunduğu alanlar.
const PROSE_TAGS = new Set([
  'p', 'br', 'hr', 'h3', 'h4', 'h5', 'h6', 'strong', 'em', 'del', 's', 'code', 'pre', 'blockquote',
  'ul', 'ol', 'li', 'a', 'img', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'input',
  // Derleyicinin ürettiği kod bloğu kabuğu
  'figure', 'figcaption', 'button', 'span', 'svg', 'path', 'rect',
]);
const NEVER_TAGS = new Set(['iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'style', 'template', 'math', 'textarea', 'select', 'video', 'audio', 'source']);
const URL_ATTRS = new Set(['href', 'src', 'action', 'formaction', 'srcset', 'poster', 'cite', 'data', 'xlink:href']);

// Tarayıcının yaptığı gibi boşluk/kontrol karakterlerini atıp şemayı bulur.
function scheme(url) {
  const clean = url.replace(/[\u0000-\u0020\u007f-\u009f]/g, '');
  const m = /^([a-z][a-z0-9+.-]*):/i.exec(clean);
  return m ? m[1].toLowerCase() : '';
}
function isProtocolRelative(url) {
  return /^[\s]*[\/\\]{2}/.test(url.replace(/[\u0000-\u001f]/g, ''));
}

function auditHtml(file, html, { themeScript, themeHash }) {
  const rel = path.basename(path.dirname(file)) + '/' + path.basename(file);
  const stack = [];
  let proseDepth = 0;
  let scriptText = null;
  let cspSeen = false;
  let cspBeforeScript = true;
  let firstScriptSeen = false;
  let currentScript = null;
  const is404 = path.basename(file) === '404.html';

  const parser = new Parser({
    onopentag(name, attrs) {
      const inProse = proseDepth > 0;
      const classes = (attrs.class || '').split(/\s+/);
      stack.push({ name, prose: classes.includes('prose') });
      if (classes.includes('prose')) proseDepth++;

      check(!NEVER_TAGS.has(name), `${rel}: yasak etiket <${name}>`);
      if (inProse) check(PROSE_TAGS.has(name), `${rel}: içerikte izinsiz etiket <${name}>`);
      if (name === 'base') check(is404, `${rel}: <base> yalnızca 404 sayfasında olabilir`);
      if (name === 'form') check(!inProse && attrs.class === 'search', `${rel}: beklenmeyen <form>`);
      if (name === 'input' && inProse) check(attrs.type === 'checkbox' && 'disabled' in attrs, `${rel}: içerikte etkin <input>`);
      if (name === 'meta' && /^content-security-policy$/i.test(attrs['http-equiv'] || '')) {
        cspSeen = true;
        cspBeforeScript = !firstScriptSeen;
        const csp = attrs.content || '';
        check(!/unsafe-inline|unsafe-eval|unsafe-hashes|\*/.test(csp), `${rel}: CSP gevşek: ${csp}`);
        for (const d of ["default-src 'self'", "style-src 'self'", "object-src 'none'", "form-action 'none'", is404 ? "base-uri 'self'" : "base-uri 'none'"]) {
          check(csp.includes(d), `${rel}: CSP'de "${d}" yok`);
        }
        const scriptSrc = (/script-src ([^;]*)/.exec(csp) || [])[1] || '';
        check(scriptSrc === "'self'" || scriptSrc === `'self' ${themeHash}`, `${rel}: script-src beklenmedik: ${scriptSrc}`);
      }
      if (name === 'script') {
        firstScriptSeen = true;
        currentScript = attrs;
        scriptText = '';
        if (attrs.src) check(/^(\.\.\/\.\.\/)?assets\/(site|app)\.js\?v=[0-9a-f]+$/.test(attrs.src), `${rel}: beklenmeyen betik ${attrs.src}`);
      }

      for (const [key, value] of Object.entries(attrs)) {
        const k = key.toLowerCase();
        check(!k.startsWith('on'), `${rel}: olay özniteliği <${name} ${key}="${value}">`);
        check(k !== 'style', `${rel}: satır içi style <${name} style="${value}">`);
        check(k !== 'srcdoc', `${rel}: srcdoc özniteliği`);
        if (URL_ATTRS.has(k)) {
          const sch = scheme(value);
          check(!sch || ['http', 'https', 'mailto'].includes(sch), `${rel}: tehlikeli adres <${name} ${key}="${value}">`);
          if (inProse) check(!isProtocolRelative(value), `${rel}: protokole göreli adres <${name} ${key}="${value}">`);
        }
      }
      if (inProse && name === 'img') check(/^https:\/\//.test(attrs.src || ''), `${rel}: içerikte https olmayan görsel ${attrs.src}`);
      if (inProse && name === 'a' && attrs.href && scheme(attrs.href)) {
        const relAttr = (attrs.rel || '').split(/\s+/);
        check(['noopener', 'noreferrer', 'nofollow'].every((r) => relAttr.includes(r)), `${rel}: dış bağlantıda rel eksik: ${attrs.href} rel="${attrs.rel || ''}"`);
      }
    },
    ontext(text) {
      if (scriptText !== null) scriptText += text;
    },
    onclosetag(name) {
      if (name === 'script' && scriptText !== null) {
        if (!currentScript?.src) check(scriptText === themeScript, `${rel}: beklenmeyen satır içi betik: ${scriptText.slice(0, 80)}`);
        else check(scriptText === '', `${rel}: src'li betiğin içinde metin var`);
        scriptText = null;
        currentScript = null;
      }
      const top = stack.pop();
      if (top?.prose) proseDepth--;
    },
  }, { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true });
  parser.write(html);
  parser.end();

  check(cspSeen, `${rel}: Content-Security-Policy meta yok`);
  check(cspBeforeScript, `${rel}: CSP meta betiklerden önce gelmeli`);
  check(/<meta name="referrer" content="strict-origin-when-cross-origin">/.test(html), `${rel}: referrer meta yok`);
  // Ham yük parçaları hiçbir yerde etiket olarak geçmemeli (metin olarak kaçışlanmış olabilir).
  check(!/<script>alert|<img[^>]+onerror|<svg[^>]+onload|<iframe/i.test(html), `${rel}: ham XSS yükü çıktıda`);
}

async function listFiles(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await listFiles(p));
    else out.push(p);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Tarayıcı testi (isteğe bağlı)

const CHROME_PATHS = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean);

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };

function serve(dir) {
  const server = createServer(async (req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    const file = path.join(dir, path.normalize(p));
    if (!file.startsWith(dir + path.sep)) return res.writeHead(403).end();
    try {
      const body = await readFile(file);
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' }).end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

async function browserChecks(out, fixture) {
  const chrome = CHROME_PATHS.find((p) => existsSync(p));
  if (!chrome) {
    console.log('  (Chrome bulunamadı; tarayıcı testi atlandı. CHROME_PATH ile yol verilebilir.)');
    return;
  }
  const server = await serve(out);
  const base = `http://127.0.0.1:${server.address().port}/`;
  const profile = await mkdtemp(path.join(tmpdir(), 'bq-chrome-'));
  const dump = async (url) => {
    const { stdout, stderr } = await run(chrome, [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      // CI kapsayıcılarında Chrome korumalı alanı açılamayabilir; yalnızca yerel test verisi açılır.
      ...(process.env.CI ? ['--no-sandbox'] : []),
      `--user-data-dir=${profile}`, '--enable-logging=stderr', '--v=0', '--virtual-time-budget=5000', '--dump-dom', url,
    ], { maxBuffer: 20 * 1024 * 1024, timeout: 60000 });
    // Sayfa CSP ihlali üretmemeli (ör. satır içi stil/betik, izinsiz kaynak).
    const violations = stderr.split('\n').filter((l) => /Content Security Policy|Refused to/i.test(l));
    check(!violations.length, `tarayıcı: CSP ihlali (${url}): ${violations[0] || ''}`);
    return stdout;
  };
  try {
    const qPayload = '"><img src=x onerror="document.title=\'PWNED\'"><script>document.title=\'PWNED\'</script>';
    const cases = [
      { name: 'zararlı ?q=', url: `${base}?q=${encodeURIComponent(qPayload)}`, askTitle: qPayload },
      { name: 'zararlı ?konu=', url: `${base}?konu=${encodeURIComponent('<svg onload="document.title=\'PWNED\'">')}&q=a` },
      // Yük başlığı içeren soruyu arama sonucunda göstermek için dizindeki bir parçayla ara.
      { name: 'arama sonucunda zararlı başlık', url: `${base}?q=${encodeURIComponent('xsstitle')}`, expectResults: true },
      { name: 'soru sayfası', url: `${base}${fixture.firstPath}` },
      { name: 'ana sayfa', url: base },
    ];
    for (const c of cases) {
      const dom = await dump(c.url);
      check(!/<title>PWNED/.test(dom) && !dom.includes('PWNED-RAN'), `tarayıcı (${c.name}): yük çalıştı`);
      check(!/<img[^>]+src="x"/.test(dom), `tarayıcı (${c.name}): enjekte <img> DOM'da`);
      check(!/<svg[^>]+onload/i.test(dom), `tarayıcı (${c.name}): enjekte <svg> DOM'da`);
      if (c.askTitle) {
        const ask = (/<a id="empty-ask"[^>]*href="([^"]*)"/.exec(dom) || [])[1] || '';
        check(ask === `https://github.com/ikascom/builders-questions/discussions/new?category=soru-cevap&amp;title=${encodeURIComponent(c.askTitle)}`, `tarayıcı (${c.name}): boş sonuçtaki soru sorma adresi hatalı: ${ask}`);
      }
      if (c.expectResults) {
        const list = (/<ol id="result-list"[^>]*>([\s\S]*?)<\/ol>/.exec(dom) || [])[1] || '';
        check(/class="q-item"/.test(list), `tarayıcı (${c.name}): arama sonucu çıkmadı`);
        check(list.includes('&lt;/script&gt;') && !/<\/script>/i.test(list), `tarayıcı (${c.name}): başlık metin olarak gösterilmedi`);
        check(/<code>&lt;b&gt;<\/code>/.test(list), `tarayıcı (${c.name}): başlıktaki \`kod\` <code> olarak gösterilmedi`);
      }
    }
    console.log(`  tarayıcı testi: ${cases.length} sayfa (${path.basename(chrome)})`);
  } finally {
    server.close();
    await rm(profile, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// Ana akış

async function main() {
  const out = await mkdtemp(path.join(tmpdir(), 'bq-security-'));
  try {
    const env = { ...process.env, GITHUB_REPOSITORY: 'ikascom/builders-questions', QA_CATEGORY: 'soru-cevap', SITE_URL: '' };
    const { stdout, stderr } = await run(process.execPath, [path.join(ROOT, 'scripts', 'build.mjs'), '--data', FIXTURE, '--out', out], { cwd: ROOT, env });
    process.stdout.write(`  derleme: ${stdout.trim()}\n`);
    if (stderr.trim()) process.stdout.write(`  uyarı: ${stderr.trim()}\n`);

    const { THEME_SCRIPT, THEME_SCRIPT_HASH, renderMarkdown, safeJson } = await import('./build.mjs');
    check(THEME_SCRIPT_HASH === `'sha256-${createHash('sha256').update(THEME_SCRIPT).digest('base64')}'`, 'tema betiği özeti yanlış');

    const files = await listFiles(out);
    const htmlFiles = files.filter((f) => f.endsWith('.html'));
    for (const f of htmlFiles) auditHtml(f, await readFile(f, 'utf8'), { themeScript: THEME_SCRIPT, themeHash: THEME_SCRIPT_HASH });

    // Güvenilmeyen yazarın "yanıtı" hiçbir dosyada yer almamalı.
    for (const f of files) {
      const text = await readFile(f, 'utf8');
      check(!text.includes('UNTRUSTED_ANSWER_MARKER') && !text.includes('UNTRUSTED_QUESTION_MARKER'), `${path.relative(out, f)}: ekip dışı yanıt yayınlandı`);
    }

    // Arama dizini
    const indexText = await readFile(path.join(out, 'search-index.json'), 'utf8');
    check(!/[<>&\u2028\u2029]/.test(indexText), 'search-index.json ham < > & ya da U+2028/2029 içeriyor');
    const index = JSON.parse(indexText);
    const fixture = JSON.parse(await readFile(FIXTURE, 'utf8'));
    const xssTitle = fixture.discussions.find((d) => d.title.includes('xsstitle')).title.trim();
    check(index.some((r) => r.h === xssTitle), 'search-index.json: başlık düz metin olarak saklanmamış');
    check(index.every((r) => /^q\/\d+(?:-[a-z0-9-]+)?\/$/.test(r.p)), 'search-index.json: beklenmeyen yol');
    check(safeJson({ t: '</script><!--\u2028' }) === '{"t":"\\u003c/script\\u003e\\u003c!--\\u2028"}', 'safeJson kaçışlama hatalı');

    const pages = htmlFiles.map((f) => path.relative(out, f));
    check(!pages.some((p) => /\.\.|javascript/i.test(p)), 'beklenmeyen dosya yolu');

    // Soru sorma bağlantıları: her sayfada başlıkta "Soru sor"; soru sayfasında GitHub'da gör / yaz.
    const REPO_URL = 'https://github.com/ikascom/builders-questions';
    const ASK = `${REPO_URL}/discussions/new?category=soru-cevap`;
    for (const f of htmlFiles) {
      const text = await readFile(f, 'utf8');
      if (/http-equiv="refresh"/.test(text)) continue; // yönlendirme sayfaları
      check(text.includes(`<a class="btn btn-small" href="${ASK}">Soru sor</a>`), `${path.relative(out, f)}: başlıkta "Soru sor" yok`);
    }
    const home = await readFile(path.join(out, 'index.html'), 'utf8');
    check(home.includes(`<a id="empty-ask" class="btn" href="${ASK}">`), 'ana sayfada boş sonuç "GitHub\'da soru sor" bağlantısı yok');
    check(home.includes(`Aradığınızı bulamazsanız <a href="${ASK}">GitHub'da sorun</a>`), 'ana sayfada "GitHub\'da sorun" yok');

    // Yalnızca ekip yanıtlı sorular yayınlanır; yanıtsız ya da ekip dışı yanıtlı sorular hiç görünmez.
    check(index.map((r) => r.n).sort().join() === '9001,9002', `yayınlanan sorular beklenmedik: ${index.map((r) => r.n).join()}`);
    check(!pages.some((p) => /q\/900[3-5]/.test(p)), 'ekip yanıtı olmayan soru için sayfa üretilmiş');

    const page9001 = await readFile(path.join(out, index.find((r) => r.n === 9001).p, 'index.html'), 'utf8');
    const page9002 = await readFile(path.join(out, index.find((r) => r.n === 9002).p, 'index.html'), 'utf8');
    const path9002 = index.find((r) => r.n === 9002).p;
    // 9001'in url alanı "javascript:alert(1)": numaradan üretilen GitHub adresine düşmeli.
    check(page9001.includes(`<a class="btn btn-ghost btn-xs" href="${REPO_URL}/discussions/9001">`), 'soru sayfasında "GitHub\'da gör" doğru adreste değil');
    check(page9001.includes(`<a class="prompt" href="${REPO_URL}/discussions/9001">`), 'soru sayfasında GitHub yazma kutusu yok');
    check(page9001.includes(`<p class="after-chat">Farklı bir sorunuz mu var? <a href="${ASK}">`), 'soru sayfasında "Yeni soru sorun" yok');
    check(page9002.includes(`href="${REPO_URL}/discussions/9002"`), '9002 tartışma adresi yok');

    // Yanıtlardaki tartışma bağlantıları, soru sitede varsa sitedeki sayfaya çevrilir; yoksa GitHub'da kalır.
    check(page9001.includes(`<a href="../../${path9002}">#9002</a>`), 'tartışma bağlantısı sitedeki sayfaya çevrilmedi');
    check(page9001.includes(`(bkz. <a href="../../${path9002}">#9002</a> yorum)`), 'yorum bağlantısı (#discussioncomment) sitedeki sayfaya çevrilmedi');
    check(page9001.includes(`çıplak <a href="../../${path9002}">#9002</a> adres`), 'çıplak tartışma adresi çevrilmedi');
    check(page9001.includes(`<a href="${REPO_URL}/discussions/9003" rel="noopener noreferrer nofollow">yayınlanmamış #9003 burada</a>`), 'sitede olmayan tartışma GitHub bağlantısı olarak kalmadı');
    check(!/<a href="\.\.\/\.\.\/q\/[^"]*" rel=/.test(page9001), 'site içi bağlantıya rel eklenmiş');

    // Ortam değişkenlerinden gelen repo / kategori adı bağlantılarda öznitelik kaçışlı olmalı.
    const evil = await mkdtemp(path.join(tmpdir(), 'bq-security-env-'));
    try {
      // Kategori adı/slug'ı da saldırgan değer olsun diye örnek verinin bir kopyası kullanılır.
      const evilSlug = 'q-a"><script>alert(1)</script>';
      const evilData = JSON.parse(await readFile(FIXTURE, 'utf8'));
      evilData.categories = [{ name: '<img src=x onerror=alert(1)>', slug: evilSlug }];
      for (const d of evilData.discussions) d.category.slug = evilSlug;
      const evilFixture = path.join(evil, 'data.json');
      await writeFile(evilFixture, JSON.stringify(evilData));
      await run(process.execPath, [path.join(ROOT, 'scripts', 'build.mjs'), '--data', evilFixture, '--out', path.join(evil, 'out')], {
        cwd: ROOT,
        env: { ...env, GITHUB_REPOSITORY: 'o/r"><img src=x onerror=alert(1)>', QA_CATEGORY: evilSlug },
      });
      for (const f of (await listFiles(path.join(evil, 'out'))).filter((x) => x.endsWith('.html'))) {
        auditHtml(f, await readFile(f, 'utf8'), { themeScript: THEME_SCRIPT, themeHash: THEME_SCRIPT_HASH });
      }
      const evilHome = await readFile(path.join(evil, 'out', 'index.html'), 'utf8');
      check(evilHome.includes('&lt;img src=x onerror=alert(1)&gt; kategorisinde sorun'), 'kategori adı kaçışlanmamış');
      check(evilHome.includes('href="https://github.com/o/r&quot;&gt;&lt;img src=x onerror=alert(1)&gt;/discussions/new?category=q-a%22%3E%3Cscript%3Ealert(1)%3C%2Fscript%3E"'), 'soru sorma bağlantısı kaçışlanmamış');
    } finally {
      await rm(evil, { recursive: true, force: true });
    }

    // Kategori bulunamazsa ya da hiç soru çıkmazsa derleme hata vermeli (boş site yayınlanmaz).
    for (const [name, category, data] of [
      ['olmayan kategori', 'q-a', null],
      ['sorusuz kategori', 'announcements', null],
      ['kategori listesi olmayan eski veri', 'q-a', 'nocategories'],
    ]) {
      const tmp = await mkdtemp(path.join(tmpdir(), 'bq-security-empty-'));
      try {
        let file = FIXTURE;
        if (data === 'nocategories') {
          const copy = JSON.parse(await readFile(FIXTURE, 'utf8'));
          delete copy.categories;
          file = path.join(tmp, 'data.json');
          await writeFile(file, JSON.stringify(copy));
        }
        let failed = false;
        try {
          await run(process.execPath, [path.join(ROOT, 'scripts', 'build.mjs'), '--data', file, '--out', path.join(tmp, 'out')], { cwd: ROOT, env: { ...env, QA_CATEGORY: category } });
        } catch (err) {
          failed = err.code !== 0;
        }
        check(failed, `derleme ${name} ile hata vermedi`);
        check(!existsSync(path.join(tmp, 'out', 'index.html')), `derleme ${name} ile sayfa üretti`);
      } finally {
        await rm(tmp, { recursive: true, force: true });
      }
    }

    // Doğrudan sanitize testleri (ayrıştırıcı farklarını yakalamak için)
    const md = (s) => renderMarkdown(s);
    const cases = [
      '<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '[x](javascript:alert(1))',
      '[x](JaVaScRiPt:alert(1))', '[x](&#106;avascript:alert(1))', '[x](java\tscript:alert(1))',
      '[x](data:text/html,<script>alert(1)</script>)', '[x](vbscript:msgbox(1))', '![x](javascript:alert(1))',
      '![x](data:image/svg+xml,<svg onload=alert(1)>)', '![x](http://insecure.example/a.png)', '[x](//evil.example)',
      '[x](/\\evil.example)', '<a href="javascript:alert(1)">x</a>', '<iframe src="https://evil.example"></iframe>',
      '<style>body{display:none}</style>', '<form action="https://evil.example"><input name=a></form>',
      '<object data="x"></object><embed src="x">', '[x](https://ok.example "a\\" onmouseover=\\"alert(1)")',
      '```"><script>alert(1)</script>\n</script><script>alert(1)</script>\n```',
      '<div data-code-block="0000000000000000-0"></div>', '<!-- <script>alert(1)</script> -->',
    ];
    for (const c of cases) {
      const html = `<div class="prose">${md(c)}</div>`;
      const before = failures.length;
      auditHtml(`inline/${JSON.stringify(c).slice(0, 40)}`, `<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'"><meta name="referrer" content="strict-origin-when-cross-origin">${html}`, { themeScript: THEME_SCRIPT, themeHash: THEME_SCRIPT_HASH });
      if (failures.length > before) failures.push(`  çıktı: ${md(c)}`);
    }
    check(!md('[x](//evil.example)').includes('href'), 'protokole göreli bağlantı kaldırılmadı');
    check(md('[x](https://ok.example)').includes('rel="noopener noreferrer nofollow"'), 'dış bağlantıya rel eklenmedi');
    check(!md('![x](http://insecure.example/a.png)').includes('<img'), 'http görsel kaldırılmadı');

    // İstemci betikleri: HTML dizesi ile DOM'a yazma ya da dize değerlendirme yok.
    for (const name of ['app.js', 'site.js']) {
      const src = await readFile(path.join(ROOT, 'src', name), 'utf8');
      const code = src.replace(/\/\/.*$/gm, '');
      check(!/\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML|document\.write|\beval\s*\(|new\s+Function|setTimeout\s*\(\s*['"`]|setInterval\s*\(\s*['"`]/.test(code), `src/${name}: güvensiz DOM/eval kullanımı`);
    }
    const site = await readFile(path.join(ROOT, 'src', 'site.js'), 'utf8');
    check(/try\s*\{\s*localStorage\.setItem\('theme', next\)/.test(site), 'src/site.js: localStorage try/catch dışında');
    check(/t==='light'\|\|t==='dark'/.test(THEME_SCRIPT), 'tema betiği localStorage değerini doğrulamıyor');

    const firstPath = index.find((r) => r.h === xssTitle).p;
    await browserChecks(out, { firstPath });
  } finally {
    await rm(out, { recursive: true, force: true });
  }

  if (failures.length) {
    console.error(`\nGÜVENLİK TESTİ BAŞARISIZ (${failures.length}/${checks}):`);
    for (const f of failures) console.error(`  ✗ ${f}`);
    process.exit(1);
  }
  console.log(`Güvenlik testi geçti: ${checks} denetim.`);
}

main().catch((err) => {
  console.error(err.stack || err);
  process.exit(1);
});

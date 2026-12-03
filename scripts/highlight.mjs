// Derleme sırasında çalışan küçük sözdizimi vurgulayıcı.
// Desteklenen diller: graphql, js/ts, json, bash, http. Bilinmeyen dil düz metin olarak kaçışlanır.
// Çıktı yalnızca <span class="tok-…"> içerir; istemci tarafında hiçbir kod çalışmaz.

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s) => s.replace(/[&<>"']/g, (c) => ESC[c]);

const words = (s) => new Set(s.split(/\s+/).filter(Boolean));

const STRING_DQ = /"(?:\\[\s\S]|[^"\\\n])*"/y;
const STRING_SQ = /'(?:\\[\s\S]|[^'\\\n])*'/y;
const STRING_BT = /`(?:\\[\s\S]|[^`\\])*`/y;
const NUMBER = /-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b/y;
const IDENT = /[A-Za-z_$][\w$]*/y;

const LANGS = {
  graphql: {
    rules: [
      ['c', /#[^\n]*/y],
      ['s', /"""[\s\S]*?"""/y],
      ['s', STRING_DQ],
      ['v', /\$[A-Za-z_]\w*/y],
      ['a', /@[A-Za-z_]\w*/y],
      ['n', NUMBER],
    ],
    keywords: words('query mutation subscription fragment on input type enum interface union scalar schema extend implements directive repeatable'),
    literals: words('true false null'),
    // Bir tanımlayıcıdan sonra "(" ya da ":" gelirse alan adı gibi göster.
    field: true,
  },
  js: {
    rules: [
      ['c', /\/\/[^\n]*/y],
      ['c', /\/\*[\s\S]*?\*\//y],
      ['s', STRING_DQ],
      ['s', STRING_SQ],
      ['s', STRING_BT],
      ['n', NUMBER],
    ],
    keywords: words('const let var function return if else for while do switch case break continue new class extends import from export default async await try catch finally throw typeof instanceof in of this super yield delete void interface type enum as implements'),
    literals: words('true false null undefined NaN Infinity'),
    call: true,
  },
  json: {
    rules: [
      ['p', /"(?:\\[\s\S]|[^"\\\n])*"(?=\s*:)/y],
      ['s', STRING_DQ],
      ['n', NUMBER],
    ],
    keywords: new Set(),
    literals: words('true false null'),
  },
  bash: {
    rules: [
      ['c', /(?<=^|\s)#[^\n]*/my],
      ['s', STRING_DQ],
      ['s', STRING_SQ],
      ['v', /\$\{[^}\n]*\}|\$[A-Za-z_]\w*|\$[0-9@#?*!$-]/y],
      ['a', /(?<=\s)--?[A-Za-z][\w-]*/y],
    ],
    keywords: words('if then else elif fi for in do done while until case esac function return export local readonly set unset source'),
    literals: new Set(),
    // Satırın ilk sözcüğü komut olarak vurgulanır.
    command: true,
  },
  http: {
    rules: [
      ['k', /^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)(?= )/my],
      ['a', /HTTP\/[\d.]+/y],
      ['p', /^[A-Za-z][\w-]*(?=:)/my],
      ['s', STRING_DQ],
      ['n', NUMBER],
    ],
    keywords: new Set(),
    literals: words('true false null'),
  },
};

const ALIASES = {
  graphql: 'graphql', gql: 'graphql',
  js: 'js', javascript: 'js', mjs: 'js', cjs: 'js', jsx: 'js', ts: 'js', typescript: 'js', tsx: 'js',
  json: 'json', jsonc: 'json', json5: 'json',
  bash: 'bash', sh: 'bash', shell: 'bash', zsh: 'bash', console: 'bash', terminal: 'bash',
  http: 'http', https: 'http',
};

export function languageOf(lang) {
  const key = String(lang || '').trim().toLowerCase().split(/\s+/)[0];
  return ALIASES[key] || null;
}

const span = (cls, text) => `<span class="tok-${cls}">${esc(text)}</span>`;

export function highlight(code, lang) {
  const name = languageOf(lang);
  const def = name && LANGS[name];
  if (!def) return esc(code);

  let out = '';
  let i = 0;
  let lineStart = true;
  const n = code.length;

  while (i < n) {
    const ch = code[i];
    if (ch === '\n') { out += ch; i++; lineStart = true; continue; }
    if (ch === ' ' || ch === '\t') { out += ch; i++; continue; }

    let matched = false;
    for (const [cls, re] of def.rules) {
      re.lastIndex = i;
      const m = re.exec(code);
      if (m && m.index === i && m[0].length) {
        out += span(cls, m[0]);
        i += m[0].length;
        matched = true;
        break;
      }
    }
    if (matched) { lineStart = false; continue; }

    IDENT.lastIndex = i;
    const id = IDENT.exec(code);
    if (id && id.index === i) {
      const word = id[0];
      const rest = code.slice(i + word.length).match(/^\s*(.)/);
      const next = rest ? rest[1] : '';
      if (def.keywords.has(word)) out += span('k', word);
      else if (def.literals.has(word)) out += span('l', word);
      else if (def.command && lineStart) out += span('f', word);
      else if (def.call && next === '(') out += span('f', word);
      else if (def.field && (next === '(' || next === ':' || next === '{')) out += span('f', word);
      else out += esc(word);
      i += word.length;
      lineStart = false;
      continue;
    }

    out += esc(ch);
    i++;
    lineStart = false;
  }
  return out;
}

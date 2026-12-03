#!/usr/bin/env node
// dist/ klasörünü yerelde sunar: npm run serve  (PORT=4000 ile port değiştirilebilir)
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const PORT = Number(process.env.PORT) || 4000;
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
};

async function resolve(urlPath) {
  const file = path.join(DIST, path.normalize(decodeURIComponent(urlPath)));
  if (!file.startsWith(DIST)) return null;
  try {
    const s = await stat(file);
    if (s.isDirectory()) {
      if (!urlPath.endsWith('/')) return { redirect: `${urlPath}/` };
      return { file: path.join(file, 'index.html') };
    }
    return { file };
  } catch {
    return null;
  }
}

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const hit = await resolve(url.pathname);
  if (hit?.redirect) {
    res.writeHead(301, { location: hit.redirect + url.search }).end();
    return;
  }
  try {
    const file = hit?.file ?? path.join(DIST, '404.html');
    const body = await readFile(file);
    res.writeHead(hit ? 200 : 404, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Bulunamadı');
  }
}).listen(PORT, () => {
  console.log(`http://localhost:${PORT}/`);
});

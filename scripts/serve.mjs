#!/usr/bin/env node
// dist/ klasörünü yerelde sunar: npm run serve  (PORT=4000 ile port değiştirilebilir)
// Yalnızca bu makineden erişilir; ağa açmak için HOST=0.0.0.0 verin.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const PORT = Number(process.env.PORT) || 4000;
const HOST = process.env.HOST || '127.0.0.1';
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
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const file = path.join(DIST, path.normalize(decoded));
  // dist/ dışına (ör. ../dist-baska/) çıkan yollar reddedilir.
  if (file !== DIST && !file.startsWith(DIST + path.sep)) return null;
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
    res.writeHead(hit ? 200 : 404, {
      'content-type': TYPES[path.extname(file)] || 'application/octet-stream',
      'x-content-type-options': 'nosniff',
    });
    res.end(body);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Bulunamadı');
  }
}).listen(PORT, HOST, () => {
  console.log(`http://localhost:${PORT}/`);
});

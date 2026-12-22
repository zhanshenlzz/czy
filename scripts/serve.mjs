#!/usr/bin/env node
/**
 * 本地预览：node scripts/serve.mjs [port]
 * 只服务 docs/ 目录，等价于 GitHub Pages 的静态行为。
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { DOCS } from './lib/source.mjs';

const PORT = Number(process.argv[2] || process.env.PORT || 8099);
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.plist': 'application/xml; charset=utf-8',
  '.ipa': 'application/octet-stream',
};

http.createServer((req, res) => {
  const url = decodeURIComponent((req.url || '/').split('?')[0]);
  let fp = path.join(DOCS, url === '/' ? 'index.html' : url);
  if (!fp.startsWith(DOCS)) { res.writeHead(403).end('forbidden'); return; }
  if (fs.existsSync(fp) && fs.statSync(fp).isDirectory()) fp = path.join(fp, 'index.html');
  if (!fs.existsSync(fp)) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('404 ' + url);
    return;
  }
  const ext = path.extname(fp).toLowerCase();
  res.writeHead(200, {
    'content-type': MIME[ext] || 'application/octet-stream',
    'cache-control': 'no-cache',
  });
  fs.createReadStream(fp).pipe(res);
}).listen(PORT, () => {
  console.log(`预览地址 http://localhost:${PORT}/`);
  console.log(`源地址   http://localhost:${PORT}/source.json`);
});
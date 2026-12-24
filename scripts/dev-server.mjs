// Run the whole site on your computer:  npm run dev  → http://localhost:3000
// Serves public/ like Vercel does (clean URLs: /admin → admin.html) and runs api/*.js.
// Reads settings from .env.local (copy .env.example → .env.local and fill in your gohango-dev values).
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = +process.env.PORT || 3000;

let foundEnv = false;
for (const name of ['.env.local', '.env']) {
  const envFile = path.join(ROOT, name);
  if (!existsSync(envFile)) continue;
  foundEnv = true;
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
if (!foundEnv) console.warn('ยังไม่มีไฟล์ .env.local — คัดลอก .env.example เป็น .env.local แล้วใส่ค่าของ Supabase (gohango-dev)');
process.env.APP_ENV = process.env.APP_ENV || 'development';
execFileSync(process.execPath, [path.join(ROOT, 'scripts/build.mjs')], { stdio: 'inherit', env: process.env });

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };
const PUB = path.join(ROOT, 'public');

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  try {
    if (url.pathname.startsWith('/api/')) {
      const name = url.pathname.slice(5).replace(/[^a-z-]/g, '');
      const file = path.join(ROOT, 'api', name + '.js');
      if (!existsSync(file)) { res.writeHead(404); return res.end('not found'); }
      return await require(file)(req, res);
    }
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html'; else if (!path.extname(p)) p += '.html';
    const file = path.join(PUB, path.normalize(p));
    if (!file.startsWith(PUB)) { res.writeHead(403); return res.end(); }
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(body);
  } catch (e) {
    if (e.code === 'ENOENT') { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); return res.end('ไม่พบหน้านี้'); }
    console.error(e); res.writeHead(500); res.end('error');
  }
}).listen(PORT, () => {
  console.log(`\nGOHANGO กำลังทำงาน\n  หน้าร้าน   http://localhost:${PORT}\n  หลังบ้าน   http://localhost:${PORT}/admin\n  เช็กระบบ   http://localhost:${PORT}/api/health\n(กด Ctrl+C เพื่อหยุด)\n`);
});

// 零依赖静态服务器：本地预览已构建的仪表盘（output/ 目录）。
// 用法：先 node main.ts --input input/snapshot.json --output out，
// 再 node server.mjs [端口，默认 8123]，打开 http://127.0.0.1:8123/
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { join, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), 'out');
const PORT = Number(process.argv[2] || process.env.PORT || 8123);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
};

const server = createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  let path = url.pathname === '/' ? '/dashboard/index.html' : url.pathname;
  const file = join(ROOT, decodeURIComponent(path));
  if (!file.startsWith(ROOT) || !existsSync(file)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 未找到：请先运行 node main.ts --input input/snapshot.json --output out');
    return;
  }
  res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
  res.end(readFileSync(file));
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`仪表盘：http://127.0.0.1:${PORT}/`);
  console.log(`榜单：http://127.0.0.1:${PORT}/dashboard/?view=board`);
});

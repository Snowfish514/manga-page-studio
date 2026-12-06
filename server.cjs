/* Zero-dependency local HTTP server for Manga Page Studio (enables File System Access API on 127.0.0.1) */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');

const ROOT = __dirname;
const args = process.argv.slice(2);
const portArg = args.find(a => a.startsWith('--port='));
const PORT = Number(portArg ? portArg.slice(7) : (process.env.PORT || 4173)) || 4173;
const NO_OPEN = args.includes('--no-open');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.cjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
};

function openBrowser(url) {
  if (NO_OPEN) return;
  const cmd = process.platform === 'win32'
    ? `cmd /c start "" "${url}"`
    : (process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`);
  exec(cmd, () => {});
}

const server = http.createServer((req, res) => {
  const rawPath = (req.url || '/').split('?')[0];
  let rel;
  try { rel = decodeURIComponent(rawPath); } catch { rel = '/'; }
  if (rel === '/') rel = '/index.html';
  const filePath = path.resolve(ROOT, '.' + rel);
  if (!filePath.startsWith(ROOT + path.sep) && filePath !== path.join(ROOT, 'index.html')) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(err.code === 'ENOENT' ? 404 : 500);
      res.end(err.code === 'ENOENT' ? 'Not Found' : 'Server Error');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
});

server.on('error', err => {
  const url = `http://127.0.0.1:${PORT}/`;
  if (err && err.code === 'EADDRINUSE' && !portArg) {
    console.log(`Manga Page Studio already running at ${url}`);
    openBrowser(url);
    process.exit(0);
  }
  console.error('Server error:', err);
  process.exit(1);
});

server.listen(PORT, '127.0.0.1', () => {
  const url = `http://127.0.0.1:${PORT}/`;
  console.log(`Manga Page Studio running at ${url}`);
  openBrowser(url);
});

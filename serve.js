// Small static server for the pages: node serve.js, then open http://localhost:8080
// Serves app/ at the root and lib/ at /lib/ (the same code the tests use).
const http = require('http');
const fs = require('fs');
const path = require('path');

const APP = path.join(__dirname, 'app');
const LIB = path.join(__dirname, 'lib');
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.chip': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
};

function resolve(urlPath) {
  let p;
  try {
    p = decodeURIComponent(urlPath);
  } catch (e) {
    return null;
  }
  if (p.includes('\0')) return null;
  let base = APP;
  if (p === '/lib' || p.startsWith('/lib/')) {
    base = LIB;
    p = p.slice(4) || '/';
  }
  if (p.endsWith('/')) p += 'index.html';
  const file = path.normalize(path.join(base, p));
  if (file !== base && !file.startsWith(base + path.sep)) return null;
  return file;
}

const server = http.createServer((req, res) => {
  const file = resolve(new URL(req.url, 'http://localhost').pathname);
  if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    return res.end('Not found');
  }
  res.writeHead(200, {
    'content-type': TYPES[path.extname(file)] || 'application/octet-stream',
    'cache-control': 'no-store',
  });
  fs.createReadStream(file).pipe(res);
});

const port = Number(process.env.PORT || 8080);
if (require.main === module) {
  server.listen(port, () => console.log('Tranche pages: http://localhost:' + port));
}
module.exports = { server, resolve };

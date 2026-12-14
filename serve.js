// Tiny zero-dependency static server for local development.
//
//   npm start          only this computer can open it (http://localhost:5173)
//   npm run start:lan  also your phone on the same Wi-Fi; only do this on a network you trust
//
// It never serves hidden files or folders (.git, .claude, …) and only answers GET/HEAD.
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const root = __dirname;
const port = Number(process.env.PORT) || 5173;
const lan = process.argv.includes('--lan');
const host = lan ? '0.0.0.0' : '127.0.0.1';

const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const securityHeaders = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-cache',
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...securityHeaders, 'Content-Type': 'text/plain; charset=utf-8', ...headers });
  res.end(body);
}

const server = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed', { Allow: 'GET, HEAD' });

  let p;
  try {
    p = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch {
    return send(res, 400, 'Bad request'); // malformed %-encoding must not crash the server
  }
  if (p.includes('\0')) return send(res, 400, 'Bad request');
  if (p.endsWith('/')) p += 'index.html';

  // No hidden files or folders, in any part of the path.
  if (p.split(/[\\/]/).some((part) => part.startsWith('.'))) return send(res, 404, 'Not found');

  const file = path.join(root, path.normalize(p));
  if (!file.startsWith(root + path.sep)) return send(res, 403, 'Forbidden');

  fs.stat(file, (err, stat) => {
    if (err || !stat.isFile()) return send(res, 404, 'Not found');
    res.writeHead(200, { ...securityHeaders, 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
  });
});

server.on('clientError', (err, socket) => socket.destroy());

server.listen(port, host, () => {
  console.log(`Gym Tracker: http://localhost:${port}`);
  if (!lan) {
    console.log('Only this computer can open it. To test on your phone over Wi-Fi: npm run start:lan');
    return;
  }
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) {
      if (i.family === 'IPv4' && !i.internal) console.log(`On your phone (same Wi-Fi): http://${i.address}:${port}`);
    }
  }
});

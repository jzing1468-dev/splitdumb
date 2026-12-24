const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// Lightweight reverse proxy for SplitDumb
// Serves static SPA files under /splitdumb/ (cached async + gzip + ETag)
// Proxies /splitdumb/api/ → backend on 3001 (keep-alive agent)

const PORT = parseInt(process.env.PORT, 10) || 7780;
const HOST = process.env.HOST || '127.0.0.1';
const BACKEND_PORT = parseInt(process.env.BACKEND_PORT, 10) || 3001;
const BASE_PATH = '/splitdumb';
const STATIC_DIR = path.resolve(__dirname, 'client', 'dist');
const MAX_JSON_BODY_BYTES = 1 * 1024 * 1024;       // 1 MB cap for non-multipart API bodies
const MAX_MULTIPART_BODY_BYTES = 12 * 1024 * 1024; // 12 MB cap (10 MB file + multipart overhead)
const MAX_STATIC_CACHE_ENTRIES = 200;
const GZIP_MIN_BYTES = 256;
const COMPRESSIBLE_EXTS = new Set(['.html', '.js', '.css', '.json', '.svg']);

const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const BASE_SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'x-robots-tag': 'noindex, nofollow',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
};

const APP_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
].join('; ');

function isInsideDir(baseDir, candidate) {
  const resolved = path.resolve(candidate);
  return resolved === baseDir || resolved.startsWith(baseDir + path.sep);
}

function acceptsGzip(req) {
  return /\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''));
}

function createProxyServer(opts = {}) {
  const backendPort = opts.backendPort || BACKEND_PORT;
  const staticDir = path.resolve(opts.staticDir || STATIC_DIR);
  const assetsPrefix = path.join(staticDir, 'assets') + path.sep;
  const backendAgent = new http.Agent({ keepAlive: true, maxSockets: 128 });
  const staticCache = new Map();

  async function loadStaticEntry(filePath) {
    let resolved = filePath;
    let st;
    try {
      st = await fs.promises.stat(resolved);
      if (!st.isFile()) {
        resolved = path.join(staticDir, 'index.html');
        st = await fs.promises.stat(resolved);
      }
    } catch {
      resolved = path.join(staticDir, 'index.html');
      st = await fs.promises.stat(resolved);
    }

    const cached = staticCache.get(resolved);
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
      return { resolved, entry: cached };
    }

    const content = await fs.promises.readFile(resolved);
    const ext = path.extname(resolved).toLowerCase();
    const contentType = mimeTypes[ext] || 'application/octet-stream';
    const gzip = (COMPRESSIBLE_EXTS.has(ext) && content.length >= GZIP_MIN_BYTES)
      ? zlib.gzipSync(content, { level: 6 })
      : null;
    const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
    const isImmutableAsset = resolved.startsWith(assetsPrefix);
    const cacheControl = ext === '.html'
      ? 'no-cache'
      : isImmutableAsset
        ? 'public, max-age=31536000, immutable'
        : 'public, max-age=3600';

    const entry = {
      mtimeMs: st.mtimeMs,
      size: st.size,
      ext,
      contentType,
      content,
      gzip,
      etag,
      cacheControl,
    };

    if (staticCache.size >= MAX_STATIC_CACHE_ENTRIES && !staticCache.has(resolved)) {
      const oldestKey = staticCache.keys().next().value;
      if (oldestKey !== undefined) staticCache.delete(oldestKey);
    }
    staticCache.set(resolved, entry);
    return { resolved, entry };
  }

  const server = http.createServer((req, res) => {
    let url;
    try {
      url = new URL(req.url, `http://127.0.0.1:${PORT}`);
    } catch {
      res.writeHead(400, { ...BASE_SECURITY_HEADERS, 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Malformed request URL' }));
      return;
    }

    // API proxy: /splitdumb/api/v1/... → http://127.0.0.1:3001/api/v1/...
    if (url.pathname.startsWith(`${BASE_PATH}/api/`)) {
      const targetPath = url.pathname.slice(BASE_PATH.length);
      const isMultipart = (req.headers['content-type'] || '').toLowerCase().includes('multipart/form-data');
      const maxBodyBytes = isMultipart ? MAX_MULTIPART_BODY_BYTES : MAX_JSON_BODY_BYTES;
      const contentLength = parseInt(req.headers['content-length'] || '0', 10);
      if (Number.isFinite(contentLength) && contentLength > maxBodyBytes) {
        res.writeHead(413, { ...BASE_SECURITY_HEADERS, 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Request payload too large' }));
        req.resume();
        return;
      }

      const forwardHeaders = { ...req.headers, host: `127.0.0.1:${backendPort}` };
      const remoteAddr = req.socket?.remoteAddress;
      if (remoteAddr) {
        forwardHeaders['x-forwarded-for'] = req.headers['x-forwarded-for']
          ? `${req.headers['x-forwarded-for']}, ${remoteAddr}`
          : remoteAddr;
      }

      const proxyReq = http.request(
        {
          hostname: '127.0.0.1',
          port: backendPort,
          path: targetPath + url.search,
          method: req.method,
          headers: forwardHeaders,
          agent: backendAgent,
        },
        (proxyRes) => {
          // Forward backend headers with baseline security headers. Preserve
          // immutable cache-control on binary attachments; default all other
          // API responses to no-store.
          const headers = { ...BASE_SECURITY_HEADERS, ...proxyRes.headers };
          const upstreamCc = String(proxyRes.headers['cache-control'] || '');
          if (upstreamCc.includes('immutable')) {
            headers['cache-control'] = upstreamCc;
            delete headers['pragma'];
            delete headers['expires'];
          } else {
            headers['cache-control'] = 'no-store, no-cache, must-revalidate, proxy-revalidate';
            headers['pragma'] = 'no-cache';
            headers['expires'] = '0';
          }
          res.writeHead(proxyRes.statusCode, headers);
          proxyRes.pipe(res);
        }
      );

      let aborted = false;
      proxyReq.on('error', () => {
        if (aborted || res.headersSent) return;
        res.writeHead(502, { ...BASE_SECURITY_HEADERS, 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Backend unavailable' }));
      });

      // Stream request body with a strict byte cap instead of unbounded memory buffering
      let receivedBytes = 0;
      req.on('data', (chunk) => {
        receivedBytes += chunk.length;
        if (receivedBytes > maxBodyBytes) {
          aborted = true;
          proxyReq.destroy();
          if (!res.headersSent) {
            res.writeHead(413, { ...BASE_SECURITY_HEADERS, 'content-type': 'application/json' });
            res.end(JSON.stringify({ error: 'Request payload too large' }));
          }
          req.destroy();
          return;
        }
        if (!proxyReq.write(chunk)) req.pause();
      });
      proxyReq.on('drain', () => req.resume());
      req.on('end', () => {
        if (!aborted) proxyReq.end();
      });
      req.on('error', () => {
        aborted = true;
        proxyReq.destroy();
      });
      return;
    }

    // Static files: serve from client/dist with strict directory containment
    let filePath;
    if (url.pathname === BASE_PATH || url.pathname === BASE_PATH + '/') {
      filePath = path.join(staticDir, 'index.html');
    } else if (url.pathname.startsWith(BASE_PATH + '/')) {
      let relativePath;
      try {
        relativePath = decodeURIComponent(url.pathname.slice(BASE_PATH.length + 1));
      } catch {
        res.writeHead(400, { ...BASE_SECURITY_HEADERS, 'content-type': 'text/plain' });
        res.end('Bad request');
        return;
      }
      if (relativePath.includes('\0')) {
        res.writeHead(400, { ...BASE_SECURITY_HEADERS, 'content-type': 'text/plain' });
        res.end('Bad request');
        return;
      }
      const candidate = path.resolve(staticDir, relativePath);
      if (!isInsideDir(staticDir, candidate)) {
        res.writeHead(403, { ...BASE_SECURITY_HEADERS, 'content-type': 'text/plain' });
        res.end('Forbidden');
        return;
      }
      // Never serve source maps publicly even if a stale .map file exists on disk
      if (candidate.endsWith('.map')) {
        res.writeHead(404, { ...BASE_SECURITY_HEADERS, 'content-type': 'text/plain' });
        res.end('Not found');
        return;
      }
      filePath = candidate;
    } else {
      // Root requests — redirect to /splitdumb/
      res.writeHead(302, { ...BASE_SECURITY_HEADERS, Location: BASE_PATH + '/' });
      res.end();
      return;
    }

    loadStaticEntry(filePath)
      .then(({ entry }) => {
        const headers = {
          ...BASE_SECURITY_HEADERS,
          'content-type': entry.contentType,
          'cache-control': entry.cacheControl,
          etag: entry.etag,
        };
        if (entry.ext === '.html') {
          headers['content-security-policy'] = APP_CSP;
        }
        if (entry.gzip) {
          headers['vary'] = 'Accept-Encoding';
        }
        if (req.headers['if-none-match'] === entry.etag) {
          res.writeHead(304, headers);
          res.end();
          return;
        }
        if (entry.gzip && acceptsGzip(req)) {
          headers['content-encoding'] = 'gzip';
          headers['content-length'] = entry.gzip.length;
          res.writeHead(200, headers);
          res.end(req.method === 'HEAD' ? undefined : entry.gzip);
          return;
        }
        headers['content-length'] = entry.content.length;
        res.writeHead(200, headers);
        res.end(req.method === 'HEAD' ? undefined : entry.content);
      })
      .catch(() => {
        if (!res.headersSent) {
          res.writeHead(404, { ...BASE_SECURITY_HEADERS, 'content-type': 'text/plain' });
          res.end('Not found');
        }
      });
  });

  server.on('close', () => {
    backendAgent.destroy();
  });

  return server;
}

module.exports = { createProxyServer };

if (process.env.PROXY_NO_LISTEN !== '1') {
  const server = createProxyServer();
  server.listen(PORT, HOST, () => {
    console.log(`SplitDumb proxy running on ${HOST}:${PORT}`);
    console.log(`  Static: ${BASE_PATH}/ → ${STATIC_DIR}`);
    console.log(`  API:    ${BASE_PATH}/api/ → http://127.0.0.1:${BACKEND_PORT}/api/`);
  });
}

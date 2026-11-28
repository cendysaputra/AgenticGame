// HTTP: the web board, its live updates (SSE), a small JSON API, and MCP over Streamable HTTP at /mcp.
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { randomUUID, createHash } from 'node:crypto';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { agentOp, LocalAgent } from './agent.js';
import { createMcpServer } from './mcp.js';

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'],
  '/sw.js': ['sw.js', 'text/javascript; charset=utf-8'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
  '/icon-192.png': ['icon-192.png', 'image/png'],
  '/icon-512.png': ['icon-512.png', 'image/png'],
};

// Every static file is read once at startup and kept in memory (gzipped where it helps).
function loadStatic(dir) {
  const out = new Map();
  for (const [route, [file, type]] of Object.entries(STATIC)) {
    let body;
    try {
      body = readFileSync(join(dir, file));
    } catch {
      continue;
    }
    const text = !type.startsWith('image/png');
    out.set(route, {
      type,
      body,
      gz: text ? gzipSync(body) : null,
      etag: '"' + createHash('sha1').update(body).digest('hex').slice(0, 16) + '"',
    });
  }
  return out;
}

export function createHttpServer(game, { publicDir, host = '127.0.0.1', version }) {
  const files = loadStatic(publicDir);
  const openToNetwork = !LOOPBACK.has(host);
  const sessions = new Map(); // MCP session id -> transport
  const clients = new Set(); // SSE responses

  // ---- live updates: coalesce changes in the same tick into one push ----
  let queued = false;
  let lastSent = '';
  const push = () => {
    queued = false;
    if (!clients.size) return;
    const json = JSON.stringify(game.boardView());
    if (json === lastSent) return;
    lastSent = json;
    for (const res of clients) res.write(`data: ${json}\n\n`);
  };
  game.on('change', () => {
    if (!queued) {
      queued = true;
      setImmediate(push);
    }
  });
  // one timer for every viewer: keeps the connection alive and notices agents going quiet
  const beat = setInterval(() => {
    if (!clients.size) return;
    for (const res of clients) res.write(': ping\n\n');
    push();
  }, 20_000);
  beat.unref();

  const send = (res, code, obj) => {
    const body = JSON.stringify(obj);
    res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(body);
  };

  const readJson = (req) =>
    new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > 64 * 1024) {
          reject(new Error('Body too large'));
          req.destroy();
        } else chunks.push(c);
      });
      req.on('end', () => {
        try {
          resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
        } catch {
          reject(new Error('Invalid JSON'));
        }
      });
      req.on('error', reject);
    });

  // Block DNS rebinding: only answer requests addressed to this machine, unless the user opened it up.
  const hostOk = (req) => {
    if (openToNetwork) return true;
    const h = (req.headers.host || '').replace(/:\d+$/, '');
    if (!LOOPBACK.has(h)) return false;
    const o = req.headers.origin;
    if (o) {
      try {
        if (!LOOPBACK.has(new URL(o).hostname)) return false;
      } catch {
        return false;
      }
    }
    return true;
  };

  async function handleMcp(req, res) {
    const sid = req.headers['mcp-session-id'];
    let body;
    if (req.method === 'POST') body = await readJson(req);
    let transport = sid && sessions.get(sid);
    if (!transport) {
      if (req.method !== 'POST' || sid || !isInitializeRequest(body)) {
        return send(res, sid ? 404 : 400, { jsonrpc: '2.0', error: { code: -32000, message: sid ? 'Unknown session' : 'Start with an initialize request' }, id: null });
      }
      transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (id) => sessions.set(id, transport),
      });
      transport.onclose = () => transport.sessionId && sessions.delete(transport.sessionId);
      await createMcpServer(new LocalAgent(game), version).connect(transport);
    }
    await transport.handleRequest(req, res, body);
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (!hostOk(req)) return send(res, 403, { error: 'Forbidden host' });
      const url = new URL(req.url, 'http://x');
      const p = url.pathname;

      if (p === '/mcp') return await handleMcp(req, res);

      const f = req.method === 'GET' && files.get(p);
      if (f) {
        if (req.headers['if-none-match'] === f.etag) {
          res.writeHead(304);
          return res.end();
        }
        const gz = f.gz && /\bgzip\b/.test(req.headers['accept-encoding'] || '');
        res.writeHead(200, {
          'content-type': f.type,
          'cache-control': 'no-cache',
          etag: f.etag,
          ...(gz ? { 'content-encoding': 'gzip' } : {}),
          vary: 'accept-encoding',
        });
        return res.end(gz ? f.gz : f.body);
      }

      if (req.method === 'GET' && p === '/api/ping') return send(res, 200, { app: 'agentic-chess', version });
      if (req.method === 'GET' && p === '/api/state') return send(res, 200, game.boardView());

      if (req.method === 'GET' && p === '/api/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
        res.write(`retry: 2000\ndata: ${JSON.stringify(game.boardView())}\n\n`);
        clients.add(res);
        req.on('close', () => clients.delete(res));
        return;
      }

      if (req.method === 'POST' && p === '/api/move') {
        const b = await readJson(req);
        game.humanMove({ from: String(b.from), to: String(b.to), promotion: b.promotion ? String(b.promotion) : undefined });
        return send(res, 200, game.boardView());
      }

      if (req.method === 'POST' && p === '/api/new') {
        const b = await readJson(req);
        if (b.mode === 'agents') game.reset({ mode: 'agents' });
        else game.reset({ mode: 'human', human: b.human === 'b' ? 'b' : 'w' });
        return send(res, 200, game.boardView());
      }

      const m = p.match(/^\/api\/agent\/(join|new|state|move|wait|resign)$/);
      if (req.method === 'POST' && m) {
        const b = await readJson(req);
        const ac = new AbortController();
        res.on('close', () => !res.writableEnded && ac.abort());
        const { token, ...args } = b;
        const r = await agentOp(game, m[1], typeof token === 'string' ? token : null, args, { signal: ac.signal });
        if (!res.writableEnded) send(res, 200, r);
        return;
      }

      send(res, 404, { error: 'Not found' });
    } catch (e) {
      if (!res.headersSent) send(res, 400, { error: e.message || String(e) });
      else res.end();
    }
  });
  server.keepAliveTimeout = 65_000;
  server.requestTimeout = 0; // long waits are fine; each has its own timeout
  return server;
}

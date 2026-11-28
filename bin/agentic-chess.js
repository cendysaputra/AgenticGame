#!/usr/bin/env node
// agentic-chess: chess board in the browser, opponents over MCP.
//   agentic-chess            stdio MCP server + web board (for Claude Desktop, Claude Code, Cursor...)
//   agentic-chess --http     web board + MCP over HTTP at /mcp only (good for Agent vs Agent)
// If the port is already served by another agentic-chess, the stdio server joins that game instead.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { spawn } from 'node:child_process';
import { networkInterfaces } from 'node:os';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { Game } from '../src/game.js';
import { createHttpServer } from '../src/http.js';
import { createMcpServer } from '../src/mcp.js';
import { LocalAgent, RemoteAgent } from '../src/agent.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const log = (...a) => console.error('[agentic-chess]', ...a); // stdout belongs to MCP

const argv = process.argv.slice(2);
const flag = (n) => argv.includes(`--${n}`);
const opt = (n, d) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
if (flag('help') || flag('h')) {
  console.log(`agentic-chess ${version}

Usage: agentic-chess [--http] [--port 3737] [--host 127.0.0.1] [--open]

  (default)   MCP over stdio, plus the web board on http://localhost:<port>
  --http      Only the HTTP server: web board + MCP at http://localhost:<port>/mcp
  --port      Port for the board and HTTP MCP (env PORT, default 3737)
  --host      Interface to listen on (default 127.0.0.1; use 0.0.0.0 to share on your network)
  --open      Open the board in your browser`);
  process.exit(0);
}

const port = Number(opt('port', process.env.PORT || 3737));
const host = opt('host', process.env.HOST || '127.0.0.1');
const httpOnly = flag('http');
const LOCAL_ALIASES = new Set(['0.0.0.0', '::', '127.0.0.1', '::1']);
const boardUrl = `http://${LOCAL_ALIASES.has(host) ? 'localhost' : host.includes(':') ? `[${host}]` : host}:${port}`;

function openBrowser(url) {
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  try {
    spawn(cmd, args, { stdio: 'ignore', detached: true }).unref();
  } catch {
    /* no browser available */
  }
}

async function existingServer() {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/ping`, { signal: AbortSignal.timeout(1500) });
    const j = await r.json();
    return j.app === 'agentic-chess';
  } catch {
    return false;
  }
}

async function startStdio(agent) {
  const server = createMcpServer(agent, version);
  const transport = new StdioServerTransport();
  transport.onclose = () => process.exit(0);
  await server.connect(transport);
}

const game = new Game({ boardUrl });
const httpServer = createHttpServer(game, { publicDir: join(root, 'public'), host, version });

// Addresses a phone on the same Wi-Fi can open, when listening on all interfaces
function lanUrls() {
  if (host !== '0.0.0.0' && host !== '::') return [];
  return Object.values(networkInterfaces())
    .flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal)
    .map((i) => `http://${i.address}:${port}`);
}

httpServer.once('error', async (err) => {
  if (err.code !== 'EADDRINUSE') {
    log(err.message);
    process.exit(1);
  }
  if (!(await existingServer())) {
    log(`Port ${port} is in use by another program. Try --port 3738.`);
    process.exit(1);
  }
  if (httpOnly) {
    log(`Already running at ${boardUrl}`);
    process.exit(0);
  }
  log(`Joining the game already running at ${boardUrl}`);
  await startStdio(new RemoteAgent(`http://127.0.0.1:${port}`));
});

httpServer.listen(port, host, async () => {
  log(`Board: ${boardUrl}${httpOnly ? `   MCP: ${boardUrl}/mcp` : ''}`);
  for (const u of lanUrls()) log(`On your network: ${u}`);
  if (flag('open')) openBrowser(boardUrl);
  if (!httpOnly) await startStdio(new LocalAgent(game));
});

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(0));

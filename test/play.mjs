// End-to-end test: real MCP clients play through the real server.
//  1. Agent (stdio) vs human (web API): a few moves each, board state and SSE must follow.
//  2. Agent vs Agent: one stdio agent hosts the board, a second stdio process joins it,
//     an HTTP MCP client watches; they play Fool's Mate and the result must be "black wins".
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const PORT = Number(process.env.TEST_PORT || 3799);
const BASE = `http://127.0.0.1:${PORT}`;
const bin = fileURLToPath(new URL('../bin/agentic-chess.js', import.meta.url));
const log = (...a) => console.log('·', ...a);

async function stdioAgent(name) {
  const c = new Client({ name, version: '1.0.0' });
  await c.connect(new StdioClientTransport({ command: process.execPath, args: [bin, '--port', String(PORT)], stderr: 'ignore' }));
  return c;
}
async function httpAgent(name) {
  const c = new Client({ name, version: '1.0.0' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`)));
  return c;
}
async function call(c, name, args = {}) {
  const r = await c.callTool({ name, arguments: args });
  const text = r.content[0].text;
  if (r.isError) return { error: text };
  return JSON.parse(text.slice(text.indexOf('{')));
}
const api = async (path, body) => {
  const r = await fetch(BASE + path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
  return r.json();
};
const waitUntil = async (fn, ms = 5000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('timed out');
};

// ---------- 1. agent vs human ----------
const A = await stdioAgent('agent-a');
await waitUntil(async () => (await fetch(`${BASE}/api/ping`).catch(() => null))?.ok);
const tools = (await A.listTools()).tools.map((t) => t.name);
assert.deepEqual(tools.sort(), ['get_state', 'join_game', 'make_move', 'new_game', 'resign', 'wait_for_turn']);
log('tools:', tools.join(', '));

// count SSE pushes while we play
let pushes = 0;
const sse = new AbortController();
fetch(`${BASE}/api/events`, { signal: sse.signal }).then(async (r) => {
  const rd = r.body.getReader();
  for (;;) {
    const { value, done } = await rd.read();
    if (done) break;
    pushes += (new TextDecoder().decode(value).match(/^data: /gm) || []).length;
  }
}).catch(() => {});

let s = await call(A, 'new_game', { opponent: 'human', color: 'white', name: 'Claude' });
assert.equal(s.you, 'white');
assert.equal(s.your_turn, true, 'white moves first');
assert.ok(s.board_url.startsWith('http://localhost'));
let board = await api('/api/state');
assert.equal(board.human, 'b');
assert.equal(board.seats.w.name, 'Claude');

// not-your-turn and illegal moves are refused clearly
let bad = await call(A, 'make_move', { move: 'e5' });
assert.match(bad.error, /Illegal move/);
const humanEarly = await api('/api/move', { from: 'e7', to: 'e5' });
assert.match(humanEarly.error, /giliran/);

for (let ply = 0; ply < 6; ply++) {
  s = await call(A, 'wait_for_turn', { timeout_seconds: 10 });
  assert.equal(s.event, 'your_turn');
  const mv = s.legal_moves[ply % s.legal_moves.length];
  s = await call(A, 'make_move', { move: mv });
  assert.equal(s.played, mv);
  board = await api('/api/state');
  assert.ok(board.legal.length > 0, 'human has legal moves');
  const u = board.legal[(ply * 7) % board.legal.length];
  // the human moves while the agent is already waiting
  const waiting = call(A, 'wait_for_turn', { timeout_seconds: 10 });
  await new Promise((r) => setTimeout(r, 100));
  const st = await api('/api/state');
  assert.equal(st.seats.w.online, true);
  await api('/api/move', { from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
  s = await waiting;
  assert.equal(s.event, 'your_turn');
}
board = await api('/api/state');
assert.equal(board.sans.length, 12);
await new Promise((r) => setTimeout(r, 200));
assert.ok(pushes >= 12, `SSE pushed ${pushes} updates`);
log(`agent vs human: 12 plies, ${pushes} SSE pushes, PGN: ${s.pgn}`);

// timeout returns cleanly
s = await call(A, 'make_move', { move: s.legal_moves[0] });
const t0 = Date.now();
s = await call(A, 'wait_for_turn', { timeout_seconds: 1 });
assert.equal(s.event, 'timeout');
assert.ok(Date.now() - t0 < 2500);
log('wait_for_turn timeout ok');

// ---------- 2. agent vs agent ----------
s = await call(A, 'new_game', { opponent: 'agent', color: 'white', name: 'Claude' });
assert.equal(s.mode, 'agent_vs_agent');
assert.equal(s.opponent.seat, 'empty');

const B = await stdioAgent('agent-b'); // second process: port is taken, so it joins over HTTP
let sb = await call(B, 'join_game', { name: 'GPT' });
assert.equal(sb.you, 'black');
board = await api('/api/state');
assert.equal(board.mode, 'agents');
assert.equal(board.seats.b.name, 'GPT');

const W = await httpAgent('watcher'); // MCP over HTTP, no free seat left
const full = await call(W, 'join_game', {});
assert.match(full.error, /No free seat/);
const watch = await call(W, 'get_state');
assert.equal(watch.you, null);
log('third agent refused a seat:', full.error);

// black can't move on white's turn
bad = await call(B, 'make_move', { move: 'e5' });
assert.match(bad.error, /not your turn/);

const play = async (agent, moves) => {
  let st;
  for (const m of moves) {
    st = await call(agent, 'wait_for_turn', { timeout_seconds: 10 });
    assert.equal(st.event, 'your_turn', JSON.stringify(st));
    st = await call(agent, 'make_move', { move: m });
    assert.ok(!st.error, st.error);
  }
  return call(agent, 'wait_for_turn', { timeout_seconds: 10 });
};
const [endW, endB] = await Promise.all([play(A, ['f3', 'g2g4']), play(B, ['e5', 'Qh4#'])]);
assert.equal(endW.event, 'game_over');
assert.equal(endW.result, 'black wins by checkmate');
assert.equal(endB.status, 'over');
board = await api('/api/state');
assert.deepEqual(board.over, { winner: 'b', reason: 'checkmate' });
log(`agent vs agent: ${endB.pgn} -> ${endB.result}`);

// rematch from the board keeps both agents seated
await api('/api/new', { mode: 'agents' });
board = await api('/api/state');
assert.equal(board.seats.w.name, 'Claude');
assert.equal(board.seats.b.name, 'GPT');
sb = await call(B, 'resign');
assert.equal(sb.result, 'white wins by resignation');
log('rematch + resign ok');

// static files for the app
for (const p of ['/', '/manifest.webmanifest', '/sw.js', '/icon.svg']) {
  const r = await fetch(BASE + p);
  assert.equal(r.status, 200, p);
}
const big = await fetch(BASE + '/', { headers: { 'accept-encoding': 'gzip' } });
log('page gzip:', big.headers.get('content-encoding'), 'size:', (await big.arrayBuffer()).byteLength, 'bytes');

sse.abort();
await W.close();
await B.close();
await A.close();
console.log('\nAll checks passed.');
process.exit(0);

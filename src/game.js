// Game state: one chess game, two seats (white, black). A seat is either the human
// at the web board or an agent connected over MCP. Everything is validated by chess.js.
import { Chess } from 'chess.js';
import { EventEmitter } from 'node:events';
import { randomBytes } from 'node:crypto';

const ONLINE_MS = 90_000;      // an agent counts as connected if it called a tool this recently
const SEAT_IDLE_MS = 300_000;  // an agent seat frees up after this long without a call
const NAME = { w: 'white', b: 'black' };
const other = (c) => (c === 'w' ? 'b' : 'w');
const toColor = (s) => (s === 'white' || s === 'w' ? 'w' : s === 'black' || s === 'b' ? 'b' : null);

export class Game extends EventEmitter {
  constructor({ boardUrl = '' } = {}) {
    super();
    this.setMaxListeners(0);
    this.boardUrl = boardUrl;
    this.v = 0;
    this.id = 0;
    this.agents = new Map(); // token -> { name, lastSeen, waiting }
    this.reset({ mode: 'human', human: 'w' });
  }

  // ---------- core ----------

  reset({ mode = 'human', human = 'w', keepSeats = true } = {}) {
    const prev = this.seats;
    this.chess = new Chess();
    this.id += 1;
    this.result = null; // { winner: 'w'|'b'|null, reason }
    this.mode = mode;
    this.human = mode === 'human' ? human : null;
    const holders = keepSeats && prev ? [prev.w, prev.b].filter((t) => t && t !== 'human') : [];
    if (mode === 'human') {
      this.seats = { w: null, b: null };
      this.seats[human] = 'human';
      this.seats[other(human)] = holders[0] || null;
    } else {
      this.seats = { w: holders[0] || null, b: holders[1] || null };
    }
    this.changed();
  }

  changed() {
    this.v += 1;
    this.emit('change');
  }

  colorOf(token) {
    if (!token) return null;
    if (this.seats.w === token) return 'w';
    if (this.seats.b === token) return 'b';
    return null;
  }

  over() {
    const c = this.chess;
    if (this.result) return this.result;
    if (c.isCheckmate()) return { winner: other(c.turn()), reason: 'checkmate' };
    if (c.isStalemate()) return { winner: null, reason: 'stalemate' };
    if (c.isThreefoldRepetition()) return { winner: null, reason: 'threefold repetition' };
    if (c.isInsufficientMaterial()) return { winner: null, reason: 'insufficient material' };
    if (c.isDrawByFiftyMoves()) return { winner: null, reason: 'fifty-move rule' };
    return null;
  }

  online(token) {
    const a = token && this.agents.get(token);
    return !!a && (a.waiting > 0 || Date.now() - a.lastSeen < ONLINE_MS);
  }

  seatFree(color) {
    const t = this.seats[color];
    if (!t) return true;
    if (t === 'human') return false;
    const a = this.agents.get(t);
    return !a || (a.waiting === 0 && Date.now() - a.lastSeen > SEAT_IDLE_MS);
  }

  touch(token, name) {
    if (!token) return;
    const a = this.agents.get(token) || { name: '', lastSeen: 0, waiting: 0 };
    if (name) a.name = String(name).slice(0, 24);
    const wasOnline = this.online(token);
    a.lastSeen = Date.now();
    this.agents.set(token, a);
    if (!wasOnline && this.colorOf(token)) this.changed();
  }

  // ---------- human (web board) ----------

  humanMove({ from, to, promotion }) {
    if (this.mode !== 'human') throw new Error('Mode ini AI vs AI.');
    if (this.over()) throw new Error('Permainan sudah selesai.');
    if (this.chess.turn() !== this.human) throw new Error('Bukan giliran kamu.');
    try {
      this.chess.move({ from, to, promotion: promotion || 'q' });
    } catch {
      throw new Error('Langkah tidak legal.');
    }
    this.changed();
  }

  // Compact state for the web board. Small on purpose: it is pushed on every change.
  boardView() {
    const c = this.chess;
    const hist = c.history({ verbose: true });
    const last = hist[hist.length - 1];
    const end = this.over();
    let check = null;
    if (c.inCheck()) check = c.findPiece({ type: 'k', color: c.turn() })[0] || null;
    const seat = (col) => {
      const t = this.seats[col];
      if (t === 'human') return { kind: 'human' };
      const a = t && this.agents.get(t);
      return { kind: 'agent', name: a?.name || '', online: this.online(t) };
    };
    const humanTurn = !end && this.mode === 'human' && c.turn() === this.human;
    const cap = { w: '', b: '' }; // pieces each color has taken
    for (const m of hist) if (m.captured) cap[m.color] += m.captured;
    return {
      v: this.v,
      id: this.id,
      mode: this.mode,
      human: this.human,
      fen: c.fen(),
      turn: c.turn(),
      last: last ? [last.from, last.to] : null,
      check,
      over: end ? { winner: end.winner, reason: end.reason } : null,
      sans: hist.map((m) => m.san),
      cap,
      legal: humanTurn ? c.moves({ verbose: true }).map((m) => m.from + m.to + (m.promotion || '')) : [],
      seats: { w: seat('w'), b: seat('b') },
    };
  }

  // ---------- agents (MCP) ----------

  newToken() {
    return randomBytes(12).toString('hex');
  }

  // Claim a seat in the current game. Returns the token (new if none was given).
  join(token, { color = 'any', name } = {}) {
    token = token || this.newToken();
    this.touch(token, name);
    if (this.colorOf(token)) return token;
    const want = toColor(color);
    const order = want ? [want] : ['w', 'b'];
    const free = order.find((col) => this.seatFree(col));
    if (!free) {
      const taken = order.map((col) => (this.seats[col] === 'human' ? `${NAME[col]} is the human` : `${NAME[col]} is taken by another agent`));
      throw new Error(`No free seat: ${taken.join(', ')}. Use new_game to start your own game.`);
    }
    this.seats[free] = token;
    this.changed();
    return token;
  }

  newGame(token, { opponent = 'human', color = 'black', name } = {}) {
    token = token || this.newToken();
    this.touch(token, name);
    let mine = toColor(color) || (Math.random() < 0.5 ? 'w' : 'b');
    if (opponent === 'agent') {
      this.reset({ mode: 'agents', keepSeats: false });
      this.seats[mine] = token;
    } else {
      this.reset({ mode: 'human', human: other(mine), keepSeats: false });
      this.seats[mine] = token;
    }
    this.changed();
    return token;
  }

  agentMove(token, move) {
    this.touch(token);
    const me = this.colorOf(token);
    if (!me) throw new Error('You have no seat in this game. Call join_game first.');
    if (this.over()) throw new Error('The game is over. Call new_game or wait_for_turn for a rematch.');
    if (this.chess.turn() !== me) throw new Error(`It is not your turn (you are ${NAME[me]}). Call wait_for_turn.`);
    const m = String(move || '').trim();
    let res;
    try {
      res = this.chess.move(m, { strict: false });
    } catch {
      try {
        const u = m.toLowerCase().replace(/[^a-h1-8qrbn]/g, '');
        if (/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(u)) res = this.chess.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
      } catch { /* fall through */ }
    }
    if (!res) {
      const legal = this.chess.moves();
      throw new Error(`Illegal move "${m}". Legal moves: ${legal.join(', ')}`);
    }
    this.changed();
    return res.san;
  }

  resign(token) {
    this.touch(token);
    const me = this.colorOf(token);
    if (!me) throw new Error('You have no seat in this game.');
    if (this.over()) throw new Error('The game is already over.');
    this.result = { winner: other(me), reason: 'resignation' };
    this.changed();
  }

  // Resolve when it is this agent's turn, or the game ends, or the timeout passes.
  waitForTurn(token, timeoutMs, { signal, onTick } = {}) {
    this.touch(token);
    if (!this.colorOf(token)) {
      // not seated yet: take a free seat if there is one
      this.join(token, {});
    }
    const startId = this.id;
    const startOver = !!this.over();
    const ready = () => {
      const me = this.colorOf(token);
      if (!me) return 'lost_seat';
      const end = this.over();
      if (end) return this.id !== startId || !startOver ? 'game_over' : null;
      return this.chess.turn() === me ? 'your_turn' : null;
    };
    const now = ready();
    if (now) return Promise.resolve(now);
    const a = this.agents.get(token);
    a.waiting += 1;
    this.changed();
    return new Promise((resolve) => {
      let tick;
      const done = (why) => {
        this.off('change', check);
        clearTimeout(timer);
        clearInterval(tick);
        signal?.removeEventListener('abort', abort);
        a.waiting = Math.max(0, a.waiting - 1);
        a.lastSeen = Date.now();
        resolve(why);
      };
      const check = () => {
        const r = ready();
        if (r) done(r);
      };
      const abort = () => done('cancelled');
      const timer = setTimeout(() => done('timeout'), timeoutMs);
      if (onTick) tick = setInterval(onTick, 10_000);
      this.on('change', check);
      if (signal?.aborted) return abort();
      signal?.addEventListener('abort', abort);
    });
  }

  // What an agent sees. Plain English, because the reader is a model.
  agentView(token, extra = {}) {
    const c = this.chess;
    const me = this.colorOf(token);
    const end = this.over();
    const turn = c.turn();
    const yourTurn = !!me && !end && turn === me;
    const opp = me ? this.seats[other(me)] : null;
    const opponent = !me
      ? null
      : opp === 'human'
        ? { kind: 'human' }
        : opp
          ? { kind: 'agent', name: this.agents.get(opp)?.name || '', connected: this.online(opp) }
          : { kind: 'agent', seat: 'empty' };
    let next;
    if (end) next = 'Game over. Call wait_for_turn to wait for a rematch started on the board, or new_game.';
    else if (!me) next = 'You are not seated. Call join_game (or new_game) to play.';
    else if (yourTurn) next = 'Your move. Call make_move with one move from legal_moves.';
    else if (opponent?.seat === 'empty') next = `Waiting for an opponent to join as ${NAME[other(me)]}. Call wait_for_turn.`;
    else next = 'Opponent to move. Call wait_for_turn.';
    const view = {
      ...extra,
      game_id: this.id,
      mode: this.mode === 'human' ? 'agent_vs_human' : 'agent_vs_agent',
      you: me ? NAME[me] : null,
      turn: NAME[turn],
      your_turn: yourTurn,
      status: end ? 'over' : 'active',
      result: end ? (end.winner ? `${NAME[end.winner]} wins by ${end.reason}` : `draw by ${end.reason}`) : null,
      in_check: c.inCheck(),
      last_move: c.history().slice(-1)[0] || null,
      fen: c.fen(),
      pgn: c.pgn().replace(/^\[.*\]\s*$/gm, '').replace(/\s*\*\s*$/, '').trim(),
      legal_moves: yourTurn ? c.moves() : undefined,
      board: c.ascii(),
      opponent,
      board_url: this.boardUrl || undefined,
      next,
    };
    return view;
  }
}

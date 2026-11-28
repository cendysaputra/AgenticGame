// One agent's connection to a game. Local: same process as the board.
// Remote: another process already serves the board on the port, so we talk to it over HTTP.

const MAX_WAIT_S = 600;

// The single place that turns a tool call into a game action. Used in-process and by the HTTP API.
export async function agentOp(game, op, token, args = {}, { signal, onTick } = {}) {
  switch (op) {
    case 'join':
      token = game.join(token, { color: args.color, name: args.name });
      return { token, view: game.agentView(token) };
    case 'new':
      token = game.newGame(token, { opponent: args.opponent, color: args.color, name: args.name });
      return { token, view: game.agentView(token) };
    case 'state':
      game.touch(token);
      return { token, view: game.agentView(token) };
    case 'move': {
      if (!game.colorOf(token)) token = game.join(token, {});
      const san = game.agentMove(token, args.move);
      return { token, view: game.agentView(token, { played: san }) };
    }
    case 'wait': {
      token = token || game.newToken();
      const s = Math.min(MAX_WAIT_S, Math.max(1, Number(args.timeout_seconds) || 50));
      const why = await game.waitForTurn(token, s * 1000, { signal, onTick });
      return { token, view: game.agentView(token, { event: why }) };
    }
    case 'resign':
      game.resign(token);
      return { token, view: game.agentView(token) };
    default:
      throw new Error(`Unknown op: ${op}`);
  }
}

export class LocalAgent {
  constructor(game) {
    this.game = game;
    this.token = null;
  }
  async call(op, args, opts) {
    const r = await agentOp(this.game, op, this.token, args, opts);
    this.token = r.token;
    return r.view;
  }
}

export class RemoteAgent {
  constructor(baseUrl) {
    this.base = baseUrl.replace(/\/$/, '');
    this.token = null;
  }
  async call(op, args = {}, { signal, onTick } = {}) {
    // long waits are split into chunks so no HTTP timeout gets in the way
    if (op === 'wait') {
      let left = Math.min(MAX_WAIT_S, Math.max(1, Number(args.timeout_seconds) || 50));
      let tick = onTick ? setInterval(onTick, 10_000) : null;
      try {
        for (;;) {
          const chunk = Math.min(left, 120);
          const view = await this.post('wait', { timeout_seconds: chunk }, signal);
          left -= chunk;
          if (view.event !== 'timeout' || left <= 0) return view;
        }
      } finally {
        clearInterval(tick);
      }
    }
    return this.post(op, args, signal);
  }
  async post(op, args, signal) {
    const res = await fetch(`${this.base}/api/agent/${op}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: this.token, ...args }),
      signal,
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body.error) throw new Error(body.error || `HTTP ${res.status}`);
    this.token = body.token || this.token;
    return body.view;
  }
}

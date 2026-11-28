// MCP tools. Each MCP connection gets its own server instance and its own agent (seat token).
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

const INSTRUCTIONS = `You are playing chess on a shared board that people watch in their browser.
How to play a whole game:
1. Call join_game to take a free seat (or new_game to start fresh). Tell the user the board_url so they can watch or play.
2. Loop: if your_turn is true, pick a strong move from legal_moves and call make_move. Otherwise call wait_for_turn and repeat.
3. Stop when status is "over" and report the result. wait_for_turn after a finished game waits for a rematch.
Play well: look at the opponent's threats, don't leave pieces hanging, take free material, and play a checkmate when you see one.
Moves use SAN (e4, Nf3, O-O, exd5, e8=Q); UCI like e2e4 also works.`;

function render(view) {
  const { board, ...rest } = view;
  return { content: [{ type: 'text', text: `${board}\n${JSON.stringify(rest, null, 1)}` }] };
}

export function createMcpServer(agent, version = '1.0.0') {
  const server = new McpServer({ name: 'agentic-chess', version }, { instructions: INSTRUCTIONS });

  const tool = (name, description, inputSchema, op, annotations = {}) =>
    server.registerTool(name, { description, inputSchema, annotations }, async (args, extra) => {
      try {
        let n = 0;
        const token = extra?._meta?.progressToken;
        const onTick = token !== undefined
          ? () => extra.sendNotification({ method: 'notifications/progress', params: { progressToken: token, progress: ++n, message: 'waiting for opponent' } }).catch(() => {})
          : undefined;
        return render(await agent.call(op, args, { signal: extra?.signal, onTick }));
      } catch (e) {
        return { isError: true, content: [{ type: 'text', text: e.message || String(e) }] };
      }
    });

  tool(
    'join_game',
    'Take a free seat in the game that is on the board right now. In agent-vs-human mode that is the seat opposite the human; in agent-vs-agent mode it is whichever color is still open. Returns the game state and board_url.',
    {
      color: z.enum(['white', 'black', 'any']).optional().describe('Seat you want. Default: any free seat.'),
      name: z.string().max(24).optional().describe('Short name shown on the board, e.g. "Claude" or "GPT".'),
    },
    'join'
  );

  tool(
    'new_game',
    'Start a fresh game and sit down in it. opponent "human" plays the person at the web board; opponent "agent" leaves the other seat open for another MCP agent to join with join_game. White always moves first.',
    {
      opponent: z.enum(['human', 'agent']).optional().describe('Who you play against. Default: human.'),
      color: z.enum(['white', 'black', 'random']).optional().describe('Your color. Default: black.'),
      name: z.string().max(24).optional().describe('Short name shown on the board.'),
    },
    'new'
  );

  tool(
    'get_state',
    'Read the current position: ASCII board, FEN, PGN, whose turn it is, your color, legal_moves when it is your turn, and the result if the game is over.',
    {},
    'state',
    { readOnlyHint: true }
  );

  tool(
    'make_move',
    'Play one move for your color. Only works on your turn. Use SAN exactly as in legal_moves (e.g. "Nf3", "O-O", "e8=Q") or UCI ("g1f3"). Illegal moves are rejected with the list of legal moves.',
    { move: z.string().min(2).max(10).describe('Your move in SAN or UCI.') },
    'move'
  );

  tool(
    'wait_for_turn',
    'Block until it is your turn, the game ends, or the timeout passes (then event is "timeout": just call it again). Use this after every move while the opponent thinks.',
    { timeout_seconds: z.number().int().min(1).max(600).optional().describe('Max seconds to wait. Default 50.') },
    'wait',
    { readOnlyHint: true }
  );

  tool('resign', 'Resign the current game. Your opponent wins.', {}, 'resign', { destructiveHint: true });

  return server;
}

'use strict';
// Tests for international draughts: the rules engine first (compulsory maximum
// capture, backwards capture, flying kings, crowning), then a real match over
// WebSockets to check the challenge flow and that illegal moves never land.

const { spawn } = require('child_process');
const WebSocket = require('ws');
const { Draughts, squareIndex, nameOf } = require('./lib/draughts');

const PORT = 3486;
const URL = `ws://127.0.0.1:${PORT}/ws/checkers`;

let failures = 0;
function check(name, cond, extra) {
  if (cond) console.log('   PASS ', name);
  else { failures++; console.log('   FAIL ', name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : '')); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Build a 10-row position from { square: piece } entries.
function position(pieces, turn = 'w') {
  const rows = Array.from({ length: 10 }, () => new Array(10).fill('.'));
  for (const [sq, ch] of Object.entries(pieces)) {
    const i = squareIndex(sq);
    if (i < 0) throw new Error('bad square ' + sq);
    rows[Math.floor(i / 10)][i % 10] = ch;
  }
  return new Draughts(rows.map(r => r.join('')), turn);
}
const notation = m => nameOf(m.from) + (m.captures.length ? 'x' : '-') + m.path.map(nameOf).join(m.captures.length ? 'x' : '-');

// ---------- rules engine ----------
function engine() {
  const start = new Draughts();
  check('20 pieces a side at the start', start.counts().w === 20 && start.counts().b === 20, start.counts());
  check('white is to move first', start.turn === 'w');
  const opening = start.moves();
  check('white has the 9 opening moves of international draughts', opening.length === 9, opening.map(notation));
  check('no opening move captures anything', opening.every(m => m.captures.length === 0));
  check('a piece cannot move onto a light square', opening.every(m => {
    const i = m.path[0];
    return (Math.floor(i / 10) + i % 10) % 2 === 1;
  }));

  // A man may take backwards; a quiet move is only forward.
  const back = position({ d6: 'w', e5: 'b' });
  const backMoves = back.moves();
  check('a man captures backwards', backMoves.some(m => notation(m) === 'd6xf4'),
    backMoves.map(notation));
  check('the only legal move is that capture', backMoves.length === 1, backMoves.map(notation));
  check('a quiet move is refused while a capture is compulsory',
    !!back.apply(squareIndex('d6'), [squareIndex('c7')]).error);

  // Compulsory maximum capture: a 1-for-1 and a 2-for-2 are both available,
  // only the longer one is legal.
  // b2 takes one piece; h2 can take two. Only the longer sequence is legal.
  const max = position({ b2: 'w', c3: 'b', e5: 'b', h2: 'w', i3: 'b' });
  const maxMoves = max.moves();
  check('only the maximum capture is legal', maxMoves.length === 1 && maxMoves[0].captures.length === 2,
    maxMoves.map(notation));
  check('the maximum capture is the two-jump chain', maxMoves[0] && notation(maxMoves[0]) === 'b2xd4xf6',
    maxMoves.map(notation));

  // Flying king: slides any distance, takes from a distance, lands anywhere beyond.
  const king = position({ a1: 'W', f6: 'b' });
  const kingMoves = king.moves();
  check('a king captures from a distance', kingMoves.length === 4 && kingMoves.every(m => m.captures.length === 1),
    kingMoves.map(notation));
  check('a king lands on every empty square beyond the taken piece',
    kingMoves.map(m => nameOf(m.path[0])).sort().join(',') === 'g7,h8,i9,j10',
    kingMoves.map(notation));
  const slide = position({ a1: 'W' });
  check('a king moves any distance along an empty diagonal', slide.moves().length === 9, slide.moves().length);

  // Crowning at the end of a move.
  const promo = position({ a9: 'w' });
  const up = promo.moves().find(m => nameOf(m.from) === 'a9' && nameOf(m.path[0]) === 'b10');
  check('a man can step onto the far row', !!up, promo.moves().map(notation));
  if (up) promo.apply(up.from, up.path);
  check('a man ending on the far row becomes a king', promo.board[squareIndex('b10')] === 'W', promo.boardString());

  // Passing over the far row mid-capture must NOT crown the piece.
  const through = position({ b8: 'w', c9: 'b', e9: 'b' });
  const throughMoves = through.moves();
  check('the chain over the far row is one double capture',
    throughMoves.length === 1 && throughMoves[0].captures.length === 2, throughMoves.map(notation));
  if (throughMoves[0]) through.apply(throughMoves[0].from, throughMoves[0].path);
  check('a man that only passes over the far row stays a man',
    through.board[squareIndex('f8')] === 'w', through.boardString());

  // No legal move loses.
  const blocked = position({ a1: 'w', b2: 'b', c3: 'b' });
  const res = blocked.result();
  check('a side with no legal move loses', res && res.winner === 'b' && res.reason === 'blocked', res);

  // A capture sequence must be continued to the end.
  const chain = position({ b2: 'w', c3: 'b', e5: 'b' });
  const chainMoves = chain.moves();
  check('a jump chain ends at the far landing square',
    chainMoves.length === 1 && notation(chainMoves[0]) === 'b2xd4xf6',
    chainMoves.map(notation));
}

// ---------- live match ----------
class Client {
  constructor(name) { this.name = name; this.msgs = []; this.state = {}; }
  connect() {
    return new Promise((res, rej) => {
      this.ws = new WebSocket(URL);
      this.ws.on('open', () => {
        this.ws.send(JSON.stringify({ t: 'hello', name: this.name }));
        res();
      });
      this.ws.on('error', rej);
      this.ws.on('close', () => { this.closed = true; });
      this.ws.on('message', raw => {
        const m = JSON.parse(raw);
        this.msgs.push(m.t);
        this.state[m.t] = m;
      });
    });
  }
  send(o) { if (!this.closed) this.ws.send(JSON.stringify(o)); }
  close() { try { this.ws.close(); } catch {} }
}
async function until(fn, ms = 4000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (fn()) return true; await sleep(80); }
  return fn();
}

(async () => {
  engine();

  const server = spawn('node', ['server.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(PORT), ARCADE_DATA: '/tmp/opencode/checkerstest' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', d => { log += d; });
  server.stderr.on('data', d => { log += d; });

  let a, b;
  try {
    await sleep(900);
    check('server booted with the checkers game live', /checkers/.test(log), log.slice(0, 300));

    a = new Client('Alice'); b = new Client('Bob');
    await a.connect(); await b.connect();
    check('both are welcomed', await until(() => a.state.welcome && b.state.welcome));
    check('players are listed to each other',
      await until(() => (a.state.players?.list || []).some(p => p.name === 'Bob') &&
                        (b.state.players?.list || []).some(p => p.name === 'Alice')));

    a.send({ t: 'challenge', to: b.state.welcome.id });
    check('the challenge arrives', await until(() => b.state.incoming));
    b.send({ t: 'respond', cid: b.state.incoming.cid, accept: true });
    check('both land in the game', await until(() => a.state.state && b.state.state),
      { a: Object.keys(a.state), b: Object.keys(b.state) });

    const sa = a.state.state, sb = b.state.state;
    check('the board is a full 10x10 position', sa.board.length === 100, sa.board.length);
    check('both start with 20 pieces', sa.counts.w === 20 && sa.counts.b === 20, sa.counts);
    check('the players get opposite colours', sa.color !== sb.color);
    check('the opponents are named correctly', sa.opp === 'Bob' && sb.opp === 'Alice');

    const mover = sa.color === sa.turn ? a : b;
    const watcher = mover === a ? b : a;
    const legal = mover.state.state.legal;
    check('the side to move is given its legal moves', legal &&
      Object.values(legal).reduce((n, list) => n + list.length, 0) === 9,
      legal && Object.values(legal).map(l => l.length));
    const from = Object.keys(legal)[0];
    const path = legal[from][0].p;
    const before = mover.state.state.board;
    mover.send({ t: 'move', from, path });
    check('a legal move is accepted', await until(() => mover.state.state.board !== before), { from, path });
    check('both boards agree after the move',
      await until(() => a.state.state.board === b.state.state.board));
    check('it is now the other side to move',
      watcher.state.state.turn === watcher.state.state.color,
      { turn: watcher.state.state.turn, color: watcher.state.state.color });

    // Out of turn and garbage coordinates must be ignored.
    mover.send({ t: 'move', from: 'a1', path: ['b2'] });
    check('an out-of-turn move is refused',
      await until(() => mover.state.error && /turn/i.test(mover.state.error.msg)));
    watcher.send({ t: 'move', from: 'zz99', path: ['nope'] });
    check('a bogus square is refused',
      await until(() => watcher.state.error && /illegal/i.test(watcher.state.error.msg)));

    a.send({ t: 'resign' });
    check('resigning ends the game for both',
      await until(() => a.state.state.over && b.state.state.over));
    check('the result is a win for the other side',
      a.state.state.result === '1-0' || a.state.state.result === '0-1', a.state.state.result);
    check('the reason is the resignation', a.state.state.reason === 'resignation', a.state.state.reason);

    a.close(); b.close();
    await sleep(300);
    check('no unhandled server errors', !/TypeError|ReferenceError/.test(log),
      (log.match(/.*(TypeError|ReferenceError).*/) || [''])[0]);
  } catch (e) {
    failures++;
    console.error('   EXCEPTION', e);
  } finally {
    if (a) a.close();
    if (b) b.close();
    server.kill('SIGKILL');
  }
  console.log(failures ? `\n${failures} FAILURE(S)\n` : '\nALL CHECKERS CHECKS PASSED\n');
  process.exit(failures ? 1 : 0);
})();

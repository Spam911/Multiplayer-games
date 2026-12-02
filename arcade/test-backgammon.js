'use strict';
// Tests for backgammon: the rules engine first (bar entry, hits, compulsory
// use of both dice, bearing off, gammon scoring), then a real match over
// WebSockets to check the challenge flow, the options handshake and that an
// illegal turn never lands.

const { spawn } = require('child_process');
const WebSocket = require('ws');
const { Backgammon, destination, legalTurns } = require('./lib/backgammon');

const PORT = 3487;
const URL = `ws://127.0.0.1:${PORT}/ws/backgammon`;

let failures = 0;
function check(name, cond, extra) {
  if (cond) console.log('   PASS ', name);
  else { failures++; console.log('   FAIL ', name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : '')); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const notation = turn => turn.map(s => (s.from || 'bar') + '/' + (s.to || 'off')).join(' ');

// ---------- rules engine ----------
function engine() {
  const start = new Backgammon();
  const counts = start.counts();
  check('fifteen checkers a side at the start', counts.w.total === 15 && counts.b.total === 15, counts);
  check('white starts with 2 on 24 and black with 2 on 1',
    start.points[23] === 2 && start.points[0] === -2, [start.points[23], start.points[0]]);

  const opening = new Backgammon({ dice: [6, 3] });
  const turns = opening.turns();
  check('an opening roll gives legal turns', turns.length > 0);
  check('both dice are used when both can be played', turns.every(t => t.length === 2),
    turns.map(notation));
  check('a checker moves 24 to 18 with a six', destination(opening.state(), 'w', 24, 6) === 18);
  check('black moves the other way, 1 to 7 with a six', destination(opening.state(), 'b', 1, 6) === 7);
  check('a die that would leave the board is illegal outside bearing off',
    destination(new Backgammon({ points: { 4: 1, 12: 1 } }).state(), 'w', 4, 7) === null);

  // The bar comes first, and it re-enters in the opponent's home board.
  const bar = new Backgammon({ points: { 24: 14 }, bar: { w: 1 }, turn: 'w', dice: [3] });
  check('white re-enters the bar on 25 minus the die', destination(bar.state(), 'w', 0, 3) === 22);
  check('while a checker sits on the bar nothing else may move',
    destination(bar.state(), 'w', 24, 3) === null);
  const barBlack = new Backgammon({ points: { 1: 14 }, bar: { b: 1 }, turn: 'b', dice: [3] });
  check('black re-enters the bar on the die itself', destination(barBlack.state(), 'b', 0, 3) === 3);

  const shut = new Backgammon({ points: { 22: -2 }, bar: { w: 1 }, turn: 'w', dice: [3] });
  check('a point held by two checkers cannot be entered', shut.turns().length === 0, shut.turns());
  check('with no legal move the turn is a pass', legalTurns(shut.state(), 'w', [3]).length === 0);

  // Hitting a blot.
  const hit = new Backgammon({ points: { 13: 1, 7: -1 }, turn: 'w', dice: [6] });
  const hitTurn = hit.turns()[0];
  check('a blot can be hit', hitTurn && hitTurn.length === 1 && hitTurn[0].to === 7, hitTurn);
  const r = hit.apply(hitTurn);
  check('the hit checker goes to the bar', !r.error && hit.bar.b === 1 && hit.off.b === 0);
  check('the hitting checker owns the point', hit.points[6] === 1, hit.points[6]);

  // One die is not a legal turn when both can be played.
  const two = new Backgammon({ points: { 12: 1 }, turn: 'w', dice: [2, 3] });
  check('a half turn is refused', !!two.apply([{ die: 2, from: 12, to: 10 }]).error);
  check('the whole turn is accepted', !two.apply([{ die: 2, from: 12, to: 10 }, { die: 3, from: 10, to: 7 }]).error);
  check('the turn passes to the other side', two.turn === 'b');

  // Doubles are four moves.
  const dbl = new Backgammon({ points: { 12: 1 }, turn: 'w', dice: [1, 1] });
  check('doubles are four steps', dbl.turns().every(t => t.length === 4), dbl.turns().map(notation));
  check('doubles are expanded in the engine', new Backgammon({ dice: [4, 4] }).dice.length === 4);

  // Bearing off.
  const exact = new Backgammon({ points: { 3: 1 }, off: { w: 14 }, turn: 'w', dice: [3] });
  const exactTurn = exact.turns()[0];
  check('a checker bears off on an exact die', exactTurn && exactTurn[0].to === 0, exactTurn);
  exact.apply(exactTurn);
  check('removing the fifteenth checker ends the game', !!exact.result() && exact.result().winner === 'w');

  const big = new Backgammon({ points: { 3: 1 }, turn: 'w', dice: [5] });
  check('a bigger die bears off from the furthest point',
    destination(big.state(), 'w', 3, 5) === 0);
  const notFar = new Backgammon({ points: { 3: 1, 5: 1 }, turn: 'w', dice: [5] });
  check('a bigger die may not skip a checker nearer the edge',
    destination(notFar.state(), 'w', 3, 5) === null);
  const away = new Backgammon({ points: { 3: 1, 9: 1 }, turn: 'w', dice: [3] });
  check('nothing bears off while a checker is outside the home board',
    destination(away.state(), 'w', 3, 3) === null);
  const barHome = new Backgammon({ points: { 3: 14 }, bar: { w: 1 }, turn: 'w', dice: [3] });
  check('nothing bears off with a checker on the bar',
    destination(barHome.state(), 'w', 3, 3) === null);

  // Scoring: single, gammon, backgammon.
  const single = new Backgammon({ points: { 1: 1 }, off: { w: 14, b: 4 }, turn: 'w', dice: [1] });
  single.apply(single.turns()[0]);
  check('a win with the loser off the board is a single point',
    single.result() && single.result().points === 1, single.result());
  const gammon = new Backgammon({ points: { 1: 1, 20: -15 }, off: { w: 14 }, turn: 'w', dice: [1] });
  gammon.apply(gammon.turns()[0]);
  check('a win with the loser on zero is a gammon',
    gammon.result() && gammon.result().points === 2, gammon.result());
  const back = new Backgammon({ points: { 1: 1, 3: -15 }, off: { w: 14 }, turn: 'w', dice: [1] });
  back.apply(back.turns()[0]);
  check('a gammon with a checker stuck in the winner home board is a backgammon',
    back.result() && back.result().points === 3, back.result());

  // ---------- the doubling cube ----------
  const cube = new Backgammon({ dice: [3, 1] });
  check('the cube starts in the middle at one',
    cube.cube === 1 && cube.cubeOwner === null && cube.canDouble('w') && !cube.canDouble('b'),
    [cube.cube, cube.cubeOwner]);
  const offer = cube.double('w');
  check('doubling doubles the stake and waits for an answer',
    !offer.error && cube.cube === 2 && !!cube.offer && cube.offer.by === 'w', cube.offer);
  check('no moving while a double waits',
    !!cube.apply([{ die: 1, from: 6, to: 5 }]).error);
  check('no second double while the first waits', cube.canDouble('b') === false);
  const taken = cube.takeDouble('b');
  check('taking hands the cube over at double the stake',
    !taken.error && cube.cube === 2 && cube.cubeOwner === 'b' && !cube.offer,
    [cube.cube, cube.cubeOwner]);
  cube.turn = 'b';
  check('the owner may redouble', cube.canDouble('b') === true && cube.canDouble('w') === false);
  cube.turn = 'w';
  check('the player who gave the cube away may not double it again', cube.canDouble('w') === false);

  const passed = new Backgammon({ dice: [2, 5] });
  passed.double('w');
  const decline = passed.passDouble('b');
  check('passing pays the stake from before the offer',
    decline.points === 1 && decline.winner === 'w' && decline.kind === 'double' && passed.cube === 1, decline);

  const gammonCube = new Backgammon({ points: { 1: 1, 20: -15 }, off: { w: 14 }, turn: 'w', dice: [1] });
  gammonCube.cube = 4;
  gammonCube.apply(gammonCube.turns()[0]);
  check('the cube multiplies a gammon: two points x four',
    gammonCube.result().points === 2 && gammonCube.score().points === 8, gammonCube.score());
  const singleCube = new Backgammon({ points: { 1: 1 }, off: { w: 14, b: 3 }, turn: 'w', dice: [1] });
  singleCube.cube = 16;
  singleCube.apply(singleCube.turns()[0]);
  check('the cube multiplies a single: one point x sixteen',
    singleCube.score().points === 16 && singleCube.score().kind === 'single', singleCube.score());
  check('the cube cannot go past 64', (() => { const c = new Backgammon({ dice: [1, 2] }); c.cube = 64; return c.canDouble('w') === false; })());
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
// Turn a position the server sent into the turn the engine would play for it.
function turnFor(S, pick = 0) {
  const eng = new Backgammon({ points: S.points, bar: S.bar, off: S.off, turn: S.turn, dice: S.dice });
  const turns = eng.turns();
  const t = turns[Math.min(pick, turns.length - 1)];
  return t ? t.map(s => ({ die: s.die, from: s.from, to: s.to })) : null;
}

(async () => {
  engine();

  const server = spawn('node', ['server.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(PORT), ARCADE_DATA: '/tmp/arcade-backgammon-test' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', d => { log += d; });
  server.stderr.on('data', d => { log += d; });

  let a, b;
  try {
    await sleep(900);
    check('server booted with the backgammon game live', /backgammon/.test(log), log.slice(0, 300));

    const info = await fetch(`http://127.0.0.1:${PORT}/api/games`).then(r => r.json());
    const card = (info.games || []).find(g => g.id === 'backgammon');
    check('the lobby lists backgammon as a live game', !!card && card.status === 'live', card);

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
    check('the board has 24 points', sa.points.length === 24, sa.points.length);
    check('the dice were rolled for the side to move',
      sa.dice.length === 2 && sa.dice.every(d => d >= 1 && d <= 6), sa.dice);
    check('the players get opposite colours', sa.color !== sb.color);
    check('the opponents are named correctly', sa.opp === 'Bob' && sb.opp === 'Alice');
    check('both see the same position', JSON.stringify(sa.points) === JSON.stringify(sb.points));

    const mover = sa.color === sa.turn ? a : b;
    const watcher = mover === a ? b : a;
    check('fifteen checkers a side are on the board', (() => {
      const s = mover.state.state;
      const sum = c => s.points.reduce((n, v) => n + (c === 'w' ? Math.max(0, v) : Math.max(0, -v)), 0)
        + s.bar[c] + s.off[c];
      return sum('w') === 15 && sum('b') === 15;
    })());

    // The options handshake offers the next steps of a legal turn.
    mover.send({ t: 'options', steps: [] });
    check('options are offered for the first die', await until(() => mover.state.options?.moves?.length),
      mover.state.options);
    const offered = mover.state.options.moves;
    check('an offered step is a real destination',
      offered.every(m => (m.from === 0 || (m.from >= 1 && m.from <= 24)) && (m.to === 0 || (m.to >= 1 && m.to <= 24))),
      offered);

    const before = mover.state.state;
    const steps = turnFor(before);
    check('the engine can play the position the server sent', !!steps, before);
    if (steps) {
      mover.send({ t: 'move', steps });
      check('the turn lands for both players',
        await until(() => watcher.state.state && watcher.state.state.turn !== before.turn),
        { turn: watcher.state.state && watcher.state.state.turn, was: before.turn });
      check('both boards agree after the turn',
        await until(() => JSON.stringify(a.state.state.points) === JSON.stringify(b.state.state.points)));
      check('a turn is recorded in the log', watcher.state.state.history.length >= 1,
        watcher.state.state.history);
      check('the next player has fresh dice',
        watcher.state.state.dice.length === 2, watcher.state.state.dice);
    }

    // Out of turn and bogus sends must be refused.
    mover.send({ t: 'move', steps: [{ die: 3, from: 5, to: 2 }] });
    check('an out-of-turn move is refused',
      await until(() => mover.state.error && /turn/i.test(mover.state.error.msg)), mover.state.error);
    watcher.send({ t: 'move', steps: [{ die: 9, from: 99, to: 42 }] });
    check('a bogus turn is refused',
      await until(() => watcher.state.error && /illegal/i.test(watcher.state.error.msg)), watcher.state.error);

    // ---------- the doubling cube over the wire ----------
    const cur = a.state.state.color === a.state.state.turn ? a : b;
    const other = cur === a ? b : a;
    cur.send({ t: 'double', act: 'offer' });
    check('a double reaches both players',
      await until(() => cur.state.state.offer && other.state.state.offer && !other.state.state.offer.byMe),
      [cur.state.state.offer, other.state.state.offer]);
    check('offering doubles the stake to two',
      cur.state.state.cube === 2 && other.state.state.cube === 2,
      [cur.state.state.cube, other.state.state.cube]);
    check('the offerer is the one waiting', cur.state.state.offer.byMe === true);
    cur.send({ t: 'move', steps: [{ die: 1, from: 24, to: 23 }] });
    check('moving is refused until the double is answered',
      await until(() => cur.state.error && /double/i.test(cur.state.error.msg)), cur.state.error);

    other.send({ t: 'double', act: 'take' });
    check('taking keeps the game going at the new stake',
      await until(() => !other.state.state.offer && !cur.state.state.offer && other.state.state.cube === 2),
      other.state.state.cube);
    check('the taker now owns the cube',
      other.state.state.cubeOwner === 'me' && cur.state.state.cubeOwner === 'opp',
      [other.state.state.cubeOwner, cur.state.state.cubeOwner]);
    check('the doubler keeps the turn with the dice it already had',
      cur.state.state.turn === cur.state.state.color && cur.state.state.dice.length === 2);

    const steps2 = turnFor(cur.state.state);
    cur.send({ t: 'move', steps: steps2 });
    check('the turn passes after the doubled turn is played',
      await until(() => other.state.state.turn === other.state.state.color));
    check('only the owner may double again',
      other.state.state.canDouble === true && cur.state.state.canDouble === false,
      [other.state.state.canDouble, cur.state.state.canDouble]);

    other.send({ t: 'double', act: 'offer' });
    check('the cube can be turned again, to four',
      await until(() => other.state.state.offer && other.state.state.offer.value === 4),
      other.state.state.offer);
    cur.send({ t: 'double', act: 'pass' });
    check('a pass ends the game for both',
      await until(() => cur.state.state.over && other.state.state.over));
    check('the doubler wins the stake from before the offer',
      other.state.state.kind === 'double' && other.state.state.score === 2,
      [other.state.state.kind, other.state.state.score]);
    check('the winner banked the points on the match',
      other.state.state.match.me === 2 && cur.state.state.match.me === 0,
      [other.state.state.match.me, cur.state.state.match.me]);

    // ---------- a rematch keeps the score ----------
    const gid = cur.state.state.gid;
    delete cur.state.incoming;
    other.send({ t: 'rematch' });
    check('a rematch challenges the same opponent', await until(() => cur.state.incoming));
    cur.send({ t: 'respond', cid: cur.state.incoming.cid, accept: true });
    check('a new game starts',
      await until(() => cur.state.state.gid !== gid && other.state.state.gid !== gid),
      [cur.state.state.gid, gid]);
    check('the match score follows the players into the rematch',
      other.state.state.match.me === 2 && cur.state.state.match.me === 0,
      [other.state.state.match.me, cur.state.state.match.me]);
    check('a rematch starts with a fresh cube in the middle',
      cur.state.state.cube === 1 && !cur.state.state.offer && cur.state.state.cubeOwner === null);

    // ---------- resigning ----------
    cur.send({ t: 'resign' });
    check('resigning ends the game for both',
      await until(() => cur.state.state.over && other.state.state.over));
    check('the result is a win for the other side',
      cur.state.state.result === '1-0' || cur.state.state.result === '0-1', cur.state.state.result);
    check('the reason is the resignation', cur.state.state.kind === 'resignation', cur.state.state.kind);
    check('a resignation concedes the stake, not a gammon',
      cur.state.state.score === 1, cur.state.state.score);
    check('a guest earns nothing', !a.state.reward && !b.state.reward);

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
  console.log(failures ? `\n${failures} FAILURE(S)\n` : '\nALL BACKGAMMON CHECKS PASSED\n');
  process.exit(failures ? 1 : 0);
})();

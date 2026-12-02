'use strict';
// Online backgammon with the same challenge system as chess and checkers.
// server.js calls start(wss) once. Every rule lives in ../lib/backgammon:
// players only send the whole turn they played (a list of dice steps), and get
// the position back. Dice are rolled on the server and are public once rolled.
const crypto = require('crypto');
const { Backgammon, options, remainingDice, expand } = require('../lib/backgammon');
const { reward } = require('../lib/progress');

const CHALLENGE_TTL = 30 * 1000;   // a request expires if nobody answers
const GRACE_IN_GAME = 60 * 1000;   // time to come back after a disconnect mid-game
const GRACE_IDLE = 15 * 1000;      // same, when not in a game

const players = new Map();    // id -> player
const byToken = new Map();    // token -> player (lets a refreshed page resume)
const challenges = new Map(); // cid -> { cid, from, to, timer }
let nextPlayerId = 1, nextCid = 1, nextGid = 1;

const clean = n => String(n || '').replace(/[<>&"'\\]/g, '').trim().slice(0, 16) || 'Guest';
const send = (p, obj) => {
  if (p && p.ws && p.ws.readyState === 1) p.ws.send(JSON.stringify(obj));
};
const colorOf = (g, p) => (g.white === p ? 'w' : 'b');

// ---------- player list ----------
let bcTimer = null;
function scheduleBroadcast() {
  if (bcTimer) return;
  bcTimer = setTimeout(() => {
    bcTimer = null;
    const list = [...players.values()].filter(p => p.ws)
      .map(p => ({ id: p.id, name: p.name, status: p.game ? 'playing' : 'idle' }));
    for (const p of players.values()) send(p, { t: 'players', list });
  }, 100);
}

// ---------- challenges ----------
function dropChallenge(cid, reason) {
  const c = challenges.get(cid);
  if (!c) return;
  clearTimeout(c.timer);
  challenges.delete(cid);
  if (c.from.out === cid) c.from.out = null;
  send(c.from, { t: 'outgoing_end', cid, reason, name: c.to.name });
  send(c.to, { t: 'incoming_end', cid });
}

function challenge(from, toId) {
  const to = players.get(+toId);
  if (!to || !to.ws || to === from) return send(from, { t: 'error', msg: 'Player not available' });
  if (from.game) return send(from, { t: 'error', msg: 'Finish your current game first' });
  if (from.out) dropChallenge(from.out, 'cancelled');
  if (to.game) return send(from, { t: 'outgoing_end', cid: 0, reason: 'busy', name: to.name });
  const cid = nextCid++;
  const c = { cid, from, to, timer: setTimeout(() => dropChallenge(cid, 'expired'), CHALLENGE_TTL) };
  challenges.set(cid, c);
  from.out = cid;
  send(from, { t: 'outgoing', cid, to: { id: to.id, name: to.name } });
  send(to, { t: 'incoming', cid, from: { id: from.id, name: from.name } });
}

function respond(p, cid, accept) {
  const c = challenges.get(+cid);
  if (!c || c.to !== p) return;
  if (!accept) return dropChallenge(c.cid, 'declined');
  if (p.game || c.from.game || !c.from.ws) {
    return dropChallenge(c.cid, c.from.ws ? 'busy' : 'offline');
  }
  clearTimeout(c.timer);
  challenges.delete(c.cid);
  c.from.out = null;
  startGame(c.from, p);
}

// ---------- games ----------
// Roll for whoever is to move, and hand the dice on while they have no legal
// move at all (blocked on the bar, or every point shut).
function rollFor(d) {
  d.notice = '';
  for (let guard = 0; guard < 8; guard++) {
    d.roll();
    if (d.turns().length) return;
    d.notice = `${d.turn === 'w' ? 'White' : 'Black'} rolled ${d.dice.join(' and ')} with no legal move — pass.`;
    d.history.push({ by: d.turn, dice: d.dice.slice(), text: 'no legal move' });
    d.turn = d.turn === 'w' ? 'b' : 'w';
  }
}

function stateFor(p, g) {
  const color = colorOf(g, p);
  const opp = color === 'w' ? g.black : g.white;
  const d = g.d;
  const mine = !g.over && d.turn === color;
  return {
    t: 'state', gid: g.id, color, me: p.name, opp: opp.name, oppOnline: !!opp.ws,
    points: d.points, bar: d.bar, off: d.off, turn: d.turn,
    dice: d.dice.slice(), notice: d.notice,
    moves: mine && !d.offer ? options(d.state(), color, d.dice, []) : [],
    history: d.history, last: d.last,
    cube: d.cube,
    cubeOwner: d.cubeOwner === null ? null : (d.cubeOwner === color ? 'me' : 'opp'),
    canDouble: !g.over && mine && d.canDouble(color),
    offer: d.offer ? { byMe: d.offer.by === color, value: d.offer.to, from: d.offer.from } : null,
    // The running score of this match: what each player has already banked.
    match: { me: (g.total && g.total[p.id]) || 0, opp: (g.total && g.total[opp.id]) || 0 },
    over: g.over, result: g.result, kind: g.kind, score: g.score,
  };
}
const sendState = g => { send(g.white, stateFor(g.white, g)); send(g.black, stateFor(g.black, g)); };

function startGame(a, b) {
  // Two players replaying each other carry their running score into the
  // rematch: the colours are rolled again, but the score follows the player.
  const prev = a.lastGame && a.lastGame === b.lastGame && a.lastGame.over ? a.lastGame : null;
  const total = {
    [a.id]: (prev && prev.total && prev.total[a.id]) || 0,
    [b.id]: (prev && prev.total && prev.total[b.id]) || 0,
  };
  const [w, bl] = Math.random() < 0.5 ? [a, b] : [b, a];
  const d = new Backgammon();
  d.turn = Math.random() < 0.5 ? 'w' : 'b';      // the opening roll, as in a real match
  rollFor(d);
  const g = { id: nextGid++, d, white: w, black: bl, over: false, result: null, kind: null, score: 0, total };
  for (const p of [a, b]) { p.game = g; p.lastGame = null; }
  // any other pending request involving these two is now void
  for (const c of [...challenges.values()]) {
    if (c.from === a || c.from === b) dropChallenge(c.cid, 'cancelled');
    else if (c.to === a || c.to === b) dropChallenge(c.cid, 'busy');
  }
  sendState(g);
  scheduleBroadcast();
}

// outcome: { winner: 'w'|'b', points, kind } - `points` already includes the
// gammon multiplier and the cube.
function endGame(g, outcome) {
  if (g.over) return;
  g.over = true;
  g.result = outcome.winner === 'w' ? '1-0' : '0-1';
  g.kind = outcome.kind;
  g.score = outcome.points;
  // Bank the points on the match score so the rematch starts from them.
  const winner = outcome.winner === 'w' ? g.white : g.black;
  g.total = g.total || {};
  g.total[winner.id] = (g.total[winner.id] || 0) + outcome.points;
  for (const p of [g.white, g.black]) {
    if (p.game === g) p.game = null;
    p.lastGame = g;
    // Only validated accounts earn XP/tokens; guests just play.
    const resigned = outcome.kind === 'resignation' && p === g.resigned;
    const mine = colorOf(g, p) === outcome.winner;
    const got = reward(p.account, 'backgammon', {
      result: resigned ? 'resign' : mine ? 'win' : 'loss',
      kind: outcome.kind,
      cube: g.d.cube,
      points: outcome.points,
      opponent: (colorOf(g, p) === 'w' ? g.black : g.white).name,
      plays: 1,
    });
    if (got) send(p, { t: 'reward', reward: got });
  }
  sendState(g);
  scheduleBroadcast();
}

function move(p, steps) {
  const g = p.game;
  if (!g || g.over) return;
  const color = colorOf(g, p);
  if (g.d.turn !== color) return send(p, { t: 'error', msg: 'Not your turn' });
  if (g.d.offer) return send(p, { t: 'error', msg: 'Answer the double first' });
  const r = g.d.apply(steps);
  if (r.error) return send(p, { t: 'error', msg: 'Illegal move' });
  const res = g.d.score();
  if (res) return endGame(g, res);
  rollFor(g.d);
  sendState(g);
}

// `act` is 'offer' (double the cube), 'take' or 'pass'. The doubler keeps the
// turn either way; only a pass ends the game.
function doubleAction(p, act) {
  const g = p.game;
  if (!g || g.over) return;
  const d = g.d, color = colorOf(g, p);
  if (act === 'offer') {
    if (d.turn !== color) return send(p, { t: 'error', msg: 'You can only double on your turn' });
    const r = d.double(color);
    if (r.error) return send(p, { t: 'error', msg: r.error });
    sendState(g);
    return;
  }
  if (!d.offer || d.offer.by === color) return send(p, { t: 'error', msg: 'There is no double to answer' });
  if (act === 'take') {
    d.takeDouble(color);          // the cube doubles and belongs to the taker now
    sendState(g);
    return;
  }
  if (act === 'pass') {
    const r = d.passDouble(color);  // the doubler wins the stake from before the offer
    endGame(g, r);
  }
}

// ---------- connections ----------
function removePlayer(p) {
  players.delete(p.id);
  byToken.delete(p.token);
  scheduleBroadcast();
}

function goOffline(p) {
  p.ws = null;
  for (const c of [...challenges.values()]) {
    if (c.from === p || c.to === p) dropChallenge(c.cid, 'offline');
  }
  if (p.game) {
    const g = p.game;
    sendState(g); // tells the opponent
    p.timer = setTimeout(() => {
      if (!p.ws && p.game === g) {
        endGame(g, { winner: colorOf(g, p) === 'w' ? 'b' : 'w', points: g.d.cube, kind: 'disconnect' });
      }
      if (!p.ws) removePlayer(p);
    }, GRACE_IN_GAME);
  } else {
    p.timer = setTimeout(() => { if (!p.ws) removePlayer(p); }, GRACE_IDLE);
  }
  scheduleBroadcast();
}

module.exports = function start(wss) {
  wss.on('connection', ws => {
    ws.player = null;

    ws.on('message', raw => {
      let m;
      try { m = JSON.parse(raw); } catch { return; }
      if (!m || typeof m !== 'object') return;

      if (m.t === 'hello') {
        if (ws.player) return;
        let p = m.token ? byToken.get(String(m.token)) : null;
        // Only resume an existing player when its old socket has actually gone:
        // sessionStorage is shared between tabs, so a second tab arrives with
        // the first tab's token and must not evict it.
        if (p && p.ws && p.ws !== ws && p.ws.readyState === 1) p = null;
        if (p) {                                   // resume after refresh / reconnect
          if (p.ws && p.ws !== ws) { const old = p.ws; old.player = null; try { old.close(); } catch {} }
          clearTimeout(p.timer);
          p.ws = ws;
          if (ws.account && !p.account) p.account = ws.account;   // signed in after joining as guest
        } else {
          p = { id: nextPlayerId++, token: crypto.randomBytes(12).toString('hex'), name: clean(m.name),
                account: ws.account || null, ws, game: null, lastGame: null, out: null, timer: null };
          players.set(p.id, p);
          byToken.set(p.token, p);
        }
        ws.player = p;
        if (p.account) p.name = p.account.name;          // accounts always play under their own name
        send(p, {
          t: 'welcome', id: p.id, name: p.name, token: p.token,
          account: p.account ? { name: p.account.name, level: p.account.level } : null,
        });
        for (const c of challenges.values()) {
          if (c.to === p) send(p, { t: 'incoming', cid: c.cid, from: { id: c.from.id, name: c.from.name } });
        }
        const g = p.game || p.lastGame;
        if (g) { send(p, stateFor(p, g)); if (p.game) sendState(g); }
        scheduleBroadcast();
        return;
      }

      const p = ws.player;
      if (!p) return;
      switch (m.t) {
        case 'challenge': challenge(p, m.to); break;
        case 'cancel': if (p.out) dropChallenge(p.out, 'cancelled'); break;
        case 'respond': respond(p, m.cid, !!m.accept); break;
        // The browser asks for the steps that keep a half-played turn legal, so
        // only moves that lead to a whole legal turn are ever offered.
        case 'options': {
          const g = p.game;
          if (!g || g.over || g.d.turn !== colorOf(g, p)) return;
          const steps = Array.isArray(m.steps) ? m.steps.slice(0, 4) : [];
          send(p, {
            t: 'options', steps,
            moves: options(g.d.state(), g.d.turn, g.d.dice, steps),
            dice: remainingDice(g.d.dice, steps),
            roll: expand(g.d.dice),
          });
          break;
        }
        case 'move': move(p, m.steps); break;
        case 'double': doubleAction(p, m.act); break;
        case 'resign':
          if (p.game && !p.game.over) {
            const g = p.game;
            g.resigned = p;                         // the quitter gets the smaller reward
            // Resigning concedes the stake as it stands, before any gammon.
            endGame(g, { winner: colorOf(g, p) === 'w' ? 'b' : 'w', points: g.d.cube, kind: 'resignation' });
          }
          break;
        case 'rematch': {
          // Reuse the normal challenge flow so the other side is still asked.
          const g = p.lastGame;
          if (!g || !g.over) return send(p, { t: 'error', msg: 'No finished game to rematch' });
          const opp = colorOf(g, p) === 'w' ? g.black : g.white;
          challenge(p, opp.id);
          break;
        }
        case 'leave': if (!p.game) p.lastGame = null; break;
      }
    });

    ws.on('close', () => {
      const p = ws.player;
      if (!p || p.ws !== ws) return;
      goOffline(p);
    });
    ws.on('error', () => {});
  });
};

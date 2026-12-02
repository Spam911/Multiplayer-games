'use strict';
// Backgammon: the rules live here and nowhere else. The server generates every
// legal turn for the side to move and keeps only the longest ones - a player
// must use both dice when both can be played, and must play the higher die when
// only one of them can - so the browser just draws the position it is sent and
// clicks points.
//
// Board: 24 points in an array, index 0 being point 1. A positive number is
// that many white checkers on the point, a negative number that many black
// ones. White runs from point 24 down to point 1 and bears off from 1-6; black
// mirrors it, running from 1 up to 24 and bearing off from 19-24. A checker
// taken from a blot waits on its owner's bar: white re-enters on 19-24, black
// on 1-6.
//
// A turn is a list of single-die steps: { die, from, to }, where from 0 is the
// bar and to 0 is off the board. Doubles are four steps.
//
// The doubling cube starts in the middle at 1 and doubles each time it is
// offered and taken. A finished game is worth 1 point, 2 for a gammon (the
// loser has borne nothing off - they never reached their own base) or 3 for a
// backgammon, all multiplied by the cube: 2, 4, 8, 16 and so on.

const START = [
  -2, 0, 0, 0, 0, 5,
  0, 3, 0, 0, 0, -5,
  5, 0, 0, 0, -3, 0,
  -5, 0, 0, 0, 0, 2,
];

const MAX_TURNS = 5000;          // guards against a pathological enumeration

const other = c => (c === 'w' ? 'b' : 'w');
const int = v => (Number.isFinite(v) ? v | 0 : 0);
const inHome = (p, c) => (c === 'w' ? p >= 1 && p <= 6 : p >= 19 && p <= 24);

// ---------- position helpers (pure: they take { points, bar, off }) ----------

const own = (s, p, c) => Math.max(0, c === 'w' ? s.points[p - 1] : -s.points[p - 1]);
const enemy = (s, p, c) => Math.max(0, c === 'w' ? -s.points[p - 1] : s.points[p - 1]);

// A point accepts any number of your own checkers, an empty square, or a single
// enemy blot (which then goes to the bar).
const canLand = (s, p, c) => enemy(s, p, c) <= 1;

// You may only bear off once every checker you have left is in your home board
// and nothing is waiting on the bar.
function bearingOff(s, c) {
  if (s.bar[c] > 0) return false;
  for (let p = 1; p <= 24; p++) if (!inHome(p, c) && own(s, p, c) > 0) return false;
  return true;
}

// Bearing off from `from` with `die`. A die bigger than the distance may only
// take a checker from the point furthest from home (the rear of the home
// board), never while a checker stands closer to the edge.
function canBearOff(s, c, from, die) {
  if (!bearingOff(s, c) || !inHome(from, c) || own(s, from, c) <= 0) return false;
  if (c === 'w') {
    if (die === from) return true;
    if (die < from) return false;
    for (let p = from + 1; p <= 6; p++) if (own(s, p, c) > 0) return false;
    return true;
  }
  const need = 25 - from;
  if (die === need) return true;
  if (die < need) return false;
  for (let p = 19; p < from; p++) if (own(s, p, c) > 0) return false;
  return true;
}

// Where a checker starting on `from` (0 = the bar) lands with `die`: a point
// number, 0 for off the board, or null when the move is not legal.
function destination(s, c, from, die) {
  if (!(die >= 1 && die <= 6)) return null;
  if (from === 0) {
    if (s.bar[c] <= 0) return null;                      // nothing on the bar
    const to = c === 'w' ? 25 - die : die;               // re-enter in their home
    return canLand(s, to, c) ? to : null;
  }
  if (!Number.isInteger(from) || from < 1 || from > 24) return null;
  if (s.bar[c] > 0 || own(s, from, c) <= 0) return null; // the bar comes first
  const to = c === 'w' ? from - die : from + die;
  if (to <= 0 || to >= 25) return canBearOff(s, c, from, die) ? 0 : null;
  return canLand(s, to, c) ? to : null;
}

// One die played, as a new position.
function step(s, c, from, to) {
  const n = { points: s.points.slice(), bar: { ...s.bar }, off: { ...s.off } };
  if (from === 0) n.bar[c]--;
  else n.points[from - 1] += c === 'w' ? -1 : 1;
  if (to === 0) {
    n.off[c]++;
  } else {
    if (enemy(n, to, c) === 1) { n.bar[other(c)]++; n.points[to - 1] = 0; }
    n.points[to - 1] += c === 'w' ? 1 : -1;
  }
  return n;
}

// Points a checker could be picked up from; the bar comes first and alone.
function sources(s, c) {
  if (s.bar[c] > 0) return [0];
  const out = [];
  for (let p = 1; p <= 24; p++) if (own(s, p, c) > 0) out.push(p);
  return out;
}

// Doubles are played four times.
function expand(dice) {
  const out = [];
  for (const d of dice || []) if (d >= 1 && d <= 6) out.push(d);
  if (out.length === 2 && out[0] === out[1]) out.push(out[0], out[0]);
  return out;
}

// Every sequence of steps the dice allow, played out to the point where no
// further step is possible.
function allTurns(s, c, dice, cap = MAX_TURNS) {
  const rest = expand(dice).sort((a, b) => b - a);
  const found = [];
  const walk = (st, left, path) => {
    if (found.length >= cap) return;
    let moved = false;
    const tried = new Set();                 // two equal dice are interchangeable
    for (let i = 0; i < left.length; i++) {
      const die = left[i];
      if (tried.has(die)) continue;
      tried.add(die);
      const next = left.slice(0, i).concat(left.slice(i + 1));
      for (const from of sources(st, c)) {
        const to = destination(st, c, from, die);
        if (to === null) continue;
        moved = true;
        path.push({ die, from, to });
        walk(step(st, c, from, to), next, path);
        path.pop();
        if (found.length >= cap) return;
      }
    }
    if (!moved) found.push(path.slice());
  };
  walk(s, rest, []);
  return found;
}

function sameSteps(a, b) {
  return a.length === b.length && a.every((x, i) => x.from === b[i].from && x.to === b[i].to);
}

function dedupe(turns) {
  const seen = new Set();
  const out = [];
  for (const t of turns) {
    const key = t.map(x => x.from + '>' + x.to).join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
  }
  return out;
}

// The legal turns: the longest sequences, and when only a single die can be
// played, only those playing the higher one.
function legalTurns(s, c, dice) {
  const all = allTurns(s, c, dice).filter(t => t.length);
  if (!all.length) return [];
  const max = all.reduce((n, t) => Math.max(n, t.length), 0);
  let turns = all.filter(t => t.length === max);
  if (max === 1) {
    const best = turns.reduce((n, t) => Math.max(n, t[0].die), 0);
    turns = turns.filter(t => t[0].die === best);
  }
  return dedupe(turns);
}

// The next steps that keep a partly played turn legal, so the browser only ever
// offers moves that lead to a whole legal turn. `prefix` is the list of steps
// already picked this turn.
function options(s, c, dice, prefix = []) {
  const want = Array.isArray(prefix) ? prefix.map(p => ({ from: int(p.from), to: int(p.to) })) : [];
  const out = [];
  const seen = new Set();
  for (const turn of legalTurns(s, c, dice)) {
    if (turn.length <= want.length) continue;
    if (!want.every((p, i) => turn[i].from === p.from && turn[i].to === p.to)) continue;
    const next = turn[want.length];
    const key = next.from + '>' + next.to;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ die: next.die, from: next.from, to: next.to });
  }
  return out;
}

// The dice still in hand after `prefix` steps.
function remainingDice(dice, prefix = []) {
  const left = expand(dice);
  for (const p of prefix) {
    const i = left.indexOf(int(p.die));
    if (i >= 0) left.splice(i, 1);
  }
  return left;
}

class Backgammon {
  constructor(setup) {
    this.reset();
    if (setup) this.load(setup);
  }

  reset() {
    this.points = START.slice();
    this.bar = { w: 0, b: 0 };
    this.off = { w: 0, b: 0 };
    this.turn = 'w';
    this.dice = [];
    this.cube = 1;
    this.cubeOwner = null;          // null while the cube sits in the middle
    this.offer = null;              // { by, from, to } while a double is unanswered
    this.history = [];
    this.last = null;
    this.notice = '';
    return this;
  }

  // A position from a plain object, as the tests use: { points, bar, off,
  // turn, dice }. `points` may be a 24-entry array or { point: count }.
  load(setup = {}) {
    if (Array.isArray(setup.points)) {
      if (setup.points.length !== 24) throw new Error('a board has 24 points');
      this.points = setup.points.map(int);
    } else if (setup.points && typeof setup.points === 'object') {
      this.points = new Array(24).fill(0);
      for (const [p, v] of Object.entries(setup.points)) {
        const i = int(Number(p)) - 1;
        if (i < 0 || i > 23) throw new Error('point ' + p + ' is off the board');
        this.points[i] = int(v);
      }
    }
    if (setup.bar) this.bar = { w: int(setup.bar.w), b: int(setup.bar.b) };
    if (setup.off) this.off = { w: int(setup.off.w), b: int(setup.off.b) };
    if (setup.turn === 'w' || setup.turn === 'b') this.turn = setup.turn;
    this.dice = Array.isArray(setup.dice) ? expand(setup.dice.filter(d => d >= 1 && d <= 6)).slice(0, 4) : [];
    return this;
  }

  state() { return { points: this.points, bar: this.bar, off: this.off }; }

  boardString() {
    return this.points.join(',') + '|' + this.bar.w + ',' + this.bar.b + '|' + this.off.w + ',' + this.off.b;
  }

  counts() {
    const out = { w: { points: 0, bar: this.bar.w, off: this.off.w }, b: { points: 0, bar: this.bar.b, off: this.off.b } };
    for (const v of this.points) {
      if (v > 0) out.w.points += v;
      else if (v < 0) out.b.points -= v;
    }
    out.w.total = out.w.points + out.w.bar + out.w.off;
    out.b.total = out.b.points + out.b.bar + out.b.off;
    out.onBoard = { w: out.w.points + out.w.bar, b: out.b.points + out.b.bar };
    return out;
  }

  roll(rng = Math.random) {
    this.dice = [1 + Math.floor(rng() * 6), 1 + Math.floor(rng() * 6)];
    return this.dice.slice();
  }

  // ---------- the doubling cube ----------
  // Only the side to move may double, and only while it owns the cube (or
  // while the cube is still in the middle). Once taken it belongs to the taker,
  // who is the only one who can redouble it next.
  canDouble(c) {
    if (this.turn !== c || this.result() || this.offer) return false;
    if (this.cube >= 64) return false;
    return this.cubeOwner === null || this.cubeOwner === c;
  }

  double(c) {
    if (!this.canDouble(c)) return { error: 'You cannot double now' };
    const from = this.cube;
    this.cube = from * 2;
    this.offer = { by: c, from, to: this.cube };
    this.history.push({ by: c, dice: [], text: `doubles to ${this.cube}` });
    return { offer: { ...this.offer } };
  }

  takeDouble(c) {
    if (!this.offer || this.offer.by === c) return { error: 'No double to take' };
    this.offer = null;
    this.cubeOwner = c;             // the taker owns it and may redouble
    return { cube: this.cube, owner: this.cubeOwner };
  }

  // Declining loses the game at the stake it stood at before the offer.
  passDouble(c) {
    if (!this.offer || this.offer.by === c) return { error: 'No double to pass' };
    const offer = this.offer;
    this.offer = null;
    this.cube = offer.from;
    return { winner: offer.by, points: offer.from, kind: 'double' };
  }

  turns() { return legalTurns(this.state(), this.turn, this.dice); }

  options(prefix = []) { return options(this.state(), this.turn, this.dice, prefix); }

  // Play one whole turn. Returns { error } or a description of what happened.
  apply(steps) {
    if (this.offer) return { error: 'Answer the double first' };
    if (!Array.isArray(steps) || !steps.length) return { error: 'Illegal move' };
    const c = this.turn;
    const wanted = steps.map(s => ({ from: int(s.from), to: int(s.to) }));
    const match = this.turns().find(t => sameSteps(t, wanted));
    if (!match) return { error: 'Illegal move' };

    let st = this.state();
    const hits = [];
    for (const m of match) {
      if (m.to !== 0 && enemy(st, m.to, c) === 1) hits.push(m.to);
      st = step(st, c, m.from, m.to);
    }
    this.points = st.points;
    this.bar = st.bar;
    this.off = st.off;

    const text = match.map(m => (m.from === 0 ? 'bar' : m.from) + '/' + (m.to === 0 ? 'off' : m.to)
      + (m.to !== 0 && hits.includes(m.to) ? '*' : '')).join(' ');
    const entry = { by: c, dice: this.dice.slice(), text };
    this.history.push(entry);
    this.last = { by: c, steps: match.map(m => ({ ...m })), hits: hits.slice(), text };
    this.turn = other(c);
    this.dice = [];
    return { steps: match, hits, text, entry, turn: this.turn };
  }

  // null while the game runs, otherwise { winner, points, reason } where points
  // is 1 for a single, 2 for a gammon and 3 for a backgammon.
  result() {
    if (this.off.w >= 15) return this._win('w');
    if (this.off.b >= 15) return this._win('b');
    return null;
  }

  isOver() { return this.result() !== null; }

  // What a finished game is actually worth: the gammon multiplier times the
  // cube. { winner, kind, base, cube, points } or null while the game runs.
  score() {
    const r = this.result();
    if (!r) return null;
    return { winner: r.winner, kind: r.reason, base: r.points, cube: this.cube, points: r.points * this.cube };
  }

  _win(winner) {
    const loser = other(winner);
    if (this.off[loser] > 0) return { winner, points: 1, reason: 'single' };
    // A backgammon is a gammon where the loser is still on the bar or has a
    // checker left in the winner's home board.
    const stuck = this.bar[loser] > 0
      || (loser === 'b' ? this.points.slice(0, 6).some(v => v < 0)
                        : this.points.slice(18).some(v => v > 0));
    return stuck ? { winner, points: 3, reason: 'backgammon' } : { winner, points: 2, reason: 'gammon' };
  }
}

module.exports = {
  Backgammon, START, expand, legalTurns, allTurns, options, destination, remainingDice, canBearOff,
};

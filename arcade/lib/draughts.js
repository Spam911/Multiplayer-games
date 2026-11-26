'use strict';
// International draughts (10x10 checkers): the rules live here and nowhere
// else. The server generates every legal move for the side to move, keeps only
// the compulsory captures of maximum length, and applies the move; the browser
// just draws the position it is sent.
//
// Board layout: 100 cells, row-major. Row 0 is rank 10 (black's back row) and
// row 9 is rank 1 (white's back row), so white men move towards row 0. Only
// dark squares, where (row + col) is odd, are playable. Pieces are single
// characters: 'w' white man, 'W' white king, 'b' black man, 'B' black king,
// '.' empty.

const SIZE = 10;
const FILES = 'abcdefghij';
const DIRS = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
const QUIET_DRAW_PLIES = 50;   // 25 moves each with kings only and no captures

const rowOf = i => Math.floor(i / SIZE);
const colOf = i => i % SIZE;
const inside = (r, c) => r >= 0 && r < SIZE && c >= 0 && c < SIZE;
const colorOf = ch => (!ch || ch === '.' ? null : (ch === 'w' || ch === 'W' ? 'w' : 'b'));
const isKing = ch => !!ch && ch !== '.' && ch === ch.toUpperCase();

const nameOf = i => FILES[colOf(i)] + (SIZE - rowOf(i));

function squareIndex(name) {
  if (typeof name !== 'string' || name.length < 2 || name.length > 3) return -1;
  const c = FILES.indexOf(name[0].toLowerCase());
  const r = SIZE - Number(name.slice(1));
  if (c < 0 || !Number.isInteger(r) || !inside(r, c)) return -1;
  return r * SIZE + c;
}

class Draughts {
  constructor(position, turn) {
    if (position) this.load(position, turn);
    else this.reset();
  }

  // The international starting position: 20 men each on the four rows nearest
  // the player, the two middle rows empty, white to move.
  reset() {
    const board = new Array(SIZE * SIZE).fill('.');
    for (let r = 0; r < SIZE; r++) {
      for (let c = 0; c < SIZE; c++) {
        if ((r + c) % 2 !== 1) continue;
        if (r < 4) board[r * SIZE + c] = 'b';
        else if (r > 5) board[r * SIZE + c] = 'w';
      }
    }
    this._set(board, 'w');
  }

  // Load a position from 10 rows of 10 cells ('.' 'w' 'W' 'b' 'B', '-' is an
  // alias for empty). Used by the tests and handy for setting up studies.
  load(position, turn = 'w') {
    const lines = Array.isArray(position) ? position : String(position).trim().split(/[/\n]+/);
    if (lines.length !== SIZE) throw new Error('a position needs 10 rows');
    const board = [];
    for (const line of lines) {
      const cells = String(line).replace(/[^.\-wWbB]/g, '');
      if (cells.length !== SIZE) throw new Error('every row needs 10 cells');
      for (const ch of cells) board.push(ch === '-' ? '.' : ch);
    }
    this._set(board, turn === 'b' ? 'b' : 'w');
    return this;
  }

  _set(board, turn) {
    this.board = board;
    this.turn = turn;
    this.history = [];
    this.last = null;
    this.quiet = 0;                 // plies since the last capture or man move
    this.seen = new Map();          // position repetitions
    this._cache = null;
    this._remember();
  }

  _remember() {
    const key = this.boardString() + this.turn;
    this.seen.set(key, (this.seen.get(key) || 0) + 1);
  }

  boardString() { return this.board.join(''); }

  counts() {
    const out = { w: 0, b: 0 };
    for (const ch of this.board) if (ch !== '.') out[colorOf(ch)]++;
    return out;
  }

  // Every legal move for the side to move: captures are compulsory, and among
  // them only the sequences taking the most pieces are legal.
  moves() {
    const key = this.boardString() + this.turn;
    if (this._cache && this._cache.key === key) return this._cache.moves;
    const captures = this._captures(this.turn);
    let moves;
    if (captures.length) {
      const max = captures.reduce((n, m) => Math.max(n, m.captures.length), 0);
      moves = captures.filter(m => m.captures.length === max);
    } else {
      moves = this._quietMoves(this.turn);
    }
    this._cache = { key, moves };
    return moves;
  }

  // Apply one legal move. `path` is the list of landing squares, in order, and
  // for a plain move it is a single square.
  apply(from, path) {
    if (!Number.isInteger(from) || from < 0 || from >= SIZE * SIZE) return { error: 'Illegal move' };
    const wanted = Array.isArray(path) ? path : [];
    const move = this.moves().find(m =>
      m.from === from && m.path.length === wanted.length && m.path.every((sq, i) => sq === wanted[i]));
    if (!move) return { error: 'Illegal move' };

    const ch = this.board[from];
    const color = colorOf(ch);
    const wasMan = !isKing(ch);
    this.board[from] = '.';
    for (const victim of move.captures) this.board[victim] = '.';
    const to = move.path[move.path.length - 1];
    // Crowning only happens when the move *ends* on the far row. A man passing
    // over it mid-capture stays a man, because the sequence above is fixed.
    let piece = ch;
    if (wasMan && ((color === 'w' && rowOf(to) === 0) || (color === 'b' && rowOf(to) === SIZE - 1))) {
      piece = color === 'w' ? 'W' : 'B';
    }
    this.board[to] = piece;

    const sep = move.captures.length ? 'x' : '-';
    const notation = nameOf(from) + sep + move.path.map(nameOf).join(sep);
    this.history.push(notation);
    this.last = { from, path: [...move.path], captures: move.captures.length, promoted: piece !== ch };
    this.quiet = (move.captures.length || wasMan) ? 0 : this.quiet + 1;
    this.turn = this.turn === 'w' ? 'b' : 'w';
    this._cache = null;
    this._remember();
    return { move: this.last, notation, turn: this.turn };
  }

  // null while the game is running, otherwise { winner: 'w'|'b'|null, reason }.
  result() {
    if (!this.counts()[this.turn]) {
      return { winner: this.turn === 'w' ? 'b' : 'w', reason: 'no pieces left' };
    }
    if (!this.moves().length) {
      return { winner: this.turn === 'w' ? 'b' : 'w', reason: 'blocked' };
    }
    const key = this.boardString() + this.turn;
    if ((this.seen.get(key) || 0) >= 3) return { winner: null, reason: 'threefold repetition' };
    if (this.quiet >= QUIET_DRAW_PLIES && this._onlyKings()) {
      return { winner: null, reason: '25-move rule' };
    }
    return null;
  }

  isOver() { return this.result() !== null; }

  _onlyKings() {
    for (const ch of this.board) if (ch !== '.' && !isKing(ch)) return false;
    return true;
  }

  // ---------- move generation ----------

  _captures(color) {
    const out = [];
    for (let from = 0; from < this.board.length; from++) {
      const ch = this.board[from];
      if (!ch || ch === '.' || colorOf(ch) !== color) continue;
      const found = [];
      this._walk(from, from, isKing(ch), color, new Set(), [], found);
      for (const f of found) out.push({ from, path: f.path, captures: f.captures });
    }
    // A king can reach the same landing sequence by different orders; the
    // client only needs each destination sequence once.
    const seen = new Set();
    return out.filter(m => {
      const key = m.from + '>' + m.path.join(',');
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  _walk(from, pos, king, color, captured, path, out) {
    const b = this.board;
    let extended = false;

    for (const [dr, dc] of DIRS) {
      if (!king) {
        const vr = rowOf(pos) + dr, vc = colOf(pos) + dc;
        if (!inside(vr, vc)) continue;
        const victim = vr * SIZE + vc;
        const vch = b[victim];
        if (vch === '.' || colorOf(vch) === color || captured.has(victim)) continue;
        const lr = vr + dr, lc = vc + dc;
        if (!inside(lr, lc)) continue;
        const landing = lr * SIZE + lc;
        if (b[landing] !== '.' && landing !== from) continue;
        extended = true;
        captured.add(victim);
        path.push(landing);
        this._walk(from, landing, king, color, captured, path, out);
        path.pop();
        captured.delete(victim);
        continue;
      }

      // Flying king: slide over empty squares to the first piece on the ray.
      let vr = rowOf(pos) + dr, vc = colOf(pos) + dc;
      while (inside(vr, vc)) {
        const sq = vr * SIZE + vc;
        if (sq !== from && b[sq] !== '.') break;
        vr += dr; vc += dc;
      }
      if (!inside(vr, vc)) continue;
      const victim = vr * SIZE + vc;
      const vch = b[victim];
      if (vch === '.' || colorOf(vch) === color || captured.has(victim)) continue;
      // Any empty square beyond the taken piece is a valid landing.
      let lr = vr + dr, lc = vc + dc;
      while (inside(lr, lc)) {
        const landing = lr * SIZE + lc;
        if (b[landing] !== '.' && landing !== from) break;
        extended = true;
        captured.add(victim);
        path.push(landing);
        this._walk(from, landing, king, color, captured, path, out);
        path.pop();
        captured.delete(victim);
        lr += dr; lc += dc;
      }
    }

    // Captures are not optional parts of a sequence: only the longest
    // continuation is a legal move.
    if (!extended && path.length) out.push({ path: [...path], captures: [...captured] });
  }

  _quietMoves(color) {
    const out = [];
    const forward = color === 'w' ? -1 : 1;
    for (let from = 0; from < this.board.length; from++) {
      const ch = this.board[from];
      if (ch === '.' || colorOf(ch) !== color) continue;
      const king = isKing(ch);
      const dirs = king ? DIRS : [[forward, -1], [forward, 1]];
      for (const [dr, dc] of dirs) {
        let r = rowOf(from) + dr, c = colOf(from) + dc;
        while (inside(r, c)) {
          const to = r * SIZE + c;
          if (this.board[to] !== '.') break;
          out.push({ from, path: [to], captures: [] });
          if (!king) break;
          r += dr; c += dc;
        }
      }
    }
    return out;
  }
}

module.exports = { Draughts, squareIndex, nameOf, SIZE, FILES };

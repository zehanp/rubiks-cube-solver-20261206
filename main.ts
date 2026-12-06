// Rubik's Cube solver — two-phase (Kociemba-style) solver, written from scratch.
//
// Entry for "Build the best Rubik's Cube solver, 6 December 2026"
// (make.fun bounty rubiks-cube-solver-01-run-20261206).
//
// Reads /input/<id>/cube.txt (54-letter Kociemba facelet strings, faces
// U R F D L B) and writes /output/<id>/solution.txt with a space-separated
// move string that solves the cube. Node 22+, plain JavaScript in a .ts
// file (no TypeScript-only syntax). Fully deterministic: every budget is a
// fixed node count, never the wall clock, so two runs write identical bytes.
//
// Method, in brief: cubie model (corner/edge permutation + orientation).
// Phase 1 drives corner twist, edge flip and the UD-slice edges home with
// all 18 moves; phase 2 finishes corner permutation, U/D edge permutation
// and slice permutation with the 10 moves that preserve phase 1's progress
// (U, D quarter/half turns and R, L, F, B half turns). Both phases are
// iterative-deepening searches guided by BFS pruning tables built at
// startup. Phase 1 enumerates several shortest endings; phase 2 solves
// each; the shortest total wins.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// ---------------------------------------------------------------------------
// The cube's geometry: faces, the facelet net, and the six quarter turns.
// The facelet order and the turn tables are the competition's published
// model (the kit's cube.mjs): faces U, R, F, D, L, B; a facelet string is
// 54 letters, nine per face, row by row as seen from outside the cube.
// ---------------------------------------------------------------------------

export const FACES = 'URFDLB';
const FACE_INDEX = { U: 0, R: 1, F: 2, D: 3, L: 4, B: 5 };

// Corner slots, in the order URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB.
// Each slot lists its three facelet indices (0-based) in the order the
// corner's colours are named (e.g. URF names U, then R, then F).
const CORNER_SPOTS = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
// Edge slots, in the order UR, UF, UL, UB, DR, DF, DL, DB, FR, FL, BL, BR.
const EDGE_SPOTS = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_NAMES = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_NAMES = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The six quarter turns, as cubie data: for face f, perm[p] says which
// slot's piece moves into slot p, and twist[p] / flip[p] says how much
// orientation that arriving piece gains. Order: U, R, F, D, L, B.
// (Transcribed from the kit's published cube model.)
const QUARTER_TURNS = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// Move numbering: move = face * 3 + power, power 0 = quarter turn,
// 1 = half turn, 2 = counter-quarter turn. The 18 moves in order.
export const MOVE_NAMES = [];
for (let f = 0; f < 6; f++) for (const p of ['', '2', "'"]) MOVE_NAMES.push(FACES[f] + p);
export function moveFace(m) { return (m / 3) | 0; }
export function moveName(m) { return MOVE_NAMES[m]; }
export function parseMoveToken(tok) {
  const m = /^([URFDLB])([2']?)$/.exec(tok);
  if (!m) return -1;
  return FACE_INDEX[m[1]] * 3 + (m[2] === '' ? 0 : m[2] === '2' ? 1 : 2);
}

// ---------------------------------------------------------------------------
// Small combinatorics helpers.
// ---------------------------------------------------------------------------

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function binom(n, k) {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}

// Factorial (Lehmer) rank of a permutation of 0..n-1.
export function permRank(p) {
  const n = p.length;
  let rank = 0;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    rank += smaller * FACT[n - 1 - i];
  }
  return rank;
}

// Inverse of permRank: the permutation of 0..n-1 with the given rank.
export function permUnrank(rank, n, out) {
  const pool = [];
  for (let i = 0; i < n; i++) pool.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (rank / f) | 0;
    rank -= q * f;
    out[i] = pool.splice(q, 1)[0];
  }
  return out;
}

// Colexicographic rank of a sorted 4-subset of {0..11}: sum of C(p_i, i+1).
// Solved slice positions {8,9,10,11} rank 494, so slice = 494 - rank.
export function sliceRankOf(positions) {
  return binom(positions[0], 1) + binom(positions[1], 2)
    + binom(positions[2], 3) + binom(positions[3], 4);
}
export function slicePositionsOf(rank, out) {
  let rem = rank;
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (binom(p + 1, k) <= rem) p++;
    out[k - 1] = p;
    rem -= binom(p, k);
  }
  return out;
}

// ---------------------------------------------------------------------------
// The cube in cubie form.
// ---------------------------------------------------------------------------

export class Cube {
  constructor() {
    this.cp = [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }

  clone() {
    const c = new Cube();
    c.cp = this.cp.slice(); c.co = this.co.slice();
    c.ep = this.ep.slice(); c.eo = this.eo.slice();
    return c;
  }

  // Apply one quarter turn of the given face (0..5).
  quarter(face) {
    const t = QUARTER_TURNS[face];
    const cp = new Array(8), co = new Array(8);
    const ep = new Array(12), eo = new Array(12);
    for (let to = 0; to < 8; to++) {
      const from = t.cp[to];
      cp[to] = this.cp[from];
      co[to] = (this.co[from] + t.co[to]) % 3;
    }
    for (let to = 0; to < 12; to++) {
      const from = t.ep[to];
      ep[to] = this.ep[from];
      eo[to] = (this.eo[from] + t.eo[to]) % 2;
    }
    this.cp = cp; this.co = co; this.ep = ep; this.eo = eo;
    return this;
  }

  // Apply move m (0..17): face*3+power, power 0/1/2 = quarter/half/counter.
  turn(m) {
    const face = (m / 3) | 0;
    const times = (m % 3) + 1;
    for (let k = 0; k < times; k++) this.quarter(face);
    return this;
  }

  apply(moves) {
    for (const m of moves) this.turn(m);
    return this;
  }

  isSolved() {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }

  // The 54-letter facelet string.
  toFacelets() {
    const out = new Array(54);
    for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
    for (let i = 0; i < 8; i++) {
      for (let n = 0; n < 3; n++) {
        out[CORNER_SPOTS[i][(n + this.co[i]) % 3]] = CORNER_NAMES[this.cp[i]][n];
      }
    }
    for (let i = 0; i < 12; i++) {
      for (let n = 0; n < 2; n++) {
        out[EDGE_SPOTS[i][(n + this.eo[i]) % 2]] = EDGE_NAMES[this.ep[i]][n];
      }
    }
    return out.join('');
  }

  // The cube a facelet string names, or null when it names no real cube.
  static fromFacelets(s) {
    if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
    for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
    const c = new Cube();
    const seenC = new Set();
    for (let i = 0; i < 8; i++) {
      let ori = 0;
      while (ori < 3 && s[CORNER_SPOTS[i][ori]] !== 'U' && s[CORNER_SPOTS[i][ori]] !== 'D') ori++;
      if (ori === 3) return null;
      const col1 = s[CORNER_SPOTS[i][(ori + 1) % 3]];
      const col2 = s[CORNER_SPOTS[i][(ori + 2) % 3]];
      const j = CORNER_NAMES.findIndex(
        (cc) => cc[0] === s[CORNER_SPOTS[i][ori]] && cc[1] === col1 && cc[2] === col2);
      if (j < 0 || seenC.has(j)) return null;
      seenC.add(j);
      c.cp[i] = j;
      c.co[i] = ori;
    }
    const seenE = new Set();
    for (let i = 0; i < 12; i++) {
      const a = s[EDGE_SPOTS[i][0]];
      const b = s[EDGE_SPOTS[i][1]];
      let j = EDGE_NAMES.findIndex((ec) => ec[0] === a && ec[1] === b);
      let o = 0;
      if (j < 0) {
        j = EDGE_NAMES.findIndex((ec) => ec[0] === b && ec[1] === a);
        o = 1;
      }
      if (j < 0 || seenE.has(j)) return null;
      seenE.add(j);
      c.ep[i] = j;
      c.eo[i] = o;
    }
    if (c.toFacelets() !== s) return null;
    return c;
  }
}

// ---------------------------------------------------------------------------
// Coordinates. Phase 1 tracks corner twist (2187), edge flip (2048) and
// the UD-slice edges' positions (495, solved = 0). Phase 2 tracks corner
// permutation (40320), the U/D edges' permutation (40320) and the slice
// edges' order (24). Every coordinate is a pure function of the cubie
// arrays, and every move table is built from the quarter turns above.
// ---------------------------------------------------------------------------

// Corner twist: base-3 number over co[0..6]; co[7] is forced by the sum.
export function twistOf(cube) {
  let v = 0;
  for (let i = 6; i >= 0; i--) v = v * 3 + cube.co[i];
  return v;
}
export function twistToCo(v, co) {
  let sum = 0;
  for (let i = 0; i < 7; i++) { co[i] = v % 3; sum += co[i]; v = (v / 3) | 0; }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}

// Edge flip: base-2 number over eo[0..10]; eo[11] is forced by parity.
export function flipOf(cube) {
  let v = 0;
  for (let i = 10; i >= 0; i--) v = v * 2 + cube.eo[i];
  return v;
}
export function flipToEo(v, eo) {
  let sum = 0;
  for (let i = 0; i < 11; i++) { eo[i] = v % 2; sum += eo[i]; v = (v / 2) | 0; }
  eo[11] = sum % 2;
  return eo;
}

// Slice: which 4 of the 12 edge slots hold a slice edge (FR, FL, BL, BR,
// ids 8..11). Solved slots are 8..11, rank 494, so slice = 494 - rank.
export function sliceOf(cube) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (cube.ep[i] >= 8) pos.push(i);
  return 494 - sliceRankOf(pos);
}
export function sliceToEp(v, ep) {
  const pos = slicePositionsOf(494 - v, [0, 0, 0, 0]);
  const rest = [0, 1, 2, 3, 4, 5, 6, 7];
  const sliceEdges = [8, 9, 10, 11];
  let si = 0, ri = 0;
  for (let i = 0; i < 12; i++) {
    if (si < 4 && pos[si] === i) { ep[i] = sliceEdges[si]; si++; }
    else { ep[i] = rest[ri]; ri++; }
  }
  return ep;
}

// Corner permutation: factorial rank of cp.
export function cornerPermOf(cube) { return permRank(cube.cp); }
// U/D edge permutation: factorial rank of ep[0..7] (edges 0..7 in slots 0..7).
export function udEdgePermOf(cube) { return permRank(cube.ep.slice(0, 8)); }
// Slice permutation: factorial rank of the slice edges' order in slots 8..11.
export function slicePermOf(cube) { return permRank(cube.ep.slice(8, 12).map((e) => e - 8)); }

// All 18 moves as (face, power) pairs; power 0/1/2 = quarter/half/counter.
const ALL_MOVES = [];
for (let f = 0; f < 6; f++) for (let p = 0; p < 3; p++) ALL_MOVES.push([f, p]);
// Phase 2 moves: U, D in all powers; R, L, F, B half turns only.
const PHASE2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

// Move tables, built once at startup. Indexed [coordinate * 18 + move]
// for phase 1 and [coordinate * 10 + index-into-PHASE2_MOVES] for phase 2.
export class Tables {
  constructor() {
    // Twist table: 2187 x 18.
    this.twist = new Int32Array(2187 * 18);
    {
      const co = new Array(8);
      for (let v = 0; v < 2187; v++) {
        twistToCo(v, co);
        for (let m = 0; m < 18; m++) {
          const [f, p] = ALL_MOVES[m];
          let cur = co;
          for (let k = 0; k <= p; k++) {
            const t = QUARTER_TURNS[f];
            const next = new Array(8);
            for (let to = 0; to < 8; to++) next[to] = (cur[t.cp[to]] + t.co[to]) % 3;
            cur = next;
          }
          let nv = 0;
          for (let i = 6; i >= 0; i--) nv = nv * 3 + cur[i];
          this.twist[v * 18 + m] = nv;
        }
      }
    }
    // Flip table: 2048 x 18.
    this.flip = new Int32Array(2048 * 18);
    {
      const eo = new Array(12);
      for (let v = 0; v < 2048; v++) {
        flipToEo(v, eo);
        for (let m = 0; m < 18; m++) {
          const [f, p] = ALL_MOVES[m];
          let cur = eo;
          for (let k = 0; k <= p; k++) {
            const t = QUARTER_TURNS[f];
            const next = new Array(12);
            for (let to = 0; to < 12; to++) next[to] = (cur[t.ep[to]] + t.eo[to]) % 2;
            cur = next;
          }
          let nv = 0;
          for (let i = 10; i >= 0; i--) nv = nv * 2 + cur[i];
          this.flip[v * 18 + m] = nv;
        }
      }
    }
    // Slice table: 495 x 18.
    this.slice = new Int32Array(495 * 18);
    {
      const ep = new Array(12);
      for (let v = 0; v < 495; v++) {
        sliceToEp(v, ep);
        for (let m = 0; m < 18; m++) {
          const [f, p] = ALL_MOVES[m];
          let cur = ep;
          for (let k = 0; k <= p; k++) {
            const t = QUARTER_TURNS[f];
            const next = new Array(12);
            for (let to = 0; to < 12; to++) next[to] = cur[t.ep[to]];
            cur = next;
          }
          const pos = [];
          for (let i = 0; i < 12; i++) if (cur[i] >= 8) pos.push(i);
          this.slice[v * 18 + m] = 494 - sliceRankOf(pos);
        }
      }
    }
    // Phase-2 tables: corner perm, U/D edge perm, slice perm; 10 moves each.
    // Note: a quarter turn moves U/D edges through the slice, so the edge
    // tables are built on a full 12-edge array and read back afterwards.
    this.cperm = new Int32Array(40320 * 10);
    this.eperm = new Int32Array(40320 * 10);
    this.sperm = new Int32Array(24 * 10);
    {
      const cp = new Array(8);
      const ep = new Array(12);
      const work = new Array(12);
      for (let v = 0; v < 40320; v++) {
        permUnrank(v, 8, cp);
        for (let mi = 0; mi < 10; mi++) {
          const m = PHASE2_MOVES[mi];
          const [f, p] = ALL_MOVES[m];
          let cur = cp;
          for (let k = 0; k <= p; k++) {
            const t = QUARTER_TURNS[f];
            const next = new Array(8);
            for (let to = 0; to < 8; to++) next[to] = cur[t.cp[to]];
            cur = next;
          }
          this.cperm[v * 10 + mi] = permRank(cur);
        }
      }
      for (let v = 0; v < 40320; v++) {
        permUnrank(v, 8, ep);
        for (let i = 8; i < 12; i++) ep[i] = i;
        for (let mi = 0; mi < 10; mi++) {
          const m = PHASE2_MOVES[mi];
          const [f, p] = ALL_MOVES[m];
          for (let i = 0; i < 12; i++) work[i] = ep[i];
          for (let k = 0; k <= p; k++) {
            const t = QUARTER_TURNS[f];
            const next = new Array(12);
            for (let to = 0; to < 12; to++) next[to] = work[t.ep[to]];
            for (let i = 0; i < 12; i++) work[i] = next[i];
          }
          this.eperm[v * 10 + mi] = permRank(work.slice(0, 8));
        }
      }
      for (let v = 0; v < 24; v++) {
        const sp = permUnrank(v, 4, [0, 0, 0, 0]);
        for (let i = 0; i < 8; i++) ep[i] = i;
        for (let i = 0; i < 4; i++) ep[8 + i] = 8 + sp[i];
        for (let mi = 0; mi < 10; mi++) {
          const m = PHASE2_MOVES[mi];
          const [f, p] = ALL_MOVES[m];
          for (let i = 0; i < 12; i++) work[i] = ep[i];
          for (let k = 0; k <= p; k++) {
            const t = QUARTER_TURNS[f];
            const next = new Array(12);
            for (let to = 0; to < 12; to++) next[to] = work[t.ep[to]];
            for (let i = 0; i < 12; i++) work[i] = next[i];
          }
          this.sperm[v * 10 + mi] = permRank(work.slice(8, 12).map((e) => e - 8));
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Pruning tables: BFS distances from the solved state, over coordinate
// pairs. Phase 1: (twist, slice) and (flip, slice) with all 18 moves.
// Phase 2: (corner perm, slice perm) and (U/D edge perm, slice perm) with
// the 10 phase-2 moves. A value of 255 means unreachable (never happens).
// ---------------------------------------------------------------------------

function bfsPrune(sizeA, sizeB, tableA, tableB, moveCount) {
  const dist = new Uint8Array(sizeA * sizeB).fill(255);
  dist[0] = 0;
  const queue = new Int32Array(sizeA * sizeB);
  let head = 0, tail = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const code = queue[head++];
    const d = dist[code];
    const a = (code / sizeB) | 0;
    const b = code % sizeB;
    for (let m = 0; m < moveCount; m++) {
      const na = tableA[a * moveCount + m];
      const nb = tableB[b * moveCount + m];
      const ncode = na * sizeB + nb;
      if (dist[ncode] === 255) {
        dist[ncode] = d + 1;
        queue[tail++] = ncode;
      }
    }
  }
  return dist;
}

export class Pruning {
  constructor(tables) {
    this.twistSlice = bfsPrune(2187, 495, tables.twist, tables.slice, 18);
    this.flipSlice = bfsPrune(2048, 495, tables.flip, tables.slice, 18);
    this.cpSlice = bfsPrune(40320, 24, tables.cperm, tables.sperm, 10);
    this.epSlice = bfsPrune(40320, 24, tables.eperm, tables.sperm, 10);
  }

  phase1Depth(twist, flip, slice) {
    const a = this.twistSlice[twist * 495 + slice];
    const b = this.flipSlice[flip * 495 + slice];
    return a > b ? a : b;
  }

  phase2Depth(cp, ep, sp) {
    const a = this.cpSlice[cp * 24 + sp];
    const b = this.epSlice[ep * 24 + sp];
    return a > b ? a : b;
  }
}

// ---------------------------------------------------------------------------
// Search. Budgets are fixed node counts, never the wall clock, so two runs
// on the same set write identical bytes.
// ---------------------------------------------------------------------------

const PHASE1_CANDIDATES = [2500, 2000, 1500, 1200, 800, 600]; // extra depth 0..5
const PHASE2_NODE_CAP = 1000000; // per candidate
const CUBE_NODE_BUDGET = 60000000; // per cube, phase 1 + phase 2 together

export class Solver {
  constructor() {
    this.tables = new Tables();
    this.pruning = new Pruning(this.tables);
  }

  // Enumerate phase-1 endings of exactly `depth` moves that reach
  // (twist, flip, slice) = (0, 0, 0). Stops at `cap` candidates or when
  // the shared node budget runs out. Returns the move lists found.
  enumeratePhase1(twist, flip, slice, depth, cap, budget) {
    const found = [];
    const path = [];
    const { twist: tw, flip: fl, slice: sl } = this.tables;
    const prune = this.pruning;
    const dfs = (t, f, s, d, prevFace) => {
      if (found.length >= cap || budget.left <= 0) return;
      budget.left--;
      if (d + prune.phase1Depth(t, f, s) > depth) return;
      if (d === depth) {
        if (t === 0 && f === 0 && s === 0) found.push(path.slice());
        return;
      }
      for (let m = 0; m < 18; m++) {
        const face = (m / 3) | 0;
        if (face === prevFace) continue;
        path.push(m);
        dfs(tw[t * 18 + m], fl[f * 18 + m], sl[s * 18 + m], d + 1, face);
        path.pop();
        if (found.length >= cap || budget.left <= 0) return;
      }
    };
    dfs(twist, flip, slice, 0, -1);
    return found;
  }

  // Shortest phase-2 finish for the given phase-2 coordinates, or null
  // when the per-candidate node cap (inside the shared budget) runs out.
  // Only finishes that beat `maxLen` are wanted: pass the best total so
  // far minus the phase-1 length, so the search never chases a finish
  // that cannot improve the answer. Returns the phase-2 move indices
  // (into PHASE2_MOVES).
  solvePhase2(cp, ep, sp, budget, maxLen) {
    const { cperm, eperm, sperm } = this.tables;
    const prune = this.pruning;
    const startDepth = prune.phase2Depth(cp, ep, sp);
    if (startDepth > maxLen) return null;
    const top = Math.min(maxLen, 22);
    for (let limit = startDepth; limit <= top; limit++) {
      let found = null;
      let nodes = 0;
      const path = [];
      const dfs = (c, e, s, d, prevFace) => {
        if (found || nodes > PHASE2_NODE_CAP || budget.left <= 0) return;
        nodes++;
        budget.left--;
        if (d + prune.phase2Depth(c, e, s) > limit) return;
        if (d === limit) {
          if (c === 0 && e === 0 && s === 0) found = path.slice();
          return;
        }
        for (let mi = 0; mi < 10; mi++) {
          const face = (PHASE2_MOVES[mi] / 3) | 0;
          if (face === prevFace) continue;
          path.push(mi);
          dfs(cperm[c * 10 + mi], eperm[e * 10 + mi], sperm[s * 10 + mi], d + 1, face);
          path.pop();
          if (found || nodes > PHASE2_NODE_CAP || budget.left <= 0) return;
        }
      };
      dfs(cp, ep, sp, 0, -1);
      if (found) return found;
      if (nodes > PHASE2_NODE_CAP || budget.left <= 0) return null;
    }
    return null;
  }

  // Solve one scrambled cube (54-letter facelet string). Returns the move
  // numbers of the best solution found, verified to solve the cube.
  solveCube(facelets) {
    const cube = Cube.fromFacelets(facelets);
    if (!cube) return [];
    const t0 = twistOf(cube);
    const f0 = flipOf(cube);
    const s0 = sliceOf(cube);
    const budget = { left: CUBE_NODE_BUDGET };
    const seen = new Set();
    let best = null;
    const d1min = this.pruning.phase1Depth(t0, f0, s0);
    // Phase 1 is searched level by level; each level's candidates are
    // finished in phase 2 before the next, deeper level is enumerated, so
    // the budget goes to the most promising candidates first.
    for (let extra = 0; extra <= 5 && budget.left > 0; extra++) {
      const d1 = d1min + extra;
      const candidates = this.enumeratePhase1(t0, f0, s0, d1, PHASE1_CANDIDATES[extra], budget);
      for (const p1 of candidates) {
        if (budget.left <= 0) break;
        const mid = cube.clone().apply(p1);
        const cp = cornerPermOf(mid);
        const ep = udEdgePermOf(mid);
        const sp = slicePermOf(mid);
        const key = cp * 40320 * 24 + ep * 24 + sp;
        if (seen.has(key)) continue;
        seen.add(key);
        // A finish must beat the best total so far; the pruning lower
        // bound alone already rules most candidates out for free.
        const maxLen = best === null ? 25 - p1.length : best.length - p1.length - 1;
        if (maxLen < this.pruning.phase2Depth(cp, ep, sp)) continue;
        const p2 = this.solvePhase2(cp, ep, sp, budget, maxLen);
        if (p2 === null) continue;
        const total = p1.length + p2.length;
        if (best === null || total < best.length) {
          best = { moves: [...p1, ...p2.map((mi) => PHASE2_MOVES[mi])], length: total };
          if (best.length <= 16) break;
        }
      }
      if (best !== null && best.length <= 16) break;
      // Keep improving through the deeper phase-1 levels while the budget
      // lasts; only a near-par answer stops the search outright.
    }
    if (best === null) return [];
    const check = cube.clone().apply(best.moves);
    if (!check.isSolved()) return [];
    return best.moves;
  }
}

// ---------------------------------------------------------------------------
// Driver: one cube per /input/<id>/cube.txt, one answer per
// /output/<id>/solution.txt.
// ---------------------------------------------------------------------------

export function run(inputDir, outputDir, solver) {
  const ids = readdirSync(inputDir).sort();
  for (const id of ids) {
    const facelets = readFileSync(join(inputDir, id, 'cube.txt'), 'utf8').trim();
    const moves = solver.solveCube(facelets);
    mkdirSync(join(outputDir, id), { recursive: true });
    writeFileSync(join(outputDir, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
  }
}

const isMain = process.argv[1] !== undefined
  && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  run(inputDir, outputDir, new Solver());
}

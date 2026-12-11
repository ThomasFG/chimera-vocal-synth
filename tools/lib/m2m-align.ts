/**
 * Many-to-many alignment of letters and phones by EM (Jiampojamarn, Kondrak & Sherif 2007,
 * "Applying Many-to-Many Alignments and Hidden Markov Models to Letter-to-Phoneme Conversion",
 * NAACL-HLT), as Phonetisaurus implements it (Novak, Minematsu & Hirose 2012): each word is cut
 * into chunks of 1..maxX letters, each aligned to 0..maxY phones
 * (0: a silent letter, one at a time; a phone is never inserted without a letter). The chunk pairs'
 * joint probabilities are learned by forward-backward over all the words, then each word's most
 * probable segmentation is its alignment.
 */

export interface Chunk {
  /** letters [from, to) of the word */
  letters: [number, number];
  /** phones [from, to) of the pronunciation */
  phones: [number, number];
}

export interface AlignOptions {
  maxX: number;
  maxY: number;
  iterations: number;
  /** only 1-to-many and many-to-1 chunks, never many-to-many (Phonetisaurus's default `restrict`,
   * Novak et al. 2012): without it EM prefers chunks like "nd"→"n d" that hide the boundaries
   * inside them */
  restrict?: boolean;
}

/** One word's lattice: every chunk pair on some full path, as an edge from node (t, v). */
interface Lattice {
  X: number;
  Y: number;
  /** per edge, two ints: t | v << 8 | di << 16 | dj << 20, then the pair's id; ordered by t, then v */
  edges: Int32Array;
}

const T = (p: number) => p & 255;
const V = (p: number) => (p >> 8) & 255;
const DI = (p: number) => (p >> 16) & 15;
const DJ = (p: number) => (p >> 20) & 15;

const SEP = "\u0001";

export class M2MAligner {
  private ids = new Map<string, number>();
  private names: string[] = [];
  private prob = new Float64Array(0);
  private readonly steps: [number, number][] = [];

  constructor(private readonly o: AlignOptions = { maxX: 3, maxY: 2, iterations: 10 }) {
    for (let di = 1; di <= o.maxX; di++) {
      if (di === 1) this.steps.push([1, 0]);
      for (let dj = 1; dj <= o.maxY; dj++) if (!o.restrict || di === 1 || dj === 1) this.steps.push([di, dj]);
    }
  }

  private id(k: string, add: boolean): number {
    let i = this.ids.get(k);
    if (i === undefined) {
      if (!add) return -1;
      i = this.names.length;
      this.ids.set(k, i);
      this.names.push(k);
    }
    return i;
  }

  private lattice(x: string[], y: string[], add: boolean): Lattice {
    const X = x.length;
    const Y = y.length;
    if (X > 255 || Y > 255) return { X, Y, edges: new Int32Array(0) };
    const W = Y + 1;
    // only nodes on some path from (0, 0) to (X, Y)
    const fwd = new Uint8Array((X + 1) * W);
    const bwd = new Uint8Array((X + 1) * W);
    fwd[0] = 1;
    for (let t = 0; t < X; t++)
      for (let v = 0; v <= Y; v++)
        if (fwd[t * W + v]) for (const [di, dj] of this.steps) if (t + di <= X && v + dj <= Y) fwd[(t + di) * W + v + dj] = 1;
    bwd[X * W + Y] = 1;
    for (let t = X - 1; t >= 0; t--)
      for (let v = Y; v >= 0; v--)
        for (const [di, dj] of this.steps) if (t + di <= X && v + dj <= Y && bwd[(t + di) * W + v + dj]) bwd[t * W + v] = 1;
    const e: number[] = [];
    for (let t = 0; t < X; t++)
      for (let v = 0; v <= Y; v++) {
        if (!fwd[t * W + v]) continue;
        for (const [di, dj] of this.steps) {
          if (t + di > X || v + dj > Y || !bwd[(t + di) * W + v + dj]) continue;
          const id = this.id(x.slice(t, t + di).join("") + SEP + y.slice(v, v + dj).join(" "), add);
          if (id >= 0) e.push(t | (v << 8) | (di << 16) | (dj << 20), id);
        }
      }
    return { X, Y, edges: Int32Array.from(e) };
  }

  private forward(L: Lattice): Float64Array {
    const W = L.Y + 1;
    const a = new Float64Array((L.X + 1) * W);
    a[0] = 1;
    const e = L.edges;
    // edges are ordered by t then v, so every source node is final before its edges are used
    for (let k = 0; k < e.length; k += 2) {
      const p = e[k];
      const s = a[T(p) * W + V(p)];
      if (s > 0) a[(T(p) + DI(p)) * W + V(p) + DJ(p)] += s * this.prob[e[k + 1]];
    }
    return a;
  }

  private backward(L: Lattice): Float64Array {
    const W = L.Y + 1;
    const b = new Float64Array((L.X + 1) * W);
    b[L.X * W + L.Y] = 1;
    const e = L.edges;
    for (let k = e.length - 2; k >= 0; k -= 2) {
      const p = e[k];
      b[T(p) * W + V(p)] += this.prob[e[k + 1]] * b[(T(p) + DI(p)) * W + V(p) + DJ(p)];
    }
    return b;
  }

  /** Train on (letters, phones) pairs; returns the log-likelihood after each iteration. */
  train(pairs: [string[], string[]][]): number[] {
    const lattices = pairs.map(([x, y]) => this.lattice(x, y, true));
    this.prob = new Float64Array(this.names.length).fill(1 / this.names.length);
    const ll: number[] = [];
    for (let it = 0; it < this.o.iterations; it++) {
      const counts = new Float64Array(this.names.length);
      let total = 0;
      for (const L of lattices) {
        const W = L.Y + 1;
        const a = this.forward(L);
        const z = a[L.X * W + L.Y];
        if (!(z > 0)) continue;
        total += Math.log(z);
        const b = this.backward(L);
        const e = L.edges;
        for (let k = 0; k < e.length; k += 2) {
          const p = e[k];
          const g = a[T(p) * W + V(p)] * this.prob[e[k + 1]] * b[(T(p) + DI(p)) * W + V(p) + DJ(p)];
          if (g > 0) counts[e[k + 1]] += g / z;
        }
      }
      let sum = 0;
      for (const c of counts) sum += c;
      for (let i = 0; i < counts.length; i++) this.prob[i] = counts[i] / sum;
      ll.push(total);
    }
    return ll;
  }

  /** The most probable segmentation of one word, or null when none is possible. */
  align(x: string[], y: string[]): Chunk[] | null {
    const L = this.lattice(x, y, false);
    const W = L.Y + 1;
    const best = new Float64Array((L.X + 1) * W).fill(-Infinity);
    const back = new Int32Array((L.X + 1) * W).fill(-1);
    best[0] = 0;
    const e = L.edges;
    for (let k = 0; k < e.length; k += 2) {
      const p = e[k];
      const from = T(p) * W + V(p);
      const q = this.prob[e[k + 1]];
      if (best[from] === -Infinity || !(q > 0)) continue;
      const to = (T(p) + DI(p)) * W + V(p) + DJ(p);
      const s = best[from] + Math.log(q);
      if (s > best[to]) {
        best[to] = s;
        back[to] = k;
      }
    }
    if (best[L.X * W + L.Y] === -Infinity) return null;
    const out: Chunk[] = [];
    let node = L.X * W + L.Y;
    while (node !== 0) {
      const k = back[node];
      const p = e[k];
      out.push({ letters: [T(p), T(p) + DI(p)], phones: [V(p), V(p) + DJ(p)] });
      node = T(p) * W + V(p);
    }
    return out.reverse();
  }

  /** The learned chunk pairs, most probable first (for the report). */
  table(n: number): [string, string, number][] {
    return [...this.prob.keys()]
      .sort((i, j) => this.prob[j] - this.prob[i])
      .slice(0, n)
      .map((i) => {
        const [x, y] = this.names[i].split(SEP);
        return [x, y || "∅", this.prob[i]];
      });
  }
}

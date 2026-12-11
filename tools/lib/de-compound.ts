/**
 * Splitting a German compound into constituents the wortliste knows, for words it doesn't have.
 * Nothing about German word formation is coded here: the constituents, linking elements included,
 * are the ones the wortliste's compounds are made of, as it writes them ("Ar-beits=platz" gives the
 * modifier "Ar-beits" and the head "platz").
 * - modifiers: every part of a wortliste compound but its last;
 * - heads: every last part;
 * a word splits into modifiers then one head, the fewest parts first, then the most frequent
 * constituents (product of their counts in the wortliste).
 */

const MARK = /[-·<>=.]/g;
/** the lookup key: letters only, lowercase, ß as ss (as MFA writes its words) */
const letters = (h: string) => h.replace(MARK, "").toLowerCase().replace(/ß/g, "ss");

interface Entry {
  /** the constituent's hyphenation as the wortliste writes it, with its marks */
  hyph: string;
  count: number;
}

export class CompoundSplitter {
  readonly modifiers = new Map<string, Entry>();
  readonly heads = new Map<string, Entry>();

  /** `minPart`: the shortest constituent, in letters. */
  constructor(
    hyphenations: Iterable<string>,
    private readonly minPart = 3,
    /** simplex words count as constituents too (off: 3.9 % of held-out simplex words split instead
     * of 14.5 %, 93.2 % of compounds split instead of 98.0 %; notes/eval_compound.ts) */
    simplex = false,
    /** the fewest times a constituent must occur */
    private readonly minCount = 1,
  ) {
    const add = (m: Map<string, Entry>, h: string) => {
      const k = letters(h);
      if (k.length < this.minPart) return;
      const e = m.get(k);
      if (e) e.count++;
      else m.set(k, { hyph: h, count: 1 });
    };
    for (const h of hyphenations) {
      // the compound's boundaries at every level: "Aal=fang==er<geb>nis" → Aal, fang, er<geb>nis
      const parts = h.split(/=+>?/).filter(Boolean);
      if (parts.length === 1) {
        if (!simplex) continue;
        add(this.modifiers, h);
        add(this.heads, h);
        continue;
      }
      parts.forEach((p, i) => add(i + 1 < parts.length ? this.modifiers : this.heads, p));
    }
  }

  /** The constituents' hyphenations, or null when the word isn't made of known ones (or is one). */
  split(word: string): string[] | null {
    const w = letters(word);
    const n = w.length;
    // best[i]: the best split of w[i..] into modifiers then a head
    const best: ({ parts: string[]; score: number } | null)[] = new Array(n + 1).fill(null);
    for (let i = n - this.minPart; i >= 0; i--) {
      let b: { parts: string[]; score: number } | null = null;
      const head = this.heads.get(w.slice(i));
      if (head && head.count >= this.minCount) b = { parts: [head.hyph], score: Math.log(head.count) };
      for (let j = i + this.minPart; j <= n - this.minPart; j++) {
        const m = this.modifiers.get(w.slice(i, j));
        const rest = best[j];
        if (!m || !rest || m.count < this.minCount) continue;
        const c = { parts: [m.hyph, ...rest.parts], score: Math.log(m.count) + rest.score };
        if (!b || c.parts.length < b.parts.length || (c.parts.length === b.parts.length && c.score > b.score)) b = c;
      }
      best[i] = b;
    }
    const r = best[0];
    return r && r.parts.length > 1 ? r.parts : null;
  }
}

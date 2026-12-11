/**
 * German word stress for the lexicon build, from the wortliste's morphology and Féry (1998,
 * "German Word Stress in Optimality Theory", Journal of Comparative Germanic Linguistics 2) for
 * simplex stems. Syllables are phone arrays in the build's phone set.
 *
 * 1. A compound (=) has its primary stress in its first constituent, a secondary one in each other.
 * 2. In a constituent, a prefix (<) that carries stress takes it: the verb particles and the
 *    stressed nominal prefixes (Duden-Grammatik; Wiese 1996, "The Phonology of German"), the
 *    ambiguous ones (durch, über, um, unter, wider, wieder, hinter, voll) as stressed, which is right
 *    for nouns and separable verbs. Any other prefix (be ge er ver zer ent emp, loan prefixes) is
 *    passed over.
 * 3. Native suffixes (>) are outside the stem.
 * 4. The stem, by Féry: final schwa syllables are outside the window, their onset closing the
 *    syllable before (a·kus-ti-sche: akustisch); a superheavy final syllable (VVC, VCC) is stressed,
 *    else the penult; a schwa syllable never.
 * Measured against German Wiktionary: tools/eval-german-wiktionary.ts.
 */

export interface PhoneSets {
  vowels: Set<string>;
  syllabic: Set<string>;
  diphthongs: Set<string>;
}

const STRESSED = new Set(
  ("ab an auf aus bei da dar ein empor fort gegen her hin hinter los mit nach nieder um un ur vor weg " +
    "wider wieder zu zurück zusammen durch über unter voll miss after erz heraus herein herum herunter " +
    "hinaus hinein hinunter voran voraus vorbei vorüber entgegen").split(" "),
);

export class Stress {
  constructor(private readonly s: PhoneSets) {}

  private nucleus(syl: string[]): number {
    return syl.findIndex((x, i) => this.s.syllabic.has(x) || (this.s.vowels.has(x) && !(x === "ɐ" && i > 0 && this.s.vowels.has(syl[i - 1]))));
  }

  isSchwa(syl: string[]): boolean {
    const n = this.nucleus(syl);
    return n < 0 || syl[n] === "ə" || syl[n] === "ɐ" || this.s.syllabic.has(syl[n]);
  }

  /** VVC or VCC; `extra` consonants close the syllable from the next (an extrametrical schwa syllable's onset) */
  private superheavy(syl: string[], extra = 0): boolean {
    const n = this.nucleus(syl);
    if (n < 0) return false;
    const v = syl[n];
    const long = v.endsWith("ː") || this.s.diphthongs.has(v);
    const coda = syl.slice(n + 1).filter((x) => x !== "ɐ").length + extra;
    return long ? coda >= 1 : coda >= 2;
  }

  /** Féry on a stem: the index of its stressed syllable. */
  fery(syl: string[][]): number {
    const k = syl.length;
    if (k <= 1) return 0;
    let j = k - 1;
    while (j > 0 && this.isSchwa(syl[j])) j--;
    if (j === 0) return 0;
    // the first extrametrical schwa syllable's onset closes syllable j
    const n = j < k - 1 ? this.nucleus(syl[j + 1]) : 0;
    const extra = Math.max(n, 0);
    if (this.superheavy(syl[j], extra)) return j;
    return this.isSchwa(syl[j - 1]) ? j : j - 1;
  }

  /**
   * Stress of a word: [primary, ...secondaries] as syllable indices. `pieces`: the hyphenation's
   * syllables, each with the marks before it (as `marks`), when they match the syllables one to one;
   * else null, and the whole word is one stem.
   */
  word(syl: string[][], pieces: { text: string; marks: string }[] | null): number[] {
    if (!pieces || pieces.length !== syl.length) return [this.fery(syl)];
    const starts = [0, ...pieces.flatMap((p, i) => (i > 0 && p.marks.includes("=") ? [i] : []))];
    return starts.map((from, c) => {
      const to = c + 1 < starts.length ? starts[c + 1] : syl.length;
      return from + this.constituent(syl.slice(from, to), pieces.slice(from, to));
    });
  }

  private constituent(syl: string[][], pieces: { text: string; marks: string }[]): number {
    let i = 0;
    const end = syl.length;
    while (i < end) {
      // a prefix may span syllables (zu<rück): the pieces up to the next "<"
      let j = i;
      while (j < end - 1 && !/[<>]/.test(pieces[j + 1].marks)) j++;
      if (j < end - 1 && pieces[j + 1].marks.includes("<")) {
        if (STRESSED.has(pieces.slice(i, j + 1).map((p) => p.text).join("").toLowerCase())) return i;
        i = j + 1;
        continue;
      }
      break;
    }
    if (i >= end) return 0;
    let stemEnd = end;
    for (let k = i + 1; k < end; k++)
      if (pieces[k].marks.includes(">")) {
        stemEnd = k;
        break;
      }
    return i + this.fery(syl.slice(i, stemEnd));
  }
}

/** A hyphenation's syllables, each with the marks before it. */
export function hyphenPieces(h: string): { text: string; marks: string }[] {
  const out: { text: string; marks: string }[] = [];
  let marks = "";
  let text = "";
  for (const ch of h) {
    if (/[-·<>=.]/.test(ch)) {
      if (text) {
        out.push({ text, marks });
        marks = "";
        text = "";
      }
      marks += ch;
    } else text += ch;
  }
  if (text) out.push({ text, marks });
  return out;
}

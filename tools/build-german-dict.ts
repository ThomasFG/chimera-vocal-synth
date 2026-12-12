/**
 * Build the German front end's lexicon shipped to the browser (and read by the CLI).
 * Usage: bun tools/build-german-dict.ts [--dict german_mfa.dict] [--wortliste dir] [--report file]
 *          [--out target/german/full.txt.gz]
 * Step 1 of 2: the full lexicon; tools/prune-german-dict.ts then keeps what the splitter and the
 * spelling rules don't read as well, into public/data/german.txt.gz (`bun run build:german` runs both).
 * Output, one entry per line, sorted:
 * - "wort<TAB>faː.tɐ<TAB>Va-ter": an MFA word: the pronunciation in the inventory's IPA, one syllable (one sung
 *   note) per ".", long vowels with ː; then the spelling as the wortliste hyphenates it for song
 *   texts, with its morphology marks (< prefix, > suffix, = compound), or empty for a word the
 *   wortliste doesn't have.
 * - "windenergien<TAB><TAB>Wind=en<.er-gi-.en": a compound MFA lacks, only its decomposition. Its
 *   sounds are its constituents' syllables joined: each one's "@" line, or else the word spelled so.
 * - "@energien<TAB>ɛ.nɛʁ.giː.ən<TAB>en<.er-gi-.en": a constituent whose sounds differ from its MFA
 *   word's (a linking element, "@arbeits"), or that has none.
 * - "<arbeits<TAB>1234<TAB>Ar-beits", ">platz<TAB>567<TAB>platz": the splitter's modifiers and heads,
 *   counted over every compound above; "#longest_compound<TAB>n".
 *
 * Sources, nothing invented: the build picks, maps and divides what they say.
 * - Sounds: the German MFA pronunciation dictionary v3.0.0 (McAuliffe & Sonderegger 2024, CC BY 4.0;
 *   public/data/GERMAN-MFA-LICENSE.txt), its most probable variant per word. Its known reductions
 *   and errors stay (see docs/german.md); MFA's allophone symbols become the inventory's phonemes
 *   (`PHONE`).
 * - Syllables and morphology: the Trennmuster wortliste (MIT, repo.or.cz/wortliste.git), in its
 *   documented song-text style (dokumente/Trennstile.txt, "Gesangstext":
 *   `--stil=syllabisch,keine_schwankungsfaelle`), produced by its own sprachauszug.py, which runs as
 *   an external tool (GPL-2+; none of its code is in this repository).
 * - The spelling's syllable boundaries move onto the sounds through a many-to-many letter-phone
 *   alignment learned by EM on the words both sources have (tools/lib/m2m-align.ts, Jiampojamarn et
 *   al. 2007).
 * - Where they can't (no wortliste entry, or the boundaries don't give one vowel per syllable), the
 *   sounds are divided by the official spelling rule applied to phones (Amtliche Regelung §110:
 *   between vowels one consonant starts the next syllable; of several, only the last).
 * - An MFA word the wortliste lacks but whose constituents its compounds have is split into them
 *   (tools/lib/de-compound.ts) and syllabified as their joined hyphenation.
 * - A constituent's sounds for a compound MFA lacks: its MFA word, or else the sounds the aligned MFA
 *   compounds give it most often, else its MFA word (`soundsOf`; chosen against WikiPron).
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";
import { CompoundSplitter } from "./lib/de-compound";
import { Stress, hyphenPieces } from "./lib/de-stress";
import { M2MAligner, type Chunk } from "./lib/m2m-align";

const MFA_URL = "https://github.com/MontrealCorpusTools/mfa-models/releases/download/dictionary-german_mfa-v3.0.0/german_mfa.dict";
const MFA_SHA256 = "a73c24711fd29fa20e09ec133ff850a52a2759d1d79c362b4c20f12db2ff251c";
const WL_REPO = "https://repo.or.cz/wortliste.git";
const WL_COMMIT = "09e5221e88047e22a4cdf1aea7c59dcb13e28ed2";
const WL_STYLE = "syllabisch,keine_schwankungsfaelle";

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

// ---------------------------------------------------------------- sources

async function mfaDictionary(): Promise<string> {
  const local = opt("--dict");
  const bytes = local ? readFileSync(local) : Buffer.from(await (await fetch(MFA_URL)).arrayBuffer());
  const sum = createHash("sha256").update(bytes).digest("hex");
  if (sum !== MFA_SHA256) throw new Error(`german_mfa.dict: SHA-256 ${sum}, expected ${MFA_SHA256} (v3.0.0)`);
  return bytes.toString("utf8");
}

/** The wortliste checkout at the pinned commit (cloned into ~/.cache once). */
function wortlisteDir(): string {
  const dir = opt("--wortliste") ?? join(homedir(), ".cache", "chimera-wortliste");
  if (!existsSync(join(dir, ".git"))) execFileSync("git", ["clone", "-q", WL_REPO, dir], { stdio: "inherit" });
  const head = () => execFileSync("git", ["-C", dir, "rev-parse", "HEAD"]).toString().trim();
  if (head() !== WL_COMMIT) {
    execFileSync("git", ["-C", dir, "fetch", "-q", "origin"], { stdio: "inherit" });
    execFileSync("git", ["-C", dir, "checkout", "-q", WL_COMMIT], { stdio: "inherit" });
  }
  if (head() !== WL_COMMIT) throw new Error(`wortliste: HEAD ${head()}, expected ${WL_COMMIT}`);
  return dir;
}

/** Song-text hyphenation of every de-1996 word, by the wortliste's own script. */
function songTextHyphenation(dir: string): string[] {
  const py = opt("--python") ?? "python";
  const out = execFileSync(py, ["-X", "utf8", join(dir, "skripte/wortliste/sprachauszug.py"), `--stil=${WL_STYLE}`, join(dir, "wortliste")], {
    maxBuffer: 1 << 28,
  });
  return out.toString("utf8").split("\n").map((l) => l.trim()).filter(Boolean);
}

// ---------------------------------------------------------------- phones

/**
 * MFA's phone set → the inventory's. MFA writes allophones an acoustic model tells apart, the
 * planner makes them itself: aspiration (tʰ, the planner's rule for voiceless stops), and k g ŋ fronted
 * before front vowels (cʰ c ɟ ɲ; the inventory's c ɟ ɲ are Turkish and Korean phonemes, made with
 * their own targets). ʏ and ɔʏ stay as written: the front end decides what sings them.
 */
const PHONE: Record<string, string> = {
  aj: "aɪ", aw: "aʊ", tʰ: "t", kʰ: "k", pʰ: "p", cʰ: "k", c: "k", ɟ: "g", ɡ: "g", ɲ: "ŋ",
};

const VOWELS = new Set(["a", "aː", "ɛ", "eː", "ɪ", "iː", "ɔ", "oː", "ʊ", "uː", "ʏ", "yː", "œ", "øː", "ə", "ɐ", "aɪ", "aʊ", "ɔʏ"]);
const SYLLABIC = new Set(["n̩", "l̩", "m̩"]);

const DIPHTHONGS = new Set(["aɪ", "aʊ", "ɔʏ"]);

/**
 * A phone that is a syllable's nucleus: a vowel or a syllabic sonorant. ɐ right after a vowel is
 * either the vocalised r of that vowel's syllable ("Tür" [tyːɐ̯], one note) or a syllable of its own
 * ("Ei-er", "Feu-er", "Auf<se-her"). Where the spelling's syllables are known, they say which
 * (`starts`: a syllable starting at the ɐ); where not, ɐ after a diphthong is a syllable (German
 * has no triphthong [aɪ̯ɐ̯]) and after any other vowel it isn't.
 */
function nuclei(p: string[], starts?: number[]): boolean[] {
  return p.map((x, i) => {
    if (SYLLABIC.has(x)) return true;
    if (!VOWELS.has(x)) return false;
    if (x !== "ɐ" || i === 0 || !VOWELS.has(p[i - 1])) return true;
    return starts ? starts.includes(i) : DIPHTHONGS.has(p[i - 1]);
  });
}

/** Syllable starts by Amtliche Regelung §110, applied to the phones: between two nuclei, one
 * consonant starts the second syllable; of several, only the last. */
function syllableStartsByRule(p: string[]): number[] {
  const n = nuclei(p);
  const at = n.flatMap((v, i) => (v ? [i] : []));
  const starts: number[] = [];
  for (let k = 1; k < at.length; k++) {
    let first = at[k - 1] + 1;
    if (p[first] === "ɐ" && !n[first]) first++; // a non-syllabic ɐ stays with its vowel
    starts.push(Math.max(first, at[k] - 1 >= first ? at[k] - 1 : at[k]));
  }
  return starts;
}

/** Split phones at the given starts; null unless every piece has exactly one nucleus. */
function divide(p: string[], starts: number[], fromSpelling: boolean): string[][] | null {
  const n = nuclei(p, fromSpelling ? starts : undefined);
  const cuts = [0, ...starts, p.length];
  const out: string[][] = [];
  for (let k = 0; k + 1 < cuts.length; k++) {
    const piece = p.slice(cuts[k], cuts[k + 1]);
    if (n.slice(cuts[k], cuts[k + 1]).filter(Boolean).length !== 1) return null;
    out.push(piece);
  }
  return out;
}

const GLIDES = new Set(["ɪ", "ʊ", "ʏ"]);

/**
 * The spelling's syllables where they don't give one vowel each, repaired piece by piece, so the
 * rest of the word keeps the spelling's boundaries (and with them its morpheme boundaries:
 * "Kunst=stof-fe" stays kʊnst.ʃtɔf where §110 on the whole word gave kʊnstʃ.tɔf):
 * - a piece without a vowel (MFA's glide for a spelled vowel, "Ba-si-li-us" [ziːl.jʊs], or a
 *   dropped vowel, "stof-fe" [ʃtɔf]) is shared by §110: its last consonant starts the next piece,
 *   the others end the one before;
 * - in a piece with two, a short high vowel right before another vowel is the non-syllabic glide
 *   the spelling's one syllable says it is ("-tion" [tsɪ̯oːn], "spe-zial" [tsɪ̯aːl]);
 * - a piece with two vowels still is divided by §110.
 */
function repair(p: string[], starts: number[], tally: Record<string, number>): string[][] {
  const n = nuclei(p, starts);
  const cuts = [0, ...starts, p.length];
  let pieces: { ph: string[]; nu: boolean[] }[] = [];
  for (let k = 0; k + 1 < cuts.length; k++) pieces.push({ ph: p.slice(cuts[k], cuts[k + 1]), nu: n.slice(cuts[k], cuts[k + 1]) });
  const count = (x: { nu: boolean[] }) => x.nu.filter(Boolean).length;
  for (let k = 0; k < pieces.length && pieces.length > 1; ) {
    if (count(pieces[k]) > 0) {
      k++;
      continue;
    }
    tally.merged++;
    const { ph, nu } = pieces[k];
    // §110: the last consonant starts the next piece, the others end the one before
    const toNext = k + 1 < pieces.length ? (k === 0 ? ph.length : 1) : 0;
    const keep = ph.length - toNext;
    if (k > 0) {
      pieces[k - 1].ph.push(...ph.slice(0, keep));
      pieces[k - 1].nu.push(...nu.slice(0, keep));
    }
    if (toNext) {
      pieces[k + 1].ph.unshift(...ph.slice(keep));
      pieces[k + 1].nu.unshift(...nu.slice(keep));
    }
    pieces.splice(k, 1);
  }
  const out: string[][] = [];
  for (const piece of pieces) {
    const ph = [...piece.ph];
    const nu = [...piece.nu];
    if (count({ nu }) > 1)
      for (let i = 0; i + 1 < ph.length; i++)
        if (nu[i] && nu[i + 1] && GLIDES.has(ph[i])) {
          ph[i] += "\u032f";
          nu[i] = false;
          tally.glide++;
        }
    if (count({ nu }) > 1) {
      tally.splitInside++;
      const at = nu.flatMap((v, i) => (v ? [i] : []));
      const cut = [0];
      for (let j = 1; j < at.length; j++) cut.push(at[j] - 1 > at[j - 1] ? at[j] - 1 : at[j]);
      cut.push(ph.length);
      for (let j = 0; j + 1 < cut.length; j++) out.push(ph.slice(cut[j], cut[j + 1]));
    } else out.push(ph);
  }
  return out;
}

/** One syllable's IPA; an ɐ after its vowel is the non-syllabic ɐ̯ (a syllabic one starts its own). */
const ipa = (syl: string[]): string => syl.map((x, i) => (x === "ɐ" && i > 0 && VOWELS.has(syl[i - 1]) ? "ɐ̯" : x)).join("");

// ---------------------------------------------------------------- spelling

const MARK = /[-·<>=.]/;

/** A hyphenated word's letters (lowercase) and the letter positions where a syllable starts. */
function parseHyphenation(h: string): { letters: string[]; starts: number[]; compound: number[] } {
  const letters: string[] = [];
  const starts: number[] = [];
  /** which of `starts` are compound boundaries (=) */
  const compound: number[] = [];
  let pending = false;
  let joint = false;
  for (const ch of h) {
    if (MARK.test(ch)) {
      pending = letters.length > 0;
      joint ||= ch === "=";
      continue;
    }
    if (pending) {
      if (joint) compound.push(starts.length);
      starts.push(letters.length);
    }
    pending = joint = false;
    letters.push(ch.toLowerCase());
  }
  return { letters, starts, compound };
}

/** A constituent's lookup key, as the splitter's: letters only, lowercase, ß as ss. */
const partKey = (h: string) => h.replace(/[-·<>=.]/g, "").toLowerCase().replace(/ß/g, "ss");

/**
 * Phone positions of the letter boundaries, or null when one can't be placed. A boundary inside an
 * aligned chunk is placed only in a consonant chunk, before it: the spelling divides an
 * ambisyllabic consonant ("Mut-ter", "Zu-cker", "Kat-ze", "sin-gen") that is one phone, and that
 * phone starts the next syllable, as §110 places a single consonant (and as a singer moves it onto
 * the next note).
 */
function phoneStarts(chunks: Chunk[], letterStarts: number[], p: string[]): { starts: number[]; inside: number } | null {
  const out: number[] = [];
  let inside = 0;
  for (const s of letterStarts) {
    const c = chunks.find((c) => c.letters[0] <= s && s < c.letters[1]);
    if (!c) return null;
    if (c.letters[0] < s) {
      if (c.phones[1] === c.phones[0]) return null;
      inside++;
      // a vowel chunk divided by the spelling ends in a silent letter ("An<hö-hen": öh → øː):
      // the vowel stays in the first syllable
      const vowel = p.slice(c.phones[0], c.phones[1]).some((x) => VOWELS.has(x) || SYLLABIC.has(x));
      out.push(vowel ? c.phones[1] : c.phones[0]);
      continue;
    }
    out.push(c.phones[0]);
  }
  return { starts: out, inside };
}

const keyOf = (w: string) => w.toLowerCase().replace(/ß/g, "ss");

// ---------------------------------------------------------------- build

const mfa = new Map<string, string[]>();
{
  const best = new Map<string, number>();
  for (const line of (await mfaDictionary()).split("\n")) {
    const f = line.replace(/\r$/, "").split("\t");
    if (f.length < 6 || f[0].startsWith("[") || f[5] === "spn") continue;
    const prob = Number(f[1]);
    if ((best.get(f[0]) ?? -1) >= prob) continue;
    best.set(f[0], prob);
    mfa.set(f[0], f[5].split(" ").map((x) => PHONE[x] ?? x));
  }
}

const hyph = new Map<string, string>();
for (const h of songTextHyphenation(wortlisteDir())) {
  const k = keyOf(h.replace(/[-·<>=.]/g, ""));
  // ß spelling over the Swiss ss one ("Straße" and "Strasse" share the key "strasse")
  if (!hyph.has(k) || h.includes("ß")) hyph.set(k, h);
}

const both = [...mfa.keys()].filter((k) => hyph.has(k));
const pairs: [string[], string[]][] = both.map((k) => [parseHyphenation(hyph.get(k)!).letters, mfa.get(k)!]);
const aligner = new M2MAligner({ maxX: 3, maxY: 2, iterations: Number(opt("--iterations") ?? 10), restrict: true });
const ll = aligner.train(pairs);

/**
 * MFA writes /h/ before /iː ɪ/ as [ç], in every such word and before no other vowel (hier
 * [çiːɐ], hinter [çɪntɐ]; 750 word-initial cases, none with h): the phonetic rule its phone set
 * documents for English ([h] → [ç] before front vowels). The planner makes coarticulation
 * itself, and a sung [ç] is a strong palatal fricative: where the alignment gives the letter h alone
 * to ç, it is h again. Spelled ch stays ç (China, Chemie).
 */
let hFromC = 0;
for (const [k, p] of mfa) {
  if (!p.includes("ç")) continue;
  const letters = [...k];
  for (const c of aligner.align(letters, p) ?? [])
    if (c.letters[1] - c.letters[0] === 1 && letters[c.letters[0]] === "h" && c.phones[1] - c.phones[0] === 1 && p[c.phones[0]] === "ç") {
      p[c.phones[0]] = "h";
      hFromC++;
    }
}

const stress = new Stress({ vowels: VOWELS, syllabic: SYLLABIC, diphthongs: DIPHTHONGS });
/** Syllables with their stress marks: ˈ primary, ˌ secondary (later constituents of a compound). */
function marked(syl: string[][], h: string | undefined): string {
  const at = stress.word(syl, h ? hyphenPieces(h) : null);
  return syl.map((x, i) => (i === at[0] ? "ˈ" : at.indexOf(i) > 0 ? "ˌ" : "") + ipa(x)).join(".");
}

const stats = {
  mfa: mfa.size, wortliste: hyph.size, both: both.length,
  split: 0, fromSpelling: 0, insideChunkPlaced: 0, repaired: 0, lastRepaired: 0, repair: { merged: 0, glide: 0, splitInside: 0 }, unaligned: 0, insideChunk: 0, notOneVowel: 0, byRule: 0,
};
const failures: string[] = [];
const out: string[] = [];
const how: string[] = [];
const splitter = new CompoundSplitter(hyph.values());
const observed: { word: string; parts: [string, string][] }[] = [];
for (const [k, p] of mfa) {
  const known = hyph.get(k);
  // a word the wortliste lacks, made of constituents its compounds have
  const parts = known ? null : splitter.split(k);
  const h = known ?? parts?.join("=");
  if (parts) stats.split++;
  let syl: string[][] | null = null;
  if (h) {
    const { letters, starts, compound } = parseHyphenation(h);
    const chunks = aligner.align(letters, p);
    const ps = chunks && phoneStarts(chunks, starts, p);
    syl = ps && divide(p, ps.starts, true);
    // the sounds of each constituent of a wortliste compound, for composing the ones MFA lacks
    if (known && ps && compound.length) {
      const names = known.split(/=+>?/).filter(Boolean);
      const cuts = [0, ...compound.map((i) => ps.starts[i]), p.length];
      if (names.length === cuts.length - 1)
        observed.push({ word: k, parts: names.map((n, i) => [partKey(n), p.slice(cuts[i], cuts[i + 1]).join(" ")]) });
    }
    if (syl) {
      stats.fromSpelling++;
      if (ps!.inside) stats.insideChunkPlaced++;
    } else {
      if (!chunks) stats.unaligned++;
      else if (!ps) stats.insideChunk++;
      else {
        stats.notOneVowel++;
        syl = repair(p, ps.starts, stats.repair);
        stats.repaired++;
      }
      // every 50th failure, for the report
      if ((stats.unaligned + stats.insideChunk + stats.notOneVowel) % 50 === 0) failures.push(`${h}\t${p.join(" ")}`);
    }
  }
  how.push(`${k}\t${parts ? "split-" : ""}${!h ? "rule-absent" : !syl ? "rule-unaligned" : stats.lastRepaired === stats.repaired ? "spelling" : "spelling-repaired"}`);
  stats.lastRepaired = stats.repaired;
  if (!syl) {
    syl = divide(p, syllableStartsByRule(p), false) ?? [p];
    stats.byRule++;
  }
  out.push(`${k}\t${marked(syl, h)}\t${h ?? ""}`);
}

// ---------------------------------------------------------------- composing compounds MFA lacks

/** constituent → its sounds in the MFA compounds that have it → how often */
const partSounds = new Map<string, Map<string, number>>();
const count = (key: string, sounds: string, d: number) => {
  const m = partSounds.get(key) ?? partSounds.set(key, new Map()).get(key)!;
  m.set(sounds, (m.get(sounds) ?? 0) + d);
};
for (const o of observed) o.parts.forEach(([key, sounds]) => count(key, sounds, 1));

function mostFrequent(k: string): string | null {
  const m = partSounds.get(k);
  let best: string | null = null;
  let n = 0;
  if (m) for (const [s, c] of m) if (c > n) [best, n] = [s, c];
  return best;
}

/**
 * A constituent's sounds: the most frequent in the aligned MFA compounds that have it, else its MFA
 * word. Chosen against WikiPron (tools/eval-german-wikipron.ts; 4,705 composed compounds MFA lacks,
 * identical after normalisation): 87.8 %; its MFA word first 85.1 %; most frequent for modifiers,
 * word for heads 86.3 %. `--compose word` keeps the alternative for comparison.
 */
const COMPOSE = (opt("--compose") ?? "frequent") as "frequent" | "word";
function soundsOf(key: string, policy: string = COMPOSE): string | null {
  const word = mfa.get(key)?.join(" ") ?? null;
  if (policy === "word") return word ?? mostFrequent(key);
  return mostFrequent(key) ?? word;
}

/** Compose from constituent keys: each one's sounds, or null when one has none. */
function compose(keys: string[], policy = COMPOSE): string[] | null {
  const out = keys.map((k) => soundsOf(k, policy));
  return out.every((s) => s !== null) ? (out as string[]) : null;
}

// held out: compose each MFA compound from what the other compounds say, compare with MFA
const composeEval = { compounds: observed.length, composed: 0, same: 0, sameUpToAlternation: 0, sameUpToDegemination: 0, residual: 0 };
/** For the evaluation only: MFA's four frequent alternations (ən/n̩, əl/l̩, əm/m̩, ɐ/ʁ) made one, and
 * optionally a doubled consonant (Berg=kris-tall: MFA [bɛʁkʁɪs…]) made single. */
function alternationFree(s: string, degeminate = false): string {
  let x = s.replace(/n̩/g, "ə n").replace(/l̩/g, "ə l").replace(/m̩/g, "ə m").replace(/ɐ/g, "ʁ");
  if (degeminate) x = x.replace(/(\S+) \1(?= |$)/g, (m, c) => (VOWELS.has(c) ? m : c));
  return x;
}
const composeDiffs: string[] = [];
for (const o of observed) {
  o.parts.forEach(([key, sounds]) => count(key, sounds, -1));
  const got = compose(o.parts.map(([key]) => key));
  if (got) {
    composeEval.composed++;
    const want = mfa.get(o.word)!.join(" ");
    if (got.join(" ") === want) composeEval.same++;
    else if (alternationFree(got.join(" ")) === alternationFree(want)) composeEval.sameUpToAlternation++;
    else if (alternationFree(got.join(" "), true) === alternationFree(want, true)) composeEval.sameUpToDegemination++;
    else if (++composeEval.residual % 70 === 0) composeDiffs.push(`${hyph.get(o.word)}\t${want}\t${got.join(" | ")}`);

  }
  o.parts.forEach(([key, sounds]) => count(key, sounds, 1));
}

// a reviewed sample, composed by every policy (held out as above)
const reviewed: string[] = [];
const review = opt("--review");
if (review) {
  const byHyph = new Map(observed.map((o) => [hyph.get(o.word)!, o]));
  for (const line of readFileSync(review, "utf8").split("\n").slice(1)) {
    const f = line.split("\t");
    const o = byHyph.get(f[0]);
    if (!o) continue;
    o.parts.forEach(([key, sounds]) => count(key, sounds, -1));
    const keys = o.parts.map(([key]) => key);
    const show = (pol: typeof COMPOSE) => compose(keys, pol)?.join(" | ") ?? "-";
    reviewed.push([f[3]?.trim(), f[0], `MFA ${f[1]}`, `frequent ${show("frequent")}`, `word ${show("word")}`].join("\t"));
    o.parts.forEach(([key, sounds]) => count(key, sounds, 1));
  }
}

/** A constituent's syllables, from its own hyphenation as the word's are (`repair`, then §110). */
function partSyllables(h: string, p: string[]): string[][] {
  const { letters, starts } = parseHyphenation(h);
  const chunks = aligner.align(letters, p);
  const ps = chunks && phoneStarts(chunks, starts, p);
  if (ps) return divide(p, ps.starts, true) ?? repair(p, ps.starts, { merged: 0, glide: 0, splitInside: 0 });
  return divide(p, syllableStartsByRule(p), false) ?? [p];
}

// the wortliste compounds MFA lacks: written as their decomposition ("<TAB><TAB>Wort=teil"),
// and each constituent whose sounds aren't its MFA word's as "@teil<TAB>syllables<TAB>Teil"
const lacking = { compounds: 0, composable: 0, constituents: 0, missingParts: new Map<string, number>() };
const constituents = new Map<string, string>();
for (const [k, h] of hyph) {
  if (mfa.has(k) || !/=/.test(h)) continue;
  lacking.compounds++;
  const names = h.split(/=+>?/).filter(Boolean);
  const keys = names.map(partKey);
  const sounds = compose(keys);
  if (!sounds) {
    for (const key of keys) if (soundsOf(key) === null) lacking.missingParts.set(key, (lacking.missingParts.get(key) ?? 0) + 1);
    continue;
  }
  lacking.composable++;
  out.push(`${k}\t\t${h}`);
  keys.forEach((key, i) => {
    if (constituents.has(key) || mfa.get(key)?.join(" ") === sounds[i]) return;
    const p = sounds[i].split(" ");
    constituents.set(key, `@${key}\t${marked(partSyllables(names[i], p), names[i])}\t${names[i]}`);
  });
}
lacking.constituents = constituents.size;
out.push(...constituents.values());

// the splitter's constituents, counted over every compound written here (as
// src/phonetics/german_lexicon.rs reads them), and the longest compound: the reduced lexicon keeps
// these lines, so the splitter splits as it does with every compound loaded
out.sort();
const MARKS = /[-·<>=.]/g;
const lineKey = (h: string) => h.replace(MARKS, "").toLowerCase().replace(/ß/g, "ss");
const counted = { "<": new Map<string, [number, string]>(), ">": new Map<string, [number, string]>() };
let longestCompound = 0;
for (const line of out) {
  const [w, , h] = line.split("\t");
  if (w.startsWith("@") || !h?.includes("=")) continue;
  longestCompound = Math.max(longestCompound, [...lineKey(h)].length);
  const names = h.split("=").map((p) => p.replace(/^>+/, "")).filter(Boolean);
  names.forEach((p, i) => {
    const k = lineKey(p);
    if ([...k].length < 3) return;
    const m = counted[i + 1 < names.length ? "<" : ">"];
    const e = m.get(k);
    if (e) e[0]++;
    else m.set(k, [1, p]);
  });
}
for (const [mark, m] of Object.entries(counted)) for (const [k, [n, p]] of m) out.push(`${mark}${k}\t${n}\t${p}`);
out.push(`#longest_compound\t${longestCompound}`);
out.sort();

const OUT = opt("--out") ?? "target/german/full.txt.gz";
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, gzipSync(Buffer.from(out.join("\n") + "\n", "utf8"), { level: 9 }));
console.error(`${OUT}: ${out.length} lines`);

const report = opt("--report");
if (report) {
  writeFileSync(
    report,
    [
      `# German lexicon build report`,
      `EM log-likelihood per iteration: ${ll.map((x) => x.toFixed(0)).join(" ")}`,
      `stats: ${JSON.stringify({ ...stats, hFromC }, null, 1)}`,
      `\n## most probable chunk pairs`,
      ...aligner.table(80).map(([x, y, q]) => `${x}\t${y}\t${q.toExponential(2)}`),
      `\n## composing compounds (held out), --compose ${COMPOSE}`,
      JSON.stringify(composeEval),
      `wortliste compounds MFA lacks: ${lacking.compounds}, composable (written): ${lacking.composable}, constituents written: ${lacking.constituents}`,
      `most frequent missing constituents: ${[...lacking.missingParts].sort((a, b) => b[1] - a[1]).slice(0, 60).map(([m, c]) => `${m} ${c}`).join(", ")}`,
      `\n## reviewed sample by policy`,
      ...reviewed,
      `\n## composed differently from MFA, not by an alternation or a doubled consonant (every 70th)`,
      ...composeDiffs,
      `\n## sample of words whose spelling syllables didn't transfer`,
      ...failures,
    ].join("\n") + "\n",
  );
  writeFileSync(report.replace(/\.txt$/, "") + ".words.tsv", how.join("\n") + "\n");
  console.error(`report: ${report}`);
}

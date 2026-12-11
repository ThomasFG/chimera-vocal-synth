/**
 * How close the German lexicon comes to the German Wiktionary, in sounds and in stress. For
 * evaluation only: nothing from Wiktionary goes into the lexicon or into git.
 * Usage: bun tools/eval-german-wiktionary.ts [--wiktionary de-ipa.tsv] [--lexicon german.txt.gz]
 *          [--strict] [--diffs n] [--words-out spellings.txt] [--candidate word-syllables.tsv]
 *
 * --words-out writes the judged words as they are spelled (the wortliste's letters, ß and capitals
 * kept, else Wiktionary's headword), for another front end to read. --candidate then judges that
 * front end's "spelling<TAB>ˈsyl.syl" lines on the same words instead of the lexicon. --judge
 * words.tsv judges the candidate on other words instead ("spelling<TAB>group" lines; words
 * Wiktionary lacks are left out), such as the words the lexicon lacks.
 *
 * Source: the German Wiktionary as kaikki.org extracts it with wiktextract (Ylonen 2022, LREC),
 * under Wiktionary's licenses (CC BY-SA, GFDL). kaikki serves only its latest extract, so the run
 * prints the extract's date and SHA-256: numbers from another extract can differ slightly. Without
 * --wiktionary the German entries' word and IPA are streamed out of it into
 * ~/.cache/chimera-dewiktionary/ (313 MB download; the cached file is reused).
 *
 * Compounds MFA lacks are composed as the front end composes them: each constituent's "@" line or
 * else its word, syllables joined, the first constituent's stress primary.
 */
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { createGunzip, gunzipSync } from "node:zlib";

const KAIKKI = "https://kaikki.org/dewiktionary/raw-wiktextract-data.jsonl.gz";

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

const key = (w: string) => w.toLowerCase().replace(/ß/g, "ss");

/** The German entries' word and IPA, one pair per line; the extract's date and SHA-256 in the name. */
async function wiktionary(): Promise<string> {
  const given = opt("--wiktionary");
  if (given) return given;
  const dir = join(homedir(), ".cache", "chimera-dewiktionary");
  mkdirSync(dir, { recursive: true });
  const cached = readdirSync(dir).filter((f) => f.endsWith(".tsv")).sort().pop();
  if (cached) {
    console.log(`Wiktionary extract (cached): ${cached}`);
    return join(dir, cached);
  }
  const res = await fetch(KAIKKI);
  const date = new Date(res.headers.get("last-modified") ?? Date.now()).toISOString().slice(0, 10);
  const hash = createHash("sha256");
  const raw = Readable.fromWeb(res.body as never);
  raw.on("data", (b: Buffer) => hash.update(b));
  const tmp = join(dir, "partial.tmp");
  const out = createWriteStream(tmp);
  for await (const line of createInterface({ input: raw.pipe(createGunzip()) })) {
    let e: { word?: string; lang_code?: string; sounds?: { ipa?: string }[] };
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (e.lang_code !== "de" || !e.word) continue;
    for (const s of e.sounds ?? []) {
      const ipa = (s.ipa ?? "").replace(/^[[/\s]+|[\]/\s]+$/g, "");
      if (ipa && !ipa.includes("…")) out.write(`${e.word}\t${ipa}\n`);
    }
  }
  await new Promise((r) => out.end(r));
  const name = join(dir, `${date}-${hash.digest("hex").slice(0, 16)}.tsv`);
  await Bun.write(name, Bun.file(tmp));
  console.log(`Wiktionary extract: ${name}`);
  return name;
}

/**
 * Sounds are compared after removing what one transcription convention writes and the other
 * doesn't:
 * - stress, syllable dots, ties, non-syllabic marks, ʔ;
 * - ɡ → g, r → ʁ, ɐ → ʁ: script and the vocalised-r alternation (MFA writes either);
 * - n̩ l̩ m̩ → ən əl əm: the syllabic-sonorant alternation;
 * - short tense i e o u y ø → ɪ ɛ ɔ ʊ ʏ œ: Wiktionary writes unstressed tense vowels (Sonate
 *   [zoˈnaːtə]), MFA has no such phones;
 * - ɔɪ̯ → ɔʏ, χ → x, ʀ → ʁ, devoicing rings: Wiktionary's symbols for the same sounds;
 * - ɛː → eː: MFA has no ɛː (Käse [keːzə]): a real difference from the codified standard, but one
 *   MFA makes everywhere (--strict keeps it).
 */
function norm(ipa: string): string {
  let s = ipa.normalize("NFD").replace(/[\s.ˈˌ̯̥̊͜͡ʔ]/g, "").replace(/ɡ/g, "g").replace(/r/g, "ʁ").replace(/ɐ/g, "ʁ");
  s = s.replace(/ɔɪ/g, "ɔʏ").replace(/χ/g, "x").replace(/ʀ/g, "ʁ").replace(/ʼ/g, "");
  if (!args.includes("--strict")) s = s.replace(/ɛː/g, "eː");
  s = s.replace(/([nlm])̩/g, "ə$1");
  s = s.replace(/([ieouyø])(?!ː)/g, (_, v) => ({ i: "ɪ", e: "ɛ", o: "ɔ", u: "ʊ", y: "ʏ", ø: "œ" })[v as "i"]);
  return s;
}

function distance(a: string, b: string): number {
  const x = [...a];
  const y = [...b];
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const cur = [i];
    for (let j = 1; j <= y.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[y.length];
}

const VOWEL = /[aeiouyøœɛɪʊʏɔəɐæɑɒ]/;
/** Wiktionary: the number of syllable nuclei and the index of the one after ˈ. */
function wikiStress(ipa: string): { at: number; n: number } {
  const c = [...ipa.normalize("NFD")];
  let n = 0;
  let at = -1;
  let pending = false;
  for (let i = 0; i < c.length; i++) {
    if (c[i] === "ˈ") pending = true;
    const nucleus = (VOWEL.test(c[i]) && c[i + 1] !== "̯") || (/[nlmŋ]/.test(c[i]) && c[i + 1] === "̩");
    if (!nucleus) continue;
    if (pending) [at, pending] = [n, false];
    n++;
  }
  return { at, n };
}

// the lexicon, read as the front end reads it
const words = new Map<string, [string, string]>();
const parts = new Map<string, string>();
const compounds = new Map<string, string>();
for (const line of gunzipSync(readFileSync(opt("--lexicon") ?? "public/data/german.txt.gz")).toString("utf8").split("\n")) {
  if (!line) continue;
  const [w, syl, h] = line.split("\t");
  if (w.startsWith("@")) parts.set(w.slice(1), syl);
  else if (w === "") compounds.set(key(h.replace(/[-·<>=.]/g, "")), h);
  else words.set(w, [syl, h]);
}
function compose(h: string): string | null {
  const out: string[] = [];
  for (const [i, name] of h.split(/=+>?/).filter(Boolean).entries()) {
    const k = key(name.replace(/[-·<>=.]/g, ""));
    const s = parts.get(k) ?? words.get(k)?.[0];
    if (!s) return null;
    out.push(i === 0 ? s : s.replace(/ˈ/g, "ˌ"));
  }
  return out.join(".");
}

const wiki = new Map<string, string[]>();
const headword = new Map<string, string>();
for (const line of readFileSync(await wiktionary(), "utf8").split("\n")) {
  const [w, p] = line.split("\t");
  if (!p) continue;
  (wiki.get(key(w)) ?? wiki.set(key(w), []).get(key(w))!).push(p.trim());
  if (!headword.has(key(w)) || w.includes("ß")) headword.set(key(w), w);
}
const spelled = (k: string, h: string | undefined) => (h ? h.replace(/[-·<>=.]/g, "") : headword.get(k) ?? k);

const kind = (h: string | undefined) =>
  !h ? "no hyphenation" : /=/.test(h) ? "compound" : /</.test(h) ? "prefixed" : />/.test(h) ? "suffixed" : "simplex";
const entries: [string, string, string, string][] = []; // group, key, our syllables, spelling
for (const [k, [syl, h]] of words) if (wiki.has(k)) entries.push([`MFA words, ${kind(h)}`, k, syl, spelled(k, h)]);
for (const [k, h] of compounds) {
  const syl = wiki.has(k) && compose(h);
  if (syl) entries.push(["compounds MFA lacks, composed", k, syl, spelled(k, h)]);
}
if (opt("--judge")) {
  entries.length = 0;
  for (const line of readFileSync(opt("--judge")!, "utf8").split("\n")) {
    const [w, group] = line.split("\t");
    if (w && wiki.has(key(w))) entries.push([group ?? "words", key(w), "", w]);
  }
}
const wordsOut = opt("--words-out");
if (wordsOut) await Bun.write(wordsOut, entries.map((e) => e[3]).join("\n") + "\n");
const candidate = new Map<string, string>();
if (opt("--candidate"))
  for (const line of readFileSync(opt("--candidate")!, "utf8").split("\n")) {
    const [w, syl] = line.split("\t");
    if (w && syl !== undefined) candidate.set(w, syl);
  }
let missing = 0;

const nDiffs = Number(opt("--diffs") ?? 0);
const perWord: string[] = []; // --per-word: key, edits, stress right (1/0/-), ours, Wiktionary
const table = new Map<string, { n: number; same: number; edits: number; len: number; sn: number; sok: number; diffs: string[] }>();
for (const [group, k, lexSyl, spelling] of entries) {
  const syl = opt("--candidate") ? candidate.get(spelling) : lexSyl;
  if (syl === undefined) {
    missing++;
    continue;
  }
  const g = table.get(group) ?? table.set(group, { n: 0, same: 0, edits: 0, len: 0, sn: 0, sok: 0, diffs: [] }).get(group)!;
  const refs = wiki.get(k)!;
  const a = norm(syl);
  const best = Math.min(...refs.map((w) => distance(a, norm(w))));
  g.n++;
  if (best === 0) g.same++;
  else if (g.diffs.length < nDiffs && Math.random() < 0.05) g.diffs.push(`${k}\t${syl}\t${refs.join(" | ")}`);
  g.edits += best;
  const perWordStress = (r: string) => perWord.push(`${k}\t${best}\t${r}\t${syl}\t${refs.join(" | ")}`);
  g.len += [...a].length;
  // stress: the primary's syllable, where the syllable counts agree
  const ours = syl.split(".");
  const at = ours.findIndex((s) => s.startsWith("ˈ"));
  const comparable = refs.map(wikiStress).filter((r) => r.at >= 0 && r.n === ours.length);
  if (comparable.length && at >= 0) {
    g.sn++;
    if (comparable.some((r) => r.at === at)) g.sok++;
    perWordStress(comparable.some((r) => r.at === at) ? "1" : "0");
  } else perWordStress("-");
}
if (opt("--per-word")) await Bun.write(opt("--per-word")!, perWord.join("\n") + "\n");
const pct = (a: number, b: number) => `${((100 * a) / b).toFixed(1)} %`;
console.log("group\twords\tsounds identical\tedits/100 symbols\tstress comparable\tstress right");
const total = { n: 0, same: 0, sn: 0, sok: 0 };
for (const [group, g] of [...table].sort()) {
  console.log(`${group}\t${g.n}\t${pct(g.same, g.n)}\t${((100 * g.edits) / g.len).toFixed(1)}\t${g.sn}\t${pct(g.sok, g.sn)}`);
  if (group.startsWith("MFA")) for (const f of ["n", "same", "sn", "sok"] as const) total[f] += g[f];
  if (g.diffs.length) console.log(g.diffs.map((d) => "    " + d).join("\n"));
}
if (missing) console.log(`(${missing} words missing from the candidate)`);
console.log(`MFA words, all\t${total.n}\t${pct(total.same, total.n)}\t\t${total.sn}\t${pct(total.sok, total.sn)}`);

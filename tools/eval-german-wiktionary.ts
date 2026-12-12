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
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { judge, key, norm, readWiktionary, wiktionary } from "./lib/de-wiktionary";

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

// the lexicon, read as the front end reads it
const words = new Map<string, [string, string]>();
const parts = new Map<string, string>();
const compounds = new Map<string, string>();
for (const line of gunzipSync(readFileSync(opt("--lexicon") ?? "public/data/german.txt.gz")).toString("utf8").split("\n")) {
  if (!line) continue;
  const [w, syl, h] = line.split("\t");
  if (w.startsWith("@")) parts.set(w.slice(1), syl);
  else if (/^[<>#]/.test(w)) continue; // the splitter's counts
  else if (!syl) compounds.set(w || key(h.replace(/[-·<>=.]/g, "")), h);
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

const { wiki, headword } = readWiktionary(await wiktionary(opt("--wiktionary")));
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
  const { edits: best, stress } = judge(syl, refs, args.includes("--strict"));
  g.n++;
  if (best === 0) g.same++;
  else if (g.diffs.length < nDiffs && Math.random() < 0.05) g.diffs.push(`${k}\t${syl}\t${refs.join(" | ")}`);
  g.edits += best;
  g.len += [...norm(syl, args.includes("--strict"))].length;
  if (stress !== null) {
    g.sn++;
    g.sok += stress;
  }
  perWord.push(`${k}\t${best}\t${stress ?? "-"}\t${syl}\t${refs.join(" | ")}`);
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

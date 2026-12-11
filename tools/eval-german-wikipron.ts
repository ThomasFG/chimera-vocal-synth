/**
 * How close the German lexicon's sounds come to Wiktionary's, as WikiPron collects them (Lee et al.
 * 2020, "Massively Multilingual Pronunciation Modeling with WikiPron", LREC). For evaluation only:
 * nothing from Wiktionary goes into the lexicon.
 * Usage: bun tools/eval-german-wikipron.ts [--wikipron deu_latn_broad.tsv] [--lexicon german.txt.gz] [--diffs n]
 * Without --wikipron it downloads WikiPron's German broad transcriptions at a pinned commit.
 *
 * Compounds MFA lacks are composed as the front end composes them: each constituent's "@" line or
 * else its word, syllables joined.
 *
 * Both sides are compared after the normalisation below, which removes what one transcription
 * convention writes and the other doesn't; what is left is a difference in the sounds.
 */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

const WIKIPRON = "https://raw.githubusercontent.com/CUNY-CL/wikipron/d282e848a211ea31cfd730f0ced8bc8cdab9e83d/data/scrape/tsv/deu_latn_broad.tsv";

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

const key = (w: string) => w.toLowerCase().replace(/ß/g, "ss");

/**
 * - stress, syllable dots, ties, non-syllabic marks, ʔ: not sounds a word's identity rests on here;
 * - ɡ → g, r → ʁ, ɐ → ʁ: script and the vocalised-r alternation (MFA writes either);
 * - n̩ l̩ m̩ → ən əl əm: the syllabic-sonorant alternation;
 * - short tense i e o u y ø → ɪ ɛ ɔ ʊ ʏ œ: Wiktionary writes unstressed tense vowels (Sonate
 *   [zoˈnaːtə]), MFA has no such phones;
 * - ɔɪ̯ → ɔʏ, χ → x, ʀ → ʁ, devoicing rings: Wiktionary's symbols for the same sounds;
 * - ɛː → eː: MFA has no ɛː (Käse [keːzə]): a real difference from the codified standard, but one
 *   MFA makes everywhere (--strict keeps it).
 */
function norm(ipa: string): string {
  let s = ipa.replace(/[\s.ˈˌ̯͡ʔ]/g, "").replace(/ɡ/g, "g").replace(/r/g, "ʁ").replace(/ɐ/g, "ʁ");
  s = s.replace(/[̥̊͜]/g, "").replace(/ɔɪ|ɔʏ̯/g, "ɔʏ").replace(/χ/g, "x").replace(/ʀ/g, "ʁ").replace(/nʼ/g, "n");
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

// the lexicon, read as the front end reads it
const words = new Map<string, string>();
const parts = new Map<string, string>();
const compounds = new Map<string, string>();
for (const line of gunzipSync(readFileSync(opt("--lexicon") ?? "public/data/german.txt.gz")).toString("utf8").split("\n")) {
  if (!line) continue;
  const [w, syl, h] = line.split("\t");
  if (w.startsWith("@")) parts.set(w.slice(1), syl);
  else if (w === "") compounds.set(key(h.replace(/[-·<>=.]/g, "")), h);
  else words.set(w, syl);
}
function compose(h: string): string | null {
  const out: string[] = [];
  const names = h.split(/=+>?/).filter(Boolean);
  for (const name of names) {
    const k = key(name.replace(/[-·<>=.]/g, ""));
    const s = parts.get(k) ?? words.get(k);
    if (!s) return null;
    out.push(s);
  }
  return out.join(".");
}

const wiki = new Map<string, string[]>();
const text = opt("--wikipron") ? readFileSync(opt("--wikipron")!, "utf8") : await (await fetch(WIKIPRON)).text();
for (const line of text.split("\n")) {
  const [w, p] = line.split("\t");
  if (!p) continue;
  (wiki.get(key(w)) ?? wiki.set(key(w), []).get(key(w))!).push(p.trim());
}

const groups = {
  "MFA words": [...words.keys()].filter((k) => wiki.has(k)).map((k) => [k, words.get(k)!] as const),
  "compounds MFA lacks, composed": [...compounds.keys()].filter((k) => wiki.has(k)).map((k) => [k, compose(compounds.get(k)!)] as const),
};
const nDiffs = Number(opt("--diffs") ?? 0);
for (const [name, list] of Object.entries(groups)) {
  let same = 0;
  let edits = 0;
  let length = 0;
  const diffs: string[] = [];
  for (const [k, ours] of list) {
    if (!ours) continue;
    const a = norm(ours);
    const best = Math.min(...wiki.get(k)!.map((w) => distance(a, norm(w))));
    if (best === 0) same++;
    else if (diffs.length < nDiffs && Math.random() < 0.05) diffs.push(`${k}\t${ours}\t${wiki.get(k)!.join(" | ")}`);
    edits += best;
    length += [...a].length;
  }
  console.log(`${name}: ${list.length} in WikiPron, identical ${same} (${((100 * same) / list.length).toFixed(1)} %), symbol edits per 100 symbols ${((100 * edits) / length).toFixed(1)}`);
  if (diffs.length) console.log(diffs.join("\n"));
}

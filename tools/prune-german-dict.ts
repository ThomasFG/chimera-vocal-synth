/**
 * Step 2 of 2 of the German lexicon's build: keep only the lines the runtime needs. A word's or a
 * compound's line goes when what the front end reads without it is as good:
 * - the same reading (the splitter rebuilds the compound from the same constituents), or
 * - by German Wiktionary, the reading without it (the splitter's, else the spelling rules') is as
 *   close in sounds and has its stress as right (tools/lib/de-wiktionary.ts `judge`), both to the
 *   nearest of its transcriptions and to its first, the standard one where it adds a regional
 *   variant. Words Wiktionary lacks keep their line unless the reading is the same.
 * A compound whose sounds are its constituents' (composed as the runtime composes them) keeps only
 * its decomposition. A constituent the splitter or a kept compound needs keeps its sounds as an
 * "@" line when its word's line goes. The splitter's counts ("<" ">" "#" lines) were made over the
 * full lexicon by step 1 and are kept as they are, so it splits as with every compound loaded.
 *
 * The readings come from the runtime itself (crates/chimera/examples/german_readings.rs), and the
 * result is checked with it: every listed word must then read as decided, or nothing is written.
 *
 * Usage: bun tools/prune-german-dict.ts [--full target/german/full.txt.gz]
 *          [--out public/data/german.txt.gz] [--wiktionary de-ipa.tsv]
 * Writes its report to target/german/prune-report.txt. Rerun it when the spelling rules change:
 * what they read as well may change.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { gzipSync, gunzipSync } from "node:zlib";
import { judge, key, readWiktionary, wiktionary } from "./lib/de-wiktionary";

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const FULL = opt("--full") ?? "target/german/full.txt.gz";
const OUT = opt("--out") ?? "public/data/german.txt.gz";
const DIR = "target/german";
mkdirSync(DIR, { recursive: true });

const MARKS = /[-·<>=.]/g;
/** as german_lexicon.rs `key`: letters only, lowercase, ß as ss */
const lineKey = (h: string) => key(h.replace(MARKS, ""));
/** as german_lexicon.rs `constituents` */
const constituents = (h: string) => h.split("=").map((p) => p.replace(/^>+/, "")).filter(Boolean);

// ---------------------------------------------------------------- the full lexicon
const lines = gunzipSync(readFileSync(FULL)).toString("utf8").split("\n").filter(Boolean);
const entries = new Map<string, { syl: string; h: string }>(); // words (syl) and compounds (no syl)
const parts = new Map<string, string>(); // "@" lines
const stats: string[] = []; // "<" ">" "#" lines, kept as they are
const needed = new Set<string>(); // constituents the splitter may compose from
for (const line of lines) {
  const [w, syl, h] = line.split("\t");
  if (w.startsWith("@")) parts.set(w.slice(1), line);
  else if (/^[<>#]/.test(w)) {
    stats.push(line);
    if (w[0] !== "#") needed.add(w.slice(1));
  } else entries.set(w, { syl, h: h ?? "" });
}

/** A compound's syllables from its constituents, as german_lexicon.rs composes them. */
function compose(h: string, sounds: (k: string) => string | undefined): string | null {
  const out: string[] = [];
  for (const [i, p] of constituents(h).entries()) {
    const s = sounds(lineKey(p));
    if (!s) return null;
    out.push(i === 0 ? s : s.replace(/ˈ/g, "ˌ"));
  }
  return out.join(".");
}

// ---------------------------------------------------------------- readings, with and without
const { wiki, headword } = readWiktionary(await wiktionary(opt("--wiktionary")));
const spelling = new Map<string, string>(); // key → as typed (the wortliste's letters, else Wiktionary's)
for (const [k, { h }] of entries) {
  const s = h ? h.replace(MARKS, "") : headword.get(k) ?? k;
  spelling.set(k, key(s) === k ? s : k);
}
// words no line lists, to check the splitter reads them as before (every 10th Wiktionary word)
const unlisted = [...wiki.keys()].filter((k, i) => !entries.has(k) && i % 10 === 0 && /^[a-zäöüß]+$/.test(k)).map((k) => headword.get(k) ?? k);

function readings(lexicon: string, words: string[], name: string): Map<string, [string, string, boolean]> {
  const wordsFile = `${DIR}/${name}.words.txt`;
  const out = `${DIR}/${name}.readings.tsv`;
  writeFileSync(wordsFile, words.join("\n") + "\n");
  execFileSync("cargo", ["run", "--release", "-q", "-p", "chimera", "--example", "german_readings", "--", lexicon, wordsFile, out], { stdio: "inherit" });
  const r = new Map<string, [string, string, boolean]>();
  for (const line of readFileSync(out, "utf8").split("\n")) {
    const [w, a, b, same] = line.split("\t");
    if (w) r.set(w, [a, b, same === "1"]);
  }
  return r;
}
const allWords = [...spelling.values(), ...unlisted];
const before = readings(FULL, allWords, "full");

// ---------------------------------------------------------------- what each line is worth
const score = (s: 0 | 1 | null) => s ?? 0;
const drop = new Map<string, "same" | "as good">();
const judged = { listed: 0, inWiktionary: 0, betterWith: 0 };
for (const [k] of entries) {
  const [withLine, without, same] = before.get(spelling.get(k)!)!;
  judged.listed++;
  if (same) {
    drop.set(k, "same");
    continue;
  }
  const refs = wiki.get(k);
  if (!refs) continue;
  judged.inWiktionary++;
  // as close to any of Wiktionary's transcriptions, and to its first, the standard one where it
  // lists a regional variant too (Schwierigkeiten [ç] before [k], which the rules read)
  const a = judge(withLine, refs);
  const b = judge(without, refs);
  const a1 = judge(withLine, refs.slice(0, 1));
  const b1 = judge(without, refs.slice(0, 1));
  if (b.edits <= a.edits && score(b.stress) >= score(a.stress) && b1.edits <= a1.edits && score(b1.stress) >= score(a1.stress)) drop.set(k, "as good");
  else judged.betterWith++;
}

// what is kept; a word whose sounds are its constituents' keeps only its decomposition, unless it
// is itself a constituent the splitter or a decomposition needs (repeated until that settles)
const kept = [...entries].filter(([k]) => !drop.has(k));
const wordSounds = (k: string) => entries.get(k)?.syl || undefined;
const partSounds = (k: string) => parts.get(k)?.split("\t")[1];
const sounds = (k: string) => partSounds(k) ?? wordSounds(k);
const decompose = new Set(kept.filter(([, { syl, h }]) => syl && h.includes("=") && compose(h, sounds) === syl).map(([k]) => k));
for (;;) {
  needed.clear();
  for (const line of stats) if (!line.startsWith("#")) needed.add(line.split("\t")[0].slice(1));
  for (const [k, { syl, h }] of kept) if ((!syl || decompose.has(k)) && h.includes("=")) for (const p of constituents(h)) needed.add(lineKey(p));
  const before = decompose.size;
  for (const k of decompose) if (needed.has(k)) decompose.delete(k);
  if (decompose.size === before) break;
}
const out: string[] = [...stats];
const decomposed = decompose.size;
for (const [k, { syl, h }] of kept) out.push(decompose.has(k) ? `${k}\t\t${h}` : `${k}\t${syl}\t${h}`);
const keptKeys = new Set(kept.map(([k]) => k));
let partsKept = 0;
let wordsAsParts = 0;
for (const k of needed) {
  if (parts.has(k)) {
    out.push(parts.get(k)!);
    partsKept++;
  } else if (!keptKeys.has(k) && wordSounds(k)) {
    // its line goes, its sounds stay for the compounds made with it
    out.push(`@${k}\t${entries.get(k)!.syl}\t${entries.get(k)!.h}`);
    wordsAsParts++;
  }
}
out.sort();
const pruned = `${DIR}/pruned.txt.gz`;
writeFileSync(pruned, gzipSync(Buffer.from(out.join("\n") + "\n", "utf8"), { level: 9 }));

// ---------------------------------------------------------------- check with the runtime
const after = readings(pruned, allWords, "pruned");
const wrong: string[] = [];
for (const [k, s] of spelling) {
  const [withLine, without] = before.get(s)!;
  const want = drop.get(k) === "as good" ? without : withLine;
  const got = after.get(s)![0];
  if (got !== want) wrong.push(`${s}\twant ${want}\tgot ${got}`);
}
for (const s of unlisted) if (after.get(s)![0] !== before.get(s)![0]) wrong.push(`${s} (unlisted)\twant ${before.get(s)![0]}\tgot ${after.get(s)![0]}`);
if (wrong.length) {
  console.error(`${wrong.length} words read differently than decided, nothing written:\n${wrong.slice(0, 30).join("\n")}`);
  process.exit(1);
}

// the candidate for tools/eval-german-wiktionary.ts: the front end as shipped
writeFileSync(`${DIR}/shipped.candidate.tsv`, [...spelling.values()].map((s) => `${s}\t${after.get(s)![0]}`).join("\n") + "\n");
writeFileSync(`${DIR}/full.candidate.tsv`, [...spelling.values()].map((s) => `${s}\t${before.get(s)![0]}`).join("\n") + "\n");

mkdirSync(OUT.replace(/\/[^/]*$/, ""), { recursive: true });
writeFileSync(OUT, readFileSync(pruned));
const count = (r: string) => [...drop.values()].filter((v) => v === r).length;
const report = [
  `# German lexicon, reduced (${new Date().toISOString().slice(0, 10)})`,
  `lines: ${lines.length} -> ${out.length}; gzip ${readFileSync(FULL).length} -> ${readFileSync(pruned).length} bytes; text ${Buffer.byteLength(lines.join("\n"))} -> ${Buffer.byteLength(out.join("\n"))} bytes`,
  `listed words and compounds: ${judged.listed}`,
  `  dropped, read the same without their line: ${count("same")}`,
  `  dropped, read as well by Wiktionary without it: ${count("as good")} (of ${judged.inWiktionary} in Wiktionary; ${judged.betterWith} read better with it)`,
  `  kept as a decomposition only: ${decomposed}`,
  `"@" lines: ${parts.size} -> ${partsKept + wordsAsParts} (${wordsAsParts} from words whose line went)`,
  `checked with the runtime: ${spelling.size} listed and ${unlisted.length} unlisted words read as decided`,
].join("\n");
writeFileSync(`${DIR}/prune-report.txt`, report + "\n");
console.error(report);

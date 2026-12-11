/**
 * Build the German front end's lexicon shipped to the browser (and read by the CLI).
 * Usage: bun tools/build-german-dict.ts [--dict path/to/german_mfa.dict] [--report]
 * Output: public/data/german.txt.gz, lines "wort<TAB>ˈfaː.tɐ": one pronunciation per word, in the
 * inventory's IPA, syllables split by "." (the sung notes), long vowels with ː.
 *
 * Source: the German MFA pronunciation dictionary v3.0.0 (McAuliffe & Sonderegger 2024, CC BY 4.0;
 * public/data/GERMAN-MFA-LICENSE.txt), downloaded from its pinned release and checked by SHA-256.
 * Nothing here invents a pronunciation: the build only
 * - picks one of the variants the dictionary lists (`choose`),
 * - writes MFA's allophone symbols as the inventory's phonemes (`PHONE`), and
 * - splits syllables by the maximal onset principle, with the onsets German allows taken from the
 *   dictionary itself: the consonant clusters that start its words (`legalOnsets`).
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

const URL = "https://github.com/MontrealCorpusTools/mfa-models/releases/download/dictionary-german_mfa-v3.0.0/german_mfa.dict";
const SHA256 = "a73c24711fd29fa20e09ec133ff850a52a2759d1d79c362b4c20f12db2ff251c";

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

async function source(): Promise<string> {
  const local = opt("--dict");
  const bytes = local ? readFileSync(local) : Buffer.from(await (await fetch(URL)).arrayBuffer());
  const sum = createHash("sha256").update(bytes).digest("hex");
  if (sum !== SHA256) throw new Error(`german_mfa.dict: SHA-256 ${sum}, expected ${SHA256} (v3.0.0)`);
  return bytes.toString("utf8");
}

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

/** A phone that is a syllable's nucleus here: a vowel, a syllabic sonorant, and ɐ except right after
 * a vowel, where it is the vocalised r of that syllable ("Tür" [tyːɐ̯], one note). */
function nuclei(p: string[]): boolean[] {
  return p.map((x, i) => SYLLABIC.has(x) || (VOWELS.has(x) && !(x === "ɐ" && i > 0 && VOWELS.has(p[i - 1]))));
}

/** The consonant clusters that start at least `min` words: what German allows a syllable to start
 * with (Kahn 1976's criterion; Wiese 1996 ch. 3 for German). Rare loan onsets (Pneu, Szene) fall
 * under the threshold. */
function legalOnsets(prons: string[][], min: number): Set<string> {
  const count = new Map<string, number>();
  for (const p of prons) {
    const n = nuclei(p);
    const k = n.indexOf(true);
    if (k <= 0) continue;
    const cluster = p.slice(0, k).join(" ");
    count.set(cluster, (count.get(cluster) ?? 0) + 1);
  }
  return new Set([...count].filter(([, c]) => c >= min).map(([c]) => c));
}

/** Syllables by the maximal onset principle: between two nuclei, the longest legal onset goes to the
 * second syllable. */
function syllabify(p: string[], onsets: Set<string>): string[][] {
  const n = nuclei(p);
  const at = n.flatMap((v, i) => (v ? [i] : []));
  if (at.length === 0) return [p];
  const out: string[][] = [];
  let start = 0;
  for (let k = 0; k < at.length; k++) {
    let end = p.length;
    if (k + 1 < at.length) {
      const between = p.slice(at[k] + 1, at[k + 1]).filter((x, j) => !(x === "ɐ" && j === 0));
      const skip = at[k + 1] - at[k] - 1 - between.length; // a non-syllabic ɐ stays with its vowel
      let take = 0;
      for (let len = between.length; len > 0; len--) {
        if (onsets.has(between.slice(between.length - len).join(" "))) {
          take = len;
          break;
        }
      }
      end = at[k + 1] - take;
      if (end < at[k] + 1 + skip) end = at[k] + 1 + skip;
    }
    out.push(p.slice(start, end));
    start = end;
  }
  return out;
}

/** How to pick a variant. "top": the dictionary's most probable one. The other policies prefer,
 * among the variants listed, the one with the codified standard form of an alternation (to be
 * decided with the supervisor; see notes/). */
interface Policy {
  r: "top" | "vocalic";
  ig: "top" | "ɪç";
  schwa: "top" | "full";
}

function choose(variants: { prob: number; phones: string[] }[], pol: Policy): string[] {
  const score = (p: string[]) => {
    let s = 0;
    const j = p.join(" ");
    if (pol.r === "vocalic") s += (j.match(/ɐ/g)?.length ?? 0) - (p.filter((x, i) => x === "ʁ" && !VOWELS.has(p[i + 1] ?? "")).length);
    if (pol.ig === "ɪç") s += / ɪ ç( |$)/.test(" " + j) ? 1 : 0;
    if (pol.schwa === "full") s -= p.filter((x) => SYLLABIC.has(x)).length;
    return s;
  };
  return [...variants].sort((a, b) => score(b.phones) - score(a.phones) || b.prob - a.prob)[0].phones;
}

const text = await source();
const byWord = new Map<string, { prob: number; phones: string[] }[]>();
for (const line of text.split("\n")) {
  const f = line.replace(/\r$/, "").split("\t");
  if (f.length < 6 || f[0].startsWith("[") || f[5] === "spn") continue;
  const phones = f[5].split(" ").map((x) => PHONE[x] ?? x);
  (byWord.get(f[0]) ?? byWord.set(f[0], []).get(f[0])!).push({ prob: Number(f[1]), phones });
}

const policy: Policy = {
  r: (opt("--r") as Policy["r"]) ?? "top",
  ig: (opt("--ig") as Policy["ig"]) ?? "top",
  schwa: (opt("--schwa") as Policy["schwa"]) ?? "top",
};
const chosen = new Map([...byWord].map(([w, v]) => [w, choose(v, policy)]));
const onsets = legalOnsets([...chosen.values()], Number(opt("--min-onset") ?? 20));

const out: string[] = [];
for (const [w, p] of chosen) {
  // the vocalised r after a vowel is written non-syllabic, as the IPA tokenizer reads it
  const n = nuclei(p);
  const marked = p.map((x, i) => (x === "ɐ" && !n[i] ? "ɐ̯" : x));
  out.push(`${w}\t${syllabify(p, onsets).map((s, k, all) => {
    const from = all.slice(0, k).reduce((a, b) => a + b.length, 0);
    return marked.slice(from, from + s.length).join("");
  }).join(".")}`);
}
out.sort();

if (args.includes("--report")) {
  console.error(`words ${chosen.size}, policy ${JSON.stringify(policy)}`);
  console.error(`legal onsets (${onsets.size}): ${[...onsets].sort().map((o) => o.replace(/ /g, "")).join(" ")}`);
}
mkdirSync("public/data", { recursive: true });
writeFileSync("public/data/german.txt.gz", gzipSync(Buffer.from(out.join("\n") + "\n", "utf8"), { level: 9 }));
console.error(`public/data/german.txt.gz: ${out.length} words`);

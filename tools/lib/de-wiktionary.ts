/**
 * German Wiktionary as the yardstick for the German lexicon: the kaikki.org extract's word and IPA
 * pairs, and how a transcription is compared with them (sounds after removing what one convention
 * writes and the other doesn't; the stressed syllable). For evaluation and for the build's choice
 * of what to keep (tools/eval-german-wiktionary.ts, tools/prune-german-dict.ts): nothing from
 * Wiktionary goes into the lexicon or into git.
 *
 * Source: the German Wiktionary as kaikki.org extracts it with wiktextract (Ylonen 2022, LREC),
 * under Wiktionary's licenses (CC BY-SA, GFDL). kaikki serves only its latest extract, so the run
 * prints the extract's date and SHA-256: numbers from another extract can differ slightly. Unless a
 * file is given, the German entries' word and IPA are streamed out of it into
 * ~/.cache/chimera-dewiktionary/ (313 MB download; the cached file is reused).
 */
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { createGunzip } from "node:zlib";

const KAIKKI = "https://kaikki.org/dewiktionary/raw-wiktextract-data.jsonl.gz";

export const key = (w: string) => w.toLowerCase().replace(/ß/g, "ss");

/** The German entries' word and IPA, one pair per line; the extract's date and SHA-256 in the name. */
export async function wiktionary(given?: string): Promise<string> {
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
export function norm(ipa: string, strict = false): string {
  let s = ipa.normalize("NFD").replace(/[\s.ˈˌ̯̥̊͜͡ʔ]/g, "").replace(/ɡ/g, "g").replace(/r/g, "ʁ").replace(/ɐ/g, "ʁ");
  s = s.replace(/ɔɪ/g, "ɔʏ").replace(/χ/g, "x").replace(/ʀ/g, "ʁ").replace(/ʼ/g, "");
  if (!strict) s = s.replace(/ɛː/g, "eː");
  s = s.replace(/([nlm])̩/g, "ə$1");
  s = s.replace(/([ieouyø])(?!ː)/g, (_, v) => ({ i: "ɪ", e: "ɛ", o: "ɔ", u: "ʊ", y: "ʏ", ø: "œ" })[v as "i"]);
  return s;
}

export function distance(a: string, b: string): number {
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
export function wikiStress(ipa: string): { at: number; n: number } {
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

/** Every Wiktionary transcription of a word, by key. */
export function readWiktionary(file: string): { wiki: Map<string, string[]>; headword: Map<string, string> } {
  const wiki = new Map<string, string[]>();
  const headword = new Map<string, string>();
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const [w, p] = line.split("\t");
    if (!p) continue;
    (wiki.get(key(w)) ?? wiki.set(key(w), []).get(key(w))!).push(p.trim());
    if (!headword.has(key(w)) || w.includes("ß")) headword.set(key(w), w);
  }
  return { wiki, headword };
}

/** A transcription ("ˈsyl.syl") against a word's Wiktionary ones: the fewest edits to one of them,
 * and whether the stressed syllable is right (1), wrong (0), or can't be compared (null: no
 * stress, or no transcription with as many syllables). */
export function judge(syl: string, refs: string[], strict = false): { edits: number; stress: 0 | 1 | null } {
  const a = norm(syl, strict);
  const edits = Math.min(...refs.map((w) => distance(a, norm(w, strict))));
  const ours = syl.split(".");
  const at = ours.findIndex((s) => s.startsWith("ˈ"));
  const comparable = refs.map(wikiStress).filter((r) => r.at >= 0 && r.n === ours.length);
  return { edits, stress: comparable.length && at >= 0 ? (comparable.some((r) => r.at === at) ? 1 : 0) : null };
}

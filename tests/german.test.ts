/**
 * German through the page's path: the spelling rules until the lexicon arrives, then the lexicon
 * the page fetches (/data/german.txt.gz) in Speak and in Sing.
 */
import { describe, expect, test } from "bun:test";
import { initEngine } from "./harness.ts";

await initEngine();
const { GermanLexicon, germanPhrases, lyricsToSyllables } = await import("../src/wasm/engine.ts");

const said = (text: string) =>
  germanPhrases(text)
    .flatMap((p) => p.segments)
    .map((s) => (s.stress === 1 ? "ˈ" : s.stress === 2 ? "ˌ" : "") + s.ipa)
    .join("");

describe("German", () => {
  test("the rules read it until the lexicon loads, then the lexicon does", async () => {
    // the rules stress a loanword's first syllable and know no compound
    expect(said("interviewen")).toBe("ʔˈɪntəʁfivən");
    expect(said("Straßenbahn")).not.toContain("ˌ");
    const lex = new GermanLexicon();
    await lex.load(new URL("../public/data/german.txt.gz", import.meta.url).href);
    expect(lex.loaded).toBe(true);
    expect(said("interviewen")).toBe("ʔɪntɐvjˈuən");
    // a compound: the first constituent's stress primary, the head's secondary
    expect(said("Straßenbahn")).toBe("ʃtʁˈasənbˌan");
    // a word it can't read still reads, by rule
    expect(said("Quatschwortel")).toBe("kvˈatʃvɔʁtəl");
  });

  test("Sing gets the lexicon's syllables with the wortliste's spelling", () => {
    // runs after the load above: the page's lexicon is loaded once for the session
    const syl = lyricsToSyllables("Straßenbahn abgeben", "de");
    expect(syl.map((s) => s.text)).toEqual(["Stra", "ßen", "bahn", "ab", "ge", "ben"]);
    expect(syl[5].nucleus.ipa).toBe("ə");
  });
});

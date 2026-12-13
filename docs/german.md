# German

Speak and Sing read German once you choose it: **DE**, next to "Text is IPA" in Speak and next to
the lyrics in Sing. It is one setting for both tabs, kept on the device with Sing's words. German is
written in Latin letters, so the lyrics router can't tell it from English by script
([language-front-ends.md](language-front-ends.md)); English stays the default. Toned pinyin,
Hangul, Cyrillic and Han characters in the same lyrics still go to their own front ends.

German is read through a pronunciation lexicon, `public/data/german.txt.gz` (1.8 MB), which the
page fetches once German is chosen ([The lexicon](#the-lexicon), below). Until it arrives, and for
the words it can't read, `crates/chimera/src/phonetics/german.rs` reads German orthography by rule:
grapheme rules plus a short list of frequent words ([What the rules do](#what-the-rules-do)).

## Writing it

- Type it as you'd write it, umlauts included: `ä ö ü ß` (`ae oe ue ss` are read as their letters).
- In Sing, words split into German syllables (`auf-ge-gang-en`, `Bü-cher`, `Va-ter`). `-` alone holds
  the previous vowel onto the next note, and hyphens split compounds your way (`Straßen-bahn`).
- Numbers are read out in Speak (`14` → `vierzehn`, `21` → `einundzwanzig`, `3,5` → `drei komma fünf`),
  digit by digit from a million up.

## The lexicon

`crates/chimera/src/phonetics/german_lexicon.rs` reads a word, in this order:

1. **A word or compound it lists**: its sounds, syllables and stress, or a compound's
   constituents, composed when read.
2. **A compound it can split** into the constituents of the build's compounds (modifiers with their
   linking elements, then a head; the fewest parts, then the most frequent): `Sonnenblumenfeldweg`.
3. **Anything else**: the spelling rules.

It lists only what the other two don't read as well: of the 316,753 words and compounds the build
makes, 183,364 go (see "Building it"), so `public/data/german.txt.gz` is 1.8 MB and 179,526
lines. A compound's first constituent carries the primary stress, the others a secondary one. In
Sing, each syllable of a listed or split word shows the spelling the wortliste gives it
(`Stra-ßen-bahn`); a word the rules read shows their division of it.

**In the page** it is fetched when German is chosen, and sent to the engine in pieces of whole
lines. The engine keeps the text as it came, one block, with a sorted index of line offsets per
kind of line: 9.6 MB of wasm memory and under 0.2 s to load (bun on a desktop). A map of strings per
line took 67 MB and 0.7 s, and one 10 MB string sent at once left its copies' high-water mark in
the page's memory, which never shrinks.

**Sources.** `tools/build-german-dict.ts` builds it from two pinned sources
([GERMAN-LICENSE.txt](../public/data/GERMAN-LICENSE.txt)):

- the sounds: the Montreal Forced Aligner's German MFA dictionary v3.0.0 (McAuliffe & Sonderegger
  2024, CC BY 4.0), each word's most probable pronunciation as it is;
- syllables and morphology (prefix, suffix, compound joints): the Trennmuster wortliste (MIT), its
  song-lyrics style. Its syllables are moved onto MFA's phones by aligning letters to phones
  (m2m, Jiampojamarn et al. 2007); where the two disagree, the spelling's division of the piece
  is repaired, and the Duden rule (§110: one consonant to the next syllable) divides what the
  wortliste lacks.

**Stress** comes from the wortliste's morphology (`tools/lib/de-stress.ts`): a compound's first
constituent; a stressed prefix (the verb particles, the stressed nominal prefixes, the prefixoids
`hoch rück ober neben tief super`, and `durch über um unter wider wieder hinter voll`, which are stressed
in nouns and separable verbs); otherwise the stem, by Féry (1998, "German word stress in Optimality
Theory"): final schwa syllables are outside it, a superheavy final syllable takes the stress, else
the penult, and past a schwa penult the syllable before it.

**What the engine gets.** The inventory has no [ʏ] and no [ɔʏ]: they are sung as [y] and [ɔɪ], as
the rules sing them. The syllabic [n̩ l̩ m̩] are said [ən əl əm] (the IPA tokenizer drops the
syllabic mark, and the syllable went with it). The non-syllabic [ɪ̯ ʏ̯] before a vowel are said
[j] (`spezial`, `Nation`), and [ʊ̯] (`Guano`, `Linguist`) the shared inventory's [w], which no German
sound otherwise uses: the tokenizer drops that mark too, and the glide was a vowel of its own that took
the stress. As in the rules, function words take no stress,
and a vowel-initial word starts with [ʔ].

**How close it is.** `tools/eval-german-wiktionary.ts` compares with the German Wiktionary (the
kaikki.org extract of 2026-12-11). The percentages are sounds identical (after the conventions both
write differently) / stress on the same syllable, of what the engine says
(`crates/chimera/examples/german_readings.rs`), for the words Wiktionary transcribes:

| Words | | the rules alone | the full lexicon | as shipped |
|---|---|---|---|---|
| the build's words | 91,496 | 37.6 % / 77.9 % | 80.0 % / 86.6 % | 84.5 % / 88.8 % |
| every one-word headword | 832,508 | 30.2 % / 75.0 % | 49.8 % / 77.3 % | 50.3 % / 77.6 % |

"As shipped" chose per word, by Wiktionary itself, between the lexicon's line and the reading
without it, so its gain over the full lexicon is not an estimate for other words: no word
Wiktionary lacks reads differently from the full lexicon. Every headword counts once: the rest
is mostly names, foreign words and rare inflected forms, so the totals understate what a text
gains. The next step for that rest is to extend the lexicon where the splitter gains most: a G2P
model trained on it, for the constituents it lacks.

**MFA's errors are kept**, not hand-corrected: its most probable variant is often the colloquial
one, and some entries are wrong. Where the rules come as close to Wiktionary, the build drops the
line and the error goes with it (`gib` [gɪp], `für` [fə], `morgen` [mɔgn̩], `es` [əs], `König`
[køːnɪk], `geimpft` [gaɪmft], `Hauptteil` [haʊptaɪl], `warum` [ˈvaːʁʊm] are now read by rule).
Kept, Wiktionary after the arrow: `nächste` [neːkstə] ← [nɛːçstə], `Pforzheim` [foːʁtshaɪm],
`Kunststoffe` [kʊnstʃtɔf] (no final schwa), `Insider` [ɪnˈsaɪdɐ] ← [ˈɪnsaɪdɐ] (the wortliste
writes `In<si-der`), `Manager` [maˈnaːgɐ], `Journalistin` [joːʊnaˈlɪstɪn]: MFA's phone set has
no [ʒ] or [dʒ] (`Dschungel` [tʃʊŋəl]). MFA writes /h/ before [iː ɪ] as [ç] in every word (`hier`,
`Himmel`); the build maps that back to [h], as it maps its phone set to IPA. A constituent that
ends in `s` before one starting with `sch` takes [ʃ] from the compounds it is counted in
(`Sonderangebots` ends in [tʃ]).

**Building it** takes two steps (`bun run build:german`):

1. `bun tools/build-german-dict.ts` downloads the dictionary and the wortliste at their pinned
   versions (Python 3 runs the wortliste's own extraction script) and writes the full lexicon,
   `target/german/full.txt.gz`, with the splitter's counts over all of its compounds.
2. `bun tools/prune-german-dict.ts` reads every word and compound with the runtime itself, with
   and without its line, and drops the line when the reading without it is the same (112,029:
   compounds the splitter rebuilds), or, for a word Wiktionary has, is as close in sounds with its
   stress as right (71,335 of 103,677), both to the nearest of Wiktionary's transcriptions and to
   its first: where it adds a regional variant, the standard one decides (`Schwierigkeiten` keeps
   [ç]; the rules read the variant [k]). A compound whose sounds are its constituents' keeps only
   its decomposition, a constituent the splitter needs keeps its sounds as an "@" line, and the
   splitter's counts stay as step 1 made them. It then checks with the runtime that every word
   reads as decided (and 68,876 words no line lists as before), or writes nothing.

Step 2 depends on the Wiktionary extract, which kaikki.org serves only in its latest version: the
shipped file was reduced with the extract of 2026-12-11 (its SHA-256 begins `94abaaaa6589528f`; the
cached file's name gives both), and a later extract will drop slightly different lines. Step 1 is
reproducible; step 2 is reproducible only with that extract. Rerun step 2 when the spelling rules
change: what they read as well changes with them. Then
`bun tools/eval-german-wiktionary.ts --candidate target/german/shipped.candidate.tsv` for the
numbers above.

## What the rules do

| | |
|---|---|
| Vowel length | From the spelling, as German writes it: a doubled vowel (`Bahn`, `See`), `ie` (`viel`), a lengthening `h` (`sehen`, `zehn`) and an open syllable with one consonant (`Vater`, `lesen`, `gut`) are long; a doubled consonant, `ck`, `tz`, `ss`, `ng` and most clusters (`Mutter`, `Brücke`, `singen`, `Wind`, `Berg`) are short. An umlaut before `ch` stays short (`Bücher`, `Töchter`) where a plain vowel is long (`Buch`, `Tuch`) |
| Vowels | `a e i o u ä ö ü` short and long, `y` as `y` (`Physik`, `Typ`) |
| Diphthongs | `ei ai` → `aɪ`, `au` → `aʊ`, `eu äu` → `ɔɪ` (`Haus`, `Häuser`, `neun`), `ie` → long `i` (`viel`, `spielen`) |
| `ch` | Velar `x` right after `a o u au` (`Buch`, `Nacht`, `auch`), palatal `ç` everywhere else (`ich`, `durch`, `Bücher`, `Mädchen`); `chs` → `ks` (`sechs`, `wachsen`) |
| `-ig` | Final `-ig` is `ɪç` (`König`, `billig`, `zwanzig`), not `ɪk` |
| `s` | `s` before a vowel is voiced `z` (`sagen`, `lesen`), otherwise `s`; `ß` and `ss` are `s` (`Straße`, `Wasser`); `sp st` at the start of a word, or of the stem after a prefix, are `ʃp ʃt` (`Stein`, `Sport`, `verstehen`, `Beispiel`; not `gestern`) |
| `z v w qu` | `z` → `ts` (`Zeit`, `Zug`), `v` → `f` (`Vater`, `viel`), `w` → `v` (`Wasser`, `wie`), `qu` → `kv` (`Quelle`) |
| Final devoicing | `b d g` at the end of a word or before a consonant are `p t k` (`Rad`, `Kind`, `gib`, `Berg`, `Weg`) |
| `r` | Uvular `ʁ` in the onset (`Rad`, `rot`); a final `-er` is the vowel `ɐ` (`Vater`, `Mutter`, `größer`) |
| Schwa | Unstressed `e` is `ə`: the final `-e`, the `-en -el -em -et -es` of a last syllable, and the prefixes `be- ge- ver- ent- emp- zer- er-` (`gehen`, `gemacht`, `besuchen`, `Bäckerei`) |
| Stress | First syllable of a simplex word, on the stem after `be- ge- ver- ent- emp- zer- er-` (`besuchen`, `verstehen`, `bezahlt`; a two-vowel word needs a full second vowel, so `gehen` and `gestern` keep the first), on `-ieren` (`studieren`), on the last syllable for `-ei -ie -ion -tät -ur -ent -ant -ist -ismus` (`Bäckerei`, `Nation`, `Universität`), on the tens for `-zig -ßig` (`zwanzig`, `einundzwanzig`) |
| Glottal stop | A word that starts with a vowel starts with `ʔ` (`Auto`, `einundzwanzig`) |
| Suffixes | `-chen -lein` are `ç` (`Mädchen`, `Brötchen`), `-tion` is `tsjoːn`, one syllable (`Na-tion`, `Sta-tion`) |

## Not yet

- **The lax [ʏ] is sung as the tense [y].** The inventory has no `ʏ` (short *ü*), so `Brücke`,
  `Bücher`, `fünf` are too tense. Adding it needs its own articulatory targets
  (`chimera calibrate vowels`); `ɔʏ` (the `eu` of `Häuser`) is sung as `ɔɪ`, which the engine has
  from English `boy`.
- **Until the lexicon loads, and for the words it can't read,** the rules mis-stress words the
  spelling doesn't decide (compounds get first-syllable stress, loanwords are read as German:
  `Computer` → `kɔmˈpuːtɐ`), and umlaut plurals keep the base vowel short only before `ch`.
- **The lexicon's stress misses** the linking `s` of a compound's first part, which makes its last
  syllable look superheavy (`Verwaltungs-` → verwalTUNGS), and a few loans (`Insider` → inSIder).
  Where the rules stress a word as well (`arbeite`, `Ronald`), they read it now.
- **The plugin.** It reads Latin script as English in every project; German is in the web app only.
- **The rules' known misreadings:** `chs` is always `ks`, so `machst` and `nächste` are wrong; `-ien` is one
  syllable (`Australien`); `ei` and `eu` are read as diphthongs across a prefix (`geimpft`,
  `beurteilt`); a letter said by its name is skipped (`S-Bahn`).
- **No scramble-test material in German yet.** The reference for the rules is Duden's
  *Das Aussprachewörterbuch* (7th ed., 2015) and Hall (1992), *Modern German Pronunciation*.
- **No acoustic tuning.** The front end only supplies sounds, length and stress; unlike
  [Finnish](finnish.md) it adds no vowel targets of its own.

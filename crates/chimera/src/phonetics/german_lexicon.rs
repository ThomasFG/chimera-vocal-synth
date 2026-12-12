//! The German pronunciation lexicon (`public/data/german.txt.gz`, built by
//! `tools/build-german-dict.ts`): sounds from the Montreal Forced Aligner's german_mfa dictionary
//! (CC BY 4.0), syllables and morphology from the Trennmuster wortliste (MIT), stress from that
//! morphology and Féry (1998). The page fetches it when German is chosen; until then, and for the
//! words it can't read, the spelling rules in `german.rs` read German.
//!
//! Lines, tab-separated:
//! - `wort  ˈsyl.syl  Hyph-en<a=tion`: a word; the hyphenation is empty when the wortliste lacks it.
//! - `  (empty)  (empty)  Kom-po=si-tum`: a wortliste compound MFA lacks, composed from its
//!   constituents; its key is the hyphenation's letters.
//! - `@kon-sti  ˈsyl  Kon-sti`: a constituent whose sounds in compounds differ from its word's.
//!
//! A word is looked up by its letters, lowercase, `ß` as `ss` (as MFA writes its words); then as a
//! written compound; then split into the constituents of the wortliste's own compounds (modifiers,
//! linking elements included, then one head; the fewest parts, then the most frequent). A compound
//! takes its first constituent's stress as primary, the others' as secondary.

use std::collections::HashMap;

use crate::math;

/// A word as the lexicon reads it.
#[derive(Clone, Debug, PartialEq)]
pub struct Reading {
    /// syllables in IPA, `ˈ`/`ˌ` before a stressed one's onset
    pub syllables: Vec<String>,
    /// the spelling cut into those syllables (the wortliste's), when it has as many pieces
    pub pieces: Option<Vec<String>>,
}

#[derive(Default)]
struct Constituent {
    hyph: String,
    count: u32,
}

/// The lexicon; empty until [`GermanLexicon::load`].
#[derive(Default)]
pub struct GermanLexicon {
    /// key → (syllables, hyphenation)
    words: HashMap<String, (String, String)>,
    /// constituent key → its syllables in compounds, where they differ from its word's
    parts: HashMap<String, String>,
    /// compound key → its hyphenation
    compounds: HashMap<String, String>,
    modifiers: HashMap<String, Constituent>,
    heads: HashMap<String, Constituent>,
    /// the longest constituent and the longest compound, in letters: the splitter looks no further
    /// (a pasted run of 100,000 letters took minutes)
    longest_part: usize,
    longest_compound: usize,
}

/// The shortest constituent the splitter takes, in letters (`tools/lib/de-compound.ts`).
const MIN_PART: usize = 3;

const MARKS: &[char] = &['-', '·', '<', '>', '=', '.'];

/// The lookup key: letters only, lowercase, `ß` as `ss`.
pub fn key(word: &str) -> String {
    word.chars().filter(|c| !MARKS.contains(c)).flat_map(char::to_lowercase).collect::<String>().replace('ß', "ss")
}

/// A hyphenation's constituents ("Aal=fang==er<geb>nis" → Aal, fang, er<geb>nis).
fn constituents(h: &str) -> impl Iterator<Item = &str> {
    h.split('=').map(|p| p.trim_start_matches('>')).filter(|p| !p.is_empty())
}

/// A hyphenation's syllables, its marks dropped.
fn pieces(h: &str) -> Vec<String> {
    h.split(MARKS).filter(|p| !p.is_empty()).map(str::to_string).collect()
}

impl GermanLexicon {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn is_loaded(&self) -> bool {
        !self.words.is_empty()
    }

    /// Load the lexicon's lines (later lines win).
    pub fn load(&mut self, text: &str) {
        for line in text.lines() {
            let mut f = line.split('\t');
            let (w, syl, h) = (f.next().unwrap_or(""), f.next().unwrap_or(""), f.next().unwrap_or(""));
            if let Some(k) = w.strip_prefix('@') {
                self.parts.insert(k.to_string(), syl.to_string());
                continue;
            }
            if h.contains('=') {
                let parts: Vec<&str> = constituents(h).collect();
                for (i, p) in parts.iter().enumerate() {
                    let k = key(p);
                    let n = k.chars().count();
                    if n < MIN_PART {
                        continue;
                    }
                    self.longest_part = self.longest_part.max(n);
                    let m = if i + 1 < parts.len() { &mut self.modifiers } else { &mut self.heads };
                    let e = m.entry(k).or_default();
                    if e.count == 0 {
                        e.hyph = p.to_string();
                    }
                    e.count += 1;
                }
            }
            if h.contains('=') {
                self.longest_compound = self.longest_compound.max(key(h).chars().count());
            }
            if w.is_empty() {
                if !h.is_empty() {
                    self.compounds.insert(key(h), h.to_string());
                }
            } else {
                self.words.insert(w.to_string(), (syl.to_string(), h.to_string()));
            }
        }
    }

    /// A word (as typed: capitals, `ß`) → its reading, or None when the lexicon can't read it.
    pub fn read(&self, word: &str) -> Option<Reading> {
        let k = key(word);
        if k.is_empty() {
            return None;
        }
        if let Some((syl, h)) = self.words.get(&k) {
            return Some(reading(syl.split('.').map(str::to_string).collect(), h));
        }
        let h = match self.compounds.get(&k) {
            Some(h) => h.clone(),
            None => self.split(&k)?.join("="),
        };
        Some(reading(self.compose(&h)?, &h))
    }

    /// A compound's syllables from its constituents: each one's "@" line, else its word.
    fn compose(&self, h: &str) -> Option<Vec<String>> {
        let mut out = Vec::new();
        for (i, part) in constituents(h).enumerate() {
            let k = key(part);
            let syl = self.parts.get(&k).or_else(|| self.words.get(&k).map(|(s, _)| s))?;
            for s in syl.split('.') {
                out.push(if i == 0 { s.to_string() } else { s.replace('ˈ', "ˌ") });
            }
        }
        Some(out)
    }

    /// A word the lexicon lacks → the hyphenations of the constituents it is made of, or None
    /// (as `tools/lib/de-compound.ts`).
    fn split(&self, k: &str) -> Option<Vec<String>> {
        let w: Vec<char> = k.chars().collect();
        let n = w.len();
        if n < 2 * MIN_PART || n > self.longest_compound {
            return None;
        }
        let longest = self.longest_part;
        let sub = |a: usize, b: usize| w[a..b].iter().collect::<String>();
        // best[i]: the best split of w[i..] into modifiers then a head, as (parts, score)
        let mut best: Vec<Option<(Vec<&str>, f64)>> = vec![None; n + 1];
        for i in (0..=n - MIN_PART).rev() {
            let mut b: Option<(Vec<&str>, f64)> = None;
            if n - i <= longest
                && let Some(h) = self.heads.get(&sub(i, n))
            {
                b = Some((vec![h.hyph.as_str()], math::ln(h.count as f64)));
            }
            for j in i + MIN_PART..=n.saturating_sub(MIN_PART).min(i + longest) {
                let (Some(m), Some((rest, score))) = (self.modifiers.get(&sub(i, j)), &best[j]) else { continue };
                let parts: Vec<&str> = std::iter::once(m.hyph.as_str()).chain(rest.iter().copied()).collect();
                let score = math::ln(m.count as f64) + score;
                let better = match &b {
                    None => true,
                    Some((bp, bs)) => parts.len() < bp.len() || (parts.len() == bp.len() && score > *bs),
                };
                if better {
                    b = Some((parts, score));
                }
            }
            best[i] = b;
        }
        best[0].take().filter(|(p, _)| p.len() > 1).map(|(p, _)| p.into_iter().map(str::to_string).collect())
    }
}

fn reading(syllables: Vec<String>, h: &str) -> Reading {
    let p = pieces(h);
    let pieces = (!p.is_empty() && p.len() == syllables.len()).then_some(p);
    Reading { syllables, pieces }
}

/// The lexicon's IPA in the engine's inventory: the lax [ʏ] as [y] and [ɔʏ] as [ɔɪ] until the
/// inventory has them (as the spelling rules sing them), and the syllabic [n̩ l̩ m̩] as [ən əl əm]:
/// the IPA tokenizer drops the syllabic mark, and the syllable with it ("abgeben" [ˈap.geː.bn̩]
/// was two syllables). The non-syllabic [ɪ̯ ʏ̯] before a vowel are said as [j] and [ʊ̯] as the
/// shared inventory's [w]: the tokenizer drops that mark too, and the glide became a syllable of its
/// own that took the word's stress ("spezial" [ʃpeː.ˈtsɪ̯aːl] was spetsˈɪal).
pub fn engine_ipa(syllable: &str) -> String {
    syllable
        .replace("ɪ\u{32F}", "j")
        .replace("ʏ\u{32F}", "j")
        .replace("ʊ\u{32F}", "w")
        .replace("ɔʏ", "ɔɪ")
        .replace('ʏ', "y")
        .replace("n\u{329}", "ən")
        .replace("l\u{329}", "əl")
        .replace("m\u{329}", "əm")
}

#[cfg(test)]
mod tests {
    use super::*;

    const LEX: &str = "haus\tˈhaʊs\tHaus\ntür\tˈtyːɐ̯\tTür\nhaustür\tˈhaʊs.ˌtyːɐ̯\tHaus=tür\n\
        straße\tˈʃtʁaː.sə\tStra-ße\nstrasse\tˈʃtʁaː.sə\tStra-ße\nbahn\tˈbaːn\tBahn\n\
        \t\tStra-ßen=bahn\n@strassen\tˈʃtʁaː.sən\tStra-ßen\nfeld\tˈfɛlt\tFeld\n\
        sonnen\tˈzɔ.nən\tson-nen\nblumen\tˈbluː.mən\tBlu-men\n\t\tSon-nen=blu-men=feld\n";

    fn lex() -> GermanLexicon {
        let mut l = GermanLexicon::new();
        l.load(LEX);
        l
    }

    #[test]
    fn a_word_reads_with_its_syllables_and_spelling() {
        let r = lex().read("Straße").unwrap();
        assert_eq!(r.syllables, ["ˈʃtʁaː", "sə"]);
        assert_eq!(r.pieces.unwrap(), ["Stra", "ße"]);
    }

    #[test]
    fn a_written_compound_composes_from_its_constituents() {
        // "@strassen" gives the modifier's sounds; the head's stress becomes secondary
        let r = lex().read("Straßenbahn").unwrap();
        assert_eq!(r.syllables, ["ˈʃtʁaː", "sən", "ˌbaːn"]);
        assert_eq!(r.pieces.unwrap(), ["Stra", "ßen", "bahn"]);
    }

    #[test]
    fn an_unknown_compound_splits_into_known_constituents() {
        // sonnen is a modifier and feld a head in the lexicon's compounds; haus is never a head
        let r = lex().read("Blumenhaus");
        assert!(r.is_none(), "{r:?}");
        let r = lex().read("Sonnenfeld").unwrap();
        assert_eq!(r.syllables, ["ˈzɔ", "nən", "ˌfɛlt"]);
    }

    #[test]
    fn a_word_it_cannot_read_is_none() {
        assert_eq!(lex().read("Quatsch"), None);
        assert_eq!(lex().read(""), None);
    }

    #[test]
    fn engine_ipa_maps_what_the_inventory_lacks() {
        assert_eq!(engine_ipa("ˈap.geː.bn\u{329}"), "ˈap.geː.bən");
        assert_eq!(engine_ipa("ˈhɔʏ.zɐ"), "ˈhɔɪ.zɐ");
        assert_eq!(engine_ipa("ˈbʁʏ.kə"), "ˈbʁy.kə");
        assert_eq!(engine_ipa("ʃpeː.ˈts\u{26A}\u{32F}aːl"), "ʃpeː.ˈtsjaːl");
        assert_eq!(engine_ipa("ˈg\u{28A}\u{32F}aː.nɔ"), "ˈgwaː.nɔ");
    }
}

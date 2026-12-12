//! For the German lexicon's build (`tools/prune-german-dict.ts`): each word of a list, read with
//! the lexicon and as it would be read without its own line (the splitter, else the spelling
//! rules), as the engine says them.
//!
//! Usage: cargo run --release -p chimera --example german_readings -- LEXICON(.gz) WORDS OUT
//! WORDS: one spelling per line (capitals and ß as written). OUT, one line per word:
//! `spelling<TAB>with its line<TAB>without it<TAB>1 when the two readings are the same`, each
//! reading as dotted syllables with ˈ before the stressed one (the format
//! tools/eval-german-wiktionary.ts judges with --candidate).

use std::io::{Read, Write};

use chimera::anatomy::human::BodyMix;
use chimera::phonetics::Segment;
use chimera::phonetics::german::{lexicon_readings, word_reading};
use chimera::phonetics::german_lexicon::GermanLexicon;
use chimera::phonetics::planner::is_vowel;

fn nucleus(ipa: &str) -> bool {
    is_vowel(ipa, BodyMix::MALE) || matches!(ipa, "aɪ" | "aʊ" | "ɔɪ")
}

/// Segments as dotted syllables: the consonants since the last nucleus and the next nucleus make a
/// syllable, ˈ starts the primary's; [ɐ] right after a vowel is that vowel's offglide.
fn shown(segs: &[Segment]) -> String {
    let mut chunks: Vec<String> = Vec::new();
    let mut cur = String::new();
    let mut prev_nucleus = false;
    for s in segs.iter().filter(|s| s.ipa != "ʔ") {
        let offglide = s.ipa == "ɐ" && prev_nucleus;
        let long = nucleus(&s.ipa) && (s.length.is_some_and(|l| l > 1.0) || s.dur.is_some_and(|d| d > 0.2));
        let txt = format!("{}{}", s.ipa, if long { "ː" } else { "" });
        if offglide {
            chunks.last_mut().unwrap().push_str("ɐ̯");
        } else if nucleus(&s.ipa) {
            chunks.push(format!("{}{}{txt}", if s.stress == Some(1) { "ˈ" } else { "" }, std::mem::take(&mut cur)));
        } else {
            cur.push_str(&txt);
        }
        prev_nucleus = nucleus(&s.ipa);
    }
    match chunks.last_mut() {
        Some(last) => last.push_str(&cur),
        None => chunks.push(cur),
    }
    chunks.join(".")
}

fn main() {
    let a: Vec<String> = std::env::args().skip(1).collect();
    let [lexicon, words, out] = &a[..] else {
        eprintln!("usage: german_readings LEXICON(.gz) WORDS OUT");
        std::process::exit(2)
    };
    let raw = std::fs::read(lexicon).expect("lexicon");
    let mut text = String::new();
    if raw.starts_with(&[0x1f, 0x8b]) {
        flate2::read::GzDecoder::new(&raw[..]).read_to_string(&mut text).expect("gunzip");
    } else {
        text = String::from_utf8(raw).expect("utf-8");
    }
    let mut lex = GermanLexicon::new();
    lex.load(&text);
    let mut o = std::io::BufWriter::new(std::fs::File::create(out).expect("out"));
    for w in std::fs::read_to_string(words).expect("words").lines().map(str::trim).filter(|w| !w.is_empty()) {
        let (with, without) = lexicon_readings(w, &lex);
        let same = with == without;
        let a = shown(&word_reading(w, with));
        let b = if same { a.clone() } else { shown(&word_reading(w, without)) };
        writeln!(o, "{w}\t{a}\t{b}\t{}", same as u8).unwrap();
    }
}

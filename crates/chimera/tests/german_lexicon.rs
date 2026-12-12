//! German through its lexicon (`public/data/german.txt.gz`): words the spelling rules misread, the
//! stress the build gives, compounds composed and split, the rules for what the lexicon can't read,
//! and the sung syllables. `tests/german.rs` tests the rules alone (the page's German until the
//! lexicon loads). The lexicon lists only what the splitter and the rules don't read as well
//! (`tools/prune-german-dict.ts`), so a word here may be read by either.
use chimera::phonetics::german::{word, word_with};
use chimera::phonetics::german_lexicon::GermanLexicon;
use chimera::phonetics::mandarin::MandarinLexicon;
use chimera::phonetics::syllables::{Lang, lyrics_in_with};
use chimera::phonetics::{Segment, Syllable};
use std::io::Read;
use std::sync::OnceLock;

fn lex() -> &'static GermanLexicon {
    static LEX: OnceLock<GermanLexicon> = OnceLock::new();
    LEX.get_or_init(|| {
        let path = format!("{}/../../public/data/german.txt.gz", env!("CARGO_MANIFEST_DIR"));
        let gz = std::fs::read(&path).unwrap_or_else(|e| panic!("{path}: {e}"));
        let mut text = String::new();
        flate2::read::GzDecoder::new(&gz[..]).read_to_string(&mut text).unwrap();
        let mut l = GermanLexicon::new();
        l.load(&text);
        l
    })
}

/// Segments as IPA, as `tests/german.rs` shows them: a stress mark before the stressed vowel
/// (ˌ for a secondary one), ː after a long one.
fn shown(segs: &[Segment]) -> String {
    segs.iter()
        .map(|s| {
            let long = s.length.is_some() || s.dur.is_some_and(|d| d > 0.2);
            format!("{}{}{}", match s.stress { Some(1) => "ˈ", Some(2) => "ˌ", _ => "" }, s.ipa, if long { "ː" } else { "" })
        })
        .collect()
}

/// One word through the lexicon (the rules where it can't read it).
fn w(typed: &str) -> String {
    shown(&word_with(typed, lex()))
}

/// The lexicon's syllables, as it writes them.
fn syl(typed: &str) -> String {
    lex().read(typed).map(|r| r.syllables.join(".")).unwrap_or_default()
}

fn sung(text: &str) -> Vec<Syllable> {
    lyrics_in_with(text, &|_: &str, _: bool| Vec::<Segment>::new(), &MandarinLexicon::new(), lex(), Lang::De)
}

#[test]
fn the_lexicon_loads() {
    assert!(lex().is_loaded());
}

#[test]
fn it_reads_what_the_spelling_does_not_tell() {
    // German Wiktionary in the comments; the rules' reading after the arrow
    assert_eq!(w("Bücher"), "bˈyːçɐ"); // ˈbyːçɐ  ← bˈyçɐ: an umlaut before ch is long here
    assert_eq!(w("interviewen"), "ʔɪntɐvjˈuːən"); // ɪntɐˈvjuːən  ← ˈɪntəʁfivən
    assert_eq!(w("Phonetik"), "fɔnˈeːtɪk"); // foˈneːtɪk  ← ˈfoːnətiːk
    assert_eq!(w("Redakteurin"), "ʁɛdaktˈøːʁɪn"); // ʁedakˈtøːʁɪn  ← ˈʁeːdaktɔɪʁiːn
    assert_eq!(w("verstehen"), "fɛɐʃtˈeːən"); // fɛɐ̯ˈʃteːən  ← fəʁʃtˈeːən
}

#[test]
fn stressed_prefixoids_and_a_schwa_penult() {
    // the build's stress (tools/lib/de-stress.ts): hoch< rück< tief< super< take it; past a schwa
    // penult it goes back (2817387 fixed both: Rückseite was rückSEIte, Schilderung schildeRUNG)
    assert_eq!(syl("Hochhaus"), "ˈhoːx.haʊs");
    assert_eq!(syl("Hochburg"), "ˈhoːx.bʊk");
    assert_eq!(syl("Supermarkt"), "ˈzuː.pɐ.maʁkt"); // was zuː.pɐ.ˈmaʁkt
    assert_eq!(syl("Besserung"), "ˈbɛ.sə.ʁʊŋ");
    assert_eq!(syl("Federung"), "ˈfeː.də.ʁʊŋ");
    // these the rules read as well, so the lexicon no longer lists them
    assert_eq!(syl("Rückseite"), "");
    assert_eq!(w("Rückseite"), "ʁˈykzaɪtə"); // Wiktionary ˈʁʏkˌzaɪ̯tə; MFA had [s]
    assert_eq!(w("Tiefland"), "tˈiːflant");
    assert_eq!(w("Schilderung"), "ʃˈɪldəʁʊŋ");
    assert_eq!(w("wackelig"), "vˈakəlɪç");
}

#[test]
fn compounds_compose_and_split() {
    // a compound's first constituent has the primary stress, the others a secondary one
    assert_eq!(syl("Straßenbahn"), "ˈʃtʁaː.sən.ˌbaːn");
    // in no list: split into the constituents of the lexicon's compounds
    assert_eq!(syl("Sonnenblumenfeldweg"), "ˈzɔ.nən.ˌbluː.mən.ˌfɛlt.ˌveːk");
    assert_eq!(w("Sonnenblumenfeldweg"), "zˈɔnənblˌuːmənfˌɛltvˌeːk");
}

#[test]
fn what_it_cannot_read_the_rules_read() {
    assert_eq!(lex().read("Quatschwortel"), None);
    assert_eq!(w("Quatschwortel"), shown(&word("Quatschwortel")));
}

#[test]
fn function_words_lean_and_vowel_initial_words_start_with_a_glottal_stop() {
    // as the rules say them: no pitch accent on a function word, no [ʔ] before it
    assert_eq!(w("und"), "ʊnt");
    assert_eq!(w("euch"), "ɔɪç");
    assert_eq!(w("Auto"), "ʔˈaʊtɔ"); // by rule: Wiktionary ˈaʊ̯to
}

#[test]
fn sounds_the_inventory_lacks_are_mapped() {
    // [n̩] is [ən]: the IPA tokenizer drops the syllabic mark, and "abgeben" lost a syllable
    assert_eq!(syl("abgeben"), "ˈap.geː.bn\u{329}");
    assert_eq!(w("abgeben"), "ʔˈapgeːbən");
    // [ʏ] as [y] and [ɔʏ] as [ɔɪ], as the rules sing them
    assert_eq!(w("Brücke"), "bʁˈykə");
    assert_eq!(w("Häuser"), "hˈɔɪzɐ");
}

#[test]
fn sung_syllables_carry_the_wortliste_spelling() {
    let s = sung("Straßenbahn abgeben");
    let texts: Vec<&str> = s.iter().map(|x| x.text.as_str()).collect();
    assert_eq!(texts, ["Stra", "ßen", "bahn", "ab", "ge", "ben"]);
    // three notes for "abgeben", each with its vowel: the [n̩] became [ən]
    assert_eq!(s[5].nucleus.ipa, "ə");
    assert_eq!(s[3].onset[0].ipa, "ʔ");
    // a compound split at run time sings its constituents' syllables, the spelling as typed
    let texts: Vec<String> = sung("SONNENBLUMENFELDWEG").into_iter().map(|x| x.text).collect();
    assert_eq!(texts, ["SON", "NEN", "BLU", "MEN", "FELD", "WEG"]);
}

#[test]
fn where_mfa_and_the_rules_disagree() {
    // where the rules come as close to Wiktionary as MFA, or closer, the build drops MFA's line:
    // its colloquial or wrong forms go with it
    assert_eq!(w("gib"), "gˈiːp"); // Wiktionary ɡiːp; MFA gɪp
    assert_eq!(w("König"), "kˈøːnɪç"); // Wiktionary ˈkøːnɪç and ˈkøːnɪk; MFA køːnɪk
    assert_eq!(w("Sport"), "ʃpˈɔʁt"); // Wiktionary ʃpɔʁt; MFA ʃpɔɐ̯t
    // vocalised r after a short vowel, and unstressed tense vowels: conventions, not errors
    assert_eq!(w("studieren"), "ʃtʊdˈiːʁən"); // ʃtuˈdiːʁən
}

#[test]
fn syllables_the_supervisor_corrected() {
    // a native speaker's review of 100 words (2026-12-11): the division at the compound's joint
    assert_eq!(syl("Ballettausbildung"), "ˈba.lɛt.ˌaʊs.bɪl.dʊŋ");
    assert_eq!(syl("Webanwendung"), "ˈvɛp.ˌan.vɛn.dʊŋ"); // split: Web=an<wen-dung
    assert_eq!(syl("Thermenanlage"), "ˈtɛʁ.mən.ˌan.laː.gə");
    assert_eq!(syl("Machtübernahmemaschinen"), "ˈmaxt.ˌyː.bɐ.naː.mə.ma.ˌʃiː.nən");
    // and a glide is no syllable of its own
    assert_eq!(syl("spezial"), "ʃpeː.ˈtsɪ\u{32f}aːl");
    assert_eq!(syl("Regionalismus"), "ʁɛ.gɪ\u{32f}ɔ.naː.ˈlɪs.mʊs");
}

#[test]
fn a_glide_is_no_syllable_for_the_engine_either() {
    // the tokenizer drops the non-syllabic mark: [ɪ̯] was a vowel of its own and took the stress
    // (spezial was spetsˈɪal); [ɪ̯] is said as [j], [ʊ̯] as the shared inventory's [w]
    assert_eq!(w("spezial"), "ʃpeːtsjˈaːl");
    assert_eq!(w("Idiot"), "ʔɪdjˈoːt");
    assert_eq!(w("Guano"), "gwˈaːnɔ");
    // sung, the note is held on the vowel after the glide
    let s = sung("spezial");
    assert_eq!(s.len(), 2);
    assert_eq!(s[1].nucleus.ipa, "a");
    assert_eq!(s[1].onset.iter().map(|x| x.ipa.as_str()).collect::<Vec<_>>(), ["ts", "j"]);
}

#[test]
fn a_long_paste_is_read_in_linear_time() {
    // the splitter tried every cut of a 100,000-letter run against every constituent: minutes
    let t = std::time::Instant::now();
    sung(&format!("a{}e", "st".repeat(50_000)));
    sung(&"sonnenblumenfeld".repeat(5_000));
    assert!(t.elapsed().as_secs() < 5, "{:?}", t.elapsed());
}


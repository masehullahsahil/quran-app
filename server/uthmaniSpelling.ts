/**
 * Which plain Arabic spellings write the same word as a Quran word in the
 * Uthmani script.
 *
 * The expected text is `text_uthmani`; a transcript arrives in standard
 * (Imlaei) spelling. The two write many words differently — `ذَٰلِكَ` / `ذلك`,
 * `عَلَىٰ` / `على`, `ٱلصَّلَوٰةَ` / `الصلاة` — and comparing letters alone calls a
 * correct recitation a mistake.
 *
 * **The latitude comes from the marks printed on the expected word, not from
 * loosening the comparison.** Each rule below reads an Uthmani mark (dagger
 * alif, silent-letter sign, small waw/yeh, a seatless hamza) and says how
 * standard spelling writes that same letter. A word without such marks has
 * exactly one spelling, as before. So a letter that is recited stays required:
 * `كِتَـٰب` is not `كتب`, and `مَـٰلِكِ` is not `ملك`.
 *
 * **One rule is latitude, not equivalence.** The silent alif after a plural waw
 * (`يَكُونُوا۟`) may be missing from the transcript, though standard spelling
 * requires it (`يكونوا`). See `standardSpellingDropsSilentLetter`.
 *
 * Text only. Short vowels are not compared (they never were), so a vowel-only
 * mistake is invisible here; nothing in this file is a statement about
 * pronunciation or tajweed.
 */

const FATHA = "\u064E";
const SHADDA = "\u0651";
const HAMZA_ABOVE = "\u0654";
const HAMZA_BELOW = "\u0655";
const DAGGER_ALIF = "\u0670";
/** The small circle: this letter is written but not recited. */
const SILENT = "\u06DF";
const SMALL_WAW = "\u06E5";
const SMALL_YEH = "\u06E6";
const SMALL_HIGH_YEH = "\u06E7";
const SMALL_HIGH_NOON = "\u06E8";
const SUKUN = "\u0652";
/** How some Uthmani encodings write sukun; read as the ordinary one. */
const UTHMANI_SUKUN = "\u06E1";
/** A softened second hamza, as in ءَا۬عْجَمِىٌّ: not the long alif of آ. */
const SOFT_HAMZA = "\u06EC";
const TATWEEL = "\u0640";

const MARK = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED]/;
const LETTER = /[\u0621-\u063A\u0641-\u064A\u0671]/;

type Vowel = "a" | "i" | "u" | null;
/** One letter with the marks written on it. A tatweel only carries marks. */
type Cluster = { letter: string; marks: string };

function clustersOf(token: string): Cluster[] {
  const clusters: Cluster[] = [];
  for (const char of token.normalize("NFKC")) {
    const last = clusters.at(-1);
    if (LETTER.test(char)) clusters.push({ letter: char, marks: "" });
    else if (char === TATWEEL) clusters.push({ letter: "", marks: "" });
    else if (MARK.test(char) && last) {
      // Those encodings also write the silent-letter circle as a sukun. An alif
      // never carries a real one.
      if (char === SUKUN && last.letter === "ا") last.marks += SILENT;
      else last.marks += char === UTHMANI_SUKUN ? SUKUN : char;
    }
  }
  // A tatweel is a letter of its own only when it carries a seatless hamza
  // (`يَسْـَٔلُ`). Otherwise its marks belong to the letter before it.
  return clusters.reduce<Cluster[]>((merged, cluster) => {
    const previous = merged.at(-1);
    if (cluster.letter || has(cluster, HAMZA_ABOVE) || has(cluster, HAMZA_BELOW) || !previous) merged.push(cluster);
    else previous.marks += cluster.marks;
    return merged;
  }, []);
}

function vowelOf(cluster: Cluster | undefined): Vowel {
  if (!cluster) return null;
  if (/[\u064E\u064B\u08F0]/.test(cluster.marks)) return "a";
  if (/[\u0650\u064D\u08F2]/.test(cluster.marks)) return "i";
  if (/[\u064F\u064C\u08F1]/.test(cluster.marks)) return "u";
  return null;
}

const has = (cluster: Cluster | undefined, mark: string) => Boolean(cluster?.marks.includes(mark));

function foldLetter(letter: string): string {
  if (/[أإآٱ]/.test(letter)) return "ا";
  return letter === "ى" ? "ي" : letter;
}

/**
 * The words standard spelling itself writes without their long alif: the
 * demonstratives (هذا، هؤلاء، ذلك، أولئك), لكن, إله, الله and الرحمن. This is a
 * closed convention of the script. Everywhere else a dagger alif is an ordinary
 * alif and leaving it out is a different word.
 */
function standardSpellingOmitsAlif(clusters: Cluster[], at: number): boolean {
  const letters = clusters.map((cluster) => foldLetter(cluster.letter));
  const before = letters.slice(0, at).join("");
  const letter = letters[at];
  const after = letters.slice(at + 1).join("");
  const onlyPrefixes = /^[اوفبكل]{0,3}$/.test(before);

  if (letter === "ه") return onlyPrefixes && (after.startsWith("ذ") || after.startsWith("ؤلا"));
  if (letter === "ذ") return onlyPrefixes && /^لك/.test(after);
  if (letter === "ل") {
    if (after.startsWith("ئك")) return before.endsWith("او");
    if (after.startsWith("كن")) return /^[اوف]{0,2}$/.test(before);
    if (after.startsWith("ه")) {
      return (/[اء]$/.test(before) && vowelOf(clusters[at - 1]) === "i") || has(clusters[at], SHADDA);
    }
  }
  return letter === "م" && before.endsWith("رح") && after === "ن";
}

/**
 * How standard spelling seats a hamza that the Uthmani script writes on the
 * line or floating. The seat follows the strongest neighbouring vowel; the
 * hamza itself is always required.
 */
function hamzaSpellings(clusters: Cluster[], at: number): string[] {
  const previous = clusters[at - 1];
  const next = clusters[at + 1];
  if (!previous) return ["ا"];

  const vowel = vowelOf(clusters[at]);
  const previousVowel = vowelOf(previous);
  const previousIsAlif = has(previous, DAGGER_ALIF) || (!previousVowel && foldLetter(previous.letter) === "ا");
  const previousIsYeh = !previousVowel && /[يى]/.test(previous.letter);
  const previousIsWaw = !previousVowel && previous.letter === "و";

  if (!next) {
    if (previousIsAlif || !previousVowel) return ["ء"];
    return [previousVowel === "i" ? "ئ" : previousVowel === "u" ? "ؤ" : "ا"];
  }

  // The interrogative hamza before another one: أَءِذَا is written أإذا or أئذا.
  const afterQuestion = at === 1 && previous.letter === "أ" && previousVowel === "a" ? ["ا"] : [];
  if (vowel === "i" || previousVowel === "i" || previousIsYeh) return ["ئ", ...afterQuestion];
  if (vowel === "u" || (previousVowel === "u" && !previousIsAlif)) {
    // Before a waw all three seats are in use: مسؤول / مسئول / رءوف.
    return next.letter === "و" ? ["ؤ", "ئ", "ء"] : ["ؤ", ...afterQuestion];
  }
  if (previousIsAlif) return ["ء"];
  return previousIsWaw ? ["ء", "ا"] : ["ا"];
}

/**
 * Whether standard spelling may leave out a letter marked as not recited.
 *
 * Not every silent letter: the alif after a plural waw is standard spelling too
 * (ادعوا, not ادعو, which is "I call"), and so is the waw of أولي (without it,
 * إلي). Only a verb ending in waw (يَتْلُوا۟ يتلو) and أُو۟لُوا۟ أولو lose
 * the alif after a waw.
 *
 * **Deliberate latitude, not equivalence.** By its marks alone يَتْلُوا۟ (one
 * reciter, standard يتلو) looks the same as a plural such as يَكُونُوا۟, whose
 * standard spelling keeps the alif: يكونوا. Both are accepted without it. That
 * alif (alif al-fariqa) is never recited, so يكونو and يكونوا sound identical,
 * and a missing one is the recogniser's spelling, not the learner's mistake.
 * `scripts/whole-quran-spelling.ts` exempts exactly this rule by name.
 */
function standardSpellingDropsSilentLetter(clusters: Cluster[], at: number): boolean {
  const { letter } = clusters[at];
  const previous = clusters[at - 1];
  const next = clusters[at + 1];
  if (/[يى]/.test(letter)) return next !== undefined && next.letter !== "ه";
  if (letter !== "ا") return false;
  if (next || previous?.letter !== "و") return true;

  // A waw with a fatha is part of the verb (لِّيَرْبُوَا۟ ليربو); a plural waw never
  // carries one.
  if (vowelOf(previous) === "a") return vowelOf(clusters[at - 2]) === "u";

  const longU = !vowelOf(previous) && !has(previous, SUKUN) && vowelOf(clusters[at - 2]) === "u";
  const stem = clusters.slice(/[وفل]/.test(clusters[0].letter) && vowelOf(clusters[0]) ? 1 : 0);
  const imperfect = /[يتنأ]/.test(stem[0].letter) && vowelOf(stem[0]) === "a";
  const possessors = stem[0].letter === "أ" && has(stem[1], SILENT) && stem[2]?.letter === "ل";
  return longU && (imperfect || possessors);
}

/** Every way standard spelling may write the letter at `at`. */
function clusterSpellings(clusters: Cluster[], at: number): string[] {
  const cluster = clusters[at];
  const { letter } = cluster;
  const previous = clusters[at - 1];
  const next = clusters[at + 1];
  const vowel = vowelOf(cluster);
  const dagger = has(cluster, DAGGER_ALIF);

  // A hamza with no seat of its own: ء, or one floating over a tatweel or ى.
  if (letter === "ء" || ((letter === "" || letter === "ى") && (has(cluster, HAMZA_ABOVE) || has(cluster, HAMZA_BELOW)))) {
    const seats = hamzaSpellings(clusters, at);
    if (dagger) return seats.map((seat) => (seat === "ا" ? "ا" : `${seat}ا`));
    // Hamza then long alif is the single letter آ.
    const beforeAlif = vowel === "a" && next?.letter === "ا" && !has(cluster, "\u064B") && !has(next, SOFT_HAMZA);
    return beforeAlif ? seats.map((seat) => (seat === "ا" ? "" : seat)) : seats;
  }

  // The alif beside a long alif (ٱلرِّبَوٰا۟ الربا) or a final hamza on waw (نَبَؤُا۟
  // نبأ) is never written as well as it.
  if (letter === "ا" && has(cluster, SILENT) && !next && previous &&
    (previous.letter === "ؤ" || (previous.letter === "و" && has(previous, DAGGER_ALIF)))) return [""];
  if (has(cluster, SILENT) && standardSpellingDropsSilentLetter(clusters, at)) return [foldLetter(letter), ""];

  // و or ى that only carries a long alif: ٱلصَّلَوٰة is الصلاة, عَلَىٰ is على.
  if (dagger && !vowel && letter === "و") return ["ا"];
  if (dagger && !vowel && letter === "ى") return next ? ["ا"] : ["ي"];

  // A final hamza the Uthmani script seats on waw: جَزَٰٓؤُا۟ جزاء, نَبَؤُا۟ نبأ,
  // ٱمْرُؤٌا۟ امرؤ.
  if (letter === "ؤ" && next?.letter === "ا" && has(next, SILENT) && at === clusters.length - 2) {
    if (has(previous, DAGGER_ALIF)) return ["ء"];
    return [vowelOf(previous) === "a" ? "ا" : vowelOf(previous) === "u" ? "ؤ" : "ء"];
  }

  // One written lam for two: ٱلَّيْل is الليل. The relative pronouns الذي/الذين
  // and التي keep one lam in both scripts — اللذين is the dual, another word.
  let spellings = [foldLetter(letter)];
  if (letter === "ل" && previous?.letter === "ٱ" && has(cluster, SHADDA)) {
    const relative = !dagger && next !== undefined && /[ذت]/.test(next.letter) && vowelOf(next) === "i";
    // ٱلَّـٰتِى is اللاتي: with a single lam, والاتي is another word ("and the coming").
    if (dagger) spellings = ["لل"];
    else if (!relative) spellings = ["ل", "لل"];
  }

  if (dagger) {
    const omitted = standardSpellingOmitsAlif(clusters, at);
    spellings = spellings.flatMap((spelling) => (omitted ? [spelling, `${spelling}ا`] : [`${spelling}ا`]));
  }

  // Small letters are recited but written in miniature: دَاوُۥد داوود, ٱلنَّبِيِّـۧن
  // النبيين, نُـۨجِى ننجي. After a final pronoun ه standard spelling writes nothing.
  const pronoun = letter === "ه" && !next;
  const small = has(cluster, SMALL_WAW) ? "و"
    : has(cluster, SMALL_YEH) || has(cluster, SMALL_HIGH_YEH) ? "ي"
      : has(cluster, SMALL_HIGH_NOON) ? "ن" : "";
  if (small && !pronoun) spellings = spellings.map((spelling) => spelling + small);

  // The plural waw the Uthmani script leaves without its alif: جَآءُو جاءوا.
  if (letter === "و" && !next && !cluster.marks && previous?.letter === "ء" && vowelOf(previous) === "u") {
    spellings = ["و", "وا"];
  }
  return spellings;
}

/**
 * The particle standard spelling writes as a separate word where the Uthmani
 * script joins it: يَـٰٓأَيُّهَا is "يا أيها", هَـٰٓأَنتُمْ is "ها أنتم". Null for every
 * other word: letters that merely happen to split into two words are not this.
 */
export function detachedParticleOf(uthmaniWord: string): string | null {
  const clusters = clustersOf(uthmaniWord);
  const at = clusters[0]?.letter === "و" && clusters.length > 2 ? 1 : 0;
  const particle = clusters[at];
  if (!particle || !has(particle, DAGGER_ALIF) || !has(particle, FATHA)) return null;
  const isVocative = particle.letter === "ي";
  const isAttention = particle.letter === "ه" && /[أؤ]/.test(clusters[at + 1]?.letter ?? "");
  return isVocative || isAttention ? `${at ? "و" : ""}${particle.letter}ا` : null;
}

/**
 * Whether dropping the marks, without respelling, leaves a different word:
 * وَٱلَّـٰتِى would become والاتي. Such a word is only ever its standard spellings.
 */
export function needsBothLams(uthmaniWord: string): boolean {
  const clusters = clustersOf(uthmaniWord);
  return clusters.some((cluster, at) =>
    cluster.letter === "ل" && clusters[at - 1]?.letter === "ٱ" && has(cluster, SHADDA) && has(cluster, DAGGER_ALIF));
}

/** The names a transcript may write for the letters that open some surahs. */
const LETTER_NAMES: Readonly<Record<string, readonly string[]>> = {
  ا: ["الف"], ح: ["حا", "حاء"], ر: ["را", "راء"], س: ["سين"], ص: ["صاد"], ط: ["طا", "طاء"], ع: ["عين"],
  ق: ["قاف"], ك: ["كاف"], ل: ["لام"], م: ["ميم"], ن: ["نون"], ه: ["ها", "هاء"], ي: ["يا", "ياء"],
};
/** Every opening the Quran has. A closed list: no other word is ever recited as letter names. */
const OPENINGS = new Set(["الم", "المص", "الر", "المر", "كهيعص", "طه", "طسم", "طس", "يس", "ص", "حم", "عسق", "ق", "ن"]);

/**
 * How an opening such as الٓمٓ sounds when written out: الف لام ميم. One entry
 * per letter, each with the spellings of its name. Null for every other word.
 *
 * It must also be marked as letters are, with a madd or nothing, never a short
 * vowel: أَلَمْ has the same letters as الٓمٓ and is an ordinary word.
 */
export function openingLetterNamesOf(uthmaniWord: string): readonly (readonly string[])[] | null {
  const clusters = clustersOf(uthmaniWord);
  if (clusters.some((cluster) => cluster.marks.replace(/[\u0653\u06D6-\u06DC]/g, "") !== "")) return null;
  const letters = clusters.map((cluster) => foldLetter(cluster.letter));
  const word = letters.join("");
  if (!OPENINGS.has(word) || !(word === "طه" || uthmaniWord.includes("\u0653"))) return null;
  return letters.map((letter) => LETTER_NAMES[letter]);
}

/**
 * The standard spellings of an Uthmani word, folded for comparison only.
 * Never rendered and never stored: canonical Quran text is shown as it is.
 */
export function standardSpellingsOf(uthmaniWord: string): string[] {
  const clusters = clustersOf(uthmaniWord);
  let spellings = [""];
  clusters.forEach((_, at) => {
    const options = clusterSpellings(clusters, at);
    spellings = spellings.flatMap((prefix) => options.map((option) => prefix + option));
  });
  return Array.from(new Set(spellings));
}

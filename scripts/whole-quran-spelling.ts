/**
 * Whole-Quran regression check for the textual judge.
 *
 *   pnpm benchmark:quran-spelling
 *   pnpm benchmark:quran-spelling -- --uthmani a.json --standard b.json
 *
 * Feeds every ayah, written in standard (Imlaei) spelling, through the real
 * aligner and verse follower against its Uthmani text. Standard spelling stands
 * in for a transcript of a perfect recitation; real transcripts also contain
 * recognition errors, so these are text results, not speech accuracy.
 *
 * It then checks the opposite danger: omitted and wrong words must still be
 * caught, and no spelling rule may make one Quran word pass for another.
 * Exits non-zero when any limit in `LIMITS` is broken.
 *
 * No Quran dataset is committed. Without file arguments, two pinned npm
 * packages are downloaded (integrity-checked) and read as data, never executed:
 *   - quran-validator: Uthmani text it attributes to QUL (qul.tarteel.ai).
 *   - @faha1999/al-quran-database: its `quran-simple-clean` edition, the name
 *     Tanzil.net uses for its standard-spelling text. The package itself does
 *     not state where the text came from.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createLiveQuranTracker, updateLiveQuranTracker } from "../server/liveRecitationTracker";
import { assessRecitationTranscript, normaliseArabicToken, tokenizeArabic } from "../server/recitation";
import { detachedParticleOf, standardSpellingsOf } from "../server/uthmaniSpelling";
import { createVerseFollowingPosition, followRecitation } from "../shared/verseFollowing";

type Ayah = { surah: number; ayah: number; uthmani: string; standard: string };

const TOTAL_AYAHS = 6236;
/** Accepted and false corrections are the measured results: they may only improve. */
const LIMITS = { minAccepted: 6129, maxFalseCorrections: 100, maxNewCollisions: 0 };

const SOURCES = {
  uthmani: {
    url: "https://registry.npmjs.org/quran-validator/-/quran-validator-1.3.0.tgz",
    integrity: "sha512-NT9YkM6N0Ozh104mx6vwsmVw4pGxbWRB3dsf9A4Do63ftLfIu+pgkPl5aagbXkHi4B3T8ZkCjW6p95x4C9dm5w==",
    file: "package/data/quran-verses.min.json",
  },
  standard: {
    url: "https://registry.npmjs.org/@faha1999/al-quran-database/-/al-quran-database-2.2.0.tgz",
    integrity: "sha512-mHPEZ4SB8MqQ4/HShPU27ZuRAidADXLycmhopGZ/Tye1YyQqQ1XxynsmNq06v0yaLv+RWJIt5GyW4so+Um9OCA==",
    file: "package/dist/data/ayah-editions/quran-simple-clean.json",
  },
};

async function sourceFile(name: keyof typeof SOURCES): Promise<string> {
  const flag = process.argv.indexOf(`--${name}`);
  if (flag > 0 && process.argv[flag + 1]) return path.resolve(process.argv[flag + 1]);

  const source = SOURCES[name];
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const directory = path.join(root, "node_modules", ".cache", "quran-spelling", name);
  const file = path.join(directory, source.file);
  if (existsSync(file)) return file;

  const response = await fetch(source.url);
  if (!response.ok) throw new Error(`${source.url} answered ${response.status}`);
  const archive = Buffer.from(await response.arrayBuffer());
  const digest = `sha512-${createHash("sha512").update(archive).digest("base64")}`;
  if (digest !== source.integrity) throw new Error(`${name} source failed its integrity check`);
  mkdirSync(directory, { recursive: true });
  writeFileSync(path.join(directory, "source.tgz"), archive);
  execFileSync("tar", ["-xzf", "source.tgz", source.file], { cwd: directory });
  return file;
}

async function loadQuran(): Promise<Ayah[]> {
  const [uthmaniFile, standardFile] = await Promise.all([sourceFile("uthmani"), sourceFile("standard")]);
  const uthmani = JSON.parse(readFileSync(uthmaniFile, "utf8")) as Array<{ surah: number; ayah: number; text: string }>;
  const standard = JSON.parse(readFileSync(standardFile, "utf8")) as Array<{ data: string }>;
  if (uthmani.length !== TOTAL_AYAHS || standard.length !== TOTAL_AYAHS) throw new Error("Expected 6236 ayahs in both texts");
  const basmalah = standard[0].data.trim();
  return uthmani.map((row, index) => {
    let text = standard[index].data.replace(/^\uFEFF/, "").trim();
    // This edition prefixes the basmalah to the first ayah of each surah.
    if (row.ayah === 1 && row.surah !== 1 && text.startsWith(basmalah)) text = text.slice(basmalah.length).trim();
    return { surah: row.surah, ayah: row.ayah, uthmani: row.text, standard: text };
  });
}

type Outcome = "accepted" | "corrected" | "held";

function main(quran: Ayah[]) {
  const surahLength = new Map<number, number>();
  for (const row of quran) surahLength.set(row.surah, row.ayah);

  /** One attempt, judged exactly as the server judges it: neighbours included. */
  const judge = (index: number, transcript: string): Outcome => {
    const { surah, ayah, uthmani } = quran[index];
    const totalAyahs = surahLength.get(surah)!;
    const result = followRecitation({
      position: createVerseFollowingPosition(surah, ayah),
      totalAyahs,
      alignment: assessRecitationTranscript(uthmani, transcript),
      previousAyahAlignment: ayah > 1 ? assessRecitationTranscript(quran[index - 1].uthmani, transcript) : null,
      nextAyahAlignment: ayah < totalAyahs ? assessRecitationTranscript(quran[index + 1].uthmani, transcript) : null,
    });
    if (result.reason === "ayah_completed" || result.reason === "surah_completed") return "accepted";
    return result.reason === "mistake_to_correct" ? "corrected" : "held";
  };

  const tally = () => ({ total: 0, accepted: 0, corrected: 0, held: 0 });
  const count = (into: ReturnType<typeof tally>, outcome: Outcome) => { into.total += 1; into[outcome] += 1; };
  const perfect = tally();
  const finalMissing = tally();
  const finalWrong = tally();
  const middleMissing = tally();
  const middleWrong = tally();
  let falseLiveInterruptions = 0;

  quran.forEach((row, index) => {
    count(perfect, judge(index, row.standard));
    const live = updateLiveQuranTracker({
      tracker: createLiveQuranTracker(row.surah, row.ayah),
      expectedArabic: row.uthmani,
      transcript: row.standard,
      stability: "final",
      sequence: 1,
    });
    if (live.omission) falseLiveInterruptions += 1;

    // Errors are planted in the Uthmani words themselves, so every other word
    // matches and only the planted one can stop the ayah.
    const words = tokenizeArabic(row.uthmani);
    const other = tokenizeArabic(quran[(index + 1) % quran.length].uthmani);
    const differs = (word: string, from: string) => normaliseArabicToken(word) !== normaliseArabicToken(from);
    if (words.length < 2) return;
    count(finalMissing, judge(index, words.slice(0, -1).join(" ")));
    const wrongFinal = other.find((word) => differs(word, words.at(-1)!));
    if (wrongFinal) count(finalWrong, judge(index, [...words.slice(0, -1), wrongFinal].join(" ")));
    if (words.length < 3) return;
    const middle = Math.floor(words.length / 2);
    count(middleMissing, judge(index, words.filter((_, at) => at !== middle).join(" ")));
    const wrongMiddle = other.find((word) => differs(word, words[middle]));
    if (wrongMiddle) count(middleWrong, judge(index, words.map((word, at) => (at === middle ? wrongMiddle : word)).join(" ")));
  });

  // Can a spelling rule make one Quran word pass for another? Compare every
  // distinct Uthmani word with every word, and every adjacent pair of words, of
  // the standard text. A hit is legitimate only when that spelling really is
  // how the standard text writes the word somewhere, established by position
  // alone and not by the rules under test.
  const vocabulary = new Set<string>();
  const pairs = new Set<string>();
  const written = new Map<string, Set<string>>();
  for (const row of quran) {
    const heard = tokenizeArabic(row.standard).map(normaliseArabicToken);
    heard.forEach((word, at) => {
      vocabulary.add(word);
      if (heard[at + 1]) pairs.add(`${word} ${heard[at + 1]}`);
    });
    const expected = tokenizeArabic(row.uthmani);
    let at = 0;
    const placed: Array<[string, string]> = [];
    for (const word of expected) {
      const split = heard.length - at > expected.length - placed.length && /^[وا]?يا$/.test(heard[at]) &&
        normaliseArabicToken(word) !== heard[at];
      placed.push([word, split ? `${heard[at]} ${heard[at + 1]}` : heard[at]]);
      at += split ? 2 : 1;
    }
    if (at !== heard.length) continue;
    for (const [word, spelling] of placed) written.set(word, (written.get(word) ?? new Set()).add(spelling));
  }
  const pairsByJoin = new Map<string, string[]>();
  for (const pair of Array.from(pairs)) {
    const joined = pair.replace(" ", "");
    pairsByJoin.set(joined, [...(pairsByJoin.get(joined) ?? []), pair]);
  }
  // The same word, which the Quran itself writes both ways: أَءِذَا / أَئِذَا and
  // أَءِنَّا / أَئِنَّا. Reviewed by hand; anything else is a failure.
  const sameWord = new Set(["ائذا", "ائنا"]);
  let alreadyAccepted = 0;
  const collisions: string[] = [];
  const joins: string[] = [];
  for (const [word, spellings] of Array.from(written)) {
    const own = normaliseArabicToken(word);
    const particle = detachedParticleOf(word);
    if (vocabulary.has(own) && !spellings.has(own)) alreadyAccepted += 1;
    for (const spelling of Array.from(new Set([own, ...standardSpellingsOf(word)]))) {
      if (spelling !== own && vocabulary.has(spelling) && !spellings.has(spelling) && !sameWord.has(spelling)) {
        collisions.push(`${word} accepts ${spelling} (written ${Array.from(spellings).join("، ")})`);
      }
      for (const pair of pairsByJoin.get(spelling) ?? []) {
        if (particle && pair.startsWith(`${particle} `) && !spellings.has(pair)) joins.push(`${word} accepts "${pair}"`);
      }
    }
  }

  const line = (label: string, t: ReturnType<typeof tally>) =>
    `${label.padEnd(34)}${String(t.total).padStart(6)}${String(t.accepted).padStart(10)}${String(t.corrected).padStart(11)}${String(t.held).padStart(7)}`;
  console.log(`${"".padEnd(34)}${"ayahs".padStart(6)}${"accepted".padStart(10)}${"corrected".padStart(11)}${"held".padStart(7)}`);
  console.log(line("Perfect recitation", perfect));
  console.log(line("Final word missing", finalMissing));
  console.log(line("Final word wrong", finalWrong));
  console.log(line("Middle word missing", middleMissing));
  console.log(line("Middle word wrong", middleWrong));
  console.log(`False live interruptions on perfect recitation: ${falseLiveInterruptions}`);
  console.log(`\nDistinct Uthmani words compared: ${written.size}, against ${vocabulary.size} standard spellings`);
  console.log(`Collisions from ignoring marks, unchanged by this check: ${alreadyAccepted}`);
  console.log(`New single-word collisions: ${collisions.length}`);
  collisions.forEach((entry) => console.log(`  ${entry}`));
  console.log(`New two-word collisions: ${joins.length}`);
  joins.forEach((entry) => console.log(`  ${entry}`));

  const failures = [
    perfect.accepted < LIMITS.minAccepted && "too few perfect recitations accepted",
    perfect.corrected > LIMITS.maxFalseCorrections && "too many false corrections",
    falseLiveInterruptions > 0 && "a perfect recitation was interrupted",
    [finalMissing, finalWrong, middleMissing, middleWrong].some((t) => t.accepted > 0) && "a planted mistake was accepted",
    collisions.length + joins.length > LIMITS.maxNewCollisions && "a spelling rule accepts a different Quran word",
  ].filter(Boolean);
  if (failures.length) {
    console.error(`\nFAILED: ${failures.join("; ")}`);
    process.exitCode = 1;
  } else console.log("\nAll limits hold.");
}

loadQuran().then(main).catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});

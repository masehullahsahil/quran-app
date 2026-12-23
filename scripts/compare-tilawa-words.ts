/**
 * Checks that Tilawa and this app number the words of every ayah the same way.
 *
 *   pnpm check:tilawa-words
 *
 * Two comparisons, over all 6,236 ayahs:
 *   1. Tilawa against the verse text the tutor counts words from. Any
 *      difference is one the shadow adapter must abstain on.
 *   2. Tilawa against Quran.com's word list, which the word recordings use.
 *      Every difference must be one `quranComWordPosition` maps.
 *
 * Reads Quran.com's public API and writes nothing. Exits non-zero on a
 * difference that is not handled. Run it when either source changes version.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { countQuranWords, quranComWordPosition } from "../client/src/shadow/tilawaAdapter";
import { tokenizeArabic } from "../server/recitation";

type Verse = { verse_key: string; text_uthmani: string; words: { char_type_name: string }[] };

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const reference = JSON.parse(
  readFileSync(path.join(root, "node_modules/@tilawa/core/assets/ref-v3.json"), "utf8"),
) as { ayahs: { s: number; a: number; w: string[] }[] };
const tilawa = new Map(reference.ayahs.map((ayah) => [`${ayah.s}:${ayah.a}`, ayah.w.length]));

async function versesOf(surah: number): Promise<Verse[]> {
  const verses: Verse[] = [];
  for (let page: number | null = 1; page;) {
    const url = `https://api.quran.com/api/v4/verses/by_chapter/${surah}?words=true&fields=text_uthmani&per_page=50&page=${page}`;
    const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`Quran.com answered ${response.status} for surah ${surah}`);
    const body = await response.json() as { verses: Verse[]; pagination: { next_page: number | null } };
    verses.push(...body.verses);
    page = body.pagination.next_page;
  }
  return verses;
}

let compared = 0;
const text: string[] = [];
const list: string[] = [];
const unhandled: string[] = [];
const surahs = Array.from({ length: 114 }, (_, index) => index + 1);
await Promise.all(Array.from({ length: 6 }, async () => {
  for (let surah = surahs.shift(); surah; surah = surahs.shift()) {
    for (const verse of await versesOf(surah)) {
      compared += 1;
      const ours = tokenizeArabic(verse.text_uthmani).length;
      const theirs = tilawa.get(verse.verse_key) ?? 0;
      const listed = verse.words.filter((word) => word.char_type_name === "word").length;
      if (countQuranWords(verse.text_uthmani) !== ours) unhandled.push(`${verse.verse_key}: browser and server count differently`);
      if (ours !== theirs) text.push(`${verse.verse_key}: tutor ${ours}, Tilawa ${theirs}`);
      if (listed !== theirs) list.push(`${verse.verse_key}: word list ${listed}, Tilawa ${theirs}`);
      const [s, a] = verse.verse_key.split(":").map(Number);
      if (quranComWordPosition(s, a, theirs) !== listed) unhandled.push(`${verse.verse_key}: word list not mapped`);
    }
  }
}));

console.log(`Compared ${compared} ayahs.`);
console.log(`Tutor's verse text and Tilawa differ in ${text.length}.`, text.join("; "));
console.log(`Quran.com's word list and Tilawa differ in ${list.length}.`, list.sort().join("; "));
if (compared !== 6236) unhandled.push(`expected 6236 ayahs, saw ${compared}`);
if (unhandled.length) {
  console.error("Not handled:\n" + unhandled.join("\n"));
  process.exitCode = 1;
}

/**
 * Which printed page and juz an ayah is on, and what is on each page.
 *
 * The page is always worked out from the ayah the learner is on. Nothing stores
 * a page of its own, so the pickers, the saved place, the audio and the tutor
 * cannot leave the reader on a page that does not hold the current ayah.
 */
import { AYAH_COUNTS, JUZ_STARTS, PAGE_STARTS } from "./mushafPageData";

export const PAGE_COUNT = PAGE_STARTS.length;
export const JUZ_COUNT = JUZ_STARTS.length;

export type PageSection = {
  surah: number;
  firstAyah: number;
  lastAyah: number;
};

export type MushafPage = {
  number: number;
  /** The same number twice unless a juz begins part-way down the page. */
  firstJuz: number;
  lastJuz: number;
  /** In reading order: one for each surah with an ayah on this page. */
  sections: PageSection[];
};

/** The last item that starts at or before this ayah, counted from 1. */
function holding(starts: readonly (readonly [number, number])[], surah: number, ayah: number): number {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    const [startSurah, startAyah] = starts[middle];
    if (startSurah < surah || (startSurah === surah && startAyah <= ayah)) low = middle;
    else high = middle - 1;
  }
  return low + 1;
}

export const pageOfAyah = (surah: number, ayah: number): number => holding(PAGE_STARTS, surah, ayah);
export const juzOfAyah = (surah: number, ayah: number): number => holding(JUZ_STARTS, surah, ayah);

/** Null outside 1 to 604. */
export function getMushafPage(number: number): MushafPage | null {
  const start = PAGE_STARTS[number - 1];
  if (!start) return null;
  const next = PAGE_STARTS[number];
  const sections: PageSection[] = [];
  for (let surah = start[0]; surah <= AYAH_COUNTS.length; surah += 1) {
    const firstAyah = surah === start[0] ? start[1] : 1;
    const endsHere = next !== undefined && next[0] === surah;
    const lastAyah = endsHere ? next[1] - 1 : AYAH_COUNTS[surah - 1];
    if (lastAyah >= firstAyah) sections.push({ surah, firstAyah, lastAyah });
    if (endsHere) break;
  }
  const last = sections[sections.length - 1];
  return {
    number,
    firstJuz: juzOfAyah(start[0], start[1]),
    lastJuz: juzOfAyah(last.surah, last.lastAyah),
    sections,
  };
}

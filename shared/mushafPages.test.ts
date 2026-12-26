import { describe, expect, it } from "vitest";
import { AYAH_COUNTS, JUZ_STARTS, PAGE_STARTS } from "./mushafPageData";
import { getMushafPage, JUZ_COUNT, juzOfAyah, PAGE_COUNT, pageOfAyah } from "./mushafPages";

describe("printed Mushaf pages", () => {
  it("has 604 pages, 30 juz and 6,236 ayahs", () => {
    expect([PAGE_COUNT, JUZ_COUNT, AYAH_COUNTS.length]).toEqual([604, 30, 114]);
    expect(AYAH_COUNTS.reduce((sum, count) => sum + count, 0)).toBe(6236);
  });

  it("puts every ayah of the Quran on exactly one page, in order", () => {
    const paged: string[] = [];
    for (let page = 1; page <= PAGE_COUNT; page += 1) {
      for (const { surah, firstAyah, lastAyah } of getMushafPage(page)!.sections) {
        for (let ayah = firstAyah; ayah <= lastAyah; ayah += 1) {
          paged.push(`${surah}:${ayah}`);
          if (pageOfAyah(surah, ayah) !== page) throw new Error(`${surah}:${ayah} is on page ${page}`);
        }
      }
    }
    const all = AYAH_COUNTS.flatMap((count, index) => Array.from({ length: count }, (_, ayah) => `${index + 1}:${ayah + 1}`));
    expect(paged).toEqual(all);
  });

  it("knows the first and last pages, and nothing beyond them", () => {
    expect(getMushafPage(1)).toEqual({ number: 1, firstJuz: 1, lastJuz: 1, sections: [{ surah: 1, firstAyah: 1, lastAyah: 7 }] });
    expect(getMushafPage(2)!.sections).toEqual([{ surah: 2, firstAyah: 1, lastAyah: 5 }]);
    expect(getMushafPage(604)!.sections).toEqual([
      { surah: 112, firstAyah: 1, lastAyah: 4 },
      { surah: 113, firstAyah: 1, lastAyah: 5 },
      { surah: 114, firstAyah: 1, lastAyah: 6 },
    ]);
    for (const outside of [0, 605, -1, 1.5]) expect(getMushafPage(outside)).toBeNull();
  });

  it("splits a page where one surah ends and the next begins", () => {
    // Al-Baqarah ends on page 49 and Aal-Imran begins on page 50.
    expect(pageOfAyah(2, 286)).toBe(49);
    expect(pageOfAyah(3, 1)).toBe(50);
    // An-Nisa ends and al-Ma'idah begins on the same page.
    expect(getMushafPage(106)!.sections).toEqual([
      { surah: 4, firstAyah: 176, lastAyah: 176 },
      { surah: 5, firstAyah: 1, lastAyah: 2 },
    ]);
  });

  it("finds the juz, and names both when one begins part-way down a page", () => {
    JUZ_STARTS.forEach(([surah, ayah], index) => expect(juzOfAyah(surah, ayah)).toBe(index + 1));
    expect(juzOfAyah(2, 141)).toBe(1);
    expect(juzOfAyah(2, 142)).toBe(2);
    expect(juzOfAyah(114, 6)).toBe(30);
    const shared = Array.from({ length: PAGE_COUNT }, (_, index) => getMushafPage(index + 1)!)
      .filter((page) => page.firstJuz !== page.lastJuz);
    expect(shared.length).toBeGreaterThan(0);
    for (const page of shared) {
      expect(page.lastJuz).toBe(page.firstJuz + 1);
      expect(JUZ_STARTS.some(([surah, ayah]) => surah === PAGE_STARTS[page.number - 1][0] && ayah === PAGE_STARTS[page.number - 1][1])).toBe(false);
    }
  });
});

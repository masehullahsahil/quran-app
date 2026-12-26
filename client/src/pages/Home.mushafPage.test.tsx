/**
 * @vitest-environment happy-dom
 *
 * The page-by-page reader in the real Home page: page edges, the pickers, the
 * tutor crossing a page, continuous scroll, and all five languages. Surahs are
 * made up to the real lengths so any page can be opened. The tutor is the real
 * server procedure; only what the evaluator heard is supplied.
 */
import React, { act } from "react";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SUPPORTED_LANGUAGE_CODES } from "@shared/languages";
import { loadLocale, type LocaleCode } from "@locales/index";
import en from "@locales/en";
import { READER_LAYOUT_KEY } from "@/lib/readerLayout";
import { SAVED_PLACE_KEY } from "@/lib/savedPlace";
import { applyTrustedTutorRecitation, getTrustedTutorSession, resetLiveTutorSessionsForTests, tutorRouter } from "../../../server/tutorRouter";

const mocks = vi.hoisted(() => ({ tutorStart: vi.fn(), tutorTurn: vi.fn(), evaluate: vi.fn(), loading: new Set<number>(), failing: new Set<number>() }));

/** Marks and spaces that must come through untouched. */
const arabicOf = (surah: number, ayah: number) => `ءَايَةٌۭ ۛ ${surah}:${ayah} ٱلْكِتَـٰبُ`;

vi.mock("@/lib/trpc", async () => {
  const { AYAH_COUNTS } = await import("@shared/mushafPageData");
  const surahs = AYAH_COUNTS.map((versesCount, index) => ({
    number: index + 1, nameSimple: `Surah-${index + 1}`, nameArabic: `سورة ${index + 1}`, translatedName: "", versesCount,
    revelationPlace: "makkah", bismillahPre: index !== 0 && index !== 8,
  }));
  const contents = new Map<number, unknown>();
  const contentOf = (surah: number) => {
    if (!contents.has(surah)) contents.set(surah, {
      surah: surahs[surah - 1], reciterId: 7, translationId: 131, wordAudioSource: null,
      ayahs: Array.from({ length: AYAH_COUNTS[surah - 1] }, (_, index) => ({
        number: index + 1, verseKey: `${surah}:${index + 1}`, arabic: `ءَايَةٌۭ ۛ ${surah}:${index + 1} ٱلْكِتَـٰبُ`,
        translation: null, transliteration: null, audioUrl: `https://audio.example/${surah}-${index + 1}.mp3`, wordAudio: [],
      })),
    });
    return contents.get(surah);
  };
  const state = (data: unknown, extra = {}) => ({ data, isSuccess: data !== undefined, isPending: data === undefined, isLoading: false, isError: false, error: null, refetch: vi.fn(), ...extra });
  const index = state({ surahs, juzs: [], reciters: [{ id: 7, name: "Test Reciter", style: null, available: true }], translations: [{ id: 131, authorName: "Test", languageName: "english" }] });
  const mutation = (mutateAsync = vi.fn()) => ({ mutateAsync, mutate: vi.fn(), isPending: false, reset: vi.fn() });
  const empty = () => ({ ...state(undefined), isPending: false });
  return {
    trpc: {
      useUtils: () => ({ auth: { me: { setData: vi.fn(), invalidate: vi.fn() } } }),
      quran: {
        index: { useQuery: () => index },
        surah: { useQuery: ({ surah }: { surah: number }) => (
          mocks.failing.has(surah) ? state(undefined, { isPending: false, isError: true, error: { message: "offline" } })
            : state(mocks.loading.has(surah) ? undefined : contentOf(surah))
        ) },
      },
      auth: { me: { useQuery: empty }, logout: { useMutation: () => mutation() } },
      recitation: {
        evaluate: { useMutation: () => mutation() },
        evaluateWithTutor: { useMutation: () => mutation(mocks.evaluate) },
        ingestChunk: { useMutation: () => mutation() },
      },
      tutor: { start: { useMutation: () => mutation(mocks.tutorStart) }, turn: { useMutation: () => mutation(mocks.tutorTurn) } },
      learner: {
        syncProgress: { useMutation: () => mutation() }, syncQaidaProgress: { useMutation: () => mutation() },
        recordMemorizationAttempt: { useMutation: () => mutation() }, getReviewQueue: { useQuery: empty },
      },
    },
  };
});

import Home from "./Home";
import { LocaleProvider } from "@/contexts/LocaleContext";

const tutorCaller = tutorRouter.createCaller({} as never);
let container: HTMLDivElement;
let root: Root;
let scrolled: Element[] = [];

class FakeRecorder {
  state = "inactive";
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  start() { this.state = "recording"; }
  stop() {
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob(["x"], { type: "audio/webm" }) });
    this.onstop?.();
  }
}

beforeAll(async () => {
  for (const code of SUPPORTED_LANGUAGE_CODES) await loadLocale(code);
});

beforeEach(() => {
  window.localStorage.clear();
  resetLiveTutorSessionsForTests();
  mocks.loading.clear();
  mocks.failing.clear();
  scrolled = [];
  mocks.tutorStart.mockReset().mockImplementation((input: never) => tutorCaller.start(input));
  mocks.tutorTurn.mockReset().mockImplementation((input: never) => tutorCaller.turn(input));
  mocks.evaluate.mockReset();
  Object.defineProperty(window, "MediaRecorder", { value: FakeRecorder, configurable: true, writable: true });
  Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia: async () => ({ getTracks: () => [{ stop: () => {} }] }) }, configurable: true, writable: true });
  for (const method of ["play", "pause", "load"] as const) {
    Object.defineProperty(HTMLMediaElement.prototype, method, { configurable: true, writable: true, value: () => Promise.resolve() });
  }
  window.HTMLElement.prototype.scrollIntoView = function scrollIntoView(this: HTMLElement) { scrolled.push(this); };
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

async function settle(turns = 3) {
  for (let turn = 0; turn < turns; turn += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
}
async function mount(at?: { surah: number; ayah: number }) {
  await act(async () => { root.render(<LocaleProvider><Home /></LocaleProvider>); });
  await settle();
  if (at) await goTo(at.surah, at.ayah);
}
async function click(node: Element | null | undefined) {
  if (!node) throw new Error("nothing to click");
  await act(async () => { (node as HTMLElement).click(); });
  await settle();
}
/** Through the saved place, which can name any ayah. */
async function goTo(surah: number, ayah: number) {
  window.localStorage.setItem(SAVED_PLACE_KEY, JSON.stringify({ surah, ayah, savedAt: "2026-12-24T00:00:00.000Z" }));
  act(() => root.unmount());
  root = createRoot(container);
  await act(async () => { root.render(<LocaleProvider><Home /></LocaleProvider>); });
  await settle();
  await click(container.querySelector(".saved-place button"));
}
async function choose(select: HTMLSelectElement, value: string) {
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await settle();
}

const heading = () => container.querySelector(".mushaf-header h2")?.textContent;
const shown = () => Array.from(container.querySelectorAll(".quran-ayah")).map((node) => node.textContent!.match(/\d+:\d+/)![0]);
const current = () => Array.from(container.querySelectorAll('.quran-ayah[aria-pressed="true"]')).map((node) => node.textContent!.match(/\d+:\d+/)![0]);
const next = () => container.querySelectorAll<HTMLButtonElement>(".mushaf-next");
const previous = () => container.querySelectorAll<HTMLButtonElement>(".mushaf-previous");
const button = (label: string) => Array.from(container.querySelectorAll("button")).find((node) => node.textContent?.includes(label));

describe("one printed page at a time", () => {
  it("opens on page 1, by default, with its ayahs and nothing else", async () => {
    await mount();
    expect(heading()).toBe("Page 1 of 604");
    expect(shown()).toEqual(["1:1", "1:2", "1:3", "1:4", "1:5", "1:6", "1:7"]);
    expect(current()).toEqual(["1:1"]);
    expect(Array.from(previous(), (node) => node.disabled)).toEqual([true, true]);
  });

  it("turns forward and back, onto the first ayah of the page", async () => {
    await mount();
    await click(next()[0]);
    expect(heading()).toBe("Page 2 of 604");
    expect(shown()).toEqual(["2:1", "2:2", "2:3", "2:4", "2:5"]);
    expect(current()).toEqual(["2:1"]);
    await click(next()[1]);
    expect(current()).toEqual(["2:6"]);
    await click(previous()[1]);
    expect(heading()).toBe("Page 2 of 604");
  });

  it("stops at page 604", async () => {
    await mount({ surah: 114, ayah: 6 });
    expect(heading()).toBe("Page 604 of 604");
    expect(Array.from(next(), (node) => node.disabled)).toEqual([true, true]);
    expect(Array.from(previous(), (node) => node.disabled)).toEqual([false, false]);
  });

  it("shows every surah on the page, each with its name and basmala", async () => {
    await mount({ surah: 113, ayah: 2 });
    expect(shown()).toHaveLength(15);
    expect(current()).toEqual(["113:2"]);
    expect(Array.from(container.querySelectorAll(".mushaf-surah-name"), (node) => node.textContent)).toEqual(["سورة 112", "سورة 113", "سورة 114"]);
    expect(container.querySelectorAll(".basmala")).toHaveLength(3);
    expect(Array.from(container.querySelectorAll(".mushaf-range bdi"), (node) => node.textContent)).toEqual(["Surah-112 1–4", "Surah-113 1–5", "Surah-114 1–6"]);
  });

  it("gives at-Tawbah its name and no basmala", async () => {
    await mount({ surah: 9, ayah: 1 });
    expect(container.querySelector(".mushaf-surah-name")?.textContent).toBe("سورة 9");
    expect(container.querySelector(".basmala")).toBeNull();
  });

  it("selects an ayah of the page's other surah without leaving the page", async () => {
    await mount({ surah: 113, ayah: 2 });
    await click(Array.from(container.querySelectorAll(".quran-ayah")).at(-1));
    expect(current()).toEqual(["114:6"]);
    expect(heading()).toBe("Page 604 of 604");
  });

  it("names both juz when one begins part-way down", async () => {
    await mount({ surah: 5, ayah: 82 });
    expect(container.querySelector(".mushaf-juz")?.textContent).toMatch(/^Juz’ \u20666–7\u2069$/);
  });

  it("shows the Arabic exactly as the data has it", async () => {
    await mount();
    expect(container.querySelector(".quran-ayah")?.textContent).toBe(`${arabicOf(1, 1)} 1`);
  });

  it("keeps the page when one of its surahs is loading or fails", async () => {
    mocks.loading.add(113);
    mocks.failing.add(114);
    await mount({ surah: 112, ayah: 1 });
    expect(heading()).toBe("Page 604 of 604");
    expect(shown()).toEqual(["112:1", "112:2", "112:3", "112:4"]);
    expect(container.querySelector('.mushaf-text [role="status"]')).toBeTruthy();
    expect(container.querySelector('.mushaf-text [role="alert"] button')).toBeTruthy();
  });
});

describe("the page follows the ayah", () => {
  it("lands on the page holding a chosen juz", async () => {
    await mount();
    await choose(container.querySelector<HTMLSelectElement>(".crumbs select")!, "2");
    expect(current()).toEqual(["2:142"]);
    expect(heading()).toBe("Page 22 of 604");
    expect(container.querySelector<HTMLSelectElement>(".crumbs select")!.value).toBe("2");
    await choose(container.querySelector<HTMLSelectElement>(".crumbs select")!, "30");
    expect(heading()).toBe("Page 582 of 604");
  });

  it("lands on the page holding a chosen surah, even part-way down it", async () => {
    await mount();
    await click(container.querySelector(".surah-trigger"));
    const option = Array.from(document.querySelectorAll('[role="option"]')).find((node) => node.textContent?.includes("Surah-5 "));
    await click(option);
    expect(heading()).toBe("Page 106 of 604");
    expect(shown()).toEqual(["4:176", "5:1", "5:2"]);
    expect(current()).toEqual(["5:1"]);
  });

  it("lands on the page holding the saved ayah", async () => {
    await mount({ surah: 2, ayah: 255 });
    expect(heading()).toBe("Page 42 of 604");
    expect(current()).toEqual(["2:255"]);
  });

  it("turns the page when the next ayah is on it", async () => {
    await mount({ surah: 2, ayah: 5 });
    expect(heading()).toBe("Page 2 of 604");
    await click(container.querySelector(".reader-playback .is-next"));
    expect(heading()).toBe("Page 3 of 604");
    expect(current()).toEqual(["2:6"]);
  });

  it("follows the live tutor from one page to the next", async () => {
    mocks.evaluate.mockImplementation(async (input: { session: { sessionId: string; revision: number }; attempt: { attemptScope: "ayah" } }) => {
      const lookup = await getTrustedTutorSession(input.session);
      if (lookup.status !== "current") return { recitation: null, tutor: lookup.handoff };
      const { surah, ayah } = lookup.session;
      const recitation = {
        reviewStatus: "reviewed", wordReviewAvailable: true, transcript: "", matchedCount: 3, totalWords: 3, score: 100,
        attemptScope: "ayah", recitationScoreScope: "ayah", corrections: [], encouragement: "", nextStep: "", spokenGuidance: "", note: "",
        reviewMessage: null, reviewMessageCode: null, correctionSession: null, focusedWordResult: null,
        quranAwareReview: { status: "not_configured", provider: null, confidence: null, summary: null, findings: [] },
        verseFollowing: {
          currentSurah: surah, currentAyah: ayah + 1, expectedWordIndex: 1, lastCompletedAyah: ayah, state: "following", attemptsOnCurrentAyah: 1,
          evidence: "strong", shouldAdvance: true, nextAyah: ayah + 2, correctionFocus: null, reason: "ayah_completed", totalAyahs: 286,
        },
      } as unknown as Parameters<typeof applyTrustedTutorRecitation>[1]["result"];
      return { recitation, tutor: await applyTrustedTutorRecitation(input.session, { surah, ayah, result: recitation }) };
    });
    await mount({ surah: 2, ayah: 5 });
    await click(button(en.strings["mode.study"]!));
    const page = () => container.querySelector(".controls-page")?.textContent;
    expect(page()).toContain("Page 2 of 604");
    const started = mocks.tutorStart.mock.calls.length;

    await click(button(en.strings["tutor.doStart"]!));
    await click(button(en.strings["tutor.doDone"]!));
    await settle(4);

    expect(mocks.evaluate).toHaveBeenCalledTimes(1);
    expect(container.querySelector(".study-arabic")?.textContent).toBe(arabicOf(2, 6));
    expect(page()).toContain("Page 3 of 604");
    // The same lesson carried on: crossing a page starts no new one.
    expect(mocks.tutorStart.mock.calls.length).toBe(started);
    await click(Array.from(container.querySelectorAll(".mode-tab")).find((tab) => tab.textContent?.startsWith(en.strings["mode.read"]!)));
    expect(heading()).toBe("Page 3 of 604");
    expect(current()).toEqual(["2:6"]);
  });
});

describe("continuous scroll", () => {
  const toggle = () => container.querySelector<HTMLInputElement>(".reader-layout-toggle input")!;

  it("is off at first, shows the whole surah when on, and keeps the ayah both ways", async () => {
    await mount({ surah: 2, ayah: 255 });
    expect(toggle().checked).toBe(false);
    await click(toggle());
    expect(container.querySelector(".mushaf-page")).toBeNull();
    expect(shown()).toHaveLength(286);
    expect(current()).toEqual(["2:255"]);
    expect(scrolled.at(-1)?.textContent).toContain("2:255");
    await click(toggle());
    expect(heading()).toBe("Page 42 of 604");
    expect(current()).toEqual(["2:255"]);
  });

  it("is remembered", async () => {
    await mount();
    await click(toggle());
    expect(window.localStorage.getItem(READER_LAYOUT_KEY)).toBe("scroll");
    act(() => root.unmount());
    root = createRoot(container);
    await mount();
    expect(toggle().checked).toBe(true);
    expect(container.querySelector(".mushaf-page")).toBeNull();
  });
});

describe("for everyone", () => {
  it("moves focus to the new page's heading when the learner turns it, and not when audio does", async () => {
    await mount({ surah: 2, ayah: 5 });
    await click(container.querySelector(".reader-playback .is-next"));
    expect(document.activeElement?.className).not.toBe("mushaf-header");
    // The next page's surah is not loaded yet: the reader must stay in place.
    mocks.loading.add(3);
    await goTo(2, 286);
    await click(next()[1]);
    expect(heading()).toBe("Page 50 of 604");
    expect(document.activeElement?.className).toBe("mushaf-header");
  });

  it("scrolls back to the top of the page only when it is out of sight", async () => {
    await mount();
    scrolled = [];
    await click(next()[0]);
    expect(scrolled).toEqual([]);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ top: -400 } as DOMRect);
    await click(next()[1]);
    expect(scrolled.map((node) => node.className)).toEqual(["mushaf-header"]);
  });

  it("does not have a screen reader read out the whole page", async () => {
    await mount();
    expect(container.querySelector(".mushaf-text")?.getAttribute("aria-live")).toBe("off");
    expect(container.querySelector(".mushaf-text .mushaf-header")).toBeNull();
  });

  it.each(SUPPORTED_LANGUAGE_CODES)("speaks %s, and leaves the Arabic alone", async (code: LocaleCode) => {
    window.localStorage.setItem("miqra-locale", code);
    await mount();
    await settle();
    const { t } = await loadLocale(code);
    expect(document.documentElement.lang).toBe(code);
    expect(heading()).toBe(t("reader.pageNumber", { page: 1, total: 604 }));
    expect(next()[0].textContent).toContain(t("reader.nextPage"));
    expect(container.querySelector(".reader-layout-toggle")?.textContent).toContain(t("reader.continuousScroll"));
    expect(container.querySelector(".quran-ayah")?.textContent).toBe(`${arabicOf(1, 1)} 1`);
    const links = Array.from(container.querySelectorAll<HTMLAnchorElement>(".source-credits a"));
    expect(links.map((link) => link.getAttribute("href"))).toEqual(["https://quran.foundation", "https://tanzil.net", "https://creativecommons.org/licenses/by/3.0/"]);
    expect(links[0].textContent).toContain("Quran Foundation");
    expect(links[1].textContent).toContain("Tanzil Project");
  });
});

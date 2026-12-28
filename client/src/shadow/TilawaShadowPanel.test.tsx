/** @vitest-environment happy-dom */
import React, { act } from "react";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import TilawaShadowPanel from "./TilawaShadowPanel";
import type { Hear } from "./muaalemLive";
import type { ShadowWorker } from "./shadowController";
import { createShadowTap, type ShadowAudioSource, type ShadowTap } from "./shadowTap";
import type { TilawaRequest, TilawaResponse } from "./tilawa.worker";

class FakeWorker implements ShadowWorker {
  onmessage: ((message: MessageEvent<TilawaResponse>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  got: TilawaRequest[] = [];
  terminated = false;
  postMessage(message: TilawaRequest) { this.got.push(message); }
  terminate() { this.terminated = true; }
  say(data: TilawaResponse) { act(() => this.onmessage?.({ data } as MessageEvent<TilawaResponse>)); }
  types() { return this.got.map((message) => message.type); }
  heardSamples() {
    return this.got.flatMap((message) => (message.type === "audio" ? Array.from(message.samples) : []));
  }
}

const AYAH = "ٱلْحَمْدُ لِلَّهِ رَبِّ ٱلْعَـٰلَمِينَ";
const RATE = 1_000;
const audio = { context: { sampleRate: RATE }, source: {} } as unknown as ShadowAudioSource;
const ready = (words = 4): TilawaResponse =>
  ({ type: "ready", loadMs: 1_500, model: "lite", fromCache: false, wordCounts: { "1:2": words } });
const omitted = (state: "suspected" | "confirmed"): TilawaResponse => ({
  type: "event", turnId: "t1",
  event: { type: "checker", id: "e", state, errorClass: "omitted_word", location: { surah: 1, ayah: 2, word: 3 }, timeMs: 1 },
});
const reviewed = { reason: "ayah_completed", expectedWordIndex: 1, correctionFocus: null } as const;

let container: HTMLDivElement;
let root: Root;
let tap: ShadowTap;
let workers: FakeWorker[];
let microphone: ((samples: Float32Array) => void) | null;
let detached: number;
let attach: () => Promise<() => void>;
let muaalem: { available: () => Promise<boolean>; hear: Hear };

beforeEach(() => {
  container = document.createElement("div");
  root = createRoot(container);
  tap = createShadowTap();
  workers = [];
  microphone = null;
  detached = 0;
  attach = () => Promise.resolve(() => { detached += 1; });
  muaalem = { available: () => Promise.resolve(false), hear: () => Promise.reject(new Error("not asked for")) };
});
afterEach(() => { act(() => root.unmount()); vi.restoreAllMocks(); });

const runtime = (supported = true) => ({
  supported,
  createWorker: () => { const worker = new FakeWorker(); workers.push(worker); return worker; },
  attachPcm: (_audio: ShadowAudioSource, onSamples: (samples: Float32Array) => void) => { microphone = onSamples; return attach(); },
});
async function render(tutorOpen: boolean, options = runtime()) {
  await act(async () => {
    root.render(<TilawaShadowPanel tap={tap} tutorOpen={tutorOpen} surah={1} ayah={2} arabic={AYAH} fromWord={1} runtime={options} muaalem={muaalem} />);
  });
}
const text = () => container.textContent ?? "";
const emit = (event: Parameters<ShadowTap["emit"]>[0]) => act(async () => { tap.emit(event); });
const opened = (scope: "ayah" | "word" = "ayah") => emit({ type: "turn-opened", turnId: "t1", scope, audio });
const hear = (value: number, count: number) => microphone!(new Float32Array(count).fill(value));

describe("the staff-only shadow", () => {
  it("fetches nothing until the tutor starts", async () => {
    await render(false);
    expect(workers).toHaveLength(0);
    await render(true);
    expect(workers).toHaveLength(1);
    expect(workers[0].got).toEqual([{ type: "load", pronunciation: false }]);
  });

  it("compares a turn, and shows a confirmed mistake beside the tutor's answer", async () => {
    await render(true);
    const [worker] = workers;
    worker.say(ready());
    await opened();
    await emit({ type: "turn-armed", turnId: "t1", replayMs: 0 });
    worker.say(omitted("confirmed"));
    await emit({ type: "turn-closed", turnId: "t1", submitted: true });
    worker.say({ type: "ended", turnId: "t1", audioMs: 1_000, computeMs: 250 });
    expect(container.querySelectorAll("li")).toHaveLength(0);
    await emit({ type: "reviewed", turnId: "t1", following: reviewed });
    expect(text()).toContain("only Tilawa found a mistake");
    expect(text()).toContain("missing word 3");
    expect(text()).toContain("load 0.25");
    expect(detached).toBe(1);
  });

  it("does not show a suspected mistake as one", async () => {
    await render(true);
    workers[0].say(ready());
    await opened();
    workers[0].say(omitted("suspected"));
    await emit({ type: "turn-closed", turnId: "t1", submitted: true });
    await emit({ type: "reviewed", turnId: "t1", following: reviewed });
    workers[0].say({ type: "ended", turnId: "t1", audioMs: 1_000, computeMs: 250 });
    expect(container.querySelectorAll("li")).toHaveLength(1);
    expect(text()).not.toContain("missing word");
  });

  it("holds back the app's own voice: only sound from when the learner may speak is sent", async () => {
    await render(true);
    workers[0].say(ready());
    await opened();
    hear(1, 1_000); // the teacher, still echoing
    hear(2, 300);
    expect(workers[0].heardSamples()).toEqual([]);
    await emit({ type: "turn-armed", turnId: "t1", replayMs: 100 });
    hear(3, 50);
    // 100 ms the detector gave back, 200 ms before it, then live sound.
    expect(workers[0].heardSamples()).toEqual([...Array(300).fill(2), ...Array(50).fill(3)]);
    await emit({ type: "turn-closed", turnId: "t1", submitted: true });
    hear(4, 50);
    expect(workers[0].heardSamples()).not.toContain(4);
  });

  it("compares a turn that began while the model was loading", async () => {
    await render(true);
    await opened();
    expect(workers[0].types()).toEqual(["load", "start"]);
    workers[0].say(ready());
    await emit({ type: "turn-closed", turnId: "t1", submitted: true });
    await emit({ type: "reviewed", turnId: "t1", following: reviewed });
    workers[0].say({ type: "ended", turnId: "t1", audioMs: 1, computeMs: 1 });
    expect(container.querySelectorAll("li")).toHaveLength(1);
  });

  it("leaves one-word turns out", async () => {
    await render(true);
    workers[0].say(ready());
    await opened("word");
    expect(workers[0].types()).toEqual(["load"]);
    expect(microphone).toBeNull();
  });

  it("gives no answer for an ayah whose words are numbered differently", async () => {
    await render(true);
    await opened();
    workers[0].say(ready(5));
    workers[0].say(omitted("confirmed"));
    await emit({ type: "turn-closed", turnId: "t1", submitted: true });
    await emit({ type: "reviewed", turnId: "t1", following: reviewed });
    workers[0].say({ type: "ended", turnId: "t1", audioMs: 1, computeMs: 1 });
    expect(text()).toContain("no answer (word counts differ)");
    expect(text()).toContain("not compared");
  });

  it("scores a take against what staff said it would be", async () => {
    await render(true);
    workers[0].say(ready());
    const select = container.querySelector("select")!;
    await act(async () => { select.value = "clean"; select.dispatchEvent(new Event("change", { bubbles: true })); });
    await opened();
    workers[0].say(omitted("confirmed"));
    await emit({ type: "turn-closed", turnId: "t1", submitted: true });
    await emit({ type: "reviewed", turnId: "t1", following: reviewed });
    workers[0].say({ type: "ended", turnId: "t1", audioMs: 1, computeMs: 1 });
    expect(text()).toContain("Marked takes: 1 of 16. False corrections on 1 clean: Tilawa 1, tutor 0.");
    // Used once, so the next take is not marked by accident.
    expect(container.querySelector("select")!.value).toBe("");
  });
});

describe("marking a planted mistake", () => {
  const change = (element: HTMLSelectElement | HTMLInputElement, value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!.set!.call(element, value);
    element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });

  it("asks for the word instead of assuming the first, and scores the take once it is given", async () => {
    await render(true);
    workers[0].say(ready());
    await change(container.querySelector("select")!, "planted");
    expect(container.querySelector<HTMLInputElement>("input[type=number]")!.value).toBe("");
    await opened();
    workers[0].say(omitted("confirmed"));
    await emit({ type: "turn-closed", turnId: "t1", submitted: true });
    await emit({ type: "reviewed", turnId: "t1", following: reviewed });
    workers[0].say({ type: "ended", turnId: "t1", audioMs: 1, computeMs: 1 });
    expect(text()).toContain("Caught of 0 planted: Tilawa 0, tutor 0.");
    expect(text()).toContain("1 planted take needs its word number below before it counts.");
    await change(container.querySelector<HTMLInputElement>("li input[type=number]")!, "3");
    expect(text()).toContain("Caught of 1 planted: Tilawa 1, tutor 0.");
    expect(text()).not.toContain("needs its word number");
  });
});

describe("letters and tajweed rules, for staff", () => {
  const sites = { makhraj: [1, 2, 3, 4], vowels: [1, 2, 3, 4], shaddah: [2, 3], madd: [4], ghunnah: [], qalqalah: [3], "heavy-light": [1, 2, 3, 4], maddIfStopped: [] };
  const heardAll: TilawaResponse = {
    type: "event", turnId: "t1", event: { type: "position", state: "locked", word: { surah: 1, ayah: 2, word: 4 }, timeMs: 1 },
  };
  const shaddahFlag: TilawaResponse = {
    type: "event", turnId: "t1",
    event: { type: "checker", id: "s", state: "confirmed", errorClass: "missing_shadda", location: { surah: 1, ayah: 2, word: 3 }, timeMs: 1 },
  };
  const change = (element: HTMLSelectElement | HTMLInputElement, value: string) => act(async () => {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!.set!;
    setter.call(element, value);
    element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
  async function take(withRules: boolean) {
    await render(false);
    if (withRules) await act(async () => { container.querySelector<HTMLInputElement>("input[type=checkbox]")!.click(); });
    await render(true);
    workers[0].say(ready());
    await opened();
    if (withRules) workers[0].say({ type: "rule-sites", turnId: "t1", sites });
    await emit({ type: "turn-armed", turnId: "t1", replayMs: 0 });
  }
  async function finish() {
    await emit({ type: "turn-closed", turnId: "t1", submitted: true });
    await emit({ type: "reviewed", turnId: "t1", following: reviewed });
    workers[0].say({ type: "ended", turnId: "t1", audioMs: 1, computeMs: 1 });
  }

  it("scores a mistake planted in one rule by itself, and not as a word mistake", async () => {
    await take(true);
    expect(workers[0].got[0]).toEqual({ type: "load", pronunciation: true });
    await change(container.querySelector("select")!, "planted");
    await change(container.querySelector<HTMLInputElement>("input[type=number]")!, "3");
    await change(container.querySelectorAll("select")[1], "shaddah");
    workers[0].say(heardAll);
    workers[0].say(shaddahFlag);
    await finish();
    expect(text()).toMatch(/shaddah word 3 \d+\.\d s, 1 words later/);
    const line = Array.from(container.querySelectorAll("tr")).find((tr) => tr.textContent?.startsWith("shaddah"))!;
    expect(line.textContent).toBe("shaddah1 of 10 of 01");
    expect(container.querySelector("caption")!.textContent).toContain("never for learners");
    // Neither side made a word mistake, so the 16-take score does not move.
    expect(text()).toContain("Marked takes: 0 of 16");
    expect(text()).toContain("Tilawa: completed");
  });

  it("asks Muaalem only when staff tick it, and scores it on the same marked take", async () => {
    const heard: { ended: boolean; samples: number }[] = [];
    muaalem = {
      available: () => Promise.resolve(true),
      hear: async (input) => {
        heard.push({ ended: input.ended, samples: atob(input.pcm16Base64).length / 2 });
        return {
          totalWords: 4, heardMs: 0, computeMs: 200, words: [{ word: 3, startMs: 0, endMs: 1 }, { word: 4, startMs: 1, endMs: 2 }],
          answers: input.ended ? [{ rule: "shaddah", word: 3, right: false }, { rule: "shaddah", word: 4, right: true }] : [],
        };
      },
    };
    await render(false);
    const boxes = () => container.querySelectorAll<HTMLInputElement>("input[type=checkbox]");
    expect(boxes()).toHaveLength(1);
    await act(async () => { boxes()[0].click(); });
    await act(async () => { boxes()[1].click(); });
    expect(text()).toContain("sends your recitation to our test server");
    await render(true);
    workers[0].say(ready());
    await opened();
    workers[0].say({ type: "rule-sites", turnId: "t1", sites });
    hear(1, 1_000); // the teacher, never sent
    expect(heard).toEqual([]);
    await emit({ type: "turn-armed", turnId: "t1", replayMs: 0 });
    hear(1, 600);
    expect(heard).toHaveLength(1);
    // The part held back before the learner's turn is only the 200 ms lead-in.
    expect(heard[0].samples).toBeLessThan(0.85 * 16_000);
    await change(container.querySelector("select")!, "planted");
    await change(container.querySelector<HTMLInputElement>("input[type=number]")!, "3");
    await change(container.querySelectorAll("select")[1], "shaddah");
    workers[0].say(heardAll);
    await finish();
    const [tilawa, theirs] = Array.from(container.querySelectorAll("table"));
    const line = (table: Element, rule: string) => Array.from(table.querySelectorAll("tr")).find((tr) => tr.textContent?.startsWith(rule))!.textContent;
    expect(line(tilawa, "shaddah")).toBe("shaddah0 of 10 of 0none");
    expect(line(theirs, "shaddah")).toBe("shaddah1 of 10 of 01");
    expect(line(theirs, "heavy-light")).toContain("not asked of Muaalem");
    expect(text()).toContain("server 0.2 s");
  });

  it("stops sending the take being recited when staff untick Muaalem", async () => {
    const heard: { turnId: string; ended: boolean; dropped?: boolean; samples: number }[] = [];
    muaalem = {
      available: () => Promise.resolve(true),
      hear: async (input) => {
        heard.push({ turnId: input.turnId, ended: input.ended, dropped: input.dropped, samples: atob(input.pcm16Base64).length / 2 });
        return { totalWords: 4, heardMs: 0, computeMs: 1, words: [], answers: [] };
      },
    };
    await render(false);
    const boxes = () => container.querySelectorAll<HTMLInputElement>("input[type=checkbox]");
    for (const box of [0, 1]) await act(async () => { boxes()[box].click(); });
    await render(true);
    workers[0].say(ready());
    await opened();
    await emit({ type: "turn-armed", turnId: "t1", replayMs: 0 });
    hear(1, 600);
    expect(heard).toHaveLength(1);
    const tilawaHad = workers[0].heardSamples().length;

    await act(async () => { boxes()[0].click(); });
    hear(1, 2_000);
    await finish();
    expect(heard.slice(1)).toEqual([{ turnId: "t1", ended: false, dropped: true, samples: 0 }]);
    // The comparison that stays on the phone carries on.
    expect(workers[0].heardSamples().length).toBe(tilawaHad + 2_000);
    expect(container.querySelectorAll("li")).toHaveLength(1);
    expect(text()).toContain("Muaalem: no answer");
  });

  it("says so when Muaalem fails, and the rest of the row still appears", async () => {
    muaalem = { available: () => Promise.resolve(true), hear: () => Promise.reject(new Error("502")) };
    await render(false);
    for (const box of [0, 1]) await act(async () => { container.querySelectorAll<HTMLInputElement>("input[type=checkbox]")[box].click(); });
    await render(true);
    workers[0].say(ready());
    await opened();
    await finish();
    expect(container.querySelectorAll("li")).toHaveLength(1);
    expect(text()).toContain("Muaalem: no answer");
  });

  it("shows no rules at all unless they were asked for", async () => {
    await take(false);
    await change(container.querySelector("select")!, "planted");
    expect(container.querySelectorAll("select")).toHaveLength(1);
    workers[0].say(shaddahFlag);
    await finish();
    expect(container.querySelector("table")).toBeNull();
    expect(text()).not.toContain("rules:");
  });
});

describe("which take a mark belongs to", () => {
  const mark = (value: string) => act(async () => {
    const select = container.querySelector("select")!;
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const next = () => container.querySelector("select")!.value;
  const rowMark = () => container.querySelector<HTMLSelectElement>("li select")!.value;
  const ended: TilawaResponse = { type: "ended", turnId: "t1", audioMs: 1, computeMs: 1 };

  it("keeps a mark made while the last take is checked for the next one", async () => {
    await render(true);
    workers[0].say(ready());
    await opened();
    await mark("clean");
    await emit({ type: "turn-closed", turnId: "t1", submitted: true });
    await mark("planted");
    workers[0].say(ended);
    await emit({ type: "reviewed", turnId: "t1", following: reviewed });
    expect(rowMark()).toBe("clean");
    expect(next()).toBe("planted");
  });

  it("does not spend it on an abandoned turn", async () => {
    await render(true);
    workers[0].say(ready());
    await opened();
    await mark("clean");
    await emit({ type: "turn-closed", turnId: "t1", submitted: false });
    expect(next()).toBe("clean");
  });

  it("gives it to a take the tutor interrupted", async () => {
    await render(true);
    workers[0].say(ready());
    await opened();
    await mark("planted");
    await emit({ type: "turn-closed", turnId: "t1", submitted: false });
    await emit({ type: "interrupted", turnId: "t1", omission: { targetWordIndex: 3 } });
    workers[0].say(ended);
    expect(rowMark()).toBe("planted");
    expect(next()).toBe("");
  });
});

describe("when Tilawa cannot run", () => {
  it("says so in an unsupported browser and starts nothing", async () => {
    await render(true, runtime(false));
    expect(text()).toContain("This browser cannot run Tilawa. The tutor is unaffected.");
    await opened();
    expect(workers).toHaveLength(0);
    expect(microphone).toBeNull();
  });

  it("says so when the model does not load, and lets go of the microphone", async () => {
    await render(true);
    await opened();
    workers[0].say({ type: "failed", stage: "TypeError" });
    expect(text()).toContain("Tilawa could not load (TypeError). The tutor is unaffected.");
    expect(workers[0].terminated).toBe(true);
    expect(detached).toBe(1);
    await opened();
    expect(workers[0].types().filter((type) => type === "start")).toHaveLength(1);
  });

  it("survives a worker that cannot start and a microphone it may not copy", async () => {
    await render(true, { ...runtime(), createWorker: () => { throw new Error("no workers"); } });
    expect(text()).toContain("could not load (worker)");
  });

  it("gives up on one turn when the samples are refused", async () => {
    attach = () => Promise.reject(new Error("refused"));
    await render(true);
    workers[0].say(ready());
    await opened();
    expect(text()).toContain("would not share the microphone samples");
    expect(workers[0].types()).toEqual(["load", "start", "end"]);
  });

  it("never lets a fault reach the lesson", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    tap.subscribe(() => { throw new Error("shadow fault"); });
    expect(() => tap.emit({ type: "turn-closed", turnId: "t1", submitted: true })).not.toThrow();
  });

  it("stops everything when it is taken off the page", async () => {
    await render(true);
    workers[0].say(ready());
    await opened();
    await act(async () => { root.render(null); });
    expect(workers[0].terminated).toBe(true);
    expect(detached).toBe(1);
  });
});

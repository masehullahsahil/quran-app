/**
 * @vitest-environment happy-dom
 *
 * Lost-stream fail-closed guard. After the server answers `lost-stream` for a
 * session+revision, the hook must not open another stream for that same
 * session+revision just because a re-render hands it a new `useMutation`
 * object (React Query may return a fresh result object on any render). A new
 * revision, or a new session, still opens normally.
 */
import React, { act } from "react";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  useLiveRecitationStream,
  type LiveRecitationStream,
  type UseLiveRecitationStreamInput,
} from "./useLiveRecitationStream";
import type { InterimTurnAudio } from "./useContinuousTutorAudio";

/** Resolves through microtasks only, so sends are deterministic under fake timers. */
class DeterministicFileReader {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  result: string | null = null;
  readAsDataURL(_blob: Blob): void {
    void Promise.resolve().then(() => {
      this.result = "data:audio/webm;base64,ZHVtbXktYXVkaW8=";
      this.onload?.();
    });
  }
}

/** Every `startLive` call, with the session it named. */
const startLiveCalls: Array<{ sessionId: string; revision: number }> = [];
/** How many distinct mutation objects the hook was handed. */
let mutationObjects = 0;
let ingestImpl: (payload: unknown) => Promise<unknown> = () => Promise.reject(new Error("unset"));

vi.mock("@/lib/trpc", () => ({
  trpc: {
    recitation: {
      // A brand-new object, and a brand-new mutateAsync, on every render.
      startLive: {
        useMutation: () => {
          mutationObjects += 1;
          return {
            mutateAsync: ({ session }: { session: { sessionId: string; revision: number } }) => {
              startLiveCalls.push({ sessionId: session.sessionId, revision: session.revision });
              return Promise.resolve({
                stream: { streamId: `stream-${startLiveCalls.length}`, lastSequence: 0 },
                nextChannel: "keep-listening",
                tutor: null,
              });
            },
          };
        },
      },
      ingestLiveAudio: { useMutation: () => ({ mutateAsync: (payload: unknown) => ingestImpl(payload) }) },
    },
  },
}));

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let latest: LiveRecitationStream | null = null;
let currentInput: UseLiveRecitationStreamInput;
let forceRender: (() => void) | null = null;

function input(overrides: Partial<UseLiveRecitationStreamInput> = {}): UseLiveRecitationStreamInput {
  return {
    enabled: true,
    reference: { sessionId: "session-1", revision: 1 },
    learningLevel: "qaida",
    uiLanguage: "en",
    onEvent: () => {},
    ...overrides,
  };
}

function Probe() {
  const [, setTick] = React.useState(0);
  forceRender = () => setTick((tick) => tick + 1);
  latest = useLiveRecitationStream(currentInput);
  return null;
}

async function flush(times = 4) {
  for (let i = 0; i < times; i += 1) {
    await act(async () => { await Promise.resolve(); });
  }
}

async function mount(next: UseLiveRecitationStreamInput) {
  currentInput = next;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => { root?.render(<Probe />); });
  await flush();
}

async function rerender(next?: UseLiveRecitationStreamInput) {
  if (next) currentInput = next;
  await act(async () => { forceRender?.(); });
  await flush();
}

function chunk(): InterimTurnAudio {
  return {
    blob: new Blob(["audio"], { type: "audio/webm" }),
    mimeType: "audio/webm",
    scope: "ayah",
    turnId: "turn-1",
    captureStartedAtMs: 1000,
    captureEndedAtMs: 4000,
  };
}

function lostStreamAnswer() {
  return {
    acknowledgement: { status: "lost-stream", turnId: "turn-1", chunkId: "turn-1:1", sequence: 1, appliedSequence: 0 },
    stream: null,
    recognitionStatus: "transcribed",
    event: null,
    nextChannel: "keep-listening",
    timing: {},
    recitation: null,
    tutor: null,
  };
}

async function loseStream() {
  ingestImpl = () => Promise.resolve(lostStreamAnswer());
  await act(async () => { latest?.sendInterim(chunk()); });
  await flush(8);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("FileReader", DeterministicFileReader);
  startLiveCalls.length = 0;
  mutationObjects = 0;
  latest = null;
  forceRender = null;
});

afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = null;
  container?.remove();
  container = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("lost-stream fails closed for its session+revision", () => {
  it("does not reopen on re-renders that supply a new mutation object", async () => {
    await mount(input());
    expect(startLiveCalls).toEqual([{ sessionId: "session-1", revision: 1 }]);
    expect(latest?.open).toBe(true);

    await loseStream();
    expect(latest?.open).toBe(false);

    const objectsBefore = mutationObjects;
    for (let i = 0; i < 3; i += 1) await rerender();
    // The identity really did change, and nothing was opened because of it.
    expect(mutationObjects).toBeGreaterThan(objectsBefore);
    expect(startLiveCalls).toHaveLength(1);
    expect(latest?.open).toBe(false);
  });

  it("does not reopen when the same session+revision arrives as a new reference object", async () => {
    await mount(input());
    await loseStream();
    await rerender(input({ reference: { sessionId: "session-1", revision: 1 } }));
    expect(startLiveCalls).toHaveLength(1);
    expect(latest?.open).toBe(false);
  });

  it("opens for a new revision of the same session", async () => {
    await mount(input());
    await loseStream();
    await rerender(input({ reference: { sessionId: "session-1", revision: 2 } }));
    expect(startLiveCalls).toEqual([
      { sessionId: "session-1", revision: 1 },
      { sessionId: "session-1", revision: 2 },
    ]);
    expect(latest?.open).toBe(true);
  });

  it("opens for a new session", async () => {
    await mount(input());
    await loseStream();
    await rerender(input({ reference: { sessionId: "session-2", revision: 1 } }));
    expect(startLiveCalls.at(-1)).toEqual({ sessionId: "session-2", revision: 1 });
    expect(latest?.open).toBe(true);
  });

  it("forgets the lost key once live is disabled, so re-enabling the same revision opens", async () => {
    await mount(input());
    await loseStream();
    await rerender(input({ enabled: false }));
    await rerender(input());
    expect(startLiveCalls).toHaveLength(2);
    expect(latest?.open).toBe(true);
  });
});

describe("an open stream is not reopened by a new mutation object either", () => {
  it("opens once across many re-renders", async () => {
    await mount(input());
    for (let i = 0; i < 3; i += 1) await rerender();
    expect(startLiveCalls).toHaveLength(1);
    expect(latest?.open).toBe(true);
  });
});

describe("a revision that advanced while the lost request was pending", () => {
  /** An ingest answer the test releases when it chooses. */
  function deferIngest() {
    let release: (value: unknown) => void = () => {};
    ingestImpl = () => new Promise((resolve) => { release = resolve; });
    return { release: (value: unknown) => release(value) };
  }

  it("opens a stream for the current revision once the old stream is closed as lost", async () => {
    await mount(input());
    expect(startLiveCalls).toEqual([{ sessionId: "session-1", revision: 1 }]);
    const pending = deferIngest();
    await act(async () => { latest?.sendInterim(chunk()); });
    await flush(6);

    // The tutor moves on while the revision-1 chunk is still in flight. The
    // old stream still holds the hook, so nothing opens yet.
    await rerender(input({ reference: { sessionId: "session-1", revision: 2 } }));
    expect(startLiveCalls).toHaveLength(1);

    await act(async () => { pending.release(lostStreamAnswer()); });
    await flush(8);
    expect(startLiveCalls).toEqual([
      { sessionId: "session-1", revision: 1 },
      { sessionId: "session-1", revision: 2 },
    ]);
    expect(latest?.open).toBe(true);

    // Later re-renders with fresh mutation objects open nothing more.
    for (let i = 0; i < 3; i += 1) await rerender();
    expect(startLiveCalls).toHaveLength(2);
  });

  it("does not reopen the revision the lost request named", async () => {
    await mount(input());
    await rerender(input({ reference: { sessionId: "session-1", revision: 2 } }));
    expect(startLiveCalls).toHaveLength(1);

    // This chunk names revision 2 and is answered lost: revision 2 is the lost key.
    const pending = deferIngest();
    await act(async () => { latest?.sendInterim(chunk()); });
    await flush(6);
    await act(async () => { pending.release(lostStreamAnswer()); });
    await flush(8);
    for (let i = 0; i < 3; i += 1) await rerender();
    expect(startLiveCalls).toHaveLength(1);
    expect(latest?.open).toBe(false);

    // The next revision may open.
    await rerender(input({ reference: { sessionId: "session-1", revision: 3 } }));
    expect(startLiveCalls.at(-1)).toEqual({ sessionId: "session-1", revision: 3 });
    expect(latest?.open).toBe(true);
  });
});

/**
 * @vitest-environment happy-dom
 *
 * What the learner pressed last wins, even when an earlier request hangs.
 */
import React, { act } from "react";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useLiveTutor, type LiveTutorController } from "./useLiveTutor";

type Turn = { session: { sessionId: string; revision: number }; event: { type: string; intent: string } };
const sent: Array<Turn & { answer: (value: unknown) => void }> = [];
const session = (revision: number, sessionId = "s") => ({ sessionId, revision, status: "active" });
let opened = 0;

vi.mock("@/lib/trpc", () => {
  const startMutation = { mutateAsync: () => Promise.resolve({ session: session(1, opened++ ? "replacement" : "s"), action: {} }) };
  const turnMutation = {
    mutateAsync: (input: Turn) => new Promise((answer) => { sent.push({ ...input, answer }); }),
  };
  return { trpc: { tutor: { start: { useMutation: () => startMutation }, turn: { useMutation: () => turnMutation } } } };
});

let root: Root;
let tutor: LiveTutorController;
function Probe() {
  tutor = useLiveTutor({ surah: 1, ayah: 2, totalAyahs: 7, learnerLanguage: "en", enabled: true });
  return null;
}
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const intents = () => sent.map((turn) => turn.event.intent);

beforeEach(async () => {
  vi.useFakeTimers();
  sent.length = 0;
  opened = 0;
  root = createRoot(document.createElement("div"));
  await act(async () => { root.render(<Probe />); });
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  vi.useRealTimers();
});

it("does not repeat a delayed Finish after the Start that followed it", async () => {
  act(() => tutor.sendIntent("stop"));
  act(() => tutor.sendIntent("start"));
  await wait(3_000);
  expect(intents()).toEqual(["stop"]);
  await wait(1_500);
  expect(intents()).toEqual(["stop", "start"]);

  sent[1].answer({ status: "updated", session: session(2), action: {} });
  await wait(0);
  sent[0].answer({ status: "stale", session: session(2), action: {} });
  await wait(0);
  expect(intents()).toEqual(["stop", "start"]);
  expect(tutor.reference?.revision).toBe(2);
});

it("still repeats a stale intent when nothing newer went out", async () => {
  act(() => tutor.sendIntent("stop"));
  await wait(0);
  sent[0].answer({ status: "stale", session: session(5), action: {} });
  await wait(0);
  expect(intents()).toEqual(["stop", "stop"]);
  expect(sent[1].session.revision).toBe(5);
});

it("stops being busy when a request hangs, so a lost Carry on can be asked again", async () => {
  act(() => tutor.sendIntent("resume"));
  await wait(3_000);
  expect(tutor.busy).toBe(true);
  await wait(1_500);
  expect(tutor.busy).toBe(false);

  act(() => tutor.sendIntent("resume"));
  await wait(0);
  expect(intents()).toEqual(["resume", "resume"]);
  sent[1].answer({ status: "updated", session: session(2), action: {} });
  await wait(0);
  expect(tutor.busy).toBe(false);
  // The first answer turning up late changes nothing.
  sent[0].answer({ status: "stale", session: session(2), action: {} });
  await wait(0);
  expect(intents()).toEqual(["resume", "resume"]);
  expect(tutor.busy).toBe(false);
  expect(tutor.reference?.revision).toBe(2);
});

it("opens another lesson on Start after Finish, without waiting for the Finish", async () => {
  act(() => tutor.sendIntent("stop"));
  let started: Promise<unknown> = Promise.resolve();
  act(() => { started = tutor.startLesson(); });
  await wait(0);
  // The Finish is still out; the new lesson has already been asked to start.
  expect(sent.map((turn) => [turn.event.intent, turn.session.sessionId])).toEqual([["stop", "s"], ["start", "replacement"]]);
  sent[1].answer({ status: "updated", session: session(2, "replacement"), action: {} });
  await act(async () => { await started; });

  // The old lesson's answers, whatever they say, are about the old lesson.
  sent[0].answer({ status: "updated", session: { ...session(9), phase: "stopped" }, action: {} });
  await wait(0);
  expect(tutor.reference).toEqual({ sessionId: "replacement", revision: 2 });
  expect(tutor.busy).toBe(false);
});

it("does not let a Finish that waited its turn end the lesson started after it", async () => {
  act(() => tutor.sendIntent("hint"));
  act(() => tutor.sendIntent("stop"));
  let started: Promise<unknown> = Promise.resolve();
  act(() => { started = tutor.startLesson(); });
  await wait(0);
  sent[1].answer({ status: "updated", session: session(2, "replacement"), action: {} });
  await act(async () => { await started; });
  sent[0].answer({ status: "updated", session: session(2), action: {} });
  await wait(5_000);
  expect(intents()).toEqual(["hint", "start"]);
  expect(tutor.reference).toEqual({ sessionId: "replacement", revision: 2 });
});

it("ignores a late `lost` about a lesson that has been replaced", async () => {
  act(() => tutor.sendIntent("pause"));
  await wait(4_500);
  let started: Promise<unknown> = Promise.resolve();
  act(() => { started = tutor.startLesson(); });
  await wait(0);
  sent[1].answer({ status: "lost", session: null, action: null });
  await wait(0);
  sent[2].answer({ status: "updated", session: session(2, "replacement"), action: {} });
  await act(async () => { await started; });
  expect(tutor.reference).toEqual({ sessionId: "replacement", revision: 2 });

  sent[0].answer({ status: "lost", session: null, action: null });
  await wait(0);
  expect(tutor.status).toBe("updated");
  expect(tutor.reference).toEqual({ sessionId: "replacement", revision: 2 });
});

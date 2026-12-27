import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";
import { ENV } from "./_core/env";
import { appRouter } from "./routers";

const as = (role: "admin" | "user" | null) => appRouter.createCaller({
  user: role && { id: 1, role },
  req: { protocol: "https", headers: {} },
  res: {},
} as unknown as TrpcContext).muaalemLive;
const input = { turnId: "turn-0001", surah: 5, ayah: 109, fromWord: 8, pcm16Base64: "AAA=", ended: false };
const answer = {
  totalWords: 15, answers: [{ rule: "ikhfa, held but clear", word: 13, right: false }],
  words: [{ word: 13, startMs: 1, endMs: 2 }], heardMs: 3, computeMs: 4,
};
const reply = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", reply);
  Object.assign(ENV, { muaalemLiveUrl: "https://worker.test/v1/shadow/live", muaalemLiveApiKey: "secret" });
});
afterEach(() => {
  vi.unstubAllGlobals();
  reply.mockReset();
  Object.assign(ENV, { muaalemLiveUrl: "", muaalemLiveApiKey: "" });
});

describe("the staff-only live trial of Muaalem", () => {
  it("is closed to guests and learners, and sends nothing for them", async () => {
    for (const role of [null, "user"] as const) {
      await expect(as(role).hear(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(as(role).available()).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect(reply).not.toHaveBeenCalled();
  });

  it("does not exist until both the address and the key are set", async () => {
    ENV.muaalemLiveApiKey = "";
    expect(await as("admin").available()).toEqual({ available: false });
    await expect(as("admin").hear(input)).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(reply).not.toHaveBeenCalled();
  });

  it("passes the answer back without anything else the worker sent", async () => {
    reply.mockResolvedValue(Response.json({ ...answer, heard: "ءَںںںتَ" }));
    expect(await as("admin").hear(input)).toEqual(answer);
    const [url, request] = reply.mock.calls[0];
    expect(url).toBe("https://worker.test/v1/shadow/live");
    expect(request.headers.authorization).toBe("Bearer secret");
    expect(JSON.parse(request.body)).toEqual({ ...input, evidenceOrigin: "learner_microphone" });
  });

  it("tells the worker when staff withdraw the take", async () => {
    reply.mockResolvedValue(Response.json({ totalWords: 0, answers: [], words: [], heardMs: 0, computeMs: 0 }));
    await as("admin").hear({ ...input, pcm16Base64: "", dropped: true });
    expect(JSON.parse(reply.mock.calls[0][1].body)).toMatchObject({ turnId: input.turnId, pcm16Base64: "", ended: false, dropped: true });
  });

  it("refuses an answer that could carry a heard sound, and says no more than that it failed", async () => {
    for (const bad of [
      () => Promise.resolve(Response.json({ ...answer, answers: [{ rule: "ءَںںںتَ", word: 13, right: false }] })),
      () => Promise.resolve(new Response("secret detail", { status: 503 })),
      () => Promise.reject(new Error("secret detail")),
    ]) {
      reply.mockImplementation(bad);
      await expect(as("admin").hear(input)).rejects.toMatchObject({ code: "BAD_GATEWAY", message: "Muaalem did not answer." });
    }
  });
});

import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, type AppDependencies } from "./app";
import { AbstainingPhonemeEvaluator } from "./phoneme";
import { AbstainingAcousticShadowEvaluator } from "./shadow";

let server: Server | null = null;
afterEach(() => { server?.close(); });

async function ask(live: AppDependencies["live"], key = "key", log = vi.fn()) {
  const app = createApp({
    phonemes: new AbstainingPhonemeEvaluator(), shadow: new AbstainingAcousticShadowEvaluator(), apiKey: "key", log, live,
    probeHealth: async () => ({ status: "not_configured", modelId: null }),
    research: { envEnabled: false, store: null as never },
  });
  await new Promise<void>(resolve => { server = app.listen(0, "127.0.0.1", resolve); });
  const response = await fetch(`http://127.0.0.1:${(server!.address() as AddressInfo).port}/v1/shadow/live`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify({ turnId: "turn-0001" }),
  });
  expect(log).not.toHaveBeenCalled();
  return response;
}

describe("the staff-only live route", () => {
  it("is not there unless it was switched on, and needs the key", async () => {
    expect((await ask(undefined)).status).toBe(404);
    server?.close();
    const live = vi.fn();
    expect((await ask(live, "wrong")).status).toBe(401);
    expect(live).not.toHaveBeenCalled();
  });

  it("passes the request on and the worker's answer back, refusals included", async () => {
    const live = vi.fn(async () => Response.json({ detail: "Too many people reciting at once" }, { status: 429 }));
    const response = await ask(live);
    expect(live).toHaveBeenCalledWith({ turnId: "turn-0001" });
    expect(response.status).toBe(429);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("says no more than that the worker is unavailable", async () => {
    const response = await ask(async () => { throw new Error("secret address"); });
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "worker_unavailable" });
  });
});

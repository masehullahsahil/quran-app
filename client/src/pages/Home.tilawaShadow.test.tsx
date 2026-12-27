/**
 * @vitest-environment happy-dom
 *
 * Who gets the shadow listener: a build that asked for it AND a signed-in admin.
 */
import React, { act } from "react";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({ user: null as { id: number; role: string } | null, captures: [] as unknown[], panelLoads: 0 }));

vi.mock("@/lib/trpc", () => {
  const query = (path: string) => ({
    data: path === "auth.me" ? seen.user : undefined, isLoading: false, isPending: false, error: null, refetch: async () => ({}),
  });
  const mutation = { mutate: () => {}, mutateAsync: async () => null, isPending: false };
  const node = (path: string): unknown => new Proxy(() => {}, {
    get: (_target, key) => {
      if (key === "useQuery") return () => query(path);
      if (key === "useMutation") return () => mutation;
      return node(path ? `${path}.${String(key)}` : String(key));
    },
    apply: () => ({}),
  });
  return { trpc: node("") };
});
vi.mock("@/shadow/TilawaShadowPanel", () => {
  seen.panelLoads += 1;
  return { default: () => <div className="the-panel" /> };
});
vi.mock("@/hooks/useContinuousTutorAudio", async (original) => {
  const real = await original<typeof import("@/hooks/useContinuousTutorAudio")>();
  return {
    ...real,
    useContinuousTutorAudio: (input: Parameters<typeof real.useContinuousTutorAudio>[0]) => {
      seen.captures.push(input.onShadowCapture);
      return real.useContinuousTutorAudio(input);
    },
  };
});

afterEach(() => { vi.unstubAllEnvs(); });

const admin = { id: 1, role: "admin" };
const learner = { id: 2, role: "user", openId: "google:2" };
it.each<[string, string | undefined, { id: number; role: string } | null, boolean, string?]>([
  ["the build did not ask for it", undefined, admin, false],
  ["the flag is not exactly 1", "true", admin, false],
  ["the learner is not staff", "1", learner, false],
  ["nobody is signed in", "1", null, false],
  // A Preview says what is missing. Everywhere else it stays quiet.
  ["a Preview was built without it", undefined, admin, false, "built without it"],
  ["a Preview has it but the account is not staff", "1", learner, false, "google:2"],
  // Last: the stand-in panel is loaded once per file, so only the cases before
  // these can show that it was not loaded at all.
  ["the build asked and an admin is signed in", "1", admin, true],
  ["a Preview has it and an admin is signed in", "1", admin, true, ""],
])("when %s", async (_name, flag, user, shown, previewSays) => {
  vi.resetModules();
  vi.stubEnv("VITE_TILAWA_SHADOW", flag);
  vi.stubEnv("VITE_PREVIEW_DIAGNOSTICS", previewSays === undefined ? "" : "1");
  Object.assign(seen, { user, captures: [], panelLoads: 0 });
  window.HTMLElement.prototype.scrollIntoView = () => {};
  const { default: Home } = await import("./Home");
  const { LocaleProvider } = await import("@/contexts/LocaleContext");
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => { root.render(<LocaleProvider><Home /></LocaleProvider>); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });

  expect(container.querySelector(".the-panel") !== null).toBe(shown);
  const line = container.querySelector(".tilawa-shadow");
  if (previewSays) expect(line?.textContent).toContain(previewSays);
  else expect(line).toBeNull();
  if (!shown) expect(seen.panelLoads).toBe(0);
  expect(seen.captures.length).toBeGreaterThan(0);
  expect(seen.captures.every((tap) => (tap !== undefined) === shown)).toBe(true);
  await act(async () => { root.unmount(); });
});

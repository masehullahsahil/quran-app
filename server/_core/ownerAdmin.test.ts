import type { Request } from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COOKIE_NAME } from "@shared/const";

const store = vi.hoisted(() => ({ role: "user" }));
vi.mock("../db", () => ({
  upsertUser: vi.fn(async () => undefined),
  getUserByOpenId: vi.fn(async (openId: string) => ({ id: 1, openId, role: store.role })),
}));

import { ENV } from "./env";
import { sessionService } from "./sdk";

const before = { ...ENV };
beforeEach(() => {
  Object.assign(ENV, { appId: "quran-app", cookieSecret: "owner-test-secret-0123456789abcdef", ownerOpenId: "google:1" });
  store.role = "user";
});
afterEach(() => { Object.assign(ENV, before); });

async function roleOf(openId: string) {
  const token = await sessionService.createSessionToken(openId, { name: "Someone" });
  return (await sessionService.authenticateRequest({ headers: { cookie: `${COOKIE_NAME}=${token}` } } as Request)).role;
}

describe("the owner's role", () => {
  it("is admin on the very first request after OWNER_OPEN_ID is set", async () => {
    expect(await roleOf("google:1")).toBe("admin");
  });

  it("is given to nobody else, and to nobody when OWNER_OPEN_ID is empty", async () => {
    expect(await roleOf("google:2")).toBe("user");
    ENV.ownerOpenId = "";
    expect(await roleOf("google:1")).toBe("user");
  });

  it("leaves an admin already saved in the database alone", async () => {
    store.role = "admin";
    expect(await roleOf("google:2")).toBe("admin");
  });
});

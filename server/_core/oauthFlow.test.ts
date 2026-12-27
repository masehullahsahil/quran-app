/**
 * The Google sign-in, start to finish, against the real Express routes.
 *
 * Google and the database are stood in for; everything between them is the code
 * that runs in production, including the redirects and cookies a browser sees.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { COOKIE_NAME } from "@shared/const";

type Row = { openId: string; name: string | null; email: string | null };
const store = vi.hoisted(() => ({ users: new Map<string, unknown>(), available: true }));
vi.mock("../db", () => ({
  upsertUser: vi.fn(async (user: Row) => {
    if (store.available) store.users.set(user.openId, { ...(store.users.get(user.openId) as Row), ...user });
  }),
  getUserByOpenId: vi.fn(async (openId: string) => store.users.get(openId)),
}));

import { createContext } from "./context";
import { ENV } from "./env";
import { registerOAuthRoutes } from "./oauth";
import { OAUTH_STATE_MAX_AGE_MS, createOAuthState, readOAuthState } from "./oauthState";

const PRODUCTION = "quran-app-coral.vercel.app";
const PREVIEW = "quran-app-git-some-branch-team.vercel.app";
const STATE_COOKIE = "__Host-oauth_state";
const CALLBACK = `https://${PRODUCTION}/api/oauth/callback`;

let server: http.Server;
const tokenRequests: URLSearchParams[] = [];

type Reply = { status: number; location: URL | null; cookies: string[]; body: string };

/** One request as Vercel delivers it: plain HTTP inside, HTTPS outside. */
function get(host: string, path: string, cookie?: string, https = true): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const request = http.get({
      port: (server.address() as AddressInfo).port,
      path,
      headers: { host, ...(https && { "x-forwarded-proto": "https" }), ...(cookie && { cookie }) },
    }, (response) => {
      let body = "";
      response.on("data", (chunk) => { body += chunk; });
      response.on("end", () => resolve({
        status: response.statusCode!,
        location: response.headers.location ? new URL(response.headers.location, `https://${host}`) : null,
        cookies: response.headers["set-cookie"] ?? [],
        body,
      }));
    });
    request.on("error", reject);
  });
}

const cookiePair = (reply: Reply, name: string) =>
  reply.cookies.find((cookie) => cookie.startsWith(`${name}=`))?.split(";")[0];
const pathOf = (url: URL) => `${url.pathname}${url.search}`;
const callbackPath = (values: Record<string, string>) => `/api/oauth/callback?${new URLSearchParams(values)}`;

/** Press Sign in, and read what Google would be sent. */
async function startLogin(host: string, query = "") {
  const reply = await get(host, `/api/oauth/login${query}`);
  expect(reply.status).toBe(302);
  expect(reply.location!.origin).toBe("https://accounts.google.com");
  return {
    reply,
    state: reply.location!.searchParams.get("state")!,
    redirectUri: reply.location!.searchParams.get("redirect_uri"),
    cookie: cookiePair(reply, STATE_COOKIE)!,
  };
}

function setDeployment(vercelEnv: string) {
  ENV.vercelEnv = vercelEnv;
  ENV.publicAppUrl = `https://${PRODUCTION}`;
  ENV.vercelProductionHost = PRODUCTION;
}

beforeAll(async () => {
  Object.assign(ENV, { googleClientId: "client-1", googleClientSecret: "test-secret", cookieSecret: "test-cookie-secret", appId: "quran-app" });
  const app = express();
  registerOAuthRoutes(app);
  app.get("/me", async (req, res) => {
    const { user } = await createContext({ req, res } as Parameters<typeof createContext>[0]);
    res.json({ name: user?.name ?? null });
  });
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));

  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    tokenRequests.push(new URLSearchParams(init.body as string));
    const now = Math.floor(Date.now() / 1000);
    const claims = { iss: "https://accounts.google.com", aud: "client-1", sub: "42", name: "Amina", email: "amina@example.com", email_verified: true, iat: now, exp: now + 3600 };
    const idToken = `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.x`;
    return new Response(JSON.stringify({ id_token: idToken }), { status: 200 });
  }));
});

afterAll(() => {
  vi.unstubAllGlobals();
  server.close();
});

beforeEach(() => {
  store.users.clear();
  store.available = true;
  tokenRequests.length = 0;
  setDeployment("production");
});

describe("starting a sign-in", () => {
  it("always sends Google a state, with nothing asked of the browser", async () => {
    const login = await startLogin(PRODUCTION);

    expect(login.redirectUri).toBe(CALLBACK);
    const nonce = login.cookie.slice(STATE_COOKIE.length + 1);
    expect(readOAuthState(login.state)).toMatchObject({ nonce, origin: `https://${PRODUCTION}` });
    const attributes = login.reply.cookies[0];
    for (const attribute of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/"]) expect(attributes).toContain(attribute);
    expect(attributes).not.toContain("Domain");
  });

  it("ignores a state from a page loaded before this change", async () => {
    const login = await startLogin(PRODUCTION, "?state=from-an-old-page");
    expect(readOAuthState(login.state)).not.toBeNull();
  });

  it("moves to the address Google returns to before setting the cookie", async () => {
    const first = await get("quran-app-team.vercel.app", "/api/oauth/login");
    expect(first.cookies).toEqual([]);
    expect(first.location!.toString()).toBe(`https://${PRODUCTION}/api/oauth/login?canonical=1`);
  });

  it("moves only once, so two addresses can never bounce a learner forever", async () => {
    await startLogin("quran-app-team.vercel.app", "?canonical=1");
  });

  it("uses a cookie the browser will keep on plain-HTTP localhost", async () => {
    Object.assign(ENV, { vercelEnv: "", publicAppUrl: "" });
    const reply = await get("localhost:3000", "/api/oauth/login", undefined, false);
    expect(reply.location!.searchParams.get("redirect_uri")).toBe("http://localhost:3000/api/oauth/callback");
    expect(reply.cookies[0]).toMatch(/^oauth_state=/);
    expect(reply.cookies[0]).not.toContain("Secure");
  });
});

describe("coming back from Google", () => {
  it("signs the learner in on production, and the app then knows their name", async () => {
    const login = await startLogin(PRODUCTION);
    const back = await get(PRODUCTION, callbackPath({ code: "c1", state: login.state }), login.cookie);

    expect(back.status).toBe(302);
    expect(back.location!.pathname).toBe("/");
    expect(tokenRequests[0].get("redirect_uri")).toBe(CALLBACK);
    expect(cookiePair(back, STATE_COOKIE)).toBe(`${STATE_COOKIE}=`);
    const me = await get(PRODUCTION, "/me", cookiePair(back, COOKIE_NAME));
    expect(JSON.parse(me.body)).toEqual({ name: "Amina" });
  });

  it.each([
    ["PUBLIC_APP_URL names production", `https://${PRODUCTION}/`],
    ["PUBLIC_APP_URL is not set", ""],
  ])("signs the learner in on a Preview when %s", async (_label, publicAppUrl) => {
    setDeployment("preview");
    ENV.publicAppUrl = publicAppUrl;
    const login = await startLogin(PREVIEW);
    expect(login.redirectUri).toBe(CALLBACK);

    // Google comes back to production, which has no cookie for this login.
    setDeployment("production");
    const relay = await get(PRODUCTION, callbackPath({ code: "c1", state: login.state }));
    expect(relay.status).toBe(302);
    expect(relay.location!.host).toBe(PREVIEW);
    expect(tokenRequests).toEqual([]);

    setDeployment("preview");
    ENV.publicAppUrl = publicAppUrl;
    const back = await get(PREVIEW, pathOf(relay.location!), login.cookie);
    expect(back.location!.host).toBe(PREVIEW);
    expect(tokenRequests[0].get("redirect_uri")).toBe(CALLBACK);
    const me = await get(PREVIEW, "/me", cookiePair(back, COOKIE_NAME));
    expect(JSON.parse(me.body)).toEqual({ name: "Amina" });
  });

  it("goes back to the app when the learner cancels", async () => {
    const login = await startLogin(PRODUCTION);
    const back = await get(PRODUCTION, callbackPath({ error: "access_denied", state: login.state }), login.cookie);
    expect(back.location!.toString()).toBe(`https://${PRODUCTION}/`);
  });

  it("says so when the account could not be saved, instead of returning signed out", async () => {
    store.available = false;
    const login = await startLogin(PRODUCTION);
    const back = await get(PRODUCTION, callbackPath({ code: "c1", state: login.state }), login.cookie);
    expect(back.status).toBe(503);
    expect(cookiePair(back, COOKIE_NAME)).toBeUndefined();
  });
});

describe("refusing a callback", () => {
  it("refuses one with no state", async () => {
    expect((await get(PRODUCTION, "/api/oauth/callback?code=c1")).status).toBe(400);
  });

  it("refuses a login that another browser started", async () => {
    const attacker = await startLogin(PRODUCTION);
    const victim = await startLogin(PRODUCTION);
    const path = callbackPath({ code: "c1", state: attacker.state });
    expect((await get(PRODUCTION, path)).status).toBe(403);
    expect((await get(PRODUCTION, path, victim.cookie)).status).toBe(403);
  });

  it("refuses an expired state", async () => {
    const { state, nonce } = createOAuthState(`https://${PRODUCTION}`, Date.now() - OAUTH_STATE_MAX_AGE_MS - 1);
    const back = await get(PRODUCTION, callbackPath({ code: "c1", state }), `${STATE_COOKIE}=${nonce}`);
    expect(back.status).toBe(403);
  });

  it("never forwards the code to an address this app did not sign", async () => {
    const { state } = createOAuthState(`https://${PRODUCTION}`);
    const forged = Buffer.from(JSON.stringify({ nonce: "n", origin: "https://evil.vercel.app", exp: Date.now() + 60_000 })).toString("base64url");
    for (const bad of [`${forged}.${state.split(".")[1]}`, `${forged}.`, forged, "garbage"]) {
      const back = await get(PRODUCTION, callbackPath({ code: "c1", state: bad }));
      expect(back.status).toBe(403);
      expect(back.location).toBeNull();
    }
  });

  it("never forwards the code outside Vercel, even if signed", async () => {
    const { state } = createOAuthState("https://evil.example");
    const back = await get(PRODUCTION, callbackPath({ code: "c1", state }));
    expect(back.status).toBe(403);
  });
});

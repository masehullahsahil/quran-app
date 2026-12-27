/**
 * The OAuth `state` value and the addresses a Google sign-in moves between.
 *
 * The server makes `state` itself when a login starts. It used to come from the
 * browser as a query parameter, and a login that arrived without one was sent
 * to Google anyway: Google then came back with a code and no state, and the
 * callback could only answer "code and state are required".
 */
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { CookieOptions, Request } from "express";
import { getSessionCookieOptions } from "./cookies";
import { ENV } from "./env";

/** How long a learner has to finish signing in with Google. */
export const OAUTH_STATE_MAX_AGE_MS = 10 * 60 * 1000;

export type OAuthState = {
  /** Must match the one-time cookie in the browser that started the login. */
  nonce: string;
  /** Where the login started, and so where its cookie lives. */
  origin: string;
  /** Expiry, in milliseconds since the epoch. */
  exp: number;
};

/** The origin the browser used, seen through Vercel's TLS-terminating proxy. */
export function getRequestOrigin(req: Request): string {
  const protocol = getSessionCookieOptions(req).secure ? "https" : "http";
  return `${protocol}://${req.get("host")}`;
}

function parseOrigin(value: string): string | null {
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

/**
 * The origin whose callback address is registered with Google.
 *
 * A Preview has a new address for every branch and Google accepts no wildcards,
 * so a Preview uses production's callback, which hands the answer back (see
 * getRelayUrl). PUBLIC_APP_URL wins; a Preview without one asks Vercel.
 */
export function getCanonicalOrigin(req: Request): string {
  const configured = ENV.publicAppUrl ? parseOrigin(ENV.publicAppUrl) : null;
  if (configured) return configured;
  if (ENV.vercelEnv === "preview" && ENV.vercelProductionHost) {
    const production = parseOrigin(`https://${ENV.vercelProductionHost}`);
    if (production) return production;
  }
  return getRequestOrigin(req);
}

/**
 * Signed with a key derived from the Google client secret, because production
 * and Preview must already share that secret for the same Google client to work.
 */
function sign(payload: string): Buffer {
  return createHmac("sha256", ENV.googleClientSecret).update(`miqra-oauth-state:${payload}`).digest();
}

export function createOAuthState(origin: string, now = Date.now()): { state: string; nonce: string } {
  const nonce = randomUUID();
  const content: OAuthState = { nonce, origin, exp: now + OAUTH_STATE_MAX_AGE_MS };
  const payload = Buffer.from(JSON.stringify(content)).toString("base64url");
  return { state: `${payload}.${sign(payload).toString("base64url")}`, nonce };
}

/** Null for anything this app did not sign, or that has expired. Never throws. */
export function readOAuthState(state: string, now = Date.now()): OAuthState | null {
  if (!ENV.googleClientSecret) return null;
  const [payload, signature, ...rest] = state.split(".");
  if (!payload || !signature || rest.length > 0) return null;

  const expected = sign(payload);
  const received = Buffer.from(signature, "base64url");
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) return null;

  try {
    const content = JSON.parse(Buffer.from(payload, "base64url").toString("utf-8")) as OAuthState;
    return content.exp > now ? content : null;
  } catch {
    return null;
  }
}

/**
 * Where to forward a callback that belongs to another deployment, or null when
 * it belongs here.
 *
 * The code being forwarded is a credential, so the address is only ever one
 * this app signed, and only a Vercel deployment.
 */
export function getRelayUrl(req: Request, state: OAuthState): string | null {
  if (state.origin === getRequestOrigin(req)) return null;
  const target = new URL("/api/oauth/callback", state.origin);
  if (target.protocol !== "https:" || !target.hostname.endsWith(".vercel.app")) return null;
  for (const key of ["code", "state", "error"]) {
    const value = req.query[key];
    if (typeof value === "string") target.searchParams.set(key, value);
  }
  return target.toString();
}

/**
 * The one-time cookie that ties a login to the browser that started it. The
 * `__Host-` prefix stops a sibling site planting one, but browsers only accept
 * it over HTTPS, so plain-HTTP local development uses an unprefixed name.
 */
export function getOAuthStateCookie(req: Request): { name: string; options: CookieOptions } {
  const options = getSessionCookieOptions(req);
  return { name: options.secure ? "__Host-oauth_state" : "oauth_state", options };
}

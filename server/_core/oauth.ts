import { COOKIE_NAME, SESSION_MAX_AGE_MS } from "@shared/const";
import { parse as parseCookieHeader } from "cookie";
import type { Express, Request, Response } from "express";
import * as db from "../db";
import { getSessionCookieOptions } from "./cookies";
import { ENV } from "./env";
import {
  OAUTH_STATE_MAX_AGE_MS,
  createOAuthState,
  getCanonicalOrigin,
  getOAuthStateCookie,
  getRelayUrl,
  getRequestOrigin,
  readOAuthState,
} from "./oauthState";
import { sessionService } from "./sdk";

function getQueryParam(req: Request, key: string): string | undefined {
  const value = req.query[key];
  return typeof value === "string" ? value : undefined;
}

/** The callback address registered with Google. Login and token exchange must agree on it. */
function getRedirectUri(req: Request): string {
  return `${getCanonicalOrigin(req)}/api/oauth/callback`;
}

/**
 * Decode the payload of a JWT without verifying its signature. The ID token
 * comes directly from Google's token endpoint over TLS, which OpenID Connect
 * Core (section 3.1.3.7, step 6) accepts in place of a signature check. The
 * claims still have to be validated — see validateGoogleIdTokenClaims.
 */
function decodeJwtPayload(token: string): Record<string, unknown> | null {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const payload = Buffer.from(parts[1], "base64url").toString("utf-8");
    const parsed: unknown = JSON.parse(payload);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const GOOGLE_ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);
/** Tolerance for clock drift between this server and Google. */
const CLOCK_SKEW_SECONDS = 300;

export type GoogleIdentity = {
  sub: string;
  /** Only set when Google reports the address as verified. */
  email: string | null;
  name: string | null;
};

/**
 * Validate the ID token claims OpenID Connect requires (issuer, audience,
 * expiry) and extract the identity. Returns null for any token that was not
 * issued by Google for this client, or that has expired.
 */
export function validateGoogleIdTokenClaims(
  claims: Record<string, unknown> | null,
  clientId: string,
  nowMs: number = Date.now(),
): GoogleIdentity | null {
  if (!claims || !clientId) return null;

  if (typeof claims.iss !== "string" || !GOOGLE_ISSUERS.has(claims.iss)) return null;

  const aud = claims.aud;
  const audiences = Array.isArray(aud) ? aud : [aud];
  if (!audiences.includes(clientId)) return null;
  if (Array.isArray(aud) && aud.length > 1 && claims.azp !== clientId) return null;

  const nowSeconds = Math.floor(nowMs / 1000);
  if (typeof claims.exp !== "number" || claims.exp + CLOCK_SKEW_SECONDS < nowSeconds) return null;
  if (typeof claims.iat === "number" && claims.iat - CLOCK_SKEW_SECONDS > nowSeconds) return null;

  if (typeof claims.sub !== "string" || claims.sub.length === 0) return null;

  const emailVerified = claims.email_verified === true || claims.email_verified === "true";
  return {
    sub: claims.sub,
    email: emailVerified && typeof claims.email === "string" ? claims.email : null,
    name: typeof claims.name === "string" && claims.name.length > 0 ? claims.name : null,
  };
}

export function registerOAuthRoutes(app: Express) {
  /**
   * Start the Google OAuth login. The server makes the one-time `state` and its
   * cookie here, so no login can reach Google without them.
   */
  app.get("/api/oauth/login", (req: Request, res: Response) => {
    res.set("Cache-Control", "no-store");
    const clientId = ENV.googleClientId;
    if (!clientId || !ENV.googleClientSecret) {
      res.status(500).json({ error: "Google OAuth is not configured" });
      return;
    }

    // Production answers on several addresses, but Google only returns to one.
    // Start there, so the cookie is on the host that Google comes back to.
    // `canonical` allows one hop only, in case that address redirects here.
    const canonicalOrigin = getCanonicalOrigin(req);
    if (
      ENV.vercelEnv === "production" &&
      canonicalOrigin !== getRequestOrigin(req) &&
      req.query.canonical === undefined
    ) {
      res.redirect(302, `${canonicalOrigin}/api/oauth/login?canonical=1`);
      return;
    }

    const { state, nonce } = createOAuthState(getRequestOrigin(req));
    const cookie = getOAuthStateCookie(req);
    res.cookie(cookie.name, nonce, { ...cookie.options, maxAge: OAUTH_STATE_MAX_AGE_MS });

    const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    url.searchParams.set("client_id", clientId);
    url.searchParams.set("redirect_uri", getRedirectUri(req));
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", "openid email profile");
    url.searchParams.set("state", state);
    url.searchParams.set("access_type", "online");
    url.searchParams.set("prompt", "select_account");
    res.redirect(302, url.toString());
  });

  app.get("/api/oauth/callback", async (req: Request, res: Response) => {
    res.set("Cache-Control", "no-store");
    const code = getQueryParam(req, "code");
    const rawState = getQueryParam(req, "state");
    const state = rawState ? readOAuthState(rawState) : null;

    // A login that began on a Preview is finished there: that is where its
    // cookie is. The Preview repeats every check below.
    const relayUrl = state ? getRelayUrl(req, state) : null;
    if (relayUrl) {
      res.redirect(302, relayUrl);
      return;
    }

    // The learner pressed Cancel at Google. Signing in is optional, so that is
    // a way back to the app, not an error page.
    if (!code && getQueryParam(req, "error") === "access_denied") {
      res.redirect(302, "/");
      return;
    }

    if (!code || !rawState) {
      res.status(400).json({ error: "code and state are required" });
      return;
    }

    // CSRF guard: the nonce in `state` must match the one-time cookie set in
    // the browser that began this login. An attacker can obtain a signed
    // `state`, but cannot plant its cookie in the victim's browser.
    const cookie = getOAuthStateCookie(req);
    const expectedNonce = parseCookieHeader(req.headers.cookie ?? "")[cookie.name];
    if (!state || state.nonce !== expectedNonce) {
      res.status(403).json({ error: "invalid oauth state" });
      return;
    }
    res.clearCookie(cookie.name, cookie.options);

    const clientId = ENV.googleClientId;
    const clientSecret = ENV.googleClientSecret;
    if (!clientId || !clientSecret) {
      res.status(500).json({ error: "Google OAuth is not configured" });
      return;
    }

    try {
      // Exchange the authorization code for tokens with Google.
      const redirectUri = getRedirectUri(req);
      const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          code,
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: redirectUri,
          grant_type: "authorization_code",
        }).toString(),
      });
      if (!tokenResponse.ok) {
        console.error("[OAuth] Google token exchange failed", tokenResponse.status);
        res.status(500).json({ error: "OAuth token exchange failed" });
        return;
      }
      const tokens = (await tokenResponse.json()) as { id_token?: string; access_token?: string };
      const idToken = tokens.id_token;
      if (!idToken) {
        res.status(500).json({ error: "no id_token in Google response" });
        return;
      }

      const identity = validateGoogleIdTokenClaims(decodeJwtPayload(idToken), clientId);
      if (!identity) {
        console.error("[OAuth] Google id_token failed claim validation");
        res.status(400).json({ error: "invalid id_token" });
        return;
      }
      const { sub: googleSub, email, name } = identity;

      const openId = `google:${googleSub}`;
      await db.upsertUser({
        openId,
        name: name || null,
        email: email ?? null,
        loginMethod: "google",
        lastSignedIn: new Date(),
      });

      // Without a database the write above does nothing, and the learner would
      // land back on the page still signed out with no reason given.
      if (!(await db.getUserByOpenId(openId))) {
        console.error("[OAuth] Account was not saved; is DATABASE_URL set for this deployment?");
        res.status(503).json({ error: "accounts are unavailable" });
        return;
      }

      const sessionToken = await sessionService.createSessionToken(openId, {
        name: name || "",
        expiresInMs: SESSION_MAX_AGE_MS,
      });

      const cookieOptions = getSessionCookieOptions(req);
      res.cookie(COOKIE_NAME, sessionToken, { ...cookieOptions, maxAge: SESSION_MAX_AGE_MS });

      res.redirect(302, "/");
    } catch (error) {
      console.error("[OAuth] Callback failed", error);
      res.status(500).json({ error: "OAuth callback failed" });
    }
  });
}

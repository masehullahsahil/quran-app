export { COOKIE_NAME, ONE_YEAR_MS } from "@shared/const";

// Start the Google sign-in. Call this from an event handler or effect: it leaves
// the page at once.
//
// The server does the rest. /api/oauth/login makes the one-time `state`, sets
// its cookie, and redirects to Google; see server/_core/oauthState.ts.
export const startLogin = () => {
  window.location.href = "/api/oauth/login";
};

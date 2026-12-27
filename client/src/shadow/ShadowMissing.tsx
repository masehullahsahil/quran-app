/**
 * Says why the staff panel is not on the page, on a Preview deployment only.
 *
 * The panel needs a build made with the flag and an admin signed in. With either
 * missing it used to be simply absent, and staff could not tell which. English
 * because staff read it; a production build never shows it.
 */
import React from "react";

type Viewer = { openId: string; role: string } | null | undefined;

export type ShadowMissingReason = "build" | "checking" | "unknown" | "signed-out" | "not-admin";

/** Null when nothing is missing. The build comes first: no account can fix that. */
export function shadowMissingReason(flag: string | undefined, account: { viewer: Viewer; loading: boolean; failed: boolean }): ShadowMissingReason | null {
  if (flag !== "1") return "build";
  if (account.viewer) return account.viewer.role === "admin" ? null : "not-admin";
  return account.loading ? "checking" : account.failed ? "unknown" : "signed-out";
}

const TEXT: Record<ShadowMissingReason, string> = {
  build: "this Preview was built without it. In Vercel set VITE_TILAWA_SHADOW to 1 for Preview, then redeploy.",
  checking: "checking who is signed in.",
  unknown: "could not check who is signed in. Reload the page.",
  "signed-out": "sign in with a staff account to see it.",
  "not-admin": "this build has it, but the account signed in here is not an admin. In Vercel set OWNER_OPEN_ID for Preview to the ID below, redeploy, then reload this page.",
};

export function ShadowMissing({ flag, viewer, loading, failed }: { flag: string | undefined; viewer: Viewer; loading: boolean; failed: boolean }) {
  const reason = shadowMissingReason(flag, { viewer, loading, failed });
  if (!reason) return null;
  return (
    <div className="tilawa-shadow" dir="ltr" lang="en" role="status">
      <p>Tilawa shadow (staff only) is not shown: {TEXT[reason]}</p>
      {/* Their own ID, which the server already sends to their own browser. */}
      {reason === "not-admin" && viewer && <p>Your account ID: <code>{viewer.openId}</code></p>}
    </div>
  );
}

import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ShadowMissing, shadowMissingReason } from "./ShadowMissing";
import { tilawaShadowAllowed } from "./shadowTap";

const learner = { openId: "google:123", role: "user" };
const admin = { openId: "google:456", role: "admin" };
const settled = { loading: false, failed: false };

describe("why the staff panel is missing", () => {
  it("names the first thing to put right", () => {
    expect(shadowMissingReason(undefined, { viewer: admin, ...settled })).toBe("build");
    expect(shadowMissingReason("true", { viewer: admin, ...settled })).toBe("build");
    expect(shadowMissingReason("1", { viewer: undefined, loading: true, failed: false })).toBe("checking");
    expect(shadowMissingReason("1", { viewer: undefined, loading: false, failed: true })).toBe("unknown");
    expect(shadowMissingReason("1", { viewer: null, ...settled })).toBe("signed-out");
    expect(shadowMissingReason("1", { viewer: learner, ...settled })).toBe("not-admin");
  });

  it("is silent exactly when the panel itself may show", () => {
    for (const flag of [undefined, "", "0", "1", "true"]) {
      for (const viewer of [null, learner, admin]) {
        expect(shadowMissingReason(flag, { viewer, ...settled }) === null).toBe(tilawaShadowAllowed(flag, viewer?.role));
      }
    }
  });

  it("shows someone their own ID only when that ID is what is needed", () => {
    expect(renderToStaticMarkup(<ShadowMissing flag="1" viewer={learner} {...settled} />)).toMatch(/<code[^>]*>google:123<\/code>/);
    expect(renderToStaticMarkup(<ShadowMissing flag="" viewer={learner} {...settled} />)).not.toContain("google:123");
    expect(renderToStaticMarkup(<ShadowMissing flag="1" viewer={admin} {...settled} />)).toBe("");
  });
});

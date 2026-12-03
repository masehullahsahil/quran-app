/**
 * @vitest-environment happy-dom
 *
 * The staff and reviewer pages (CurriculumAudit, PronunciationLabeling,
 * ValidationLauncher) are code-split so ordinary learners never download them
 * with the main bundle. Their routes and the pages themselves are unchanged.
 */
import React, { act } from "react";
import fs from "node:fs";
import path from "node:path";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import App from "./App";

const clientRoot = path.resolve(import.meta.dirname, "..");
const repoRoot = path.resolve(clientRoot, "..");
const STAFF_PAGES = ["CurriculumAudit", "PronunciationLabeling", "ValidationLauncher"] as const;

describe("staff routes are lazy-loaded", () => {
  const appSource = fs.readFileSync(path.join(clientRoot, "src", "App.tsx"), "utf-8");

  it.each(STAFF_PAGES)("App.tsx has no static import of %s, only a dynamic one", (page) => {
    expect(appSource).not.toMatch(new RegExp(`^import[^;]*["']\\./pages/${page}["']`, "m"));
    expect(appSource).toContain(`import("./pages/${page}")`);
  });

  it.each(STAFF_PAGES)("no other client module statically imports %s", (page) => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(tsx?|jsx?)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
          const source = fs.readFileSync(full, "utf-8");
          if (new RegExp(`^import[^;]*["'](?:\\./|@/)pages/${page}["']`, "m").test(source)) offenders.push(full);
        }
      }
    };
    walk(path.join(clientRoot, "src"));
    expect(offenders).toEqual([]);
  });
});

describe("lazy staff routes still render at their paths", () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    // The test transform compiles JSX with the classic runtime, and the app
    // shell's providers rely on the build's automatic runtime (no React
    // import). Provide React globally for this render only.
    (globalThis as { React?: typeof React }).React = React;
  });

  afterEach(() => {
    act(() => root?.unmount());
    delete (globalThis as { React?: typeof React }).React;
    container?.remove();
    container = null;
    root = null;
    window.history.pushState({}, "", "/");
  });

  it("loads and renders the curriculum audit at /curriculum-audit", async () => {
    window.history.pushState({}, "", "/curriculum-audit");
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(<App />);
    });
    for (let i = 0; i < 50 && !container.querySelector("h1"); i++) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    }
    expect(container.querySelector("h1")?.textContent).toBe("Review the course, level by level");
  });
});

describe("approved quick wins", () => {
  it("lets learners pinch-zoom: the viewport sets no maximum-scale or user-scalable=no", () => {
    const html = fs.readFileSync(path.join(clientRoot, "index.html"), "utf-8");
    const viewport = html.match(/<meta\s+name="viewport"\s+content="([^"]*)"/)?.[1];
    expect(viewport).toBe("width=device-width, initial-scale=1.0");
    expect(viewport).not.toMatch(/maximum-scale|user-scalable\s*=\s*no/);
  });

  it("no longer carries the obsolete todo.md", () => {
    expect(fs.existsSync(path.join(repoRoot, "todo.md"))).toBe(false);
  });
});

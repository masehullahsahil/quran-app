/**
 * Opens the built app in a real browser at phone, tablet and desktop widths and
 * checks that every control in the header can be seen and pressed.
 *
 * The component tests run in happy-dom, which has no layout: they passed while
 * the Translation picker was cut off and Sign in was off the side of an iPhone.
 *
 * Needs `pnpm build:client` first. Nothing leaves this machine: files come from
 * dist/public, the API is answered here, and every other request is refused.
 * Set SCREENSHOT_DIR to keep a picture of each case.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const dist = fileURLToPath(new URL("../dist/public/", import.meta.url));
if (!fs.existsSync(path.join(dist, "index.html"))) {
  console.error("dist/public is missing. Run `pnpm build:client` first.");
  process.exit(1);
}

const ORIGIN = "https://miqra.test";
const MIME = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".json": "application/json" };
const VIEWPORTS = [
  { width: 320, height: 568 },
  { width: 375, height: 667 },
  { width: 390, height: 844 },
  { width: 430, height: 932 },
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
];
const LANGUAGES = ["en", "ps"];
const USERS = {
  "signed out": null,
  "signed in": { id: 1, openId: "google:1", name: "Muhammad Abdurrahman Al-Learner", email: "learner@example.com", role: "user" },
};

const surah = { number: 112, nameSimple: "Al-Ikhlas", nameArabic: "الإخلاص", versesCount: 1, revelationPlace: "makkah", translatedName: "Sincerity" };
const answers = {
  "quran.index": {
    surahs: [surah],
    juzs: [{ number: 30, firstSurah: 78, firstAyah: 1 }],
    reciters: [{ id: 7, name: "Mahmoud Khalil Al-Husary", style: "Muallim", available: true }],
    translations: [{ id: 131, authorName: "Dr. Mustafa Khattab, The Clear Quran", languageName: "english" }],
  },
  "quran.surah": {
    surah, reciterId: 7, translationId: 131, wordAudioSource: null,
    ayahs: [{ number: 1, verseKey: "112:1", arabic: "قُلْ هُوَ اللَّهُ أَحَدٌ", translation: "Say, He is Allah, One", transliteration: null, audioUrl: null, wordAudio: [] }],
  },
};

async function serve(route, user) {
  const url = new URL(route.request().url());
  if (url.origin !== ORIGIN) return route.abort();
  if (url.pathname.startsWith("/api/trpc/")) {
    const body = url.pathname.slice("/api/trpc/".length).split(",").map((name) => {
      if (name === "auth.me") return { result: { data: { json: user } } };
      if (answers[name]) return { result: { data: { json: answers[name] } } };
      return { error: { json: { message: "not stubbed", code: -32603, data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 500, path: name } } } };
    });
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  }
  if (url.pathname.startsWith("/api/")) return route.fulfill({ status: 200, contentType: "text/plain", body: "" });
  const file = path.join(dist, path.extname(url.pathname) ? url.pathname : "index.html");
  if (!fs.existsSync(file)) return route.fulfill({ status: 404, body: "" });
  return route.fulfill({ status: 200, contentType: MIME[path.extname(file)] ?? "application/octet-stream", body: fs.readFileSync(file) });
}

/** Runs in the page. Returns what is wrong with the header, in words. */
function inspect({ name, signedIn }) {
  const problems = [];
  const width = document.documentElement.clientWidth;
  const header = document.querySelector(".desk-header");
  const shown = (element) => element && element.getClientRects().length > 0;

  for (const element of header.querySelectorAll("button, label, .auth-entry, .auth-name")) {
    if (!shown(element)) continue;
    const box = element.getBoundingClientRect();
    const label = element.className || element.textContent;
    if (box.left < 0 || box.right > width) {
      problems.push(`${label} spans ${Math.round(box.left)}..${Math.round(box.right)} of ${width}px`);
      continue;
    }
    // Something on top of it, or a parent clipping it, would answer instead.
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    if (!hit || !(element.contains(hit) || hit.contains(element))) problems.push(`${label} is covered or clipped`);
  }
  if (document.documentElement.scrollWidth > width) problems.push(`the page scrolls sideways (${document.documentElement.scrollWidth}px)`);

  const auth = header.querySelector(".auth-entry");
  if (!shown(auth)) problems.push("the account control is missing");
  else if (auth.getBoundingClientRect().bottom > window.innerHeight) problems.push("the account control is below the first screen");
  if (Boolean(header.querySelector(".auth-signin")) === signedIn) problems.push(signedIn ? "Sign in shows while signed in" : "Sign in is missing");

  const rail = document.querySelector(".rail-account");
  if (signedIn) {
    if (header.querySelector(".auth-name")?.textContent !== name) problems.push("the header does not show the learner's name");
    if (rail?.querySelector("strong")?.textContent !== name) problems.push("the sidebar does not show the learner's name");
  } else if (rail) problems.push("the sidebar names an account while signed out");
  return problems;
}

const screenshots = process.env.SCREENSHOT_DIR;
if (screenshots) fs.mkdirSync(screenshots, { recursive: true });
const preinstalled = "/opt/pw-browsers/chromium";
const executablePath = process.env.CHROME_PATH ?? (fs.existsSync(preinstalled) ? preinstalled : undefined);
const browser = await chromium.launch({
  ...(executablePath ? { executablePath } : { channel: "chrome" }),
  // The browser's own background requests skip the stub above; give them nowhere to go.
  args: ["--no-proxy-server", "--host-resolver-rules=MAP * ~NOTFOUND"],
});
let failures = 0;
let checked = 0;

async function check(viewport, language, state) {
  const user = USERS[state];
  const context = await browser.newContext({ viewport, isMobile: viewport.width <= 430, hasTouch: viewport.width <= 430, deviceScaleFactor: 2, serviceWorkers: "block" });
  try {
    await context.addInitScript((code) => localStorage.setItem("miqra-locale", code), language);
    await context.route("**/*", (route) => serve(route, user));
    const page = await context.newPage();
    await page.goto(ORIGIN, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".auth-entry", { state: "attached" });
    await page.waitForFunction((code) => document.documentElement.lang.startsWith(code), language);
    await page.waitForSelector(".translation-picker select:enabled", { state: "attached" });
    const problems = await page.evaluate(inspect, { name: user?.name, signedIn: Boolean(user) });

    const title = `${viewport.width}px, ${language}, ${state}`;
    if (screenshots) await page.screenshot({ path: path.join(screenshots, `${title.replaceAll(/[ ,]+/g, "-")}.png`) });
    if (!user && problems.length === 0) {
      const login = page.waitForRequest((request) => new URL(request.url()).pathname === "/api/oauth/login", { timeout: 5000 });
      await page.click(".auth-signin");
      await login.catch(() => problems.push("pressing Sign in does not start a sign-in"));
    }
    checked += 1;
    if (problems.length > 0) {
      failures += 1;
      console.error(`FAIL ${title}\n${problems.map((problem) => `     ${problem}`).join("\n")}`);
    }
  } finally {
    await context.close();
  }
}

try {
  const cases = VIEWPORTS.flatMap((viewport) => LANGUAGES.flatMap((language) => Object.keys(USERS).map((state) => [viewport, language, state])));
  // A few at a time: quick, without swamping a small CI machine.
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let next = cases.shift(); next; next = cases.shift()) await check(...next);
  }));
} finally {
  await browser.close();
}
console.log(`Header layout: ${checked - failures} of ${checked} cases passed.`);
if (failures > 0) process.exitCode = 1;

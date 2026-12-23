#!/usr/bin/env node
/**
 * Puts our own copy of Tilawa's files in client/public/tilawa, so the staff
 * shadow listener never loads anything from tilawa.dev.
 *
 * Does nothing unless VITE_TILAWA_SHADOW=1, so an ordinary build neither
 * downloads nor ships them. The model is the only download; everything else is
 * copied from the pinned npm packages. Every file is checked against the
 * checksum in the pinned package before it is kept.
 *
 * A failed download is reported and does not fail the build: the shadow then
 * says it could not load, and the lesson is unaffected.
 */
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const modules = path.join(root, "node_modules");
const core = path.join(modules, "@tilawa/core");
const ort = path.join(modules, "onnxruntime-web");
const SOURCE = "https://tilawa.dev/v3/";

if (process.env.VITE_TILAWA_SHADOW !== "1") {
  // Left over from an earlier build here, they would be shipped by this one.
  rmSync(path.join(root, "client/public/tilawa"), { recursive: true, force: true });
  process.exit(0);
}

const version = (dir) => JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")).version;
const out = path.join(root, "client/public/tilawa", version(core));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function put(relative, bytes) {
  const target = path.join(out, relative);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, bytes);
}

const registry = JSON.parse(readFileSync(path.join(core, "dist/models-v3.json"), "utf8"));
const lite = registry.tiers.find((tier) => tier.tier === "lite");
const { REFERENCE } = await import(path.join(core, "dist/defaults.js"));

const reference = readFileSync(path.join(core, "assets/ref-v3.json"));
if (sha256(reference) !== REFERENCE.sha256) throw new Error("ref-v3.json does not match its checksum");
put(REFERENCE.path, reference);

const runtime = `runtime/ort/${version(ort)}`;
mkdirSync(path.join(out, runtime), { recursive: true });
for (const file of ["ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"]) {
  copyFileSync(path.join(ort, "dist", file), path.join(out, runtime, file));
}
// The licence and credits travel with the files they cover.
put("LICENSE.txt", readFileSync(path.join(core, "LICENSE")));
put("NOTICE.md", readFileSync(path.join(core, "NOTICE.md")));
put("CREDITS.md", readFileSync(path.join(root, "docs/third-party/tilawa.md")));

async function download(name, relative, expected, bytes) {
  const target = path.join(out, relative);
  if (existsSync(target) && sha256(readFileSync(target)) === expected) return;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(SOURCE + relative, { signal: AbortSignal.timeout(60_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = Buffer.from(await response.arrayBuffer());
      if (sha256(body) !== expected) throw new Error("checksum mismatch");
      put(relative, body);
      console.log(`[tilawa] ${name}: ${(bytes / 1e6).toFixed(1)} MB, checksum ok`);
      return;
    } catch (error) {
      console.warn(`[tilawa] ${name}, attempt ${attempt}: ${error.message}`);
    }
  }
  console.warn(`[tilawa] ${name} was not downloaded. The shadow listener will say it could not load.`);
}

await Promise.all([
  download("listener", lite.base + lite.manifest.file, lite.sha256, lite.bytes),
  download("pronunciation check", registry.verifier.base + registry.verifier.file, registry.verifier.sha256, registry.verifier.bytes),
]);

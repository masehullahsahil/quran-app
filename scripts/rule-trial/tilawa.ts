/**
 * What Tilawa claims about each rule in the clips `trial.py prepare` made.
 *
 *   npx tsx scripts/rule-trial/tilawa.ts <dir> <runtime> [part of parts]
 *
 * `<runtime>` is any folder where `npm i @tilawa/core@2.5.1 onnxruntime-node`
 * was run: Node's version of the model runner is not something the app needs.
 * The claims go through the app's own adapter, so this and the staff panel
 * count the same way.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { applyTilawaEvent, startShadowTurn } from "../../client/src/shadow/tilawaAdapter";

const [folder, runtime, part = "0", parts = "1"] = process.argv.slice(2);
if (!folder || !runtime) throw new Error("usage: tilawa.ts <dir> <runtime> [part] [parts]");

const resolve = createRequire(path.resolve(runtime, "package.json")).resolve;
const { createTilawa, readWav } = await import(pathToFileURL(resolve("@tilawa/core/node")).href) as typeof import("@tilawa/core/node");
const reference = JSON.parse(readFileSync(resolve("@tilawa/core/assets/ref-v3.json"), "utf8")) as { ayahs: { s: number; a: number; w: string[] }[] };
const clips = (JSON.parse(readFileSync(path.join(folder, "clips.json"), "utf8")) as { file: string; surah: number; ayah: number }[])
  .filter((_, index) => index % Number(parts) === Number(part));

// The phone model, as in the panel.
const tilawa = await createTilawa({ telemetry: false, tier: "lite", threads: 1 });
const claims: Record<string, { rule: string; word: number; wordsLater: number; at: number }[]> = {};
for (const { file, surah, ayah } of clips) {
  const { samples, sampleRate } = await readWav(path.join(folder, file));
  const words = reference.ayahs.find((one) => one.s === surah && one.a === ayah)!.w.length;
  let turn = startShadowTurn({ surah, ayah, totalWords: words, fromWord: 1, tilawaWords: words });
  const session = tilawa.startMemorization({ surah, fromAyah: ayah, toAyah: ayah }, { pronunciation: true });
  // Timed by how much of the recording it had been given, as a reciter would have given it.
  let givenMs = 0;
  session.subscribe((event) => {
    if (event.type === "position") turn = applyTilawaEvent(turn, { ...event, word: event.observed[0]?.word ?? null }, givenMs);
    else if (event.type === "checker") turn = applyTilawaEvent(turn, event, givenMs);
  });
  const block = Math.round(sampleRate / 10);
  for (let at = 0; at < samples.length; at += block) {
    const samplesNow = samples.subarray(at, at + block);
    givenMs += (samplesNow.length / sampleRate) * 1_000;
    await session.pushAudio(samplesNow, sampleRate);
  }
  await session.end();
  session.dispose();
  claims[file] = turn.ruleNotes
    .filter((note) => note.state === "confirmed")
    .map(({ rule, wordIndex, wordsLater, atMs }) => ({ rule, word: wordIndex, wordsLater, at: atMs / 1_000 }));
}
writeFileSync(path.join(folder, `claims-tilawa-${part}.json`), JSON.stringify(claims));
await tilawa.dispose();
process.exit(0);

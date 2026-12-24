/**
 * How long staff would wait for Muaalem, through the app's own listener and the
 * real worker, with clips played at the speed they were recited.
 *
 *   MUAALEM_LIVE_API_KEY=... npx tsx scripts/rule-trial/realtime.ts <dir> <live route> <at once> <clips each>
 *
 * Counts everything but the internet between a phone and the server.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { createMuaalemListener, type Hear } from "../../client/src/shadow/muaalemLive";

const [folder, url, atOnce = "1", each = "4"] = process.argv.slice(2);
if (!folder || !url) throw new Error("usage: realtime.ts <dir> <live route> [at once] [clips each]");
const RATE = 16_000;
const BLOCK_MS = 20;

const hear: Hear = async (input) => {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${process.env.MUAALEM_LIVE_API_KEY ?? ""}` },
    body: JSON.stringify({ ...input, evidenceOrigin: "learner_microphone" }),
  });
  if (!response.ok) throw new Error(`worker said ${response.status}`);
  return await response.json() as Awaited<ReturnType<Hear>>;
};

/** `trial.py` writes plain 16 kHz, 16-bit mono. */
function samplesOf(file: string): Float32Array {
  const bytes = readFileSync(path.join(folder, file));
  const data = bytes.indexOf("data") + 8;
  return Float32Array.from({ length: Math.floor((bytes.length - data) / 2) }, (_, i) => bytes.readInt16LE(data + i * 2) / 32_768);
}

const clips = JSON.parse(readFileSync(path.join(folder, "clips.json"), "utf8")) as { file: string }[];
const late: number[] = [], roundTrip: number[] = [], compute: number[] = [];
let failed = 0;

async function recite(person: number): Promise<void> {
  for (let turn = 0; turn < Number(each); turn += 1) {
    const samples = samplesOf(clips[(person * Number(each) + turn) % clips.length].file);
    const listener = createMuaalemListener(hear);
    const turnId = `trial-${person}-${turn}-${Date.now()}`;
    listener.start(turnId, { surah: 5, ayah: 109, totalWords: 15, fromWord: 8 }, RATE);
    const began = performance.now();
    const block = (RATE * BLOCK_MS) / 1_000;
    for (let at = 0; at < samples.length; at += block) {
      const due = began + ((at + block) / RATE) * 1_000 - performance.now();
      if (due > 0) await new Promise((resolve) => { setTimeout(resolve, due); });
      listener.audio(turnId, samples.slice(at, at + block));
    }
    const take = await listener.end(turnId);
    if (!take) { failed += 1; continue; }
    late.push(...take.lateMs); roundTrip.push(...take.roundTripMs); compute.push(...take.computeMs);
  }
}

await Promise.all(Array.from({ length: Number(atOnce) }, (_, person) => recite(person)));
const spread = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (share: number) => (sorted[Math.floor(sorted.length * share)] / 1_000).toFixed(2);
  return sorted.length ? `${at(0.5)} s, 9 in 10 within ${at(0.9)} s` : "none";
};
console.log(`${atOnce} at once, ${failed} takes failed | after the word: ${spread(late)} (${late.length} words) | round trip: ${spread(roundTrip)} | model: ${spread(compute)}`);

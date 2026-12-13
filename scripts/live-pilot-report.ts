/**
 * Offline live word-position pilot report (Slice 3) for one finished run.
 *
 *   pnpm report:live-pilot quran-validation-bundle-run_….json labels.json [out-dir]
 *
 * Reads the staff evidence bundle (browser log + server ledger) and the staff
 * ground-truth label file (`quran.validation.live-labels.v1`), joins them on
 * run and turn IDs, and prints the markdown report. With an output directory
 * it also writes `live-pilot-report-<runId>.json` and `.md` there.
 * Report-only: it reads saved files and changes nothing in the app.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { ledgerFromSavedFile } from "../server/validation/attemptExport";
import { parseLivePilotLabels } from "../server/validation/livePilotLabels";
import { buildLivePilotReport, renderLivePilotMarkdown } from "../server/validation/livePilotReport";

const [bundleFile, labelsFile, outDir] = process.argv.slice(2);
if (!bundleFile || !labelsFile) {
  console.error("usage: live-pilot-report <bundle.json> <labels.json> [out-dir]");
  process.exit(2);
}
const bundle = JSON.parse(await readFile(bundleFile, "utf8")) as unknown;
const ledger = ledgerFromSavedFile(bundle) as { runId?: unknown } | null;
const runId = typeof ledger?.runId === "string" ? ledger.runId : undefined;
const parsed = parseLivePilotLabels(JSON.parse(await readFile(labelsFile, "utf8")), runId);
if (!parsed.ok) {
  console.error(`Label file rejected: ${parsed.error}`);
  process.exit(1);
}
const report = buildLivePilotReport(parsed.value, { server: bundle });
if (!report) {
  console.error("No validation ledger with a well-formed run ID matching the labels was found.");
  process.exit(1);
}
const markdown = renderLivePilotMarkdown(report);
if (outDir) {
  await mkdir(outDir, { recursive: true });
  await writeFile(path.join(outDir, `live-pilot-report-${report.runId}.json`), `${JSON.stringify(report, null, 2)}\n`);
  await writeFile(path.join(outDir, `live-pilot-report-${report.runId}.md`), markdown);
}
process.stdout.write(markdown);

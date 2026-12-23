/**
 * Staff-only comparison of Tilawa with the current tutor.
 *
 * Tilawa listens to the same turns and is never asked what to do: this panel is
 * the only place its answers appear. Rows hold word numbers and times, live in
 * page memory, and go on reload. English because staff read it, learners do not.
 */
import React, { useEffect, useRef, useState } from "react";
import { countQuranWords } from "./tilawaAdapter";
import { attachPcm, shadowSupported } from "./pcmTap";
import {
  createShadowController,
  INITIAL_SHADOW_STATE,
  type AttachPcm,
  type ShadowController,
  type ShadowLesson,
  type ShadowStatus,
  type ShadowWorker,
} from "./shadowController";
import { RULE_COVERAGE, RULES, scoreRules, type Rule } from "./ruleEvidence";
import { agreement, PLANNED_TAKES, scoreTakes, type ShadowRow, type ShadowVerdict, type TakePlan } from "./shadowComparison";
import type { ShadowTap } from "./shadowTap";
import { TILAWA_ASSET_PATH } from "./tilawaAssets";

export type TilawaShadowPanelProps = {
  tap: ShadowTap;
  /** The hands-free tutor is running. The model is not fetched before that. */
  tutorOpen: boolean;
  surah: number;
  ayah: number | null;
  /** The ayah on screen, only to count its words. */
  arabic: string;
  fromWord: number;
  /** Replaced in tests. */
  runtime?: { supported: boolean; createWorker: () => ShadowWorker; attachPcm: AttachPcm };
};

const browserRuntime = () => ({
  supported: shadowSupported(),
  createWorker: () => new Worker(new URL("./tilawa.worker.ts", import.meta.url), { type: "module" }) as ShadowWorker,
  attachPcm,
});

const seconds = (ms: number) => `${(ms / 1_000).toFixed(1)} s`;

function statusText(status: ShadowStatus): string {
  switch (status.kind) {
    case "idle": return "Loads when the tutor starts.";
    case "loading": return `Loading the model, ${Math.round(status.fraction * 100)}%. Times are late for anything recited before it is ready.`;
    case "ready": return `Ready: ${status.model}, loaded in ${seconds(status.loadMs)}${status.fromCache ? " from this device" : ""}.`;
    case "unsupported": return "This browser cannot run Tilawa. The tutor is unaffected.";
    case "failed": return `Tilawa could not load (${status.stage}). The tutor is unaffected.`;
  }
}

export function verdictText(verdict: ShadowVerdict): string {
  const at = verdict.atMs === null ? "" : `, ${seconds(verdict.atMs)}`;
  switch (verdict.kind) {
    case "completed": return `completed${at}`;
    case "mistake": return `${verdict.mistake} word ${verdict.wordIndex}${at}`;
    case "unfinished": return `stopped before word ${verdict.wordIndex}${at}`;
    case "uncertain": return `uncertain${at}`;
    case "none": return "no answer";
  }
}

const AGREEMENT_TEXT = {
  same: "same",
  "different-word": "different word",
  "only-tilawa": "only Tilawa found a mistake",
  "only-current": "only the tutor found a mistake",
  "position-differs": "different place",
  "not-compared": "not compared",
} as const;

const planText = (plan: TakePlan | null) => (!plan ? "not marked" : plan.kind === "clean" ? "clean" : `${plan.rule ?? "word"} mistake at word ${plan.wordIndex}`);

/** What Tilawa claimed about letters and rules. Null when it was not asked. */
function rulesText({ rules }: ShadowRow): string | null {
  if (!rules) return null;
  if (!rules.notes.length) return "rules: nothing flagged";
  return `rules: ${rules.notes.map((note) => [
    `${note.rule}${note.detail ? ` ${note.detail}` : ""} word ${note.wordIndex}`,
    note.state === "uncertain" ? "not sure" : `${seconds(note.atMs)}, ${note.wordsLater} words later`,
  ].join(" ")).join("; ")}`;
}

/** The rows as text to paste into the test sheet. Numbers only. */
export function resultsText(rows: readonly ShadowRow[]): string {
  return [...rows].reverse().map((row, index) => [
    `${index + 1}. ${row.surah}:${row.ayah}`,
    planText(row.plan),
    `tutor: ${verdictText(row.current)}`,
    `Tilawa: ${verdictText(row.tilawa)}`,
    row.computeRatio === null ? "load n/a" : `load ${row.computeRatio.toFixed(2)}`,
    rulesText(row),
  ].filter(Boolean).join(" | ")).join("\n");
}

function PlanPicker({ label, plan, rules, onChange }: {
  label: string;
  plan: TakePlan | null;
  /** Rules are being checked, so a mistake may be planted in one. */
  rules: boolean;
  onChange: (plan: TakePlan | null) => void;
}) {
  return (
    <span className="tilawa-shadow-plan">
      <label>{label}{" "}
        <select
          value={plan?.kind ?? ""}
          onChange={(event) => {
            const kind = event.target.value;
            onChange(kind === "clean" ? { kind } : kind === "planted" ? { kind, wordIndex: 1 } : null);
          }}
        >
          <option value="">not marked</option>
          <option value="clean">clean</option>
          <option value="planted">planted mistake</option>
        </select>
      </label>
      {plan?.kind === "planted" && <label>{" "}at word{" "}
        <input
          type="number"
          min={1}
          value={plan.wordIndex}
          onChange={(event) => onChange({ ...plan, wordIndex: Math.max(1, Number(event.target.value) || 1) })}
        />
      </label>}
      {rules && plan?.kind === "planted" && <label>{" "}in{" "}
        <select
          value={plan.rule ?? ""}
          onChange={(event) => onChange({ ...plan, rule: RULES.find((rule) => rule === event.target.value) })}
        >
          <option value="">the word itself</option>
          {RULES.map((rule) => <option key={rule} value={rule}>{rule}</option>)}
        </select>
      </label>}
    </span>
  );
}

/** Counts beside every rule, and no pass or fail: only qualified reviewers can set that. */
function RuleTable({ rows }: { rows: readonly ShadowRow[] }) {
  const scores = scoreRules(rows);
  return (
    <table>
      <caption>Letters and rules: what Tilawa claimed. Not a judgement of the reciter, and never for learners.</caption>
      <thead><tr><th>Rule</th><th>Planted, caught</th><th>Clean words flagged</th><th>Words late</th></tr></thead>
      <tbody>
        {RULES.map((rule: Rule) => {
          const score = scores[rule];
          return (
            <tr key={rule}>
              <th title={RULE_COVERAGE[rule]}>{rule}</th>
              <td>{score.caught} of {score.planted}{score.unsure > 0 && `, ${score.unsure} not sure`}</td>
              <td>{score.cleanFlagged} of {score.cleanWords}</td>
              <td>{score.wordsLater.length ? score.wordsLater.join(", ") : "none"}</td>
            </tr>
          );
        })}
        <tr><th>waqf endings</th><td colSpan={3}>not checked by Tilawa</td></tr>
      </tbody>
    </table>
  );
}

export default function TilawaShadowPanel(props: TilawaShadowPanelProps) {
  const { tap, tutorOpen } = props;
  const [state, setState] = useState(INITIAL_SHADOW_STATE);
  const [pronunciation, setPronunciation] = useState(false);
  const [copied, setCopied] = useState(false);
  const controllerRef = useRef<ShadowController | null>(null);
  const runtimeRef = useRef(props.runtime);

  const lessonRef = useRef<ShadowLesson | null>(null);
  lessonRef.current = props.ayah === null
    ? null
    : { surah: props.surah, ayah: props.ayah, totalWords: countQuranWords(props.arabic), fromWord: props.fromWord };

  useEffect(() => {
    const runtime = runtimeRef.current ?? browserRuntime();
    const controller = createShadowController({
      tap,
      lesson: () => lessonRef.current,
      onChange: setState,
      ...runtime,
    });
    controllerRef.current = controller;
    return () => {
      controller.dispose();
      controllerRef.current = null;
      setState(INITIAL_SHADOW_STATE);
    };
  }, [tap]);

  const pronunciationRef = useRef(pronunciation);
  pronunciationRef.current = pronunciation;
  useEffect(() => {
    if (tutorOpen) controllerRef.current?.load({ pronunciation: pronunciationRef.current });
  }, [tutorOpen, tap]);

  const score = scoreTakes(state.rows);
  return (
    <details className="tilawa-shadow" dir="ltr" lang="en">
      <summary>Tilawa shadow (staff only) · {state.status.kind} · {state.rows.length} turns</summary>
      <p>Silent test. The tutor does not use anything shown here. Numbers only, cleared on reload.</p>
      <p role="status">{statusText(state.status)}</p>
      {state.notice && <p>{state.notice}</p>}
      {state.status.kind === "idle" && (
        <label>
          <input type="checkbox" checked={pronunciation} onChange={(event) => setPronunciation(event.target.checked)} />
          {" "}Also check letters and tajweed rules (often wrong; never for learners)
        </label>
      )}
      <PlanPicker label="Next take:" plan={state.nextPlan} rules={pronunciation} onChange={(plan) => controllerRef.current?.setNextPlan(plan)} />
      <p>
        Marked takes: {score.clean + score.planted} of {PLANNED_TAKES}. False corrections on {score.clean} clean: Tilawa {score.tilawaFalse}, tutor {score.currentFalse}.
        {" "}Caught of {score.planted} planted: Tilawa {score.tilawaCaught}, tutor {score.currentCaught}.
        {score.passes !== null && <strong>{score.passes ? " Accuracy: pass." : " Accuracy: fail."}</strong>}
      </p>
      {state.rows.some((row) => row.rules) && <RuleTable rows={state.rows} />}
      {state.rows.length > 0 && (
        <button
          type="button"
          onClick={() => { void navigator.clipboard?.writeText(resultsText(state.rows)).then(() => setCopied(true), () => setCopied(false)); }}
        >
          {copied ? "Copied" : "Copy results"}
        </button>
      )}
      <ol>
        {state.rows.map((row) => (
          <li key={row.turnId}>
            <strong>{row.surah}:{row.ayah}</strong> · {AGREEMENT_TEXT[agreement(row)]}<br />
            Tutor: {verdictText(row.current)}<br />
            Tilawa: {verdictText(row.tilawa)}{row.abstained && " (word counts differ)"}
            {row.computeRatio !== null && ` · load ${row.computeRatio.toFixed(2)}${row.computeRatio > 1 ? " (too slow for this device)" : ""}`}
            {row.rules && <><br />{rulesText(row)}</>}<br />
            <PlanPicker label="Take was:" plan={row.plan} rules={pronunciation} onChange={(plan) => controllerRef.current?.setPlan(row.turnId, plan)} />
          </li>
        ))}
      </ol>
      <p>
        <a href={`${TILAWA_ASSET_PATH}LICENSE.txt`}>Tilawa licence</a> · <a href={`${TILAWA_ASSET_PATH}CREDITS.md`}>Credits</a> · Quran text: <a href="https://tanzil.net">Tanzil</a>
      </p>
    </details>
  );
}

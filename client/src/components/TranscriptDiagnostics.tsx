/**
 * Staff-only view of what the speech service returned and how it was judged.
 *
 * It shows what the review response already sent to this browser; nothing here
 * decides anything. Attempts live in React state only, so a reload clears them,
 * and they must never be logged, stored or sent. Shown only with the diagnostics
 * flag on and an admin signed in. Labels are English because staff read them,
 * learners do not.
 */
import React, { useCallback, useEffect, useState } from "react";
import type { AlignedWord, VerseFollowingResult } from "@shared/verseFollowing";
import type { FocusedWordResult } from "@shared/wordCorrection";

export const MAX_DIAGNOSTIC_ATTEMPTS = 5;

/** The flag must be set explicitly: a development build alone does not count. */
export function transcriptDiagnosticsAllowed(flag: string | undefined, role: string | null | undefined): boolean {
  return flag === "1" && role === "admin";
}

export type DiagnosticAttempt = {
  surah: number;
  ayah: number;
  scope: "ayah" | "word";
  transcript: string;
  words: AlignedWord[];
  extraWords: AlignedWord[];
  /** Why the place moved or stayed. */
  reason: VerseFollowingResult["reason"];
  evidence: VerseFollowingResult["evidence"];
  /** Present for a one-word turn, where the word's own verdict decides. */
  focusedWord: FocusedWordResult | null;
};

type NumberedAttempt = DiagnosticAttempt & { number: number };

/** The last few attempts, newest first. Forgets them when staff access ends. */
export function useTranscriptDiagnostics(allowed: boolean) {
  const [attempts, setAttempts] = useState<NumberedAttempt[]>([]);

  useEffect(() => {
    if (!allowed) setAttempts((current) => (current.length ? [] : current));
  }, [allowed]);

  const record = useCallback((attempt: DiagnosticAttempt) => {
    if (!allowed) return;
    setAttempts((current) => [
      { ...attempt, number: (current[0]?.number ?? 0) + 1 },
      ...current,
    ].slice(0, MAX_DIAGNOSTIC_ATTEMPTS));
  }, [allowed]);

  return { attempts: allowed ? attempts : [], record };
}

export function TranscriptDiagnostics({ attempts }: { attempts: NumberedAttempt[] }) {
  return (
    <section className="transcript-diagnostics" aria-label="Transcript diagnostics" dir="ltr" lang="en">
      <strong>Last {MAX_DIAGNOSTIC_ATTEMPTS} transcripts (staff only, cleared on reload)</strong>
      {attempts.length === 0 && <p>No attempts yet.</p>}
      {attempts.map((attempt) => (
        <article key={attempt.number}>
          <p>
            #{attempt.number} · {attempt.surah}:{attempt.ayah} · {attempt.scope} mode · {attempt.reason} · {attempt.evidence} evidence
            {attempt.focusedWord && ` · word ${attempt.focusedWord.recognition}: ${attempt.focusedWord.reason}`}
          </p>
          <p lang="ar" dir="rtl">{attempt.transcript || "—"}</p>
          <ol>
            {[...attempt.words, ...attempt.extraWords].map((word, index) => (
              <li key={index}>
                {word.wordIndex ?? "+"} {word.status}: <bdi lang="ar">{word.expected || "—"}</bdi> / heard <bdi lang="ar">{word.heard ?? "—"}</bdi>
              </li>
            ))}
          </ol>
        </article>
      ))}
    </section>
  );
}

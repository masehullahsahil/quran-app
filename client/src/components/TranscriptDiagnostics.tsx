/**
 * Staff-only view of what the speech service returned and how it was judged.
 *
 * It shows what the review response already sent to this browser; nothing here
 * decides anything. Attempts live in React state only, so a reload clears them,
 * and they must never be logged, stored or sent. Shown only with the diagnostics
 * flag on and an admin signed in, or on a Preview deployment, where phone tests
 * are done and nobody but the team can sign in. Labels are English because staff
 * read them, learners do not.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AlignedWord, VerseFollowingResult } from "@shared/verseFollowing";
import type { FocusedWordResult } from "@shared/wordCorrection";

export const MAX_DIAGNOSTIC_ATTEMPTS = 5;

/** The flag must be set explicitly: a development build alone does not count. */
export function transcriptDiagnosticsAllowed(flag: string | undefined, role: string | null | undefined): boolean {
  return flag === "1" && role === "admin";
}

/** Set by the build, for a Preview deployment only. See vite.config.ts. */
export function previewDiagnosticsOn(): boolean {
  return import.meta.env.VITE_PREVIEW_DIAGNOSTICS === "1";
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
  /** The word the tutor was told to teach, if any. */
  taughtWord?: number | null;
  /** Present for a one-word turn, where the word's own verdict decides. */
  focusedWord: FocusedWordResult | null;
};

type NumberedAttempt = DiagnosticAttempt & { number: number };

/**
 * The last few attempts, newest first, for one signed-in admin (null: nobody).
 *
 * `access` is a fresh object each time that person changes, sign-out included.
 * A review still in flight across the change holds the old one, so its late
 * answer is dropped instead of reappearing for whoever signs in next.
 */
export function useTranscriptDiagnostics(viewerId: number | null) {
  const access = useMemo(() => (viewerId === null ? null : { viewerId }), [viewerId]);
  const currentAccess = useRef(access);
  currentAccess.current = access;
  const [held, setHeld] = useState<{ access: typeof access; attempts: NumberedAttempt[] }>({ access, attempts: [] });

  useEffect(() => {
    setHeld((current) => (current.access === access ? current : { access, attempts: [] }));
  }, [access]);

  const record = useCallback((attempt: DiagnosticAttempt) => {
    if (!access || currentAccess.current !== access) return;
    setHeld((current) => {
      const earlier = current.access === access ? current.attempts : [];
      return {
        access,
        attempts: [{ ...attempt, number: (earlier[0]?.number ?? 0) + 1 }, ...earlier].slice(0, MAX_DIAGNOSTIC_ATTEMPTS),
      };
    });
  }, [access]);

  return { attempts: access && held.access === access ? held.attempts : [], record };
}

/** The last turns, short enough to be read in one phone screenshot. */
export function TranscriptLines({ attempts }: { attempts: NumberedAttempt[] }) {
  return (
    <div data-testid="transcript-lines">
      {attempts.length === 0 && <div>Heard: nothing sent yet</div>}
      {attempts.slice(0, 3).map((attempt) => (
        <div key={attempt.number}>
          #{attempt.number} {attempt.surah}:{attempt.ayah} {attempt.scope}: <bdi lang="ar">{attempt.transcript || "(empty)"}</bdi>
          {" → "}{attempt.focusedWord ? attempt.focusedWord.reason : attempt.reason}
          {attempt.taughtWord ? `, word ${attempt.taughtWord}` : ""}
        </div>
      ))}
    </div>
  );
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

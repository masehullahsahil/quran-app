/**
 * The one thin wire between the lesson and the staff-only shadow listener.
 *
 * The lesson writes to it and never reads from it, so nothing the shadow does
 * can reach a learner. Null for everyone who is not allowed to see the shadow,
 * and then no call is made at all.
 */
import { useMemo } from "react";
import type { LiveWordOmittedEvent } from "@shared/liveRecitation";
import type { VerseFollowingResult } from "@shared/verseFollowing";

/** The build must ask for it and the server must say this person is staff. */
export function tilawaShadowAllowed(flag: string | undefined, role: string | null | undefined): boolean {
  return flag === "1" && role === "admin";
}

/** The microphone as the lesson already holds it. A second one is never opened. */
export type ShadowAudioSource = { context: AudioContext; source: AudioNode };

export type ShadowCaptureEvent =
  | { type: "turn-opened"; turnId: string; scope: "ayah" | "word"; audio: ShadowAudioSource | null }
  /**
   * The app's own voice has left the room and the detector is listening.
   * `replayMs` of sound just before this already belongs to the learner.
   */
  | { type: "turn-armed"; turnId: string; replayMs: number }
  /** `submitted`: the recording goes to the tutor. False when it was abandoned or interrupted. */
  | { type: "turn-closed"; turnId: string; submitted: boolean };

export type ShadowEvent =
  | ShadowCaptureEvent
  | { type: "reviewed"; turnId: string; following: Pick<VerseFollowingResult, "reason" | "expectedWordIndex" | "correctionFocus"> }
  | { type: "interrupted"; turnId: string; omission: Pick<LiveWordOmittedEvent, "targetWordIndex"> };

export type ShadowTap = {
  emit: (event: ShadowEvent) => void;
  subscribe: (listener: (event: ShadowEvent) => void) => () => void;
};

export function createShadowTap(): ShadowTap {
  const listeners = new Set<(event: ShadowEvent) => void>();
  return {
    emit(event) {
      for (const listener of Array.from(listeners)) {
        // A fault in the shadow is the shadow's problem, never the lesson's.
        try { listener(event); } catch (error) { console.warn("[tilawa-shadow] listener failed", error); }
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export function useShadowTap(allowed: boolean): ShadowTap | null {
  return useMemo(() => (allowed ? createShadowTap() : null), [allowed]);
}

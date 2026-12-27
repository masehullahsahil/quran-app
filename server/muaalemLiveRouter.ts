/**
 * Staff-only live trial of Quran Muaalem. See docs/muaalem-live.md.
 *
 * Passes the newest sound of an admin's take to the model worker and passes back
 * rule names, word numbers and times. Nothing is stored or logged here, no
 * learner route calls this, and no answer can reach a correction or progress.
 */
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { ENV } from "./_core/env";
import { adminProcedure, router } from "./_core/trpc";

const TIMEOUT_MS = 8_000;
/** Ten seconds of 16 kHz, 16-bit sound in base64, the most the worker takes. */
const MAX_AUDIO_CHARS = 430_000;

const position = z.number().int().nonnegative();
/** Anything the worker sends beyond this is dropped, so a heard sound cannot come through. */
const workerAnswer = z.object({
  totalWords: position,
  answers: z.array(z.object({
    rule: z.string().max(40).regex(/^[a-z ,]+$/),
    word: position,
    right: z.boolean().nullable(),
  })).max(2_000),
  words: z.array(z.object({ word: position, startMs: position, endMs: position })).max(300),
  heardMs: position,
  computeMs: position,
});
export type MuaalemLiveAnswer = z.infer<typeof workerAnswer>;

const configured = () => Boolean(ENV.muaalemLiveUrl && ENV.muaalemLiveApiKey);

export const muaalemLiveRouter = router({
  available: adminProcedure.query(() => ({ available: configured() })),

  hear: adminProcedure.input(z.object({
    turnId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
    surah: z.number().int().min(1).max(114),
    ayah: z.number().int().min(1).max(286),
    fromWord: z.number().int().min(1).max(300),
    pcm16Base64: z.string().max(MAX_AUDIO_CHARS),
    ended: z.boolean(),
    /** Staff withdrew the take: forget it unheard. */
    dropped: z.boolean().optional(),
  })).mutation(async ({ input }): Promise<MuaalemLiveAnswer> => {
    if (!configured()) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Muaalem live is not configured." });
    try {
      const response = await fetch(ENV.muaalemLiveUrl, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${ENV.muaalemLiveApiKey}` },
        body: JSON.stringify({ ...input, evidenceOrigin: "learner_microphone" }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (response.ok) return workerAnswer.parse(await response.json());
    } catch { /* unreachable, too slow, or not an answer: all the same to staff */ }
    throw new TRPCError({ code: "BAD_GATEWAY", message: "Muaalem did not answer." });
  }),
});

export const ENV = {
  // Session token app claim. Formerly the Manus OAuth client ID; Manus is
  // gone, but the session token still embeds this value and verifySession
  // requires it non-empty, so keep it set in Vercel (any stable value
  // works, e.g. "quran-app"). See server/_core/sdk.ts.
  appId: process.env.VITE_APP_ID ?? "",
  cookieSecret: process.env.JWT_SECRET ?? "",
  databaseUrl: process.env.DATABASE_URL ?? "",
  ownerOpenId: process.env.OWNER_OPEN_ID?.trim() ?? "",
  isProduction: process.env.NODE_ENV === "production",
  // Google OAuth (replaces Manus OAuth). Client ID is public; the secret
  // stays server-side. PUBLIC_APP_URL is the canonical app origin used to
  // build the OAuth redirect URI.
  googleClientId: process.env.GOOGLE_CLIENT_ID ?? "",
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET ?? "",
  publicAppUrl: process.env.PUBLIC_APP_URL ?? "",
  // Set by Vercel itself: which kind of deployment this is, and production's
  // host name. A Preview signs in through production (see oauthState.ts).
  vercelEnv: process.env.VERCEL_ENV ?? "",
  vercelProductionHost: process.env.VERCEL_PROJECT_PRODUCTION_URL ?? "",
  ownerEmail: process.env.OWNER_EMAIL ?? "",
  forgeApiUrl: process.env.BUILT_IN_FORGE_API_URL ?? "",
  forgeApiKey: process.env.BUILT_IN_FORGE_API_KEY ?? "",
  // Archiving learners' recitation audio is opt-in. Recordings are voice
  // data: keep them only when the operator has deliberately chosen to (and
  // has a retention policy for the bucket), never merely because storage
  // happens to be configured for something else.
  archiveRecitationAudio:
    process.env.RECITATION_ARCHIVE_AUDIO === "1" ||
    process.env.RECITATION_ARCHIVE_AUDIO?.toLowerCase() === "true",
  // Direct OpenAI access, used by _core/llm.ts and _core/voiceTranscription.ts.
  // Only the key has to be set; the base URL is overridable so the same code
  // can point at an OpenAI-compatible gateway or a local test double.
  openaiApiKey: process.env.OPENAI_API_KEY ?? "",
  openaiBaseUrl: process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1",
  // Keep the deployed model explicit and allow a preview deployment to test a
  // candidate against the same real-device flow. Unknown values fail safely
  // to the existing production model; config validation reports the typo.
  openaiTranscriptionModel:
    process.env.OPENAI_TRANSCRIPTION_MODEL === "gpt-transcribe"
      ? "gpt-transcribe" as const
      : "whisper-1" as const,
  openaiTranscriptionTimeoutMs: Number.parseInt(process.env.OPENAI_TRANSCRIPTION_TIMEOUT_MS ?? "25000", 10) || 25000,
  openaiChatTimeoutMs: Number.parseInt(process.env.OPENAI_CHAT_TIMEOUT_MS ?? "20000", 10) || 20000,
  // Quran.com content API. Public and key-free; the base URL is overridable so
  // the reader can be pointed at a mirror or a local fixture server when
  // api.quran.com is unreachable (restricted networks, offline development).
  quranApiBaseUrl: process.env.QURAN_API_BASE_URL ?? "https://api.quran.com/api/v4",
  // Optional Quran-aware acoustic evaluator. This is a separately deployed
  // service because specialised speech models exceed the app host's resources.
  // Keep its credentials server-only: neither value may use a VITE_ prefix.
  quranEvaluatorUrl: process.env.QURAN_EVALUATOR_URL ?? "",
  quranEvaluatorApiKey: process.env.QURAN_EVALUATOR_API_KEY ?? "",
  quranEvaluatorTimeoutMs: Number.parseInt(process.env.QURAN_EVALUATOR_TIMEOUT_MS ?? "8000", 10) || 8000,
  quranEvaluatorPrimaryCorrections:
    process.env.QURAN_EVALUATOR_PRIMARY_CORRECTIONS === "1" ||
    process.env.QURAN_EVALUATOR_PRIMARY_CORRECTIONS?.toLowerCase() === "true",
  // Staff-only live trial of Quran Muaalem. Without both values it does not exist.
  muaalemLiveUrl: process.env.MUAALEM_LIVE_URL ?? "",
  muaalemLiveApiKey: process.env.MUAALEM_LIVE_API_KEY ?? "",
};

/** The one account that is made an admin, named by OWNER_OPEN_ID. */
export const isOwner = (openId: string) => openId !== "" && openId === ENV.ownerOpenId;

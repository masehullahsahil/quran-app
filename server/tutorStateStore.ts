import { TRPCError } from "@trpc/server";

/**
 * Where the live lesson is kept between requests.
 *
 * On a serverless deployment two consecutive requests may be answered by two
 * different instances, so anything held in process memory can be missing on the
 * next call. With the Redis REST settings present (the same two the rate limiter
 * uses), every entry lives there. Without them, which is local development and
 * tests, entries live in this process.
 *
 * There is deliberately no path from one to the other. If Redis is configured
 * and does not answer, the caller gets `TutorStateUnavailableError`: reading an
 * empty local map instead would report a lesson that still exists as lost.
 *
 * Every entry carries a version, and every write names the version it replaces.
 * All entries of one `swap` are checked and written together or not at all.
 */
export type TutorStateEntry = { version: string; payload: string };

export type TutorStateChange = {
  key: string;
  /** The version that must be there now. Null: nothing may be there. */
  expect: string | null;
  action:
    | { type: "set"; entry: TutorStateEntry; ttlSeconds: number }
    | { type: "delete" }
    /** Leave the value alone and renew its expiry. */
    | { type: "touch"; ttlSeconds: number };
};

/** `conflictKey` is the first entry that was not at the expected version. */
export type TutorStateSwap = { ok: true } | { ok: false; conflictKey: string };

export type TutorStateStore = {
  kind: "redis" | "memory";
  /** Read one entry and renew its expiry. */
  readAndRenew(key: string, ttlSeconds: number): Promise<TutorStateEntry | null>;
  read(keys: string[]): Promise<Array<TutorStateEntry | null>>;
  swap(changes: TutorStateChange[]): Promise<TutorStateSwap>;
};

/** A lesson in use never expires; an abandoned one is gone within two hours. */
export const TUTOR_SESSION_TTL_SECONDS = 2 * 60 * 60;
export const TUTOR_STREAM_TTL_SECONDS = 15 * 60;
/** Just past the function's 60 s limit, so only a dead request can outlive it. */
export const TUTOR_LOCK_TTL_SECONDS = 65;

const STORE_TIMEOUT_MS = 4_000;

/**
 * The store did not answer. Says nothing about the lesson, which is still where
 * it was; it must never be reported as lost.
 */
export class TutorStateUnavailableError extends TRPCError {
  constructor() {
    super({
      code: "SERVICE_UNAVAILABLE",
      message: "The live lesson is temporarily unavailable. Your place is kept. Please try again shortly.",
    });
    this.name = "TutorStateUnavailableError";
  }
}

/** Preview and production may share one database, so they never share a key. */
function environmentPrefix(): string {
  const environment = process.env.VERCEL_ENV?.trim();
  return environment === "production" || environment === "preview" ? environment : "development";
}

export function tutorStateKey(kind: "session" | "stream" | "lock", id: string): string {
  return `miqra:tutor:v1:${environmentPrefix()}:${kind}:${id}`;
}

export function getTutorStateStore(): TutorStateStore {
  const url = process.env.RECITATION_RATE_LIMIT_REDIS_REST_URL?.trim();
  const token = process.env.RECITATION_RATE_LIMIT_REDIS_REST_TOKEN?.trim();
  if (!url && !token) return memoryStore;
  // Half a configuration is a mistake, not a request for process memory.
  if (!url || !token) throw unavailable("configuration");
  return redisStore(url, token);
}

function unavailable(reason: string): TutorStateUnavailableError {
  // Class of failure only: no key, no value, no address.
  console.warn("[tutor] shared lesson store unavailable", { reason });
  return new TutorStateUnavailableError();
}

/* ----------------------------------------------------------------- redis */

function encode(entry: TutorStateEntry): string {
  return `${entry.version}\n${entry.payload}`;
}

function decode(value: unknown): TutorStateEntry | null {
  if (value === null || value === undefined) return null;
  const split = typeof value === "string" ? value.indexOf("\n") : -1;
  // Present but unreadable is a store problem, not a missing lesson.
  if (typeof value !== "string" || split < 0) throw unavailable("unreadable-value");
  return { version: value.slice(0, split), payload: value.slice(split + 1) };
}

/**
 * Compare every version, then apply every change. Redis runs a script without
 * interleaving anything else, which is what makes the group atomic.
 *
 * ARGV holds four values per key: expected version ("" for absent), action,
 * value, ttl. Returns 0, or the 1-based position of the first mismatch.
 */
export const TUTOR_SWAP_SCRIPT = `
for i = 1, #KEYS do
  local expected = ARGV[(i - 1) * 4 + 1]
  local current = redis.call('GET', KEYS[i])
  if expected == '' then
    if current then return i end
  elseif not current or string.sub(current, 1, #expected + 1) ~= expected .. '\\n' then
    return i
  end
end
for i = 1, #KEYS do
  local base = (i - 1) * 4
  local action = ARGV[base + 2]
  if action == 'set' then
    redis.call('SET', KEYS[i], ARGV[base + 3], 'EX', ARGV[base + 4])
  elseif action == 'delete' then
    redis.call('DEL', KEYS[i])
  else
    redis.call('EXPIRE', KEYS[i], ARGV[base + 4])
  end
end
return 0
`.trim();

function redisStore(url: string, token: string): TutorStateStore {
  const command = async (parts: Array<string | number>): Promise<unknown> => {
    let payload: { result?: unknown; error?: string };
    try {
      const response = await fetch(url.replace(/\/+$/, ""), {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(parts),
        signal: AbortSignal.timeout(STORE_TIMEOUT_MS),
      });
      if (!response.ok) throw unavailable(`http-${response.status}`);
      payload = await response.json() as typeof payload;
    } catch (error) {
      if (error instanceof TutorStateUnavailableError) throw error;
      throw unavailable(error instanceof Error && error.name === "TimeoutError" ? "timeout" : "unreachable");
    }
    if (payload.error || !("result" in payload)) throw unavailable("command-refused");
    return payload.result;
  };

  return {
    kind: "redis",
    async readAndRenew(key, ttlSeconds) {
      return decode(await command(["GETEX", key, "EX", ttlSeconds]));
    },
    async read(keys) {
      const values = await command(["MGET", ...keys]);
      if (!Array.isArray(values) || values.length !== keys.length) throw unavailable("unreadable-value");
      return values.map(decode);
    },
    async swap(changes) {
      const args = changes.flatMap(({ expect, action }) => [
        expect ?? "",
        action.type,
        action.type === "set" ? encode(action.entry) : "",
        action.type === "delete" ? 0 : action.ttlSeconds,
      ]);
      const conflict = Number(await command([
        "EVAL", TUTOR_SWAP_SCRIPT, changes.length, ...changes.map((change) => change.key), ...args,
      ]));
      if (conflict === 0) return { ok: true };
      const key = changes[conflict - 1]?.key;
      if (!key) throw unavailable("unreadable-value");
      return { ok: false, conflictKey: key };
    },
  };
}

/* ---------------------------------------------------------------- memory */

const MEMORY_STATE = Symbol.for("quran-app.tutor-state");
type MemoryEntry = TutorStateEntry & { expiresAt: number };
const shared = globalThis as typeof globalThis & { [MEMORY_STATE]?: Map<string, MemoryEntry> };
const memory = (shared[MEMORY_STATE] ??= new Map<string, MemoryEntry>());
const MAX_MEMORY_ENTRIES = 1_500;

function memoryGet(key: string): MemoryEntry | null {
  const entry = memory.get(key);
  if (!entry) return null;
  if (entry.expiresAt > Date.now()) return entry;
  memory.delete(key);
  return null;
}

function memorySet(key: string, entry: TutorStateEntry, ttlSeconds: number) {
  // Re-inserted, so the oldest key in the map is the least recently used.
  memory.delete(key);
  memory.set(key, { version: entry.version, payload: entry.payload, expiresAt: Date.now() + ttlSeconds * 1_000 });
  if (memory.size <= MAX_MEMORY_ENTRIES) return;
  const oldest = memory.keys().next().value;
  if (oldest) memory.delete(oldest);
}

const memoryStore: TutorStateStore = {
  kind: "memory",
  async readAndRenew(key, ttlSeconds) {
    const entry = memoryGet(key);
    if (entry) memorySet(key, entry, ttlSeconds);
    return entry;
  },
  async read(keys) {
    return keys.map(memoryGet);
  },
  async swap(changes) {
    // No await in here: one synchronous pass is what makes it atomic.
    for (const { key, expect } of changes) {
      if ((memoryGet(key)?.version ?? null) !== expect) return { ok: false, conflictKey: key };
    }
    for (const { key, action } of changes) {
      if (action.type === "delete") memory.delete(key);
      else if (action.type === "set") memorySet(key, action.entry, action.ttlSeconds);
      else memorySet(key, memoryGet(key)!, action.ttlSeconds);
    }
    return { ok: true };
  },
};

export function resetTutorMemoryForTests(...kinds: Array<"session" | "stream" | "lock">) {
  for (const key of Array.from(memory.keys())) {
    if (kinds.some((kind) => key.includes(`:${kind}:`))) memory.delete(key);
  }
}

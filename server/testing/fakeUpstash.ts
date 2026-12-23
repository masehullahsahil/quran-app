import { connect } from "node:net";
import { TUTOR_SWAP_SCRIPT } from "../tutorStateStore";

/**
 * A stand-in for the Upstash REST endpoint: one database that any number of
 * servers in a test can share through `fetch`.
 *
 * By default commands run against an in-memory table, where the swap script is
 * mirrored in TypeScript. Set TUTOR_TEST_REDIS_PORT to run the same tests
 * against a real local Redis instead, which executes the actual Lua:
 *
 *   redis-server --port 6399 --save "" &
 *   TUTOR_TEST_REDIS_PORT=6399 pnpm test -- server/tutorSharedState.test.ts
 *
 * The database is flushed between tests, so never point it at one in use.
 */
export const FAKE_UPSTASH_URL = "https://redis.example.test";
export const FAKE_UPSTASH_TOKEN = "test-token";

type Row = { value: string; expiresAt: number | null };
type Reply = string | number | null | Reply[];

export type FakeUpstash = {
  handles(url: string): boolean;
  fetch(init?: RequestInit): Promise<Response>;
  /** While true, every command fails the way an unreachable host does. */
  down: boolean;
  /** Fail only the commands this matches. */
  failWhen: ((command: string[]) => boolean) | null;
  /** Apply the next matching command, then lose its answer. */
  loseAnswerWhen: ((command: string[]) => boolean) | null;
  commands: string[][];
  keys(): Promise<string[]>;
  ttl(key: string): Promise<number>;
  advance(seconds: number): Promise<void>;
  reset(): Promise<void>;
};

const realPort = Number(process.env.TUTOR_TEST_REDIS_PORT ?? 0);

export function createFakeUpstash(): FakeUpstash {
  const rows = new Map<string, Row>();
  let clock = 0;
  const live = (key: string): Row | null => {
    const row = rows.get(key);
    if (row && row.expiresAt !== null && row.expiresAt <= clock) rows.delete(key);
    return rows.get(key) ?? null;
  };
  const expiry = (seconds: string) => clock + Number(seconds) * 1_000;

  function run([name, ...args]: string[]): Reply {
    switch (name) {
      case "GETEX": {
        const row = live(args[0]);
        if (row) row.expiresAt = expiry(args[2]);
        return row?.value ?? null;
      }
      case "MGET": return args.map((key) => live(key)?.value ?? null);
      case "INCR": {
        const row = live(args[0]) ?? { value: "0", expiresAt: null };
        row.value = String(Number(row.value) + 1);
        rows.set(args[0], row);
        return Number(row.value);
      }
      case "EXPIRE": {
        const row = live(args[0]);
        if (row) row.expiresAt = expiry(args[1]);
        return row ? 1 : 0;
      }
      case "TTL": {
        const row = live(args[0]);
        if (!row) return -2;
        return row.expiresAt === null ? -1 : Math.ceil((row.expiresAt - clock) / 1_000);
      }
      case "KEYS": return Array.from(rows.keys()).filter((key) => live(key));
      case "FLUSHDB": rows.clear(); return "OK";
      case "EVAL": {
        if (args[0] !== TUTOR_SWAP_SCRIPT) throw new Error("unknown script");
        const count = Number(args[1]);
        const keys = args.slice(2, 2 + count);
        const argv = args.slice(2 + count);
        for (let i = 0; i < count; i += 1) {
          const expected = argv[i * 4];
          const current = live(keys[i])?.value ?? null;
          if (expected === "" ? current !== null : !current?.startsWith(`${expected}\n`)) return i + 1;
        }
        keys.forEach((key, i) => {
          const [, action, value, ttl] = argv.slice(i * 4, i * 4 + 4);
          if (action === "set") rows.set(key, { value, expiresAt: expiry(ttl) });
          else if (action === "delete") rows.delete(key);
          else rows.get(key)!.expiresAt = expiry(ttl);
        });
        return 0;
      }
      default: throw new Error(`unsupported command ${name}`);
    }
  }

  const execute = async (command: string[]): Promise<Reply> => (realPort ? redis(realPort, command) : run(command));

  const fake: FakeUpstash = {
    down: false,
    failWhen: null,
    loseAnswerWhen: null,
    commands: [],
    handles: (url) => url.startsWith(FAKE_UPSTASH_URL),
    async fetch(init) {
      const command = (JSON.parse(String(init?.body)) as Array<string | number>).map(String);
      if ((init?.headers as Record<string, string>)?.authorization !== `Bearer ${FAKE_UPSTASH_TOKEN}`) {
        return new Response(JSON.stringify({ error: "WRONGPASS" }), { status: 401 });
      }
      if (fake.down || fake.failWhen?.(command)) throw new TypeError("fetch failed");
      fake.commands.push(command);
      const result = await execute(command);
      if (fake.loseAnswerWhen?.(command)) {
        fake.loseAnswerWhen = null;
        throw new TypeError("fetch failed");
      }
      return new Response(JSON.stringify({ result }), { status: 200 });
    },
    keys: async () => await execute(["KEYS", "*"]) as string[],
    ttl: async (key) => await execute(["TTL", key]) as number,
    async advance(seconds) {
      clock += seconds * 1_000;
      if (!realPort) return;
      for (const key of await fake.keys()) {
        const left = await redis(realPort, ["PTTL", key]) as number;
        if (left > 0) await redis(realPort, ["PEXPIRE", key, String(left - seconds * 1_000)]);
      }
    },
    async reset() {
      await execute(["FLUSHDB"]);
      Object.assign(fake, { down: false, failWhen: null, loseAnswerWhen: null, commands: [] });
    },
  };
  return fake;
}

/** One command over one connection. Enough of RESP for these tests. */
function redis(port: number, command: string[]): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1");
    let data = Buffer.alloc(0);
    let at = 0;
    const line = () => {
      const end = data.indexOf("\r\n", at);
      if (end < 0) throw new RangeError("incomplete");
      const text = data.toString("utf8", at, end);
      at = end + 2;
      return text;
    };
    const parse = (): Reply => {
      const head = line();
      const body = head.slice(1);
      if (head[0] === "+") return body;
      if (head[0] === ":") return Number(body);
      if (head[0] === "-") throw new Error(body);
      const length = Number(body);
      if (length < 0) return null;
      if (head[0] === "*") return Array.from({ length }, parse);
      if (data.length < at + length + 2) throw new RangeError("incomplete");
      const text = data.toString("utf8", at, at + length);
      at += length + 2;
      return text;
    };
    socket.on("error", reject);
    socket.on("data", (part) => {
      data = Buffer.concat([data, part]);
      at = 0;
      try {
        resolve(parse());
      } catch (error) {
        if (error instanceof RangeError) return;
        reject(error);
      }
      socket.end();
    });
    socket.write([`*${command.length}`, ...command.flatMap((part) => [`$${Buffer.byteLength(part)}`, part]), ""].join("\r\n"));
  });
}

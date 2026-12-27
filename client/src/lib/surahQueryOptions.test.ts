import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SURAH_QUERY_OPTIONS } from "./surahQueryOptions";

const src = join(process.cwd(), "client/src");
const sources = readdirSync(src, { recursive: true, encoding: "utf8" })
  .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
  .map((file) => ({ file, text: readFileSync(join(src, file), "utf8") }));

afterEach(() => { vi.useRealTimers(); });

describe("surahs kept in memory", () => {
  it("lets go of a surah ten minutes after the reader leaves it, and never while it is open", async () => {
    vi.useFakeTimers();
    const client = new QueryClient();
    const fetched = vi.fn(async (surah: number) => ({ surah }));
    const open = (surah: number) => new QueryObserver(client, { queryKey: [surah], queryFn: () => fetched(surah), ...SURAH_QUERY_OPTIONS }).subscribe(() => {});

    const leave = open(2);
    // The lesson and the page share a surah: both must let go of it.
    const leaveLesson = open(2);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(client.getQueryData([2])).toEqual({ surah: 2 });
    expect(fetched).toHaveBeenCalledTimes(1);

    leave();
    leaveLesson();
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    open(2)();
    expect(fetched).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(11 * 60_000);
    expect(client.getQueryData([2])).toBeUndefined();
    client.clear();
  });

  it("is used by every place that opens a surah", () => {
    const opens = sources.flatMap(({ file, text }) => (
      Array.from(text.matchAll(/quran\.surah\.useQuery\(([\s\S]*?)\);/g), (match) => ({ file, options: match[1] }))
    ));
    expect(opens.map(({ file }) => file).sort()).toEqual(["components/MushafPage.tsx", "components/QaidaQuranWordAudio.tsx", "pages/Home.tsx"]);
    for (const { file, options } of opens) {
      expect(options, file).toContain("SURAH_QUERY_OPTIONS");
      expect(options, file).not.toContain("gcTime");
    }
  });
});

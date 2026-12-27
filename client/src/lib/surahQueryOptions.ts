/**
 * How long a surah stays in memory once nothing on screen uses it.
 *
 * Its text never goes stale, so one in use is never fetched again. But a long
 * surah is most of a megabyte, and turning through the Mushaf opens them all.
 *
 * Every `quran.surah` query must use this: when two share a surah, the longest
 * time wins, so a single "for ever" would keep it for all of them.
 */
export const SURAH_QUERY_OPTIONS = { staleTime: Infinity, gcTime: 10 * 60_000 } as const;

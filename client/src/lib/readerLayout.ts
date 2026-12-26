/** Whether the reader shows one printed page or scrolls the whole surah. */
export type ReaderLayout = "page" | "scroll";

export const READER_LAYOUT_KEY = "miqra-reader-layout";

export function loadReaderLayout(): ReaderLayout {
  try {
    return window.localStorage.getItem(READER_LAYOUT_KEY) === "scroll" ? "scroll" : "page";
  } catch {
    return "page";
  }
}

export function saveReaderLayout(layout: ReaderLayout): void {
  try {
    window.localStorage.setItem(READER_LAYOUT_KEY, layout);
  } catch {
    // Private browsing: the choice simply does not persist.
  }
}

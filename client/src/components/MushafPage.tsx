/**
 * One page of the printed Medina Mushaf: the same ayahs, page by page.
 *
 * It holds the ayahs the printed page holds, not its line breaks, and the Arabic
 * is shown exactly as the Quran data layer gives it. Which page this is comes
 * from the ayah the learner is on, so turning a page means moving to its first
 * ayah: there is no second idea of "where we are" to fall out of step.
 */
import React, { useEffect, useRef } from "react";
import { AlertCircle, ArrowLeft, ArrowRight, RotateCcw } from "lucide-react";
import { VerseMedallion } from "@/components/VerseMedallion";
import { useLocale } from "@/contexts/LocaleContext";
import { SURAH_QUERY_OPTIONS } from "@/lib/surahQueryOptions";
import { trpc } from "@/lib/trpc";
import { getMushafPage, PAGE_COUNT, type PageSection } from "@shared/mushafPages";
import type { SurahSummary } from "@shared/quran";

export const BASMALA = "بِسْمِ اللَّهِ الرَّحْمَٰنِ الرَّحِيمِ";

export type SurahSource = { reciterId?: number; translationId?: number };

type MushafPageProps = {
  page: number;
  surahs: SurahSummary[];
  /** The same reciter and translation the lesson uses, so both share one fetch. */
  source: SurahSource;
  selected: { surah: number; ayah: number };
  isPlaying: boolean;
  onSelect: (surah: number, ayah: number) => void;
};

export function MushafPage({ page, surahs, source, selected, isPlaying, onSelect }: MushafPageProps) {
  const { t } = useLocale();
  const content = getMushafPage(page);
  const headerRef = useRef<HTMLElement | null>(null);
  const turnedRef = useRef(false);
  const shownRef = useRef(page);

  // A new page starts at its top, however it was reached. Only the learner's own
  // press moves the focus: audio reaching the next page must not take it.
  useEffect(() => {
    if (shownRef.current === page) return;
    shownRef.current = page;
    const header = headerRef.current;
    if (turnedRef.current) header?.focus({ preventScroll: true });
    turnedRef.current = false;
    if (header && header.getBoundingClientRect().top < 0) header.scrollIntoView({ block: "start" });
  }, [page]);

  if (!content) return null;

  const nameOf = (surah: number) => surahs.find((item) => item.number === surah)?.nameSimple ?? `${t("reader.surahLabel")} ${surah}`;
  const turnTo = (number: number) => {
    const target = getMushafPage(number)?.sections[0];
    if (!target) return;
    turnedRef.current = true;
    onSelect(target.surah, target.firstAyah);
  };
  // Isolated left to right, or "6–7" reads "7–6" inside a right-to-left sentence.
  const juz = content.firstJuz === content.lastJuz ? content.firstJuz : `\u2066${content.firstJuz}–${content.lastJuz}\u2069`;
  const place = t("reader.pageNumber", { page, total: PAGE_COUNT });
  const turner = (
    <nav className="mushaf-turn" aria-label={t("reader.pagesLabel")}>
      <button type="button" className="mushaf-previous" onClick={() => turnTo(page - 1)} disabled={page <= 1}><ArrowLeft size={17} aria-hidden="true" /> {t("reader.previousPage")}</button>
      <button type="button" className="mushaf-next" onClick={() => turnTo(page + 1)} disabled={page >= PAGE_COUNT}>{t("reader.nextPage")} <ArrowRight size={17} aria-hidden="true" /></button>
    </nav>
  );

  return (
    <div className="mushaf-page">
      <header className="mushaf-header" ref={headerRef} tabIndex={-1}>
        <h2>{place}</h2>
        <span className="mushaf-juz">{t("reader.juzNumbered", { number: juz })}</span>
        <p className="mushaf-range">
          {content.sections.map((section, index) => (
            <React.Fragment key={section.surah}>
              {index > 0 && " · "}
              <bdi dir="ltr">{nameOf(section.surah)} {section.firstAyah === section.lastAyah ? section.firstAyah : `${section.firstAyah}–${section.lastAyah}`}</bdi>
            </React.Fragment>
          ))}
        </p>
      </header>
      {turner}
      {/* The stage around this announces its changes. A whole page is far too
          much to have read out, and the header already says which page it is. */}
      <div className="mushaf-text" aria-live="off">
        {content.sections.map((section) => (
          <PageSectionText
            key={section.surah}
            section={section}
            summary={surahs.find((item) => item.number === section.surah) ?? null}
            name={nameOf(section.surah)}
            source={source}
            selectedAyah={selected.surah === section.surah ? selected.ayah : null}
            isPlaying={isPlaying}
            onSelect={onSelect}
          />
        ))}
      </div>
      {turner}
    </div>
  );
}

function PageSectionText({ section, summary, name, source, selectedAyah, isPlaying, onSelect }: {
  section: PageSection;
  summary: SurahSummary | null;
  name: string;
  source: SurahSource;
  selectedAyah: number | null;
  isPlaying: boolean;
  onSelect: (surah: number, ayah: number) => void;
}) {
  const { t } = useLocale();
  const { surah, firstAyah, lastAyah } = section;
  const query = trpc.quran.surah.useQuery({ surah, ...source }, SURAH_QUERY_OPTIONS);
  const ayahs = (query.data?.ayahs ?? []).filter((ayah) => ayah.number >= firstAyah && ayah.number <= lastAyah);

  if (query.error) {
    return (
      <div className="content-state is-error" role="alert">
        <AlertCircle size={20} />
        <p>{query.error.message}</p>
        <button type="button" onClick={() => void query.refetch()}><RotateCcw size={15} /> {t("content.retry")}</button>
      </div>
    );
  }
  if (!query.data) {
    return <div className="content-state" role="status"><span className="content-spinner" aria-hidden="true" /><p>{t("content.loading")}</p></div>;
  }
  return (
    <section aria-label={t("reader.versesLabel", { surah: name })}>
      {firstAyah === 1 && <div className="mushaf-surah-name" lang="ar" dir="rtl">{summary?.nameArabic ?? query.data.surah.nameArabic}</div>}
      {firstAyah === 1 && (summary ?? query.data.surah).bismillahPre && <div className="basmala" lang="ar" dir="rtl">{BASMALA}</div>}
      <div className="quran-flow" dir="rtl" lang="ar">
        {ayahs.map((ayah) => {
          const current = ayah.number === selectedAyah;
          return (
            <button
              key={ayah.verseKey}
              type="button"
              className={`quran-ayah ${current ? "is-selected" : ""} ${current && isPlaying ? "is-playing" : ""}`}
              onClick={() => onSelect(surah, ayah.number)}
              aria-pressed={current}
            >{ayah.arabic} <VerseMedallion number={ayah.number} /></button>
          );
        })}
      </div>
    </section>
  );
}

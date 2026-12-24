/**
 * Where the Quran data comes from. The Quran Foundation's terms and Tanzil's
 * licence both ask for this to be shown. See docs/third-party.
 */
import React from "react";
import { useLocale } from "@/contexts/LocaleContext";

export function SourceCredits() {
  const { t } = useLocale();
  return (
    <footer className="source-credits" aria-label={t("credits.label")}>
      <a href="https://quran.foundation" target="_blank" rel="noreferrer">{t("credits.quranData", { source: "Quran Foundation" })}</a>
      <a href="https://tanzil.net" target="_blank" rel="noreferrer">{t("credits.pages", { source: "Tanzil Project" })}</a>
      <a href="https://creativecommons.org/licenses/by/3.0/" target="_blank" rel="noreferrer"><bdi>CC BY 3.0</bdi></a>
    </footer>
  );
}

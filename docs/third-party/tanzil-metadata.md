# Third-party notice: Tanzil Quran metadata

`shared/mushafPageData.ts` says where the 604 pages and 30 juz of the Medina
Mushaf begin, and how many ayahs each surah has. It is taken from Tanzil's
[Quran metadata](https://tanzil.net/docs/Quran_Metadata), whose file says:

> Quran Metadata (ver 1.0)
> Copyright (C) 2008-2009 Tanzil.info
> License: Creative Commons Attribution 3.0

- **Licence:** [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/).
- **Changes:** only page starts, juz starts and ayah counts are kept, as arrays.
- **Credit:** the reader names the Tanzil Project and links to
  [tanzil.net](https://tanzil.net) and the licence.
- **No Quran text** is taken from Tanzil here.

`pnpm check:mushaf-pages` compares our copy with Tanzil's file. Checked on 24
December 2026.

**Why not Quran.com's page numbers?** The Quran Foundation's
[developer terms](https://api-docs.quran.foundation/legal/developer-terms/) do not
let its data be published in a repository, and this one is public. On a sample of
37 pages, and all 30 juz, both sources start in the same place.

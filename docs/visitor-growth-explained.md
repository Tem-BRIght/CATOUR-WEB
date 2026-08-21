Visitor Growth Over Time — explanation

Overview

This document explains how the "Visitor Growth Over Time" feature on the dashboard works and where to find the implementation.

Data sources

- Primary source: `visits` collection (QR scan documents). The dashboard computes monthly visitor totals using a unique visitor-day dedupe rule (one visitor counts once per day per destination).
- Seeder fallback: `sessions` are used to seed the `visitorGrowth` collection if no `visitorGrowth` docs exist.

Key functions and flow (in `src/app/pages/dashboard/dashboard.page.ts`)

1. `buildGrowthBarsFromVisitDocs(visits: any[]): VisitorGrowthBar[] | null`
   - Converts raw `visits` documents into monthly unique-visitor counts.
   - Steps:
     - Parse each visit's date using `parseVisitDate(...)`.
     - Build a `visitorDay` key = `${visitorId}:${YYYY-MM-DD}` and dedupe using a Set so multiple scans by the same visitor the same day count once.
     - Count per-month totals keyed by `YYYY-MM`.
     - Convert monthCounts into an array of `{ month: 'YYYY-MM', count }` and pass to `buildGrowthBars`.

2. `buildGrowthBars(monthDocs)`
   - Converts month-counts into UI bar objects used by the chart: computes `heightPx`, `countLabel`, `changeLabel` (month-over-month), `positive` flag, and `tooltipVisible`.

3. `computeGrowthTrend()`
   - Computes the overall trend badge text by comparing first and last bars in the currently displayed series.
   - Also sets `growthBestMonth` and `growthLowestMonth` strings.

4. `seedVisitorGrowthIfEmpty(sessionDocs)`
   - If `visitorGrowth` collection is empty, derives monthly counts from `sessions` and writes `visitorGrowth` documents keyed by `YYYY-MM` using Firestore transactions.
   - Guarded by `growthSeeded` so it runs once per dashboard session.

UI

- The HTML template for the chart is `src/app/pages/dashboard/dashboard.page.html` (the `visitor-growth-card` block).
- Each bar shows a `changeLabel` above the bar (month-over-month %) and a `countLabel` on the bar.
- Hover shows a tooltip with month, year, count, and change vs previous month.

Notes & recommendations

- The monthly counts use unique visitor-day dedupe; ensure `getVisitUniqueId(...)` reliably extracts a visitor id for scans (e.g., `userId`, `uid`, `visitorId`, or generated id).
- If you plan to delete old `visits` documents, first ensure any required aggregates (`visitorGrowth` docs or monthly reports) are written and validated; otherwise the seasonal/monthly charts will lose data.
- For long-term retention and safe deletion, consider creating a Cloud Function that maintains monthly aggregates or exporting historical aggregates to a separate archival store before deleting raw visit docs.

References

- Implementation: `src/app/pages/dashboard/dashboard.page.ts` — search for `buildGrowthBarsFromVisitDocs`, `buildGrowthBars`, and `seedVisitorGrowthIfEmpty`.
- UI block: `src/app/pages/dashboard/dashboard.page.html` — the `visitor-growth-card` section.

Saved on: 2026-08-14

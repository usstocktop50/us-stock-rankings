# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A static website (Next.js static export) showing the **US market's top 50 stocks by dollar volume**, with AI-derived theme/族群 labels, a "今日市場焦點" briefing panel (成交重點 + 重大事件，已發生／即將到來), a "發動題材" panel, a "新進榜雷達" (new-entrants) panel, NEW badges, rank-jump (▲N) markers, and a consecutive-days-on-board (streak) column. It also keeps a **per-trading-day history archive** (`public/history/<date>.json`) so the UI offers a **date switcher** to view any past day's board and a **per-stock trend chart** (click any row → rank/dollar-volume/price over time, drawn from `public/history/trends.json`). UI text is Traditional Chinese.

Live: https://usstocktop50.github.io/us-stock-rankings/ · Deploy details in [DEPLOY.md](DEPLOY.md) · Diagrams in [ARCHITECTURE.md](ARCHITECTURE.md).

## Commands

```bash
npm run dev      # local dev server (reads the committed public/rankings.json)
npm run build    # static export to out/  — ALSO the main typecheck/verify (no test suite)
npm run lint     # next lint
node scripts/snapshot.mjs    # regenerate public/rankings.json + today's public/history/<date>.json
node scripts/backfill.mjs 60 # backfill the last 60 trading days into public/history/ (one-off)
node scripts/prewarm.mjs 60  # pre-fill .cache ticker metadata for top N (optional)
```

- There is **no test framework**. Verify changes with `npm run build` (typecheck + export) plus running `snapshot.mjs` and inspecting the JSON.
- `snapshot.mjs` reads `POLYGON_API_KEY` (required) and `GEMINI_API_KEY` (optional) from `.env.local` or env. Without `GEMINI_API_KEY` it still runs (theme falls back to SIC, `aiSource:"none"`).
- Requires Node ≥ 18.18 (Next 15). This machine runs Node via the system install; older v17 will not work.

## Architecture — the one thing to understand

**Data is produced at build time, not runtime.** There is no server and no API route (Next.js `output: "export"`).

1. **`scripts/snapshot.mjs`** (plain ESM, the *only* data pipeline) runs in CI daily:
   `getTradingDaysFresh` finds the latest Polygon grouped-daily (full market) **and self-checks freshness — retries up to 4×20min if the latest available date lags the expected trading day**, then proceeds gracefully → rank by dollar volume `vw×v`, over-rank to 90 → Polygon ticker details to enrich + **drop ETF/fund `type`s** → keep top 50 stocks → fetch the **currently-live `rankings.json`** to compute `isNew`/`rankChange`/`streak` → **two Gemini calls**: `enrichWithGemini` (structured, no search) for theme labels + `themeSummary`; `marketBriefing` (`google_search` grounding) for the 今日市場焦點 panel, **falling back to a no-search structured call (`grounded:false`, highlights only, no events) if the grounded call fails** (e.g. search quota exhausted). `newEntrants` are listed without AI reasons (the grounded `explainNewEntrants` call was removed in Dec 2026 to save search quota) → writes **`public/rankings.json`** (includes `generatedAt` = run timestamp, surfaced as 更新於 in the UI) → **`core.writeHistory()` also writes `public/history/<asOf-date>.json` and rebuilds `history/index.json` + `history/trends.json` from all archived days** (keyed by trading date, so same-day re-runs overwrite — idempotent).
   Shared pipeline logic (rate-limited Polygon fetch, `pickTopStocks`, `enrichWithGemini`, history writers) lives in **`scripts/lib/core.mjs`**, imported by both `snapshot.mjs` (latest day) and **`scripts/backfill.mjs`** (past N days; chains `isNew`/`rankChange`/`streak` day-over-day within the backfill window, labels themes in one batched Gemini call, leaves grounded fields `newEntrants`/`marketBriefing` empty).
2. `next build` exports static HTML+JS to `out/`; `.github/workflows/deploy.yml` deploys to GitHub Pages **then commits `public/rankings.json` + `public/history/` back to `main` with `[skip ci]`** — this commit-back is what makes history *accumulate* across days (without it each build ships only the freshly-generated day and the archive is lost). `.github/workflows/backfill.yml` is a manual `workflow_dispatch` that runs `backfill.mjs` with the Gemini secret and commits the result. **GitHub `schedule` cron drifts 4+ hours and is only a backup; the punctual ~08:30 Taipei refresh comes from an external cron-job.org job that POSTs `workflow_dispatch`** (see [DEPLOY.md](DEPLOY.md)). Push and manual dispatch also deploy.
3. The browser loads static files: `RankingTable` first fetches `history/index.json`, loads the latest day's `history/<date>.json` (falling back to `rankings.json` if there's no index), and lazy-loads `history/trends.json` on first trend-chart open. All paths are relative (basePath compat); all sorting is client-side.

Keys live only in CI (GitHub Secrets) / local `.env.local` — never in the shipped bundle.

### Things that will bite you
- **`src/lib/providers/*` and `src/lib/rankings.ts` are orphaned** (an earlier server-mode data layer). The static app does NOT use them; `snapshot.mjs` is the live equivalent. `src/types/stock.ts` is self-contained and is the frontend's type source of truth — edit it, not providers/types.
- **Adding any dynamic server feature (API route, SSR, `force-dynamic`) breaks `output: "export"`.** Keep everything static.
- **`isNew`/`rankChange`/`streak` are relative to the previously deployed snapshot.** A same-trading-day re-run (e.g. a code push) compares against itself → 0 new entries, streak unchanged (this is the `sameDay` guard in snapshot.mjs, not a bug). They populate on the next *new* trading day.
- **Gemini structured output and `google_search` grounding are mutually exclusive in one call** — hence the split: `enrichWithGemini` uses `responseSchema`; the grounded call (`marketBriefing`) uses the search tool + tolerant JSON parsing (slice first/last bracket, then `JSON.parse`).
- **Since 2026-12-02 every `google_search` grounded call has returned `429 RESOURCE_EXHAUSTED` ("exceeded your current quota")**, even the first call after the daily reset, while the no-search theme call still works — the key's free tier appears to no longer cover search grounding. `callGemini` now logs up to 800 chars of a quota 429 (to see the `quotaId`) and skips retries when the quota is `PerDay`; `marketBriefing` then falls back to its no-search version. `preserveGroundedAI` never lets a `grounded:false` briefing overwrite a same-day grounded one.
- **EVERY `gemini-2.5-flash` call needs `thinkingConfig: { thinkingBudget: 0 }` — including the structured (`responseSchema`) theme call, not just the grounded ones.** Default thinking eats the output-token budget → empty/truncated response → call fails. `enrichWithGemini` (structured, in `core.mjs`) once shipped *without* it and intermittently returned empty → caught → `aiSource:"none"` + SIC-fallback themes while the grounded `marketBriefing` (which had `thinkingBudget:0`) still succeeded — a confusing "GEMINI_API_KEY not set" UI message even though the key was fine. All Gemini calls now set `thinkingConfig:{thinkingBudget:0}` + a generous `maxOutputTokens` (4096 grounded, 8192 for the 50-ticker theme call). Output size also scales with item count — `explainNewEntrants` truncated (all reasons blank) when a day had **8 new entrants** at 2048 tokens; mitigated by 4096 + a tolerant `parseJsonObjects()` (tries whole-array parse, else regex-extracts complete `{…}` objects so a truncated tail still yields partial results). Keep both on any new grounded call.
- **Polygon free tier**: EOD/previous-trading-day only (requesting "today" before close returns 403 — the date walk starts at yesterday), ~5 req/min (sliding-window limiter, now in `scripts/lib/core.mjs`), `.cache/polygon-tickers.json` is the long-lived enrichment cache.
- **Polygon free tier gates a session by the *Eastern* trading day, not by a few hours.** A just-closed session (e.g. Friday) stays `403 "today's data before end of day"` until ET rolls to the next day — measured ≈ **8h after the 16:00 ET close (≈ 00:00 ET / 04:00–05:00 UTC)**. So the ~08:30 Taipei (00:30 UTC) run and the 00:40/02:17 UTC backups all fire *before the gate lifts* and therefore serve the *prior* session; the data only advances once a later run (drifting GitHub cron, or a re-dispatch after ~05:00 UTC) hits Polygon past the gate. Extending the 4×20min freshness retry does **not** help (the gate is hours away, not minutes).
- **History only accumulates because CI commits it back** (`deploy.yml` step). If you ever remove the commit-back, or run a build that doesn't restore the existing `public/history/`, the archive shrinks to whatever a single run produced. `public/history/index.json` (date list, newest-first) and `trends.json` (per-symbol points) are **derived** — `core.rebuildHistoryMeta()` rescans `public/history/*.json`, so never hand-edit them.
- **Backfilled history days carry `backfilled:true`, empty `themeSummary`/`newEntrants`/`marketBriefing`** (no grounded "what happened" for past dates) and `streak`/`isNew` computed within the backfill window (not vs the live snapshot). Run `backfill.mjs` where `GEMINI_API_KEY` is set (CI `backfill.yml`, or local `.env.local`) or theme labels degrade to cache/SIC.
- **`streak` has two producers that must be re-stitched: `backfill.mjs` chains within its window; the daily `snapshot.mjs` does `live-prev + 1`.** When a backfill overwrites the latest day, the two disagree at the seam. Fix = `scripts/reconcile-streak.mjs` (offline, idempotent): forward-chains `streak`/`rankChange`/`isNew` across `public/history/*.json` keeping the first day as baseline, then syncs the latest day into `rankings.json` — touching only those 3 fields, never the AI fields. It runs as a step in `backfill.yml` after a backfill. `backfill.mjs` also **preserves a production day's grounded AI** (`marketBriefing`/`themeSummary`/`newEntrants` + per-row themes) when overwriting a file whose `backfilled !== true`, so re-running backfill never wipes a real day's 市場焦點/發動題材.

## Environment gotcha (Windows / PowerShell)

PowerShell 5.1 corrupts UTF-8 when reading the JSON or POSTing CJK bodies: `ConvertFrom-Json` chokes on the em-dash/Chinese, and `Invoke-RestMethod` mangles Chinese prompts. **Verify JSON and call APIs with Node (`node -e ...`), not PowerShell cmdlets.** `git` warns about LF→CRLF — harmless.

## Conventions
- Up/down colors: `COLOR_CONVENTION` in `src/lib/format.ts` (default US: up=green/down=red).
- Money/percent/SIC formatting helpers live in `src/lib/format.ts`; reuse them.
- `#` rank in the table always means dollar-volume rank, independent of the active sort column.

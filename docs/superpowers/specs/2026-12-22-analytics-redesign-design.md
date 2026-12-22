# Analytics redesign

Step 4 of the December 2026 improvements. The owner approved a picture of this page on 2026-12-22.

- One period picker (30 days, 3 months, 12 months, all time) drives the whole page. The chart steps by day, week or month, or by year after three years of prints.
- `client/src/lib/analytics.js` does all the sums in the browser from `/api/analytics`, which returns one row per print and spool.
- A print counts as failed when the printer reports it, or when the camera check found a problem in a print the printer called finished. Cancelled prints are counted apart.
- "The year before" and similar comparisons appear only when the app already had prints before that earlier stretch began. Otherwise a new user would always see growth.
- Matching spools are added up with the same rule as the shopping list. Filament from deleted spools is in "Everything else".
- "Fails most often" needs at least two failed prints with that filament.
- The chart is plain HTML and CSS, with a hidden table for screen readers. `recharts` was only used here and is gone.

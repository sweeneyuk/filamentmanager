# Find, weigh and label spools

Step 2 of the December 2026 improvements.

## Search and filters

- `ui/FilterBar.jsx` is shared by Spools (material, brand, location) and Print history (result, material, date). Every word of a search has to match; `#12` finds only spool or print 12. The colour family is searched too, so "green" finds "Mistletoe".
- Filtering happens in the browser, on lists the screens already load.
- Bulk actions only touch what is on screen. Anything hidden by a filter is left out.

## Weigh

- `POST /api/spools/:id/weigh` with `{ scale_weight, empty_weight }`. Filament left is the scale reading less the empty spool, held between empty and full. Only the used and empty weights change.
- Prints are charged when they end, so weighing a spool during its print would count that print twice. The dialog says so for loaded spools.

## Labels

- The owner prints on 6 x 4 inch label sheets and wants several to a sheet: 8 (2 x 4), 4 or 2, with dashed cutting lines.
- Printed by the browser with a named 4 x 6 inch CSS page. QR codes are made in the browser (`qrcode-generator`).
- A code holds `<address>/inventory?spool=<id>`, using the address the app is open at when printing. It opens a panel with Weigh, Edit, Print label and Restock. It needs the usual sign-in, and single sign-on returns to the scanned spool.

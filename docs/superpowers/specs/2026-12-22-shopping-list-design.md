# Shopping list

Step 3 of the December 2026 improvements. The owner already had a store link on each low spool and asked for it to be better.

- `client/src/lib/shopping.js` groups active spools by brand, material and type, and by colour: the same swatch or the same colour name. A filament is low when its spools add up to less than the low stock threshold.
- Spools uses the same sum for the Low stock tab, the count and the restock button. A low spool with spares says "Spare in stock".
- The Shopping list page has three parts: To buy, Ordered, and Not buying again. The store link and price come from the newest matching spool that has one, archived spools included.
- A mark is stored on the filament's spools (`shopping_status`, `shopping_at`) through `PUT /api/shopping`. It ends by itself when a matching spool is added later, so nothing has to be cleared.
- A filament whose spools are all archived is not listed.

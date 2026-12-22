const plain = (text) => String(text ?? '').toLowerCase().replace(/\bgray\b/g, 'grey');

/** True when every word of the query appears in one of the texts. "#12" matches only id 12. */
export function matchesSearch(query, texts, id) {
  const all = plain((texts || []).filter(Boolean).join(' '));
  return plain(query).split(/\s+/).filter(Boolean).every((word) => (
    /^#\d+$/.test(word) ? word === `#${id}` : all.includes(word) || word === String(id)
  ));
}

/** The different values in a list, sorted, for a filter's choices. */
export function choices(values) {
  return [...new Set((values || []).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
}

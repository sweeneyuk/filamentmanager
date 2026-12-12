// Small toy and fidget ideas for using up the last of a spool.
// No model site offers a public API that filters by filament weight, so this is a
// curated list: `grams` is a typical weight for a small print-in-place version at
// default settings (0.4 mm nozzle, 15% infill). Each idea links to a search on the
// model sites, where the print profile shows the exact weight.

export const SCRAP_LIMIT_G = 100;

// A little headroom for purge, the first layer and a slightly heavier variant.
export const SAFETY_FACTOR = 1.15;

export const SCRAP_IDEAS = [
  { id: 'fidget-ring', name: 'Fidget spinner ring', kind: 'Fidget', grams: 4, search: 'print in place fidget ring' },
  { id: 'dice', name: 'Dice', kind: 'Toy', grams: 4, search: 'dice' },
  { id: 'whistle', name: 'Whistle', kind: 'Toy', grams: 5, search: 'print in place whistle' },
  { id: 'flexi-keychain', name: 'Flexi keychain', kind: 'Fidget', grams: 5, search: 'flexi keychain' },
  { id: 'worry-stone', name: 'Worry stone', kind: 'Fidget', grams: 6, search: 'worry stone' },
  { id: 'chain-fidget', name: 'Chain fidget', kind: 'Fidget', grams: 8, search: 'print in place chain fidget' },
  { id: 'spinning-top', name: 'Spinning top', kind: 'Toy', grams: 8, search: 'spinning top' },
  { id: 'flexi-fish', name: 'Flexi fish', kind: 'Fidget', grams: 10, search: 'flexi fish' },
  { id: 'fidget-clicker', name: 'Fidget clicker', kind: 'Fidget', grams: 12, search: 'fidget clicker' },
  { id: 'tiny-boat', name: 'Tiny boat', kind: 'Toy', grams: 13, search: 'tiny boat' },
  { id: 'flexi-octopus', name: 'Flexi octopus', kind: 'Fidget', grams: 15, search: 'flexi octopus' },
  { id: 'infinity-cube', name: 'Infinity cube', kind: 'Fidget', grams: 15, search: 'print in place infinity cube' },
  { id: 'flexi-cat', name: 'Flexi cat', kind: 'Toy', grams: 15, search: 'flexi cat' },
  { id: 'mini-glider', name: 'Mini glider', kind: 'Toy', grams: 15, search: 'mini glider' },
  { id: 'fidget-slider', name: 'Fidget slider', kind: 'Fidget', grams: 16, search: 'fidget slider' },
  { id: 'flexi-turtle', name: 'Flexi turtle', kind: 'Toy', grams: 18, search: 'flexi turtle' },
  { id: 'fidget-spinner', name: 'Fidget spinner', kind: 'Fidget', grams: 20, search: 'print in place fidget spinner' },
  { id: 'flexi-snake', name: 'Articulated snake', kind: 'Toy', grams: 20, search: 'articulated snake' },
  { id: 'flexi-dino', name: 'Flexi dinosaur', kind: 'Toy', grams: 22, search: 'flexi dinosaur' },
  { id: 'gear-fidget', name: 'Gear fidget', kind: 'Fidget', grams: 25, search: 'print in place gear fidget' },
  { id: 'yo-yo', name: 'Yo-yo', kind: 'Toy', grams: 25, search: 'yo-yo' },
  { id: 'mini-car', name: 'Print-in-place car', kind: 'Toy', grams: 28, search: 'print in place car' },
  { id: 'flexi-dragon', name: 'Flexi dragon', kind: 'Toy', grams: 30, search: 'flexi dragon' },
  { id: 'gear-cube', name: 'Gear cube', kind: 'Fidget', grams: 35, search: 'print in place gear cube' },
  { id: 'fidget-egg', name: 'Fidget egg', kind: 'Fidget', grams: 40, search: 'fidget egg' },
  { id: 'articulated-lizard', name: 'Articulated lizard', kind: 'Toy', grams: 45, search: 'articulated lizard' },
  { id: 'marble-maze', name: 'Pocket marble maze', kind: 'Toy', grams: 55, search: 'pocket marble maze' },
  { id: 'flexi-rex-large', name: 'Large flexi dinosaur', kind: 'Toy', grams: 70, search: 'large flexi dinosaur' },
];

export const IDEA_KINDS = ['All', 'Fidget', 'Toy'];

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

// Grams a model needs once the safety margin is added, to one decimal place.
export function neededGrams(grams) {
  return Math.round(num(grams) * SAFETY_FACTOR * 10) / 10;
}

// How many of a model fit in `left` grams (0 when it does not fit).
export function copiesThatFit(left, grams) {
  const need = neededGrams(grams);
  if (need <= 0) return 0;
  return Math.max(0, Math.floor(num(left) / need));
}

// Ideas that fit in `left` grams, biggest first, so the best use of the spool leads.
export function ideasThatFit(left, { kind = 'All', ideas = SCRAP_IDEAS } = {}) {
  return ideas
    .filter((i) => (kind === 'All' || i.kind === kind) && copiesThatFit(left, i.grams) > 0)
    .sort((a, b) => b.grams - a.grams || a.name.localeCompare(b.name));
}

export function searchLinks(query) {
  const q = encodeURIComponent(query);
  return [
    { site: 'MakerWorld', url: `https://makerworld.com/en/search/models?keyword=${q}` },
    { site: 'Printables', url: `https://www.printables.com/search/models?q=${q}` },
    { site: 'Thingiverse', url: `https://www.thingiverse.com/search?q=${q}&type=things` },
  ];
}

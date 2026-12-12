import { useState } from 'react';
import Button from '../../ui/Button';
import EmptyState from '../../ui/EmptyState';
import StatusPill from '../../ui/StatusPill';
import { IDEA_KINDS, SCRAP_IDEAS, copiesThatFit, ideasThatFit, searchLinks } from '../../lib/scrapIdeas.js';

const KIND_LABELS = { All: 'All', Fidget: 'Fidgets', Toy: 'Toys' };

// Curated print ideas. With a spool picked (`left` in grams) it shows only what fits.
export default function IdeaList({ left }) {
  const [kind, setKind] = useState('All');
  const picked = left != null;
  const ofKind = SCRAP_IDEAS.filter((i) => kind === 'All' || i.kind === kind);
  const ideas = picked ? ideasThatFit(left, { kind }) : [...ofKind].sort((a, b) => a.grams - b.grams);
  const tooBig = ofKind.length - ideas.length;

  return (
    <>
      <div className="ss-kinds" role="group" aria-label="Kind of model">
        {IDEA_KINDS.map((k) => (
          <Button key={k} variant={k === kind ? 'secondary' : 'ghost'} aria-pressed={k === kind} onClick={() => setKind(k)}>
            {KIND_LABELS[k]}
          </Button>
        ))}
      </div>
      <p className="ui-muted ss-note">Weights are typical for a small print at default settings, with 15% spare allowed. Check the print profile for the exact weight.</p>
      {ideas.length === 0 && <EmptyState title="Not enough filament left for any of these ideas." />}
      <ul className="ss-models" aria-label="Print ideas">
        {ideas.map((i) => {
          const copies = picked ? copiesThatFit(left, i.grams) : 0;
          return (
            <li key={i.id} className="ss-model ss-idea">
              <div className="ss-model__text">
                <h3>{i.name}</h3>
                <span className="ss-model__weight">About {i.grams} g</span>
                <StatusPill tone={i.kind === 'Fidget' ? 'info' : 'neutral'}>{i.kind}</StatusPill>
                {copies > 1 && <span className="ss-idea__copies">Enough for {copies}</span>}
              </div>
              <div className="ss-idea__links">
                {searchLinks(i.search).map((l) => (
                  <Button key={l.site} variant="outline" href={l.url} target="_blank" rel="noreferrer" aria-label={`Find ${i.name} on ${l.site}`}>
                    {l.site}
                  </Button>
                ))}
              </div>
            </li>
          );
        })}
      </ul>
      {picked && tooBig > 0 && <p className="ui-muted ss-note">{tooBig} bigger {tooBig === 1 ? 'idea needs' : 'ideas need'} more filament than this spool has.</p>}
    </>
  );
}

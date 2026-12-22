import { useState } from 'react';
import Card from '../../ui/Card';
import Tabs from '../../ui/Tabs';
import { chartScale } from '../../lib/analytics.js';
import { formatWeight } from './format';

const MEASURES = [
  { id: 'grams', label: 'Filament', title: 'Filament used' },
  { id: 'cost', label: 'Cost', title: 'Cost' },
  { id: 'prints', label: 'Prints', title: 'Prints' },
];

// How many steps share one label, so labels never run into each other.
const labelEvery = (count) => (count <= 13 ? 1 : count <= 30 ? 5 : 7);
const axisWeight = (grams) => (grams >= 1000 ? `${Number((grams / 1000).toFixed(2))} kg` : `${Number(grams.toFixed(1))} g`);

export default function UsageChart({ steps, unit, money }) {
  const [measure, setMeasure] = useState('grams');
  const [picked, setPicked] = useState(null);
  const { title } = MEASURES.find((m) => m.id === measure);
  const values = steps.map((s) => s[measure]);
  const max = Math.max(...values);
  const { top, ticks } = chartScale(max, measure === 'prints');
  const show = { grams: formatWeight, cost: money, prints: String }[measure];
  const active = picked !== null && picked < steps.length ? picked : (max > 0 ? values.indexOf(max) : null);
  const every = labelEvery(steps.length);
  const heading = `${title} each ${unit}`;

  return (
    <Card className="an-card" aria-label="Usage over time">
      <div className="an-chart__head">
        <h2>{heading}</h2>
        <Tabs label="Show" items={MEASURES} value={measure} onChange={setMeasure} idPrefix="an-measure" panelId="an-chart" />
      </div>
      <div id="an-chart" role="tabpanel" aria-label={heading}>
        <p className="an-chart__picked" aria-hidden="true">
          {active !== null && <><strong>{show(values[active])}</strong> {steps[active].full}{picked === null && ', the most'}</>}
        </p>
        <div className="an-chart" aria-hidden="true" onPointerLeave={(e) => { if (e.pointerType === 'mouse') setPicked(null); }}>
          {ticks.map((t) => (
            <div key={t} className="an-chart__tick" style={{ '--at': t / top }}><span>{measure === 'grams' ? axisWeight(t) : show(t)}</span></div>
          ))}
          <div className="an-chart__bars">
            {steps.map((s, i) => (
              <div
                key={s.full}
                className={`an-chart__slot ${i === active ? 'is-active' : ''}`}
                onPointerEnter={() => setPicked(i)}
                onPointerDown={() => setPicked(i)}
              >
                <span className="an-chart__bar" style={{ '--share': values[i] / top }} />
                {i % every === 0 && (
                  <span className={`an-chart__label ${unit === 'week' && i % 4 ? 'is-minor' : ''}`}><span className="an-long">{s.label}</span><span className="an-short">{s.short}</span></span>
                )}
              </div>
            ))}
          </div>
        </div>
        <table className="ui-visually-hidden">
          <caption>{heading}</caption>
          <tbody>{steps.map((s, i) => <tr key={s.full}><th scope="row">{s.full}</th><td>{show(values[i])}</td></tr>)}</tbody>
        </table>
      </div>
    </Card>
  );
}

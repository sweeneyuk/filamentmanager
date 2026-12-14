import StatTile from '../../ui/StatTile';
import StatusPill from '../../ui/StatusPill';
import ProgressBar from '../../ui/ProgressBar';
import { purifierView } from '../../lib/purifier.js';

const dash = '–';

export default function Purifier({ purifier }) {
  const view = purifierView(purifier);
  if (!view) return null;
  return (
    <section className="ps-purifier" aria-label="Air purifier">
      <div className="ps-purifier__head">
        <h3 className="ps-purifier__title">Air purifier</h3>
        {view.mode && <StatusPill tone={view.running ? 'accent' : 'neutral'}>{view.mode}</StatusPill>}
      </div>
      <div className="ps-tiles">
        <StatTile
          label="Air quality"
          value={view.pm === null ? dash : <>{view.pm} <span className="ps-target">µg/m³</span></>}
          sub={view.air ? <span className={`ps-air ps-air--${view.air.tone}`}>{view.air.label}</span> : 'PM2.5'}
        />
        <StatTile
          label="Fan"
          value={view.rpm === null ? dash : <>{view.rpm.toLocaleString('en-GB')} <span className="ps-target">rpm</span></>}
        />
        {view.filterLeft !== null && (
          <StatTile
            label="Filter"
            value={`${view.filterLeft}% left`}
            sub={
              <ProgressBar
                className="ps-purifier__bar"
                fraction={view.filterLeft / 100}
                tone={view.filterTone}
                label="Filter life left"
              />
            }
          />
        )}
      </div>
      {view.filterLeft !== null && view.filterLeft <= 10 && (
        <p className="ps-purifier__warn">Filter nearly used up. Replace it soon.</p>
      )}
    </section>
  );
}

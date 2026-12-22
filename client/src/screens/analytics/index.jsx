import { useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import PageHeader from '../../ui/shell/PageHeader';
import Card from '../../ui/Card';
import StatTile from '../../ui/StatTile';
import Tabs from '../../ui/Tabs';
import FilamentDot from '../../ui/FilamentDot';
import ProgressBar from '../../ui/ProgressBar';
import EmptyState from '../../ui/EmptyState';
import Skeleton from '../../ui/Skeleton';
import LoadError from '../../ui/LoadError';
import useResource from '../../hooks/useResource';
import useSettings from '../../hooks/useSettings';
import { useSocket } from '../../contexts/SocketContext';
import { PERIODS, summarise, toPrints } from '../../lib/analytics.js';
import { compare, formatHours, formatWeight } from './format';
import SplitBar from './SplitBar';
import UsageChart from './UsageChart';
import './analytics.css';

function Row({ name, note, value }) {
  return <li><span className="an-rows__name">{name}</span>{note && <span className="ui-muted">{note}</span>}<strong>{value}</strong></li>;
}

function Tiles({ s, money }) {
  const { before } = s;
  return (
    <div className="an-tiles">
      <StatTile label="Prints" value={s.prints} sub={before && compare(s.prints, before.prints, before.name, String, 'fewer')} />
      <StatTile label="Print time" value={formatHours(s.seconds)} sub={`About ${formatHours(s.seconds / s.prints)} a print`} />
      <StatTile label="Filament used" value={formatWeight(s.grams)} sub={before ? compare(s.grams, before.grams, before.name, formatWeight) : `About ${formatWeight(s.grams / s.prints)} a print`} />
      <StatTile label="Cost" value={money(s.cost)} sub={`${money(s.cost / s.prints)} a print`} />
      <StatTile label="Finished" value={`${Math.round((s.finished / s.prints) * 100)}%`} sub={`${s.finished} of ${s.prints} ${s.prints === 1 ? 'print' : 'prints'}`} />
    </div>
  );
}

function MostUsed({ used }) {
  const max = Math.max(...used.map((u) => u.grams), 1);
  return (
    <Card className="an-card" aria-label="What you use most">
      <h2>What you use most</h2>
      {used.length === 0 && <p className="ui-muted">No filament recorded.</p>}
      <ul className="an-used">
        {used.map((u) => (
          <li key={u.name}>
            {u.color ? <FilamentDot color={u.color} size={18} /> : <span className="an-used__other" aria-hidden="true" />}
            <span className="an-used__name">{u.name}</span>
            <span className="ui-muted">{formatWeight(u.grams)}</span>
            <ProgressBar fraction={u.grams / max} label={`${u.name}: ${formatWeight(u.grams)}`} />
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Outcomes({ s }) {
  return (
    <Card className="an-card" aria-label="How your prints end">
      <h2>How your prints end</h2>
      <SplitBar
        parts={[
          { name: 'Finished', value: s.finished, text: s.finished, tone: 'good' },
          { name: 'Failed', value: s.failed, text: s.failed, tone: 'bad' },
          { name: 'Cancelled', value: s.cancelled, text: s.cancelled, tone: 'warn' },
        ]}
      />
      {s.lostGrams > 0 && <p className="ui-muted">Failed and cancelled prints used <strong>{formatWeight(s.lostGrams)}</strong> of filament.</p>}
      {s.reasons.length > 0 && (
        <div>
          <h3>Why prints failed</h3>
          <ul className="an-rows">{s.reasons.map((r) => <Row key={r.name} name={r.name} value={r.count} />)}</ul>
        </div>
      )}
      {s.worst && <p className="ui-muted">Fails most often: <strong>{s.worst.name}</strong>, {s.worst.failed} of {s.worst.prints} prints</p>}
    </Card>
  );
}

function Money({ s, money }) {
  return (
    <Card className="an-card" aria-label="Where the money goes">
      <h2>Where the money goes</h2>
      <SplitBar
        parts={[
          { name: 'Filament', value: s.filamentCost, text: money(s.filamentCost), tone: 'first' },
          { name: 'Electricity', value: s.energyCost, text: money(s.energyCost), tone: 'second' },
        ]}
      />
      <ul className="an-rows">
        <Row name="Average print" value={money(s.cost / s.prints)} />
        {s.grams > 0 && <Row name="Each kilo printed" value={money(s.cost / (s.grams / 1000))} />}
        <Row name="Lost to failed and cancelled prints" value={money(s.lostCost)} />
      </ul>
    </Card>
  );
}

export default function Analytics() {
  const socket = useSocket();
  const { money } = useSettings();
  const { data, status, reload } = useResource(async () => (await axios.get('/api/analytics')).data || []);
  const [period, setPeriod] = useState('12m');

  useEffect(() => {
    if (!socket) return undefined;
    socket.on('archive_updated', reload);
    socket.on('archive_deleted', reload);
    return () => {
      socket.off('archive_updated', reload);
      socket.off('archive_deleted', reload);
    };
  }, [socket, reload]);

  const prints = useMemo(() => toPrints(data), [data]);
  const s = useMemo(() => summarise(prints, period), [prints, period]);

  return (
    <>
      <PageHeader title="Analytics" />
      {status === 'loading' && <Skeleton height={140} count={3} />}
      {status === 'error' && <LoadError message="Could not load analytics." onRetry={reload} />}
      {status === 'ready' && prints.length === 0 && <EmptyState title="No finished prints yet. Analytics appear after your first print." />}
      {status === 'ready' && prints.length > 0 && (
        <>
          <div className="an-periods">
            <Tabs label="Period" items={PERIODS} value={period} onChange={setPeriod} idPrefix="an-period" panelId="an-period-panel" />
          </div>
          <div id="an-period-panel" role="tabpanel" aria-label={PERIODS.find((p) => p.id === period).label} className="an-page">
            {s.prints === 0 && <EmptyState title="No prints in this period." />}
            {s.prints > 0 && (
              <>
                <Tiles s={s} money={money} />
                <UsageChart key={period} steps={s.steps} unit={s.unit} money={money} />
                <div className="an-grid">
                  <MostUsed used={s.used} />
                  <Outcomes s={s} />
                  <Money s={s} money={money} />
                  <Card className="an-card" aria-label="Biggest prints">
                    <h2>Biggest prints</h2>
                    <ul className="an-rows">
                      {s.biggest.map((p) => <Row key={p.id} name={p.name} note={formatWeight(p.grams)} value={money(p.cost)} />)}
                    </ul>
                  </Card>
                </div>
              </>
            )}
          </div>
        </>
      )}
    </>
  );
}

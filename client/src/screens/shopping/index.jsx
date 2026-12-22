import { useEffect } from 'react';
import axios from 'axios';
import PageHeader from '../../ui/shell/PageHeader';
import EmptyState from '../../ui/EmptyState';
import Skeleton from '../../ui/Skeleton';
import LoadError from '../../ui/LoadError';
import useResource from '../../hooks/useResource';
import { useSocket } from '../../contexts/SocketContext';
import { useAlert } from '../../contexts/AlertContext';
import { formatMoney } from '../../lib/format.js';
import { lowStockThreshold } from '../../lib/spools.js';
import { lowFilaments } from '../../lib/shopping.js';
import ShoppingItem from './ShoppingItem';
import './shopping.css';

const load = async () => {
  const [spools, settings] = await Promise.all([axios.get('/api/spools'), axios.get('/api/settings')]);
  return { spools: spools.data || [], settings: settings.data || {} };
};

const SECTIONS = [
  { status: 'buy', title: 'To buy' },
  { status: 'ordered', title: 'Ordered', note: 'These leave the list when you add the new spool.' },
  { status: 'skip', title: 'Not buying again' },
];

export default function Shopping() {
  const socket = useSocket();
  const { showAlert } = useAlert();
  const { data, status, reload } = useResource(load);

  useEffect(() => {
    if (!socket) return undefined;
    const events = ['spool_updated', 'spool_added', 'spool_deleted'];
    events.forEach((e) => socket.on(e, reload));
    return () => events.forEach((e) => socket.off(e, reload));
  }, [socket, reload]);

  const threshold = lowStockThreshold(data?.settings);
  const items = lowFilaments(data?.spools, threshold, data?.settings);
  const toBuy = items.filter((i) => i.status === 'buy');
  const money = (v) => formatMoney(v, data?.settings.currency);

  const mark = async (item, next) => {
    try {
      await axios.put('/api/shopping', { spool_ids: item.ids, status: next });
      reload();
    } catch {
      showAlert('Error', 'Failed to update the shopping list.', true);
    }
  };

  return (
    <>
      <PageHeader title="Shopping list" />
      {status === 'loading' && <Skeleton height={88} count={3} />}
      {status === 'error' && <LoadError message="Could not load the shopping list." onRetry={reload} />}
      {status === 'ready' && (
        <>
          <p className="sh-intro">
            Filaments with less than {threshold} g left, counting every matching spool.
            {toBuy.length > 0 && <> One of each costs about <strong>{money(toBuy.reduce((sum, i) => sum + i.cost, 0))}</strong>, going by what you last paid.</>}
          </p>
          {toBuy.length === 0 && <EmptyState title="Nothing to buy right now." />}
          {SECTIONS.map((section) => {
            const mine = items.filter((i) => i.status === section.status);
            if (!mine.length) return null;
            return (
              <section key={section.status} className="sh-section" aria-label={section.title}>
                <h2>{section.title}</h2>
                {section.note && <p className="ui-muted">{section.note}</p>}
                <ul className="sh-list">
                  {mine.map((item) => <ShoppingItem key={item.id} item={item} money={money} onMark={mark} />)}
                </ul>
              </section>
            );
          })}
        </>
      )}
    </>
  );
}

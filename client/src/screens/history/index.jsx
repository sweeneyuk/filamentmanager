import { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import { Video } from 'lucide-react';
import PageHeader from '../../ui/shell/PageHeader';
import Button from '../../ui/Button';
import FilterBar from '../../ui/FilterBar';
import EmptyState from '../../ui/EmptyState';
import Skeleton from '../../ui/Skeleton';
import LoadError from '../../ui/LoadError';
import useResource from '../../hooks/useResource';
import useSettings from '../../hooks/useSettings';
import { useSocket } from '../../contexts/SocketContext';
import { useAlert } from '../../contexts/AlertContext';
import { choices } from '../../lib/search.js';
import { filterPrints, NO_FILTERS, PERIODS } from './filter';
import { statusPill } from './status';
import useArchiveActions from './useArchiveActions';
import HistoryCard from './HistoryCard';
import DetailsPanel from './DetailsPanel';
import MediaViewer from './MediaViewer';
import './history.css';

export default function History() {
  const socket = useSocket();
  const { money } = useSettings();
  const { showAlert } = useAlert();
  const { data, status, reload, setData } = useResource(async () => (await axios.get('/api/archives')).data || []);
  const archives = data || [];
  const [selected, setSelected] = useState([]);
  const [filters, setFilters] = useState(NO_FILTERS);
  const [openId, setOpenId] = useState(null);
  const [media, setMedia] = useState(null);

  const clearSelection = useCallback(() => setSelected([]), []);
  const actions = useArchiveActions({ reload, clearSelection });

  useEffect(() => {
    if (!socket) return undefined;
    const onUpdated = (arch) => {
      if (!arch?.id) return;
      setData((list = []) => (list.some((a) => a.id === arch.id) ? list.map((a) => (a.id === arch.id ? arch : a)) : [arch, ...list]));
    };
    const onDeleted = ({ id }) => {
      setData((list = []) => list.filter((a) => a.id !== id));
      setSelected((ids) => ids.filter((x) => x !== id));
    };
    const onTimelapses = ({ added, failed }) => {
      if (failed > 0) showAlert('Some timelapses did not download', `${added} added, ${failed} failed. Press Find timelapses to try again.`, true);
      else showAlert('Timelapses added', `${added} added to your prints.`);
    };
    socket.on('timelapses_done', onTimelapses);
    socket.on('archive_updated', onUpdated);
    socket.on('archive_deleted', onDeleted);
    return () => {
      socket.off('timelapses_done', onTimelapses);
      socket.off('archive_updated', onUpdated);
      socket.off('archive_deleted', onDeleted);
    };
  }, [socket, setData, showAlert]);

  const toggle = (id) => setSelected((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));
  const shown = filterPrints(archives, filters);
  // Prints hidden by a filter are left out, so nothing unseen is deleted.
  const chosen = selected.filter((id) => shown.some((a) => a.id === id));
  const allSelected = shown.length > 0 && chosen.length === shown.length;
  const setOne = (key) => (value) => setFilters((f) => ({ ...f, [key]: value }));
  const open = archives.find((a) => a.id === openId) || null;

  return (
    <>
      <PageHeader
        title="Print history"
        actions={<Button variant="outline" icon={Video} busy={actions.finding} onClick={actions.findTimelapses}>Find timelapses</Button>}
      />
      <input ref={actions.fileRef} type="file" hidden onChange={(e) => actions.onFile(e.target.files[0])} />

      {chosen.length > 0 && (
        <section className="hi-bulk" aria-label="Selected prints">
          <strong>{chosen.length} selected</strong>
          <div className="hi-bulk__actions">
            <Button variant="outline" onClick={() => setSelected(allSelected ? [] : shown.map((a) => a.id))}>
              {allSelected ? 'Deselect all' : 'Select all'}
            </Button>
            <Button variant="danger" onClick={() => actions.bulkDelete(chosen)}>Delete selected</Button>
          </div>
        </section>
      )}

      {status === 'loading' && <Skeleton height={300} count={2} />}
      {status === 'error' && <LoadError message="Could not load print history." onRetry={reload} />}
      {status === 'ready' && archives.length === 0 && <EmptyState title="No prints archived yet. Finished prints appear here." />}
      {status === 'ready' && archives.length > 0 && (
        <FilterBar
          searchLabel="Search prints"
          search={filters.search}
          onSearch={setOne('search')}
          filters={[
            { label: 'Result', any: 'Any result', value: filters.status, options: choices(archives.map((a) => statusPill(a.status).label)), onChange: setOne('status') },
            { label: 'Material', any: 'Any material', value: filters.material, options: choices(archives.flatMap((a) => (a.spools_used || []).map((s) => s.material))), onChange: setOne('material') },
            { label: 'Date', any: 'Any date', value: filters.period, options: PERIODS, onChange: setOne('period') },
          ]}
          shown={shown.length}
          total={archives.length}
          noun="prints"
          onClear={() => setFilters(NO_FILTERS)}
        />
      )}
      {status === 'ready' && archives.length > 0 && shown.length === 0 && <EmptyState title="No prints match your search." />}
      {status === 'ready' && shown.length > 0 && (
        <div className="hi-grid">
          {shown.map((arch) => (
            <HistoryCard
              key={arch.id}
              arch={arch}
              selected={selected.includes(arch.id)}
              onToggle={toggle}
              onOpen={setOpenId}
              onView={setMedia}
              actions={actions}
              money={money}
            />
          ))}
        </div>
      )}

      <DetailsPanel arch={open} money={money} onClose={() => setOpenId(null)} />
      <MediaViewer media={media} onClose={() => setMedia(null)} />
    </>
  );
}

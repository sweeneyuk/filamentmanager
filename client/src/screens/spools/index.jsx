import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, FileUp, FileDown, LayoutGrid, List, Plus, ArrowDownUp } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import PageHeader from '../../ui/shell/PageHeader';
import Button from '../../ui/Button';
import FilterBar from '../../ui/FilterBar';
import Menu from '../../ui/Menu';
import Tabs from '../../ui/Tabs';
import EmptyState from '../../ui/EmptyState';
import Skeleton from '../../ui/Skeleton';
import LoadError from '../../ui/LoadError';
import SpoolForm from './SpoolForm';
import useMediaQuery, { PHONE } from '../../hooks/useMediaQuery';
import { formatMoney } from '../../lib/format.js';
import { filterSpools, sortSpools, loadSortConfig, loadViewMode, lowStockThreshold, driftThreshold } from '../../lib/spools.js';
import useSpoolData from './useSpoolData';
import useSpoolActions from './useSpoolActions';
import { lowFilaments } from '../../lib/shopping.js';
import { choices } from '../../lib/search.js';
import { scannedSpoolId } from '../../lib/labels.js';
import { spoolView, filterViews, NO_FILTERS } from './view';
import WeighDialog from './WeighDialog';
import LabelsDialog from './LabelsDialog';
import SpoolPanel from './SpoolPanel';
import StatsStrip from './StatsStrip';
import BulkBar from './BulkBar';
import SpoolTable from './SpoolTable';
import SpoolCards from './SpoolCards';
import SpoolGrid from './SpoolGrid';
import './spools.css';

const FILTERS = [
  { id: 'Active', label: 'Active' },
  { id: 'Archived', label: 'Archived' },
  { id: 'All', label: 'All' },
  { id: 'Used', label: 'Used' },
  { id: 'New', label: 'New' },
  { id: 'Low Stock', label: 'Low stock' },
];

const store = {
  get: (key) => { try { return localStorage.getItem(key); } catch { return null; } },
  set: (key, value) => { try { localStorage.setItem(key, value); } catch { /* storage unavailable */ } },
};

export default function Spools() {
  const { data, status, reload } = useSpoolData();
  const isPhone = useMediaQuery(PHONE);
  const [filter, setFilter] = useState('Active');
  const [filters, setFilters] = useState(NO_FILTERS);
  const [viewMode, setViewMode] = useState(() => loadViewMode(store.get('fm_view_mode')));
  const [sort, setSort] = useState(() => loadSortConfig(store.get('fm_sort_config')));
  const [showStats, setShowStats] = useState(false);
  const [selected, setSelected] = useState([]);
  const [modal, setModal] = useState({ open: false, spool: null });
  const [weighId, setWeighId] = useState(null);
  const [labelIds, setLabelIds] = useState([]);
  const [params, setParams] = useSearchParams();
  const scannedId = scannedSpoolId(params);
  const fileRef = useRef(null);

  useEffect(() => { store.set('fm_view_mode', viewMode); }, [viewMode]);
  useEffect(() => { store.set('fm_sort_config', JSON.stringify(sort)); }, [sort]);

  const spools = useMemo(() => data?.spools || [], [data]);
  const settings = useMemo(() => data?.settings || {}, [data]);
  const threshold = lowStockThreshold(settings);

  // Spools of filaments that are low even with their spares added up.
  const lowIds = useMemo(() => new Set(lowFilaments(spools, threshold, settings).flatMap((f) => f.ids)), [spools, threshold, settings]);

  // Drop selections for spools that no longer exist.
  useEffect(() => {
    setSelected((ids) => ids.filter((id) => spools.some((s) => s.id === id)));
  }, [spools]);

  const clearSelection = useCallback((ids) => {
    setSelected((cur) => (ids ? cur.filter((id) => !ids.includes(id)) : []));
  }, []);
  const actions = useSpoolActions({ spools, settings, reload, clearSelection });
  const money = useCallback((v) => formatMoney(v, settings.currency), [settings.currency]);

  const allViews = useMemo(() => {
    const ctx = { threshold, lowIds, settings, assignments: data?.assignments, printers: data?.printers, ams: data?.ams, driftPct: driftThreshold(settings) };
    return sortSpools(spools, sort).map((s) => spoolView(s, ctx));
  }, [spools, threshold, lowIds, sort, settings, data]);
  const tabViews = useMemo(() => {
    const inTab = new Set(filterSpools(spools, filter, lowIds).map((s) => s.id));
    return allViews.filter((v) => inTab.has(v.id));
  }, [allViews, spools, filter, lowIds]);
  const views = useMemo(() => filterViews(tabViews, filters), [tabViews, filters]);
  const viewOf = (id) => allViews.find((v) => v.id === id) || null;
  // Spools hidden by a filter are left out of bulk actions, so nothing unseen is deleted.
  const chosen = selected.filter((id) => views.some((v) => v.id === id));
  const setOne = (key) => (value) => setFilters((f) => ({ ...f, [key]: value }));

  const onSort = (key) => setSort((cur) => ({ key, direction: cur.key === key && cur.direction === 'asc' ? 'desc' : 'asc' }));
  const onToggle = (id) => setSelected((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  const onToggleAll = (checked) => setSelected(checked ? views.map((v) => v.id) : []);
  const onEdit = (spool) => setModal({ open: true, spool });

  const rowActions = { ...actions, weigh: (spool) => setWeighId(spool.id), printLabel: (spool) => setLabelIds([spool.id]) };
  const onBulk = (action) => (action === 'labels' ? setLabelIds(chosen) : actions.bulk(action, chosen));

  const common = { views, selected: chosen, onToggle, actions: rowActions, onEdit };

  return (
    <>
      <PageHeader
        title="Spools"
        actions={(
          <>
            <div className="sp-switch" role="group" aria-label="View">
              <Button variant="ghost" icon={List} label="Table view" aria-pressed={viewMode === 'table'} onClick={() => setViewMode('table')} />
              <Button variant="ghost" icon={LayoutGrid} label="Grid view" aria-pressed={viewMode === 'grid'} onClick={() => setViewMode('grid')} />
            </div>
            <Menu
              label="Import and export"
              icon={ArrowDownUp}
              items={[
                { id: 'import', label: 'Import CSV', icon: FileUp, onSelect: () => fileRef.current?.click() },
                { id: 'export', label: 'Export CSV', icon: FileDown, onSelect: actions.exportCsv },
              ]}
            />
            <Button variant="primary" icon={Plus} onClick={() => setModal({ open: true, spool: null })}>Add spool</Button>
          </>
        )}
      />
      <input
        ref={fileRef}
        type="file"
        accept=".csv"
        hidden
        onChange={(e) => { actions.importCsv(e.target.files[0]); e.target.value = ''; }}
      />

      {status === 'loading' && <Skeleton height={64} count={5} />}
      {status === 'error' && <LoadError message="Could not load spools." onRetry={reload} />}
      {status === 'ready' && (
        <>
          <div className="sp-toolbar">
            <Tabs label="Filter spools" items={FILTERS} value={filter} onChange={setFilter} idPrefix="sp-filter" panelId="sp-list" />
            <Button
              variant="ghost"
              icon={showStats ? ChevronUp : ChevronDown}
              aria-expanded={showStats}
              onClick={() => setShowStats((s) => !s)}
            >
              {showStats ? 'Hide stats' : 'Show stats'}
            </Button>
          </div>
          <FilterBar
            searchLabel="Search spools"
            search={filters.search}
            onSearch={setOne('search')}
            filters={[
              { label: 'Material', any: 'Any material', value: filters.material, options: choices(allViews.map((v) => v.spool.material_name)), onChange: setOne('material') },
              { label: 'Brand', any: 'Any brand', value: filters.brand, options: choices(allViews.map((v) => v.spool.brand_name)), onChange: setOne('brand') },
              { label: 'Location', any: 'Any location', value: filters.location, options: choices(allViews.map((v) => v.location)), onChange: setOne('location') },
            ]}
            shown={views.length}
            total={tabViews.length}
            noun="spools"
            onClear={() => setFilters(NO_FILTERS)}
          />
          {showStats && <StatsStrip spools={spools} totalConsumed={data.totalConsumed} threshold={threshold} lowIds={lowIds} />}
          <BulkBar count={chosen.length} onAction={onBulk} onClear={() => setSelected([])} />
          <div id="sp-list" role="tabpanel" aria-label="Spools" className="sp-list">
            {views.length === 0 && <EmptyState title="No spools found for this filter." />}
            {views.length > 0 && viewMode === 'grid' && <SpoolGrid {...common} />}
            {views.length > 0 && viewMode === 'table' && isPhone && (
              <SpoolCards {...common} sort={sort} onSortChange={setSort} onToggleAll={onToggleAll} />
            )}
            {views.length > 0 && viewMode === 'table' && !isPhone && (
              <SpoolTable {...common} sort={sort} onSort={onSort} onToggleAll={onToggleAll} money={money} />
            )}
          </div>
        </>
      )}

      <SpoolPanel
        id={status === 'ready' ? scannedId : null}
        view={viewOf(scannedId)}
        actions={rowActions}
        onEdit={onEdit}
        onClose={() => setParams({}, { replace: true })}
      />
      <WeighDialog view={viewOf(weighId)} onSaved={reload} onClose={() => setWeighId(null)} />
      <LabelsDialog views={allViews.filter((v) => labelIds.includes(v.id))} onClose={() => setLabelIds([])} />
      <SpoolForm
        open={modal.open}
        spool={modal.spool}
        brands={data?.brands || []}
        materials={data?.materials || []}
        knowledge={data?.knowledge || []}
        currency={settings.currency}
        onClose={() => setModal({ open: false, spool: null })}
        onSaved={reload}
      />
    </>
  );
}

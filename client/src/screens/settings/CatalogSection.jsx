import { useEffect, useState } from 'react';
import axios from 'axios';
import { RefreshCw } from 'lucide-react';
import Button from '../../ui/Button';

const day = (iso) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : null);

/** Shows how fresh the filament catalogue is, with a button to update it now. */
export default function CatalogSection() {
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    axios.get('/api/catalog/status').then((r) => setStatus(r.data)).catch(() => setStatus(null));
  }, []);

  const update = async () => {
    setBusy(true);
    try {
      const r = await axios.post('/api/catalog/refresh');
      setStatus(r.data);
    } catch {
      setStatus((s) => (s ? { ...s, last_error: 'The update request failed.' } : s));
    } finally {
      setBusy(false);
    }
  };

  if (!status) return null;
  const fetched = day(status.spoolmandb_fetched_at);
  return (
    <div className="se-section">
      <h2>Filament catalogue</h2>
      <p className="ui-muted">
        {status.brands} brands, {status.lines} product lines and {status.colours} colours to pick from when you add a spool.
        {' '}{fetched
          ? `Updated from SpoolmanDB on ${fetched}; it updates itself again around ${day(status.next_refresh_at)}.`
          : 'Not yet updated from SpoolmanDB; the app tries shortly after it starts.'}
      </p>
      {status.last_error && <p className="ui-muted" role="status">Last update failed: {status.last_error}</p>}
      <div><Button variant="outline" icon={RefreshCw} busy={busy} onClick={update}>Update catalogue now</Button></div>
    </div>
  );
}

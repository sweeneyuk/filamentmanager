import { useEffect, useRef } from 'react';
import axios from 'axios';
import { Copy, RotateCcw } from 'lucide-react';
import Button from '../../ui/Button';
import LoadError from '../../ui/LoadError';
import ProgressBar from '../../ui/ProgressBar';
import Skeleton from '../../ui/Skeleton';
import StatusPill from '../../ui/StatusPill';
import useResource from '../../hooks/useResource';
import { useAlert } from '../../contexts/AlertContext';
import { describeCopy } from '../../lib/secondCopy.js';

const GUIDE = 'https://github.com/sweeneyuk/filamentmanager/blob/main/docs/backups.md';
const load = async () => (await axios.get('/api/second-copy')).data;

/** The full copy of everything in a second folder: how it is doing, copy now and restore. */
export default function SecondCopy() {
  const { showAlert, showConfirm } = useAlert();
  const { data: copy, status, reload } = useResource(load);
  const restoring = useRef(false);
  const job = copy?.job;

  // Follow a running job. A restore ends with the server restarting, so then the page starts again.
  useEffect(() => {
    if (!job) return undefined;
    const timer = setInterval(async () => {
      const next = await reload();
      if (next?.job?.type === 'restore') restoring.current = true;
      else if (restoring.current && !next?.error) {
        clearInterval(timer);
        setTimeout(() => window.location.reload(), 5000);
      }
    }, 1500);
    return () => clearInterval(timer);
  }, [Boolean(job), reload]); // eslint-disable-line react-hooks/exhaustive-deps

  const start = async (action) => {
    try {
      await axios.post(`/api/second-copy/${action}`);
      restoring.current = action === 'restore';
      await reload();
    } catch (err) {
      showAlert('Error', err.response?.data?.error || 'Could not start.', true);
    }
  };

  const restore = () => showConfirm('Restore everything?',
    'This replaces your spools, prints and settings with the newest full copy, brings back its photos and print files, then restarts the app. You may need to sign in again.',
    () => start('restore'), true);

  if (status === 'loading') return <Skeleton height={120} />;
  if (status === 'error') return <LoadError message="Could not load the full copy." onRetry={reload} />;

  const { tone, label, text } = describeCopy(copy);
  return (
    <div className="se-section">
      <div className="se-section__head">
        <div>
          <h2>Full copy</h2>
          <p className="ui-muted">A daily copy of everything on another drive: records, photos, timelapses and print files.</p>
        </div>
        <StatusPill tone={tone}>{label}</StatusPill>
      </div>
      <p>{text}</p>
      {job && <ProgressBar label={label} fraction={job.total ? job.done / job.total : 0} />}
      {copy.connected && copy.sameDrive && (
        <p role="note">The backup folder is on the same drive as the app, so losing that drive would lose both. Move it to another drive.</p>
      )}
      <p><a className="se-link" href={GUIDE} target="_blank" rel="noreferrer">How to set up the home and online copies</a></p>
      {copy.connected && (
        <div className="se-actions">
          <Button variant="outline" icon={Copy} disabled={Boolean(job)} onClick={() => start('run')}>Copy now</Button>
          {copy.canRestore && <Button variant="danger" icon={RotateCcw} disabled={Boolean(job)} onClick={restore}>Restore everything</Button>}
        </div>
      )}
    </div>
  );
}

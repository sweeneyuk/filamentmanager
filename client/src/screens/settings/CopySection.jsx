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

/**
 * One full copy of everything: how it is doing, copy now and restore.
 * `extra(copy, reload)` adds what only this place needs, `actions(copy, reload)` its own buttons.
 */
export default function CopySection({ url, place, title, intro, extra, actions }) {
  const { showAlert, showConfirm } = useAlert();
  const { data: copy, status, reload } = useResource(async () => (await axios.get(url)).data);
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
      await axios.post(`${url}/${action}`);
      restoring.current = action === 'restore';
      await reload();
    } catch (err) {
      showAlert('Error', err.response?.data?.error || 'Could not start.', true);
    }
  };

  const restore = () => showConfirm('Restore everything?',
    `This replaces your spools, prints and settings with the newest copy from ${place === 'drive' ? 'Google Drive' : 'the backup folder'}, brings back its photos and print files, then restarts the app. You may need to sign in again.`,
    () => start('restore'), true);

  if (status === 'loading') return <Skeleton height={120} />;
  if (status === 'error') return <LoadError message={`Could not load: ${title}.`} onRetry={reload} />;

  const { tone, label, text } = describeCopy(copy, { place });
  return (
    <section className="se-section" aria-label={title}>
      <div className="se-section__head">
        <div>
          <h2>{title}</h2>
          <p className="ui-muted">{intro}</p>
        </div>
        <StatusPill tone={tone}>{label}</StatusPill>
      </div>
      <p>{text}</p>
      {job && <ProgressBar label={label} fraction={job.total ? job.done / job.total : 0} />}
      {extra?.(copy, reload)}
      <div className="se-actions">
        {copy.connected && <Button variant="outline" icon={Copy} disabled={Boolean(job)} onClick={() => start('run')}>Copy now</Button>}
        {copy.canRestore && <Button variant="danger" icon={RotateCcw} disabled={Boolean(job)} onClick={restore}>Restore everything</Button>}
        {actions?.(copy, reload)}
      </div>
    </section>
  );
}

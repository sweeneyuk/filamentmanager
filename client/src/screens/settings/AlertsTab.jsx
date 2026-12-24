import { useState } from 'react';
import axios from 'axios';
import { Bell, BellRing, Trash2 } from 'lucide-react';
import { Switch } from '../../ui/Field';
import Button from '../../ui/Button';
import LoadError from '../../ui/LoadError';
import Skeleton from '../../ui/Skeleton';
import useResource from '../../hooks/useResource';
import { useAlert } from '../../contexts/AlertContext';
import { ALERT_TYPES, alertOn, currentSubscription, deviceName, pushProblem, subscribe } from '../../lib/push.js';

async function load() {
  const [res, subscription] = await Promise.all([axios.get('/api/push'), currentSubscription().catch(() => null)]);
  return { ...res.data, here: subscription?.endpoint || null };
}

/** Which devices get alerts (applies at once) and which alerts are sent (saved with the form). */
export default function AlertsTab({ settings, set }) {
  const { showAlert } = useAlert();
  const { data, status, reload } = useResource(load);
  const [busy, setBusy] = useState(false);
  const devices = data?.devices || [];
  const isOnHere = devices.some((d) => d.endpoint === data?.here);
  const problem = pushProblem();

  const run = async (fallback, action) => {
    if (busy) return;
    setBusy(true);
    try {
      await action();
    } catch (err) {
      showAlert('Error', err.response?.data?.error || fallback, true);
    }
    setBusy(false);
  };

  const turnOn = () => run('Could not turn on alerts on this device.', async () => {
    const subscription = await subscribe(data.publicKey);
    if (!subscription) {
      showAlert('Alerts not turned on', 'The browser needs your permission to show notifications.', true);
      return;
    }
    await axios.post('/api/push/devices', { subscription: subscription.toJSON(), name: deviceName(navigator.userAgent) });
    showAlert('Success', 'Alerts are on for this device.');
    reload();
  });

  const remove = (device) => run('Could not remove that device.', async () => {
    if (device.endpoint === data.here) await (await currentSubscription())?.unsubscribe();
    await axios.delete(`/api/push/devices/${device.id}`);
    reload();
  });

  const test = () => run('Could not send a test alert.', async () => {
    const { data: result } = await axios.post('/api/push/test');
    if (result.sent === result.total && result.pictureMissing) showAlert('Test alert sent', "It has no picture, because the camera didn't answer. Check that View camera works on Print status.", true);
    else if (result.sent === result.total) showAlert('Success', 'Test alert sent.');
    else showAlert('Test alert', `The test alert reached ${result.sent} of ${result.total} devices.`, true);
    reload();
  });

  return (
    <>
      <div className="se-section">
        <h2>Your devices</h2>
        <p className="ui-muted">Get alerts on your phone or computer, even when the app is closed. Turn them on once on each device.</p>
        {status === 'loading' && <Skeleton height={64} />}
        {status === 'error' && <LoadError message="Could not load your devices." onRetry={reload} />}
        {status === 'ready' && (
          <>
            {devices.length > 0 && (
              <ul className="se-printers" aria-label="Devices with alerts on">
                {devices.map((d) => (
                  <li key={d.id}>
                    <div className="se-printers__text">
                      <strong>{d.name}</strong>
                      <span className="ui-muted">
                        {d.endpoint === data.here ? 'This device' : `Added ${new Date(`${d.created_at.replace(' ', 'T')}Z`).toLocaleDateString('en-GB')}`}
                      </span>
                    </div>
                    <Button variant="ghost" icon={Trash2} label={`Stop alerts on ${d.name}`} onClick={() => remove(d)} />
                  </li>
                ))}
              </ul>
            )}
            {!isOnHere && problem && <p role="note">{problem}</p>}
            <div className="se-actions">
              {!isOnHere && !problem && <Button variant="secondary" icon={Bell} busy={busy} onClick={turnOn}>Turn on alerts on this device</Button>}
              {devices.length > 0 && <Button variant="outline" icon={BellRing} busy={busy} onClick={test}>Send a test alert</Button>}
            </div>
          </>
        )}
      </div>
      <div className="se-section">
        <h2>Tell me when</h2>
        <p className="ui-muted">These apply to all your devices. Press Save after changing them.</p>
        {ALERT_TYPES.map(({ name, label }) => (
          <Switch key={name} name={name} label={label} checked={alertOn(settings, name)} onChange={(on) => set(name, on ? 'true' : 'false')} />
        ))}
      </div>
      <div className="se-section">
        <h2>Camera picture</h2>
        <p className="ui-muted">Alerts about a print can show what the camera sees at that moment. They can arrive a few seconds later because of it. iPhones and some computers show the alert without the picture.</p>
        <Switch name="alert_snapshot" label="Add a camera picture to alerts" checked={alertOn(settings, 'alert_snapshot')} onChange={(on) => set('alert_snapshot', on ? 'true' : 'false')} />
      </div>
    </>
  );
}

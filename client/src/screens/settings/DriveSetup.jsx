import { useState } from 'react';
import axios from 'axios';
import { ClipboardCopy } from 'lucide-react';
import Button from '../../ui/Button';
import Dialog from '../../ui/Dialog';
import Field from '../../ui/Field';
import { useAlert } from '../../contexts/AlertContext';
import { canReturnTo } from '../../lib/secondCopy.js';

const REGISTER = 'https://console.cloud.google.com/auth/overview/personal';
const TURN_ON = 'https://console.cloud.google.com/apis/enableflow;apiid=drive.googleapis.com';
const GUIDE = 'https://github.com/sweeneyuk/filamentmanager/blob/main/docs/backups.md#google-drive';

const Out = ({ href, children }) => <a className="se-link" href={href} target="_blank" rel="noreferrer">{children}</a>;

/** The one-off Google registration, step by step, ending on Google's own sign-in page. */
export default function DriveSetup({ redirectUri, hasClient, onClose }) {
  const { showAlert } = useAlert();
  const [id, setId] = useState('');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const usable = canReturnTo(redirectUri);

  const copyAddress = async () => {
    try {
      await navigator.clipboard.writeText(redirectUri);
      showAlert('Copied', 'Paste it into Google.');
    } catch {
      setError('Could not copy it. Select the address and copy it by hand.');
    }
  };

  const connect = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const { data } = await axios.post('/api/google-drive/connect', { client_id: id, client_secret: secret });
      window.location.assign(data.url);
    } catch (err) {
      setError(err.response?.data?.error || 'Could not start the Google sign-in.');
      setBusy(false);
    }
  };
  // The dialog sits inside the settings form, which Enter would otherwise save.
  const onKeyDown = (e) => {
    if (e.key !== 'Enter' || e.target.tagName !== 'INPUT') return;
    e.preventDefault();
    if (usable) connect();
  };

  return (
    <Dialog
      open
      title="Connect Google Drive"
      onClose={onClose}
      fullScreenOnPhone
      footer={(
        <>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button variant="primary" busy={busy} disabled={!usable} onClick={connect}>Sign in with Google</Button>
        </>
      )}
    >
      {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions */}
      <div className="se-form" onKeyDown={onKeyDown}>
        {usable ? (
          <p>Google needs to know about your app first. You only do this once, and it is free. <Out href={GUIDE}>Full guide</Out></p>
        ) : (
          <p role="alert">Google only works with a secure web address. Open the app at its https:// address, then come back here.</p>
        )}
        <ol className="se-steps">
          <li>
            Open <Out href={REGISTER}>Google&apos;s app page</Out> and choose <strong>Web application</strong>.
          </li>
          <li>
            Add this address as an <strong>authorized redirect URI</strong>, then continue:
            <span className="se-address"><code>{redirectUri}</code><Button variant="ghost" icon={ClipboardCopy} label="Copy address" onClick={copyAddress} /></span>
          </li>
          <li>Copy the client ID and client secret it shows into the boxes below. Google shows the secret only once.</li>
          <li>
            <Out href={TURN_ON}>Turn on the Google Drive API</Out> for the same Google project.
          </li>
        </ol>
        <Field label="Client ID" hint={hasClient ? 'Saved. Leave both boxes empty to keep using it.' : undefined}>
          <input type="text" value={id} onChange={(e) => setId(e.target.value)} autoComplete="off" spellCheck={false} />
        </Field>
        <Field label="Client secret">
          <input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" />
        </Field>
        {error && <p role="alert">{error}</p>}
      </div>
    </Dialog>
  );
}

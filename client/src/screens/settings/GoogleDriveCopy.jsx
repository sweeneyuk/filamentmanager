import { useState } from 'react';
import axios from 'axios';
import { Cloud, Unplug } from 'lucide-react';
import Button from '../../ui/Button';
import { useAlert } from '../../contexts/AlertContext';
import CopySection from './CopySection';
import DriveSetup from './DriveSetup';

/** The full copy in Google Drive, with connecting and disconnecting. */
export default function GoogleDriveCopy() {
  const { showAlert, showConfirm } = useAlert();
  const [settingUp, setSettingUp] = useState(false);

  const disconnect = (reload) => showConfirm('Disconnect Google Drive?',
    'Daily copies to Google Drive stop. The files already there stay where they are.',
    async () => {
      try {
        await axios.post('/api/google-drive/disconnect');
        await reload();
      } catch (err) {
        showAlert('Error', err.response?.data?.error || 'Could not disconnect.', true);
      }
    });

  return (
    <CopySection
      url="/api/google-drive"
      place="drive"
      title="Google Drive"
      intro="The same daily copy, kept online in your Google Drive. The app can only see the files it puts there."
      extra={(copy) => (
        <>
          {copy.signInError && <p role="alert">{copy.signInError}</p>}
          {copy.connected && copy.account && <p className="ui-muted">Connected as {copy.account}.</p>}
          {settingUp && <DriveSetup redirectUri={copy.redirectUri} hasClient={copy.hasClient} onClose={() => setSettingUp(false)} />}
        </>
      )}
      actions={(copy, reload) => (
        <>
          {(!copy.connected || copy.error) && (
            <Button variant={copy.connected ? 'outline' : 'secondary'} icon={Cloud} disabled={Boolean(copy.job)} onClick={() => setSettingUp(true)}>
              {copy.connected ? 'Connect again' : 'Connect Google Drive'}
            </Button>
          )}
          {copy.connected && <Button variant="ghost" icon={Unplug} disabled={Boolean(copy.job)} onClick={() => disconnect(reload)}>Disconnect</Button>}
        </>
      )}
    />
  );
}

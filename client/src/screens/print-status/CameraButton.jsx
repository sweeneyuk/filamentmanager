import { useState } from 'react';
import { Camera, RefreshCw } from 'lucide-react';
import Button from '../../ui/Button';
import Dialog from '../../ui/Dialog';
import StatusPill from '../../ui/StatusPill';
import useCameraFeed from './useCameraFeed';

function CameraView({ printer }) {
  const { status, src, error, retry } = useCameraFeed(printer.id);
  return (
    <div className="ps-camera">
      <div className="ps-camera__frame">
        {src && status !== 'error' && <img src={src} alt={`Live view of ${printer.name}`} />}
        {status === 'connecting' && <p role="status">Connecting to the camera…</p>}
        {status === 'error' && <p role="alert">{error}</p>}
      </div>
      <div className="ps-camera__foot">
        {status === 'live' && <StatusPill tone="accent">Live</StatusPill>}
        {status === 'error' && <Button variant="outline" icon={RefreshCw} onClick={retry}>Try again</Button>}
      </div>
    </div>
  );
}

/** Opens the live picture. The camera only runs while the pop-up is open. */
export default function CameraButton({ printer }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" icon={Camera} label={`View ${printer.name} camera`} onClick={() => setOpen(true)} />
      <Dialog open={open} title={`${printer.name} camera`} onClose={() => setOpen(false)} size="lg">
        {open && <CameraView printer={printer} />}
      </Dialog>
    </>
  );
}

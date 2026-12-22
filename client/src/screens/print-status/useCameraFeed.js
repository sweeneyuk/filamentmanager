import { useEffect, useState } from 'react';
import { useSocket } from '../../contexts/SocketContext';

const REPLY_TIMEOUT_MS = 30000;
const NO_PICTURE = { status: 'connecting', src: null, error: null };

/**
 * Live camera pictures while mounted. Asks for one frame at a time, so a slow connection gets fewer
 * frames instead of falling behind, and asks for none while the page is hidden.
 */
export default function useCameraFeed(printerId) {
  const socket = useSocket();
  const [feed, setFeed] = useState(NO_PICTURE);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!socket) return undefined;
    let running = true;
    let waiting = false;
    let after = 0;
    const urls = [];

    const ask = () => {
      if (!running || waiting || document.hidden) return;
      waiting = true;
      socket.timeout(REPLY_TIMEOUT_MS).emit('camera_frame', { printer_id: printerId, after }, (timedOut, reply) => {
        waiting = false;
        if (!running) return;
        if (timedOut || !reply?.image) {
          running = false;
          setFeed((f) => ({ ...f, status: 'error', error: reply?.error || 'Lost touch with the server.' }));
          return;
        }
        after = reply.number;
        const src = URL.createObjectURL(new Blob([reply.image], { type: 'image/jpeg' }));
        urls.push(src);
        setFeed({ status: 'live', src, error: null });
        // The one before the last may still be on screen until this one has loaded.
        while (urls.length > 2) URL.revokeObjectURL(urls.shift());
        ask();
      });
    };

    document.addEventListener('visibilitychange', ask);
    ask();
    return () => {
      running = false;
      document.removeEventListener('visibilitychange', ask);
      urls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [socket, printerId, attempt]);

  const retry = () => {
    setFeed(NO_PICTURE);
    setAttempt((n) => n + 1);
  };
  return { ...feed, retry };
}

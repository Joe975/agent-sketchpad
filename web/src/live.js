import { useEffect, useRef, useState } from 'react';

/** WebSocket to the server with automatic reconnect. Calls onMessage(msg) and onOpen() after each (re)connect. */
export function useLive({ enabled, onMessage, onOpen }) {
  const [status, setStatus] = useState('connecting');
  const handlers = useRef({ onMessage, onOpen });
  handlers.current = { onMessage, onOpen };

  useEffect(() => {
    if (!enabled) return undefined;
    let ws;
    let timer;
    let delay = 500;
    let stopped = false;

    const connect = () => {
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${proto}//${location.host}/ws`);
      setStatus('connecting');
      ws.onopen = () => {
        delay = 500;
        setStatus('online');
        handlers.current.onOpen?.();
      };
      ws.onmessage = (e) => {
        try {
          handlers.current.onMessage(JSON.parse(e.data));
        } catch (err) {
          console.error(err);
        }
      };
      ws.onclose = () => {
        if (stopped) return;
        setStatus('offline');
        timer = setTimeout(connect, delay);
        delay = Math.min(delay * 2, 8000);
      };
    };
    connect();

    // Tablets drop sockets when the screen sleeps; reconnect promptly on wake.
    const onVisible = () => {
      if (document.visibilityState === 'visible' && ws.readyState > 1) {
        clearTimeout(timer);
        connect();
      }
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      ws?.close();
    };
  }, [enabled]);

  return status;
}

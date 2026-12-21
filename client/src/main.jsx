import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/figtree'
import './index.css'
import './ui/tokens.css'
import App from './App.jsx'
import { PUSH_WORKER } from './lib/push.js'

// Remove service workers from older versions, which could serve a stale app. The alerts worker stays:
// it caches nothing, and removing it would turn alerts off.
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.getRegistrations().then((registrations) => {
    for (const registration of registrations) {
      const worker = registration.active || registration.waiting || registration.installing;
      if (!worker?.scriptURL.endsWith(PUSH_WORKER)) registration.unregister();
    }
  });
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

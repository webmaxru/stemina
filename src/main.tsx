import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/saira-condensed/500.css';
import '@fontsource/saira-condensed/600.css';
import '@fontsource/saira-condensed/700.css';
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import './ui/tokens.css';
import { App } from './App';
import { disposeEngine } from './state/sessionStore';
import { startServiceWorker } from './pwa/serviceWorker';
import { resolveModelStore } from '@stemina/separator';
import './posthog';

/**
 * Fonts are bundled rather than loaded from a font CDN. The page is served
 * cross-origin isolated so that WebAssembly can use several threads, and a
 * stylesheet fetched from another origin without CORP would be blocked by that
 * same policy. Self-hosting sidesteps it entirely.
 */

const container = document.getElementById('root');
if (!container) throw new Error('Stemina could not find its mount point.');

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Apply a ?model-store= rollback switch on arrival, so it sticks before any load.
resolveModelStore();

// Offline support and the "new version" prompt (src/sw.ts). After the first
// render, so registering never competes with the app's own start-up.
startServiceWorker();

// Release the GPU session rather than leaving it to the tab teardown.
window.addEventListener('pagehide', () => {
  void disposeEngine();
});

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';

async function start() {
  // Outside the desktop application (the Vite dev server in a normal browser) there is no bridge.
  // A sample one lets the interface be designed and looked at; it is never part of a production build.
  if (import.meta.env.DEV && !(window as { studio?: unknown }).studio) await import('./dev-mock');
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
void start();

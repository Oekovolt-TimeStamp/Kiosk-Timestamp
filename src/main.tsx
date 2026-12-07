/**
 * Browser-Einstieg des Kiosks (früher Vite: src/main.tsx).
 * Wird nur im Browser geladen (siehe src/app/KioskClient.tsx) – alles hier darf window/localStorage nutzen.
 */
import './index.css';
import App from './App';
import { installDemoData } from './api/demoData';

// Demo-Daten statt Kiosk-Backend (Karte bleibt live) – abschalten in src/api/demoData.ts
installDemoData();

// PWA: Service Worker nur im eigenständigen Build (Netlify, Basis /) – nicht im Frappe-Build unter /assets/kiosk/frontend/
if ('serviceWorker' in navigator && process.env.NODE_ENV === 'production' && !process.env.NEXT_PUBLIC_BASE_PATH) {
  if (document.readyState === 'complete') {
    navigator.serviceWorker.register('/sw.js').catch((err) => console.warn('Service Worker nicht registriert', err));
  } else {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch((err) => console.warn('Service Worker nicht registriert', err));
    });
  }
}

/*
 * Täglicher Neustart um 01:00 (nach dem Tageswechsel der Daten um Mitternacht):
 * gibt den über den Tag angesammelten Arbeitsspeicher frei (weiße Seite nach Tagen Laufzeit)
 * und lädt einen neuen Deploy. localStorage bleibt erhalten (Zeiterfassung-Schlüssel usw.).
 * Ohne Netz wird nicht neu geladen (sonst evtl. weiße Seite) – alle 5 Min. erneut versucht.
 */
const DAILY_RELOAD_HOUR = 1;

function msUntilNextReload() {
  const now = new Date();
  const next = new Date(now);
  next.setHours(DAILY_RELOAD_HOUR, 0, 0, 0);
  if (next <= now) next.setDate(next.getDate() + 1);
  return next.getTime() - now.getTime();
}

function scheduleDailyReload() {
  window.setTimeout(function tryReload() {
    if (navigator.onLine) window.location.reload();
    else window.setTimeout(tryReload, 5 * 60 * 1000);
  }, msUntilNextReload());
}

scheduleDailyReload();

export default App;

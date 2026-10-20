/**
 * Stempel-QR der Zeiterfassung (Projekt „Zeiterfassuing“) – derselbe rotierende Code wie am Empfangsbildschirm.
 *
 * Quelle: Brücke der Zeiterfassung `GET <ZEIT_URL>/api/display/qr-token` (Bearer-Anzeige-Schlüssel).
 * Die Frappe-Zugangsdaten des Kiosk-Geräts bleiben auf dem Zeiterfassungs-Server; der TV kennt nur seinen Schlüssel.
 *
 * Einrichtung am TV (einmalig, kein neuer Build nötig) – Seite einmal so öffnen:
 *   …/?zeitKey=<DISPLAY_QR_KEY>            (optional zusätzlich &zeitUrl=<weitere Adresse>)
 * Beides landet im localStorage des TVs und wird sofort aus der Adresszeile entfernt.
 *
 * Adressen in dieser Reihenfolge (die erste, die antwortet, gewinnt):
 *   1. online   NEXT_PUBLIC_ZEIT_URL       bzw. https://zeit.oekovolt.at
 *   2. optional zeitUrl aus der Einrichtung
 *   3. lokal    NEXT_PUBLIC_ZEIT_LOCAL_URL bzw. http://192.168.1.100:3000  (Firmennetz)
 * Die zuletzt funktionierende Adresse wird beibehalten; ist das die lokale, wird alle 5 min erneut online geprüft.
 * Der QR-Code führt auf dieselbe Adresse (<Adresse>/m/scan?t=…) – online erreichbar → Online-Link, sonst lokaler Link.
 */
import { useSyncExternalStore } from 'react';

const trimUrl = (u: string) => u.trim().replace(/\/+$/, '');
export const ZEIT_DEFAULT_URL = trimUrl(process.env.NEXT_PUBLIC_ZEIT_URL || 'https://zeit.oekovolt.at');
export const ZEIT_LOCAL_URL = trimUrl(process.env.NEXT_PUBLIC_ZEIT_LOCAL_URL || 'http://192.168.1.100:3000');
/** Wie oft bei lokaler Verbindung wieder die Online-Adresse versucht wird */
const ONLINE_RECHECK_MS = 5 * 60 * 1000;
/** Pro Adresse kurz warten – eine nicht erreichbare Adresse darf den Wechsel nicht blockieren */
const ATTEMPT_TIMEOUT_MS = 5_000;
const KEY_STORAGE = 'zeitQrKey';
const URL_STORAGE = 'zeitQrUrl';

export interface ZeitQr {
  token: string;
  scan_url: string;
  rotate_in: number;
  rotation_seconds?: number;
  valid_seconds?: number;
  expires_at?: string;
  location: string | null;
  present: number | null;
}

/** not_configured = kein Schlüssel am TV · unauthorized = Schlüssel/IP abgelehnt · unavailable = Server/Netz */
export type ZeitQrError = 'not_configured' | 'unauthorized' | 'unavailable';

export interface ZeitQrState {
  data: ZeitQr | null;
  /** Zeitpunkt des letzten erfolgreichen Abrufs (ms) */
  fetchedAt: number;
  error: ZeitQrError | null;
  /** Adresse, über die der Code zuletzt kam (online oder lokal) */
  base: string | null;
}

const read = (k: string) => {
  try {
    return localStorage.getItem(k)?.trim() || null;
  } catch {
    return null;
  }
};

/** Einmalige Einrichtung per Adresszeile: ?zeitKey=…&zeitUrl=… → localStorage, danach aus der URL entfernen */
function adoptFromUrl() {
  if (typeof window === 'undefined') return;
  const u = new URL(window.location.href);
  let changed = false;
  // neuer Schlüssel ohne zeitUrl → alte Zusatzadresse aus früheren Tests verwerfen
  if (u.searchParams.has('zeitKey') && !u.searchParams.has('zeitUrl')) u.searchParams.set('zeitUrl', '');
  for (const [param, storage] of [['zeitKey', KEY_STORAGE], ['zeitUrl', URL_STORAGE]] as const) {
    const v = u.searchParams.get(param);
    if (v === null) continue;
    try {
      if (v.trim()) localStorage.setItem(storage, v.trim());
      else localStorage.removeItem(storage);
    } catch {
      /* ohne Speicher gilt der Wert nur bis zum Neuladen nicht – Hinweis erscheint am Bildschirm */
    }
    u.searchParams.delete(param);
    changed = true;
  }
  if (changed) window.history.replaceState(null, '', u.toString());
}

const config = () => {
  const extra = read(URL_STORAGE);
  return { key: read(KEY_STORAGE), bases: [...new Set([ZEIT_DEFAULT_URL, ...(extra ? [trimUrl(extra)] : []), ZEIT_LOCAL_URL])] };
};

/* ------------------------------------------------------------------ gemeinsamer Abruf (ein Abruf für Fußzeile + Vollbild) */

let state: ZeitQrState = { data: null, fetchedAt: 0, error: null, base: null };
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | null = null;
let running = false;
/** zuletzt funktionierende Adresse und letzter Online-Versuch */
let lastGood: string | null = null;
let lastOnlineTry = 0;

const emit = (next: ZeitQrState) => {
  state = next;
  listeners.forEach((l) => l());
};

type Attempt = { ok: true; data: ZeitQr } | { ok: false; error: Exclude<ZeitQrError, 'not_configured'> };

async function fetchFrom(base: string, key: string): Promise<Attempt> {
  try {
    const res = await fetch(`${base}/api/display/qr-token`, {
      headers: { Authorization: `Bearer ${key}` },
      cache: 'no-store',
      signal: AbortSignal.timeout(ATTEMPT_TIMEOUT_MS),
    });
    if (res.status === 401 || res.status === 404) return { ok: false, error: 'unauthorized' };
    if (!res.ok) return { ok: false, error: 'unavailable' };
    const data = (await res.json()) as ZeitQr;
    if (!data?.token) return { ok: false, error: 'unavailable' };
    // QR führt auf die Adresse, die gerade funktioniert (online bzw. Firmennetz) – wie am Empfang: <Adresse>/m/scan?t=…
    return { ok: true, data: { ...data, scan_url: `${base}/m/scan?t=${encodeURIComponent(data.token)}` } };
  } catch {
    return { ok: false, error: 'unavailable' };
  }
}

/** Reihenfolge: zuletzt funktionierende Adresse zuerst – außer es ist Zeit, wieder online zu prüfen */
function order(bases: string[], now: number) {
  const online = bases[0];
  if (!lastGood || !bases.includes(lastGood) || lastGood === online) return bases;
  if (now - lastOnlineTry >= ONLINE_RECHECK_MS) return bases;
  return [lastGood, ...bases.filter((b) => b !== lastGood)];
}

async function poll() {
  timer = null;
  const { key, bases } = config();
  if (!key) {
    emit({ data: null, fetchedAt: 0, error: 'not_configured', base: null });
    schedule(60_000); // Schlüssel kann jederzeit nachgetragen werden
    return;
  }
  const now = Date.now();
  let error: Exclude<ZeitQrError, 'not_configured'> = 'unavailable';
  for (const base of order(bases, now)) {
    if (base === bases[0]) lastOnlineTry = now;
    const r = await fetchFrom(base, key);
    if (r.ok) {
      lastGood = base;
      emit({ data: r.data, fetchedAt: Date.now(), error: null, base });
      // wie am Empfang: genau zum Wechsel neu holen
      schedule(Math.max(2, r.data.rotate_in || 30) * 1000);
      return;
    }
    if (r.error === 'unauthorized') error = 'unauthorized';
  }
  emit({ ...state, error });
  schedule(error === 'unauthorized' ? 60_000 : 10_000);
}

function schedule(ms: number) {
  if (!running) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(poll, ms);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!running) {
    running = true;
    adoptFromUrl();
    void poll();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      running = false;
      if (timer) clearTimeout(timer);
      timer = null;
    }
  };
}

const SERVER_STATE: ZeitQrState = { data: null, fetchedAt: 0, error: null, base: null };

/** Rotierender Stempel-QR (geteilt zwischen allen Anzeigen) */
export function useZeitQr(): ZeitQrState {
  return useSyncExternalStore(subscribe, () => state, () => SERVER_STATE);
}

/**
 * Countdown bis zum nächsten Code und „veraltet“ – wie am Empfangsbildschirm: ein nicht erneuerter Code gilt
 * mindestens eine Rotationsperiode ab Abruf; danach (+5 s Puffer) wird er nicht mehr gezeigt.
 */
export function qrTiming(s: ZeitQrState, now: number) {
  const rotate = (s.data?.rotate_in ?? 30) * 1000;
  const elapsed = s.data && s.fetchedAt ? now - s.fetchedAt : 0;
  const left = Math.max(0, rotate - elapsed);
  return { left, fraction: rotate ? left / rotate : 0, secs: Math.ceil(left / 1000), stale: Boolean(s.data) && elapsed > rotate + 5_000 };
}

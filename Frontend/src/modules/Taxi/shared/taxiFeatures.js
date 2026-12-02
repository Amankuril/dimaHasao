import { useEffect, useSyncExternalStore } from 'react';
// Plain fetch on the light runtimeConfig, not the taxi axios client: this file is
// imported by the eager app shell (app/routes.jsx), and the client is not light.
import { API_BASE_URL } from './api/runtimeConfig';

const localStore = {
  getItem: (k) => { try { return window.localStorage.getItem(k); } catch { return null; } },
  setItem: (k, v) => { try { window.localStorage.setItem(k, v); } catch { /* storage full or blocked */ } },
};

/*
 * Developer feature flags for taxi flows (Taxi admin -> Developer). Normal
 * pick-and-drop is always on; every other flow is hidden here while its flag is
 * off, and the server refuses it too (GET /v1/taxi/common/feature-flags is the
 * source; Backend/src/modules/taxi/services/featureFlagService.js the catalogue).
 *
 * The last known flags are kept in localStore so a cold start hides the right
 * things before the network answers; the defaults below match the server's.
 */
export const DEFAULT_TAXI_FEATURES = Object.freeze({
  outstation: true,
  scheduling: false,
  pooling: false,
  rental: false,
  bus: false,
  airport: false,
  parcel: false,
});
const KEYS = Object.keys(DEFAULT_TAXI_FEATURES);
const STORE_KEY = 'taxiFeatureFlags';

const pick = (source) =>
  Object.fromEntries(KEYS.map((k) => [k, typeof source?.[k] === 'boolean' ? source[k] : DEFAULT_TAXI_FEATURES[k]]));

const readStored = () => {
  try {
    const raw = localStore.getItem(STORE_KEY);
    return raw ? pick(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
};

let flags = null;
const listeners = new Set();
let inflight = null;
let lastFetch = 0;

const current = () => {
  if (!flags) flags = readStored() || { ...DEFAULT_TAXI_FEATURES };
  return flags;
};

export const getTaxiFeatures = current;

export const refreshTaxiFeatures = async ({ force = false } = {}) => {
  if (inflight) return inflight;
  if (!force && Date.now() - lastFetch < 10_000) return current();
  inflight = (async () => {
    try {
      const response = await fetch(`${API_BASE_URL}/common/feature-flags`, { credentials: 'omit', cache: 'no-store' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const res = await response.json();
      const body = res?.data && typeof res.data === 'object' ? res.data : res;
      const next = pick(body);
      lastFetch = Date.now();
      const changed = KEYS.some((k) => next[k] !== current()[k]);
      flags = next;
      localStore.setItem(STORE_KEY, JSON.stringify(next));
      if (changed) listeners.forEach((fn) => fn());
    } catch {
      // Keep the last known flags; the server still refuses switched-off flows.
    } finally {
      inflight = null;
    }
    return current();
  })();
  return inflight;
};

const subscribe = (fn) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

/** Current flags; refreshes on mount and whenever the tab becomes visible again. */
export function useTaxiFeatures() {
  const value = useSyncExternalStore(subscribe, current, current);
  useEffect(() => {
    refreshTaxiFeatures();
    const onVisible = () => {
      if (document.visibilityState === 'visible') refreshTaxiFeatures();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);
  return value;
}

/** Which flag a route belongs to (null: always available). */
export const taxiFeatureForPath = (path) => {
  const p = String(path || '').toLowerCase();
  if (!p) return null;
  if (/\/intercity(\/|$|\?)|outstation/.test(p)) return 'outstation';
  if (/\/rental(s)?(\/|$|\?)/.test(p)) return 'rental';
  if (/\/bus(-service|-bookings|es)?(\/|$|\?)/.test(p)) return 'bus';
  if (/\/pool(ing)?(-vehicles)?(\/|$|\?)/.test(p)) return 'pooling';
  if (/\/airport/.test(p)) return 'airport';
  if (/\/parcel(s)?(\/|$|\?)|\/delivery(\/|$|\?)/.test(p) && p.includes('/taxi')) return 'parcel';
  return null;
};

/** Which flag a label or service value names ("Outstation", "Bus Tickets", "rental", "delivery"). */
export const taxiFeatureForText = (text) => {
  const t = String(text || '').toLowerCase();
  if (!t) return null;
  if (/outstation|intercity|inter-city/.test(t)) return 'outstation';
  if (/pool|shared ride|share ride/.test(t)) return 'pooling';
  if (/rental/.test(t)) return 'rental';
  if (/\bbus(es)?\b/.test(t)) return 'bus';
  if (/airport/.test(t)) return 'airport';
  if (/parcel|courier/.test(t)) return 'parcel';
  return null;
};

const on = (f, key) => !key || f[key] !== false;

/**
 * Whether a nav entry, tile, banner or module should show. Looks at its route
 * and at its own name/type, so a banner reading "Airport transfers" that opens
 * the outstation screen needs both flows on.
 */
export const isTaxiItemEnabled = (f, item = {}) => {
  if (!item || typeof item !== 'object') return true;
  const keys = [
    taxiFeatureForPath(item.path),
    taxiFeatureForPath(item.route),
    taxiFeatureForPath(item.actionRoute),
    taxiFeatureForText(item.title),
    taxiFeatureForText(item.label),
    taxiFeatureForText(item.name),
    taxiFeatureForText(item.service_type),
    item.transport_type && String(item.transport_type).toLowerCase() === 'delivery' ? 'parcel' : null,
    item.service_type && String(item.service_type).toLowerCase() === 'delivery' ? 'parcel' : null,
  ];
  return keys.every((k) => on(f, k));
};

export const filterTaxiItems = (f, items = []) => (Array.isArray(items) ? items.filter((it) => isTaxiItemEnabled(f, it)) : items);

/** Which flag a stored service/transport value belongs to ('intercity' -> outstation, 'delivery' -> parcel). */
export const taxiFeatureForValue = (value) => {
  const v = String(value || '').trim().toLowerCase();
  if (v === 'outstation' || v === 'intercity') return 'outstation';
  if (v === 'pooling' || v === 'pool' || v === 'shared') return 'pooling';
  if (v === 'rental' || v === 'rentals') return 'rental';
  if (v === 'bus') return 'bus';
  if (v === 'airport') return 'airport';
  if (v === 'parcel' || v === 'delivery') return 'parcel';
  return null;
};

/**
 * Drops select options / chips / filter tabs that belong to a switched-off flow.
 * Reads `value`, `id` or the option itself, and its label.
 */
export const filterTaxiOptions = (f, options = []) =>
  (Array.isArray(options) ? options : []).filter((o) => {
    const isObj = o && typeof o === 'object';
    const values = isObj ? [o.value, o.id, o.name, o.key] : [o];
    const label = isObj ? o.label ?? o.display_name ?? o.name : o;
    const keys = [...values.map(taxiFeatureForValue), taxiFeatureForText(label)];
    return keys.every((k) => !k || f[k] !== false);
  });

/** The Developer page applies a change at once instead of waiting for the next refresh. */
export const setTaxiFeaturesLocal = (next) => {
  flags = pick(next);
  lastFetch = Date.now();
  localStore.setItem(STORE_KEY, JSON.stringify(flags));
  listeners.forEach((fn) => fn());
};

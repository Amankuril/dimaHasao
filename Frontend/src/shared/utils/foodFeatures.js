import { useEffect, useSyncExternalStore } from 'react';

// Plain fetch, no axios client: this file is imported by eager shells.
const API_URL = String(
  (typeof import.meta !== 'undefined' && import.meta.env?.VITE_API_BASE_URL) || '/api/v1',
).replace(/\/$/, '');
const localStore = {
  getItem: (k) => { try { return window.localStorage.getItem(k); } catch { return null; } },
  setItem: (k, v) => { try { window.localStorage.setItem(k, v); } catch { /* storage full or blocked */ } },
};

/*
 * Developer feature flags for Food flows (Global admin -> Developer). Delivery
 * ordering is always on; dining, takeaway and multi-order follow these flags.
 * The server refuses switched-off flows too (core/featureFlags is the source;
 * GET /v1/feature-flags is what every app reads).
 *
 * The last known flags are kept in localStore so a cold start hides the right
 * things before the network answers; the defaults below match the server's.
 */
export const DEFAULT_FOOD_FEATURES = Object.freeze({
  dining: false,
  takeaway: true,
  multiorder: false,
});
const KEYS = Object.keys(DEFAULT_FOOD_FEATURES);
const STORE_KEY = 'foodFeatureFlags';

const pick = (source) =>
  Object.fromEntries(KEYS.map((k) => [k, typeof source?.[k] === 'boolean' ? source[k] : DEFAULT_FOOD_FEATURES[k]]));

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
  if (!flags) flags = readStored() || { ...DEFAULT_FOOD_FEATURES };
  return flags;
};

export const getFoodFeatures = current;

const publish = (next) => {
  const changed = KEYS.some((k) => next[k] !== current()[k]);
  flags = next;
  localStore.setItem(STORE_KEY, JSON.stringify(next));
  if (changed) listeners.forEach((fn) => fn());
};

export const refreshFoodFeatures = async ({ force = false } = {}) => {
  if (inflight) return inflight;
  if (!force && Date.now() - lastFetch < 10_000) return current();
  inflight = (async () => {
    try {
      const response = await fetch(`${API_URL}/feature-flags`, { credentials: 'omit', cache: 'no-store' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = await response.json();
      lastFetch = Date.now();
      publish(pick(body?.data?.food));
    } catch {
      // Keep the last known flags; the server still refuses switched-off flows.
    } finally {
      inflight = null;
    }
    return current();
  })();
  return inflight;
};

/** The Developer page applies a change at once instead of waiting for the next refresh. */
export const setFoodFeaturesLocal = (next) => {
  lastFetch = Date.now();
  publish(pick(next));
};

const subscribe = (fn) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

/** Current flags; refreshes on mount and whenever the tab becomes visible again. */
export function useFoodFeatures() {
  const value = useSyncExternalStore(subscribe, current, current);
  useEffect(() => {
    refreshFoodFeatures();
    const onVisible = () => {
      if (document.visibilityState === 'visible') refreshFoodFeatures();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);
  return value;
}

/** Which flag a food route belongs to (null: always available). */
export const foodFeatureForPath = (path) => {
  const p = String(path || '').toLowerCase();
  if (!p) return null;
  if (/dining|table-booking|book-table/.test(p)) return 'dining';
  if (/takeaway|take-away/.test(p)) return 'takeaway';
  if (/multiorder|multi-order/.test(p)) return 'multiorder';
  return null;
};

/** Which flag a label or value names ("Dining", "Takeaway", "Book a table"). */
export const foodFeatureForText = (text) => {
  const t = String(text || '').toLowerCase();
  if (!t) return null;
  if (/dining|book a table|table booking|table reservation/.test(t)) return 'dining';
  if (/takeaway|take-away|take away/.test(t)) return 'takeaway';
  if (/multi-?order/.test(t)) return 'multiorder';
  return null;
};

/** Whether a nav entry, tab, tile or option should show (reads its route, label and value). */
export const isFoodItemEnabled = (f, item = {}) => {
  if (item == null) return true;
  if (typeof item !== 'object') return [foodFeatureForText(item)].every((k) => !k || f[k] !== false);
  const keys = [
    foodFeatureForPath(item.path),
    foodFeatureForPath(item.route),
    foodFeatureForPath(item.to),
    foodFeatureForText(item.label),
    foodFeatureForText(item.title),
    foodFeatureForText(item.name),
    foodFeatureForText(item.value),
    foodFeatureForText(item.key),
  ];
  return keys.every((k) => !k || f[k] !== false);
};

export const filterFoodItems = (f, items = []) => (Array.isArray(items) ? items.filter((it) => isFoodItemEnabled(f, it)) : items);

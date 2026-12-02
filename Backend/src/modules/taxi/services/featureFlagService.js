import { ApiError } from '../../../utils/ApiError.js';
import { TaxiFeatureFlags } from '../admin/models/TaxiFeatureFlags.js';

/*
 * Developer-only switches for taxi flows. Normal pick-and-drop is not here: it
 * is the product and is always on.
 *
 * A flow that is OFF is refused by the server (new bookings, its admin
 * endpoints) and hidden by every client (rider, driver and admin, web and
 * APK), which read GET /v1/taxi/common/feature-flags. A ride already booked
 * with a flow that is later switched off still dispatches and completes.
 *
 * Pooling, rental, bus, airport and parcel have never had a working booking
 * flow; their switches only hide the leftovers. Build the flow first, then
 * turn its switch on.
 */
export const TAXI_FEATURES = Object.freeze([
  { key: 'outstation', label: 'Outstation', description: 'Intercity trips: the Outstation screens, packages, tiles and banners, and outstation bookings.', default: true },
  { key: 'scheduling', label: 'Scheduled rides', description: 'Booking a ride for later ("Later" on local rides, "Schedule" on outstation).', default: false },
  { key: 'pooling', label: 'Pooling', description: 'Shared rides. No booking flow is built yet.', default: false },
  { key: 'rental', label: 'Rental', description: 'Hourly rental packages. No booking flow is built yet.', default: false },
  { key: 'bus', label: 'Bus', description: 'Bus tickets and the bus service. No booking flow is built yet.', default: false },
  { key: 'airport', label: 'Airport', description: 'Airport transfers, airport pricing and the Airport admin page. No booking flow is built yet.', default: false },
  { key: 'parcel', label: 'Parcel / delivery', description: 'Parcel delivery by taxi drivers. No booking flow is built yet.', default: false },
]);

export const TAXI_FEATURE_KEYS = TAXI_FEATURES.map((f) => f.key);
const DEFAULT_FLAGS = Object.freeze(Object.fromEntries(TAXI_FEATURES.map((f) => [f.key, f.default])));

const CACHE_MS = 15_000;
let cache = { at: 0, flags: null };

const normalize = (stored = {}) =>
  Object.fromEntries(
    TAXI_FEATURE_KEYS.map((key) => [key, typeof stored?.[key] === 'boolean' ? stored[key] : DEFAULT_FLAGS[key]]),
  );

export const getTaxiFeatureFlags = async ({ fresh = false } = {}) => {
  if (!fresh && cache.flags && Date.now() - cache.at < CACHE_MS) return cache.flags;
  const doc = await TaxiFeatureFlags.findOne({ key: 'global' }).lean();
  const flags = normalize(doc?.flags);
  cache = { at: Date.now(), flags };
  return flags;
};

export const setTaxiFeatureFlags = async (patch = {}, adminId = null) => {
  const current = await getTaxiFeatureFlags({ fresh: true });
  const next = { ...current };
  for (const key of TAXI_FEATURE_KEYS) {
    if (typeof patch?.[key] === 'boolean') next[key] = patch[key];
  }
  await TaxiFeatureFlags.findOneAndUpdate(
    { key: 'global' },
    { $set: { flags: next, updatedBy: adminId || null } },
    { upsert: true, setDefaultsOnInsert: true },
  );
  cache = { at: Date.now(), flags: next };
  return next;
};

export const isTaxiFeatureEnabled = async (key) => {
  const flags = await getTaxiFeatureFlags();
  return flags[key] !== false;
};

/** Throws 403 when the flow is switched off. */
export const assertTaxiFeatureEnabled = async (key, message) => {
  if (!(await isTaxiFeatureEnabled(key))) {
    const label = TAXI_FEATURES.find((f) => f.key === key)?.label || key;
    throw new ApiError(403, message || `${label} is not available right now.`);
  }
};

/**
 * Which flag (if any) a free-form service/transport value belongs to.
 * 'taxi', 'normal', 'ride', 'both' and anything unknown belong to no flag.
 */
export const taxiFeatureForValue = (value) => {
  const v = String(value || '').trim().toLowerCase();
  if (!v) return null;
  if (v === 'outstation' || v === 'intercity') return 'outstation';
  if (v === 'pooling' || v === 'pool' || v === 'shared') return 'pooling';
  if (v === 'rental' || v === 'rentals') return 'rental';
  if (v === 'bus') return 'bus';
  if (v === 'airport') return 'airport';
  if (v === 'parcel' || v === 'delivery') return 'parcel';
  return null;
};

/** Which flag a display name points at ("Rental", "Parcel delivery", "Bus tickets"...). */
export const taxiFeatureForText = (text) => {
  const t = String(text || '').toLowerCase();
  if (!t) return null;
  if (/outstation|intercity|inter-city/.test(t)) return 'outstation';
  if (/pool|shared ride|share ride/.test(t)) return 'pooling';
  if (/rental/.test(t)) return 'rental';
  if (/\bbus(es)?\b/.test(t)) return 'bus';
  if (/airport/.test(t)) return 'airport';
  if (/parcel|courier|delivery/.test(t)) return 'parcel';
  return null;
};

/** An app module (home tile) is shown only while every flow it belongs to is on. */
export const isTaxiModuleEnabled = (flags, m = {}) => {
  const keys = [taxiFeatureForValue(m.service_type), taxiFeatureForValue(m.transport_type), taxiFeatureForText(m.name)];
  return keys.every((key) => !key || flags[key] !== false);
};

/** True when every flag the given values belong to is on. */
export const areTaxiValuesEnabled = (flags, ...values) =>
  values.every((value) => {
    const key = taxiFeatureForValue(value);
    return !key || flags[key] !== false;
  });

export default {
  TAXI_FEATURES,
  getTaxiFeatureFlags,
  setTaxiFeatureFlags,
  isTaxiFeatureEnabled,
  assertTaxiFeatureEnabled,
  taxiFeatureForValue,
  areTaxiValuesEnabled,
  taxiFeatureForText,
  isTaxiModuleEnabled,
};

import { ApiError } from '../../../utils/ApiError.js';
import { FEATURE_CATALOGUE } from '../../../core/featureFlags/featureFlags.catalogue.js';
import { getFeatureFlags, setFeatureFlags } from '../../../core/featureFlags/featureFlags.service.js';

/*
 * Taxi's view of the developer feature flags (core/featureFlags, edited in
 * Global admin -> Developer). Normal pick-and-drop has no flag: always on.
 * Pooling, rental, bus, airport and parcel have never had a working booking
 * flow; their switches only hide the leftovers.
 */
export const TAXI_FEATURES = FEATURE_CATALOGUE.taxi.features;
export const TAXI_FEATURE_KEYS = TAXI_FEATURES.map((f) => f.key);

export const getTaxiFeatureFlags = (options) => getFeatureFlags('taxi', options);
export const setTaxiFeatureFlags = (patch, adminId) => setFeatureFlags('taxi', patch, adminId);

export const isTaxiFeatureEnabled = async (key) => (await getTaxiFeatureFlags())[key] !== false;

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

import { ApiError } from '../../utils/ApiError.js';
import { FEATURE_CATALOGUE, FEATURE_MODULES, defaultFlagsFor } from './featureFlags.catalogue.js';
import { PlatformFeatureFlags } from './featureFlags.model.js';

const CACHE_MS = 15_000;
const cache = new Map(); // module -> { at, flags }

const normalize = (module, stored = {}) => {
  const defaults = defaultFlagsFor(module);
  return Object.fromEntries(
    Object.keys(defaults).map((key) => [key, typeof stored?.[key] === 'boolean' ? stored[key] : defaults[key]]),
  );
};

const assertModule = (module) => {
  if (!FEATURE_CATALOGUE[module]) throw new ApiError(400, `Unknown feature module: ${module}`);
};

export const getFeatureFlags = async (module, { fresh = false } = {}) => {
  assertModule(module);
  const hit = cache.get(module);
  if (!fresh && hit && Date.now() - hit.at < CACHE_MS) return hit.flags;
  const doc = await PlatformFeatureFlags.findOne({ module }).lean();
  const flags = normalize(module, doc?.flags);
  cache.set(module, { at: Date.now(), flags });
  return flags;
};

export const getAllFeatureFlags = async (options) =>
  Object.fromEntries(await Promise.all(FEATURE_MODULES.map(async (m) => [m, await getFeatureFlags(m, options)])));

export const setFeatureFlags = async (module, patch = {}, adminId = null) => {
  assertModule(module);
  const next = { ...(await getFeatureFlags(module, { fresh: true })) };
  for (const key of Object.keys(next)) {
    if (typeof patch?.[key] === 'boolean') next[key] = patch[key];
  }
  await PlatformFeatureFlags.findOneAndUpdate(
    { module },
    { $set: { flags: next, updatedBy: adminId || null } },
    { upsert: true, setDefaultsOnInsert: true },
  );
  cache.set(module, { at: Date.now(), flags: next });
  return next;
};

export const isFeatureEnabled = async (module, key) => (await getFeatureFlags(module))[key] !== false;

/** Throws 403 when the flow is switched off. */
export const assertFeatureEnabled = async (module, key, message) => {
  if (!(await isFeatureEnabled(module, key))) {
    const label = FEATURE_CATALOGUE[module]?.features.find((f) => f.key === key)?.label || key;
    throw new ApiError(403, message || `${label} is not available right now.`);
  }
};

/** Express guard: 403 unless at least one of the given flags of `module` is on. */
export const requireFeature = (module, ...keys) => async (_req, _res, next) => {
  try {
    const flags = await getFeatureFlags(module);
    if (keys.some((key) => flags[key] !== false)) return next();
    const labels = keys.map((key) => FEATURE_CATALOGUE[module]?.features.find((f) => f.key === key)?.label || key);
    return next(new ApiError(403, `${labels.join(' / ')} is switched off`));
  } catch (error) {
    return next(error);
  }
};

/** The catalogue with each feature's current state, for the Developer page. */
export const describeFeatureFlags = async () => {
  const all = await getAllFeatureFlags({ fresh: true });
  return FEATURE_MODULES.map((module) => ({
    module,
    label: FEATURE_CATALOGUE[module].label,
    features: FEATURE_CATALOGUE[module].features.map((f) => ({ ...f, enabled: all[module][f.key] !== false })),
  }));
};

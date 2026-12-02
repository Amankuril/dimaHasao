import { ApiError } from '../../../utils/ApiError.js';
import { getTaxiFeatureFlags, taxiFeatureForValue, TAXI_FEATURES } from '../services/featureFlagService.js';

const labelOf = (key) => TAXI_FEATURES.find((f) => f.key === key)?.label || key;

/** 403 unless at least one of the given developer flags is on. */
export const requireTaxiFeature = (...keys) => async (_req, _res, next) => {
  try {
    const flags = await getTaxiFeatureFlags();
    if (keys.some((key) => flags[key] !== false)) return next();
    throw new ApiError(403, `${keys.map(labelOf).join(' / ')} is switched off`);
  } catch (error) {
    return next(error);
  }
};

/**
 * Refuses a create/update whose body names a switched-off flow: a set price for
 * transport_type 'pooling', an app module of service_type 'rental', a package
 * price while both outstation and rental are off.
 */
export const refuseDisabledTaxiValues = (fields = []) => async (req, _res, next) => {
  try {
    const body = req.body || {};
    const flags = await getTaxiFeatureFlags();
    for (const field of fields) {
      const key = taxiFeatureForValue(body[field]);
      if (key && flags[key] === false) {
        throw new ApiError(403, `${labelOf(key)} is switched off`);
      }
    }
    if (String(body.pricing_scope || '').toLowerCase() === 'package' && flags.outstation === false && flags.rental === false) {
      throw new ApiError(403, 'Package pricing needs Outstation or Rental switched on');
    }
    return next();
  } catch (error) {
    return next(error);
  }
};

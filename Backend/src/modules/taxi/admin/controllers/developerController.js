import { asyncHandler } from '../../../../utils/asyncHandler.js';
import { ApiError } from '../../../../utils/ApiError.js';
import { Admin } from '../models/Admin.js';
import { TAXI_FEATURES, getTaxiFeatureFlags, setTaxiFeatureFlags } from '../../services/featureFlagService.js';

/*
 * The Taxi admin "Developer" section. Only accounts with isDeveloper=true
 * (seeded by scripts/seed-dev-admin.js) may read or change the flags here;
 * being a platform superadmin is not enough, because the client gets one.
 */
const requireDeveloper = async (req) => {
  const adminId = req.auth?.sub || req.auth?.admin?.id;
  const admin = adminId ? await Admin.findById(adminId).select('isDeveloper').lean() : null;
  if (!admin?.isDeveloper) throw new ApiError(403, 'Developer access only');
  return admin;
};

const catalogue = (flags) =>
  TAXI_FEATURES.map(({ key, label, description, default: defaultValue }) => ({
    key,
    label,
    description,
    default: defaultValue,
    enabled: flags[key] !== false,
  }));

export const getDeveloperFeatureFlags = asyncHandler(async (req, res) => {
  await requireDeveloper(req);
  const flags = await getTaxiFeatureFlags({ fresh: true });
  res.json({ success: true, data: { flags, features: catalogue(flags) } });
});

export const updateDeveloperFeatureFlags = asyncHandler(async (req, res) => {
  const admin = await requireDeveloper(req);
  const flags = await setTaxiFeatureFlags(req.body?.flags || req.body || {}, admin._id);
  res.json({ success: true, data: { flags, features: catalogue(flags) } });
});

/** Public: every app reads this to hide switched-off flows. */
export const getPublicFeatureFlags = asyncHandler(async (_req, res) => {
  const flags = await getTaxiFeatureFlags();
  res.set('Cache-Control', 'no-store');
  res.json({ success: true, data: flags });
});

import { asyncHandler } from '../../../../utils/asyncHandler.js';
import { getTaxiFeatureFlags } from '../../services/featureFlagService.js';

/*
 * Taxi's public read of the developer feature flags (the taxi apps call
 * /v1/taxi/common/feature-flags). Editing moved to Global admin -> Developer
 * (/v1/admin/developer/feature-flags, core/featureFlags).
 */
export const getPublicFeatureFlags = asyncHandler(async (_req, res) => {
  const flags = await getTaxiFeatureFlags();
  res.set('Cache-Control', 'no-store');
  res.json({ success: true, data: flags });
});

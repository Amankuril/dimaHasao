import express from 'express';
import { describeFeatureFlags, getAllFeatureFlags, setFeatureFlags } from './featureFlags.service.js';

/*
 * Developer feature flags.
 *
 * - developerFeatureFlagsRouter: mounted under /v1/admin (after authMiddleware,
 *   requireAdmin and loadAdmin), so req.admin is the full admin document. Only
 *   isDeveloper accounts pass; a platform superadmin is not enough, because the
 *   client gets one of those.
 * - getPublicFeatureFlags: GET /v1/feature-flags, read by every app.
 */
export const developerFeatureFlagsRouter = express.Router();

developerFeatureFlagsRouter.use((req, res, next) => {
  if (req.admin?.isDeveloper !== true) {
    return res.status(403).json({ success: false, message: 'Developer access only' });
  }
  return next();
});

developerFeatureFlagsRouter.get('/', async (_req, res, next) => {
  try {
    res.json({ success: true, data: { modules: await describeFeatureFlags() } });
  } catch (error) {
    next(error);
  }
});

developerFeatureFlagsRouter.put('/', async (req, res, next) => {
  try {
    const module = String(req.body?.module || '').trim().toLowerCase();
    await setFeatureFlags(module, req.body?.flags || {}, req.admin?._id);
    res.json({ success: true, data: { modules: await describeFeatureFlags() } });
  } catch (error) {
    next(error);
  }
});

export const getPublicFeatureFlags = async (_req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.json({ success: true, data: await getAllFeatureFlags() });
  } catch (error) {
    next(error);
  }
};

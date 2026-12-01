import { Router } from 'express';
import InfoPage from '../models/InfoPage.js';
import PlatformSettings from '../models/PlatformSettings.js';

/**
 * Public reads for what the hotel admin writes in "Legal & info pages" and
 * platform settings. The partner app's Terms / Privacy / About screens and the
 * booking sheet's open-for-bookings check have called these all along, but the
 * routes were never mounted, so saved copy never reached anyone (#87).
 *
 *   GET /info/platform/status       { platformOpen, bookingDisabledMessage }
 *   GET /info/:audience/:slug       { page }  (active pages only)
 */
const router = Router();
const AUDIENCES = new Set(['user', 'partner']);
const SLUGS = new Set(['terms', 'privacy', 'about', 'contact']);

router.get('/platform/status', async (req, res) => {
  try {
    const settings = await PlatformSettings.findOne().select('platformOpen bookingDisabledMessage').lean();
    res.json({
      success: true,
      platformOpen: settings?.platformOpen !== false,
      bookingDisabledMessage: settings?.bookingDisabledMessage || '',
    });
  } catch (e) {
    res.status(500).json({ success: false, message: 'Could not load platform status' });
  }
});

router.get('/:audience/:slug', async (req, res) => {
  try {
    const audience = String(req.params.audience || '').toLowerCase();
    const slug = String(req.params.slug || '').toLowerCase();
    if (!AUDIENCES.has(audience) || !SLUGS.has(slug)) return res.status(404).json({ success: false, message: 'Page not found' });
    const page = await InfoPage.findOne({ audience, slug, isActive: { $ne: false } }).lean();
    if (!page) return res.status(404).json({ success: false, message: 'Page not configured yet' });
    res.json({ success: true, page });
  } catch (e) {
    res.status(500).json({ success: false, message: 'Could not load this page' });
  }
});

export default router;

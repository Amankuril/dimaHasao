import { Router } from 'express';
import ContactMessage from '../models/ContactMessage.js';
import { optionalProtect } from '../middlewares/authMiddleware.js';
import { notifyHotelAdmins } from '../services/adminBell.js';

/**
 * POST /hotel/contact/:audience — the "Contact support" form (partner app, guest web).
 *
 * The apps have posted here all along, but the route never existed, so every
 * message 404'd ("not able to send a support message", #85). Messages land in
 * the hotel admin's Contact messages page, and its bell says one arrived.
 */
const router = Router();
const AUDIENCES = new Set(['user', 'partner']);
const text = (v, max) => String(v ?? '').trim().slice(0, max);

router.post('/:audience', optionalProtect, async (req, res) => {
  try {
    const audience = String(req.params.audience || '').toLowerCase();
    if (!AUDIENCES.has(audience)) return res.status(404).json({ success: false, message: 'Not found' });

    const name = text(req.body?.name, 120);
    const subject = text(req.body?.subject, 200);
    const message = text(req.body?.message, 4000);
    if (!name || !subject || !message) {
      return res.status(400).json({ success: false, message: 'Name, subject and message are required.' });
    }
    const doc = await ContactMessage.create({
      audience,
      name,
      email: text(req.body?.email, 160),
      phone: text(req.body?.phone, 20),
      subject,
      message,
      meta: req.user ? { accountId: String(req.user._id), role: req.user.role || null } : undefined,
    });

    void notifyHotelAdmins({
      title: audience === 'partner' ? 'New message from a hotel partner' : 'New message from a guest',
      body: `${name}: ${subject}`,
      type: 'contact_message',
      data: { contactMessageId: String(doc._id), link: '/hotel/admin/contact-messages' },
    });
    res.status(201).json({ success: true, message: 'Message sent' });
  } catch (e) {
    res.status(500).json({ success: false, message: 'Could not send your message. Please try again.' });
  }
});

export default router;

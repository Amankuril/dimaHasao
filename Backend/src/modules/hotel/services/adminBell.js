import { findPlatformAdmins } from '../models/Admin.js';
import Notification from '../models/Notification.js';
import { hasModuleAccess, isSuperAdminLike } from '../../../core/admin/adminHierarchy.service.js';

/*
 * A line in the hotel admin panel's bell for every admin who may run hotels.
 * New partners and new properties used to reach only one platform admin's
 * email; the panel itself never showed that anything was waiting for review.
 * Bell only (no push), as asked.
 */
export const notifyHotelAdmins = async ({ title, body, type = 'general', data = {} }) => {
  try {
    // Active platform admins only (the admins collection is shared), then those allowed into hotels.
    const admins = await findPlatformAdmins().lean();
    const targets = admins.filter((a) => a && (isSuperAdminLike(a) || hasModuleAccess(a, 'hotel')));
    if (!targets.length) return;
    await Notification.insertMany(
      targets.map((a) => ({
        userId: a._id,
        userType: 'admin',
        userModel: 'Admin',
        title,
        body,
        type,
        data,
      })),
      { ordered: false },
    );
  } catch (err) {
    console.warn('[hotel admin bell] could not add notification:', err?.message || err);
  }
};

/*
 * Creates (or updates) the developer admin: a platform superadmin with
 * isDeveloper=true, which is the only thing that shows the Taxi admin
 * "Developer" section (feature flags). Nothing else can set isDeveloper.
 *
 *   DEV_ADMIN_PASSWORD='...' node scripts/seed-dev-admin.js
 *   DEV_ADMIN_EMAIL=other@x.com DEV_ADMIN_PASSWORD='...' node scripts/seed-dev-admin.js
 *
 * The password is never stored in this file. Do not hand this account to the
 * client: their own superadmin cannot see or change the developer flags.
 */
import dotenv from 'dotenv';
import mongoose from 'mongoose';

import { FoodAdmin } from '../src/core/admin/admin.model.js';
import { ADMIN_LEVELS } from '../src/core/admin/adminHierarchy.constants.js';

dotenv.config();

const EMAIL = String(process.env.DEV_ADMIN_EMAIL || 'devadmin@gmail.com').toLowerCase().trim();
const PASSWORD = process.env.DEV_ADMIN_PASSWORD;
const NAME = process.env.DEV_ADMIN_NAME || 'Developer';

const run = async () => {
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is not set');
  if (!PASSWORD || PASSWORD.length < 6) throw new Error('Set DEV_ADMIN_PASSWORD (6+ characters)');

  await mongoose.connect(process.env.MONGODB_URI);

  let admin = await FoodAdmin.findOne({ email: EMAIL });
  const existed = Boolean(admin);
  if (!admin) admin = new FoodAdmin({ email: EMAIL });

  admin.name = admin.name || NAME;
  admin.password = PASSWORD; // hashed by the model's pre-save hook
  admin.adminLevel = ADMIN_LEVELS.PLATFORM_SUPERADMIN;
  admin.admin_type = 'superadmin';
  admin.role = 'ADMIN';
  admin.module = null;
  admin.parentAdminId = null;
  // Same set as the seeded superadmin; see memory note on hasAllServices.
  admin.servicesAccess = ['food', 'quickCommerce', 'taxi'];
  admin.isDeveloper = true;
  admin.isActive = true;
  admin.active = true;
  admin.status = 'active';

  await admin.save();

  console.log(existed ? 'Updated developer admin:' : 'Created developer admin:', {
    id: String(admin._id),
    email: admin.email,
    adminLevel: admin.adminLevel,
    isDeveloper: admin.isDeveloper,
  });
  await mongoose.disconnect();
};

run().catch(async (err) => {
  console.error('Seed failed:', err.message);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});

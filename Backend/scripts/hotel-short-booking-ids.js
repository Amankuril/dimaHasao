/**
 * Give old hotel bookings the short reference new ones get (BK-1764573812345-482 → HB7K3Q9M).
 *
 *   node scripts/hotel-short-booking-ids.js           # dry run: prints what would change
 *   node scripts/hotel-short-booking-ids.js --apply   # writes
 *
 * Renames Booking.bookingId and the wallet ledger rows that point at it
 * (hoteltransactions.reference). Ledger descriptions keep the old text; they
 * are history. Safe to re-run: only BK- references are touched.
 */
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import { newBookingRef } from '../src/modules/hotel/utils/bookingRef.js';

dotenv.config();
const apply = process.argv.includes('--apply');

const uri = process.env.MONGODB_URI || process.env.MONGO_URI;
if (!uri) throw new Error('MONGODB_URI is not set');
await mongoose.connect(uri);
const db = mongoose.connection.db;
const bookings = db.collection('bookings');
const ledger = db.collection('hoteltransactions');

const old = await bookings.find({ bookingId: /^BK-/ }).project({ bookingId: 1 }).toArray();
console.log(`${old.length} booking(s) with an old reference${apply ? '' : ' (dry run, pass --apply to write)'}`);

for (const b of old) {
  let ref = newBookingRef();
  while (await bookings.findOne({ bookingId: ref }, { projection: { _id: 1 } })) ref = newBookingRef();
  const rows = await ledger.countDocuments({ reference: b.bookingId });
  console.log(`${b.bookingId} → ${ref}  (${rows} ledger row${rows === 1 ? '' : 's'})`);
  if (!apply) continue;
  await bookings.updateOne({ _id: b._id, bookingId: b.bookingId }, { $set: { bookingId: ref, legacyBookingId: b.bookingId } });
  if (rows) await ledger.updateMany({ reference: b.bookingId }, { $set: { reference: ref } });
}

await mongoose.disconnect();

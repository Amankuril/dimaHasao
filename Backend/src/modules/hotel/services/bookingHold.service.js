/**
 * The room an online booking holds while the guest is paying.
 *
 * createBooking claims the room before it opens Razorpay, so two guests cannot
 * pay for the last room together. That claim never ended: a guest who closed
 * the payment sheet left an `awaiting_payment` booking holding the room for
 * good, and the hotel's calendar showed it as booked (#93, #94).
 *
 * Now the hold lasts HOLD_MINUTES. The app releases it at once when the
 * payment sheet is closed; anything left over is expired by the sweep. An
 * expired hold becomes `payment_expired`, which no booking list shows.
 */
import Booking from '../models/Booking.js';
import AvailabilityLedger from '../models/AvailabilityLedger.js';
import Wallet from '../models/Wallet.js';
import Transaction from '../models/Transaction.js';

export const HOLD_MINUTES = 10;
// The sweep waits a little past the checkout's own timeout, so a payment that
// completes in the last second is not expired under the guest.
const SWEEP_AFTER_MS = (HOLD_MINUTES + 2) * 60 * 1000;

/** Give back what the guest's hotel wallet paid toward a booking that was never confirmed. */
export const refundUnconfirmedWalletPart = async (booking) => {
  const ref = booking.bookingId;
  const debit = await Transaction.findOne({ reference: ref, type: 'debit', category: 'booking' }).lean();
  if (!debit || !(debit.amount > 0)) return 0;
  if (await Transaction.exists({ reference: ref, type: 'credit', category: 'refund' })) return 0;
  const wallet = await Wallet.findById(debit.walletId);
  if (!wallet) return 0;
  await wallet.credit(debit.amount, `Payment not completed for Booking #${ref}`, ref, 'refund');
  return debit.amount;
};

/**
 * End one unpaid hold now (the guest closed the payment sheet, or the sweep).
 * @returns {Promise<boolean>} true when this call released it
 */
export const releaseHold = async (bookingId, reason = 'Payment not completed') => {
  const released = await Booking.findOneAndUpdate(
    { _id: bookingId, bookingStatus: 'awaiting_payment', paymentStatus: { $ne: 'paid' } },
    { $set: { bookingStatus: 'payment_expired', cancellationReason: reason, cancelledAt: new Date() } },
    { new: true },
  );
  if (!released) return false;
  await AvailabilityLedger.deleteMany({ referenceId: released._id });
  await refundUnconfirmedWalletPart(released).catch((err) =>
    console.error(`[Hotel hold] wallet refund for ${released.bookingId} failed:`, err?.message || err));
  return true;
};

/** Sweep: release every hold older than the payment window. */
export const expireAbandonedHolds = async ({ limit = 100 } = {}) => {
  const stale = await Booking.find({
    bookingStatus: 'awaiting_payment',
    paymentStatus: { $ne: 'paid' },
    createdAt: { $lt: new Date(Date.now() - SWEEP_AFTER_MS) },
  }).select('_id').limit(limit).lean();
  let released = 0;
  for (const { _id } of stale) {
    if (await releaseHold(_id, 'Payment not completed in time')) released += 1;
  }
  return released;
};

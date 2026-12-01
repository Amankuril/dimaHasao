/**
 * Hotel money moves once per stay, when the stay is over.
 *
 * Wallets used to move the moment a booking was made: a pay-at-hotel booking
 * debited the hotel its commission + GST up front, an online one credited the
 * payout as soon as it was paid, and every cancellation then wrote a reversal.
 * Most bookings get cancelled before the stay, so the hotel's wallet filled up
 * with deductions and refunds for stays that never happened (#90), and the
 * payout of a stay that was still to come already looked spendable.
 *
 * Now a booking made with `settleAtCheckout` moves nothing until it is checked
 * out (or marked a no-show, or its check-out date passes unmarked: see
 * settleDueStays). Until then its payout is "pending clearance". A cancelled
 * booking never touches either wallet.
 *
 * Bookings made before this change (settleAtCheckout unset) already moved
 * their money and keep the old reversal rules; see hasMovedMoney.
 */
import Booking from '../models/Booking.js';
import Wallet from '../models/Wallet.js';
import { findPlatformAdmin } from '../models/Admin.js';
import notificationService from './notificationService.js';

/** True when this booking's wallets have been touched and a cancel/refund must reverse them. */
export const hasMovedMoney = (booking) => !booking?.settleAtCheckout || Boolean(booking?.walletSettledAt);

const partnerWalletFor = async (partnerId) =>
  (await Wallet.findOne({ partnerId, role: 'partner' })) || Wallet.create({ partnerId, role: 'partner', balance: 0 });

const adminWallet = async () => {
  const existing = await Wallet.findOne({ role: 'admin' });
  if (existing) return existing;
  const admin = await findPlatformAdmin();
  return admin ? Wallet.create({ partnerId: admin._id, role: 'admin', balance: 0 }) : null;
};

const isPaidOnline = (booking) =>
  booking.paymentStatus === 'paid' && ['razorpay', 'online', 'wallet'].includes(String(booking.paymentMethod || ''));

/**
 * Move this stay's money, once.
 *
 * @param {string} bookingId
 * @param {'checkout'|'auto'|'no_show'|'admin'} reason
 * @returns {Promise<{ settled: boolean, partnerDelta?: number }>}
 */
export const settleStay = async (bookingId, reason = 'checkout') => {
  // Claim first: only one caller (a check-out racing the sweep, a double tap) moves money.
  const booking = await Booking.findOneAndUpdate(
    { _id: bookingId, settleAtCheckout: true, walletSettledAt: null },
    { $set: { walletSettledAt: new Date(), walletSettlement: reason } },
    { new: true },
  ).populate('propertyId', 'partnerId propertyName');
  if (!booking) return { settled: false };

  const ref = booking.bookingId;
  const partnerId = booking.propertyId?.partnerId;
  const commission = Number(booking.adminCommission) || 0;
  const taxes = Number(booking.taxes) || 0;
  const discount = Math.max(0, Number(booking.discount) || 0);
  const payout = Number(booking.partnerPayout) || 0;
  let partnerDelta = 0;

  try {
    if (reason === 'no_show') {
      // The guest never stayed. Pay at hotel: nothing was collected, nothing is owed.
      // Paid online: the platform keeps the guest's money and the hotel earns nothing.
      if (isPaidOnline(booking)) {
        const kept = Math.max(0, commission + taxes - discount) + payout;
        const admin = await adminWallet();
        if (admin && kept > 0) await admin.credit(kept, `No-show, retained for Booking #${ref}`, ref, 'no_show_credit');
      }
    } else if (booking.paymentMethod === 'pay_at_hotel') {
      // The hotel collected the (discounted) bill and keeps the full stay less
      // commission: it owes commission + GST - coupon. A coupon bigger than that
      // is the platform's to cover, so it is credited to the hotel instead.
      const owed = commission + taxes - discount;
      if (partnerId && owed > 0) {
        const wallet = await partnerWalletFor(partnerId);
        await wallet.debit(owed, `Commission & GST for Booking #${ref}`, ref, 'commission_deduction');
        partnerDelta = -owed;
        const admin = await adminWallet();
        if (admin) await admin.credit(owed, `Commission & GST for Booking #${ref}`, ref, 'commission_tax');
      } else if (partnerId && owed < 0) {
        const wallet = await partnerWalletFor(partnerId);
        await wallet.credit(-owed, `Coupon covered by platform for Booking #${ref}`, ref, 'booking_payment');
        partnerDelta = -owed;
      }
    } else if (isPaidOnline(booking)) {
      if (partnerId && payout > 0) {
        const wallet = await partnerWalletFor(partnerId);
        await wallet.credit(payout, `Payment for Booking #${ref}`, ref, 'booking_payment');
        partnerDelta = payout;
      }
      const platformShare = Math.max(0, commission + taxes - discount);
      const admin = await adminWallet();
      if (admin && platformShare > 0) await admin.credit(platformShare, `Commission & GST for Booking #${ref}`, ref, 'commission_tax');
    }
  } catch (err) {
    // The claim stays: retrying could pay twice. Logged for a manual fix.
    console.error(`[Hotel settlement] Booking ${ref} (${reason}) failed part-way:`, err?.message || err);
    return { settled: true, partnerDelta, error: err?.message || String(err) };
  }

  if (partnerId && partnerDelta !== 0) {
    notificationService.sendToUser(partnerId, {
      title: partnerDelta > 0 ? 'Earnings credited' : 'Commission settled',
      body: partnerDelta > 0
        ? `₹${Math.round(partnerDelta).toLocaleString('en-IN')} for Booking ${ref} is now in your wallet.`
        : `₹${Math.round(-partnerDelta).toLocaleString('en-IN')} commission & GST for Booking ${ref} was settled from your wallet.`,
    }, { type: 'wallet_update', bookingId: String(booking._id) }, 'partner').catch(() => {});
  }
  return { settled: true, partnerDelta };
};

// A stay counts as over a few hours after its check-out date, so a late
// check-out the hotel marks itself still wins.
const AUTO_SETTLE_GRACE_MS = 6 * 60 * 60 * 1000;

/** Settle stays whose check-out date passed without the hotel marking check-out. */
export const settleDueStays = async ({ limit = 50 } = {}) => {
  const due = await Booking.find({
    settleAtCheckout: true,
    walletSettledAt: null,
    bookingStatus: { $in: ['confirmed', 'checked_in'] },
    checkOutDate: { $lt: new Date(Date.now() - AUTO_SETTLE_GRACE_MS) },
  }).select('_id').limit(limit).lean();
  let settled = 0;
  for (const { _id } of due) {
    const result = await settleStay(_id, 'auto');
    if (result.settled) settled += 1;
  }
  return settled;
};

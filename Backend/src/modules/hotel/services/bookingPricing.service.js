/**
 * What a stay costs, and whether it can be sold.
 *
 * Extracted from `createBooking` so the quote endpoint and the booking endpoint
 * compute the same numbers from one implementation. The consumer screen used to
 * derive its own total (12% GST plus a flat ₹99 service fee) which the server
 * had never heard of — that is the shape of the food payment bug, where the
 * amount charged and the amount verified disagreed.
 *
 * The arithmetic below is unchanged from the controller, including its
 * rounding, its "tax on gross" choice and the minimum-commission floor.
 */
import mongoose from 'mongoose';
import AvailabilityLedger from '../models/AvailabilityLedger.js';
import Booking from '../models/Booking.js';
import Offer from '../models/Offer.js';
import PaymentConfig from '../config/payment.config.js';
import { priceStay, countNights, istCalendarDay, MAX_STAY_NIGHTS } from '../utils/nightlyPricing.js';

/** Adults a room's nightly rate covers; more pay the room's extra-adult rate. */
export const INCLUDED_ADULTS_PER_ROOM = 2;

/**
 * Units left for a room type across a date range.
 * @returns {Promise<{totalInventory: number, blockedUnits: number, availableUnits: number}>}
 */
export const getAvailability = async ({ propertyId, roomTypeId, checkIn, checkOut, roomType }) => {
  const ledgerEntries = await AvailabilityLedger.aggregate([
    {
      $match: {
        propertyId: new mongoose.Types.ObjectId(String(propertyId)),
        roomTypeId: new mongoose.Types.ObjectId(String(roomTypeId)),
        startDate: { $lt: checkOut },
        endDate: { $gt: checkIn },
      },
    },
    { $group: { _id: null, blockedUnits: { $sum: '$units' } } },
  ]);

  const blockedUnits = ledgerEntries.length > 0 ? ledgerEntries[0].blockedUnits : 0;
  const totalInventory = roomType.totalInventory || 0;

  return {
    totalInventory,
    blockedUnits,
    availableUnits: Math.max(0, totalInventory - blockedUnits),
  };
};

/**
 * Take inventory for a stay, or refuse.
 *
 * Booking used to write nothing here and check nothing: `availableUnits` was
 * reported in the quote and then ignored, and the ledger was only ever written
 * by a partner blocking rooms by hand. So customer bookings consumed no
 * inventory at all — six simultaneous requests for a room type with
 * totalInventory 1 all succeeded, and a single request beyond capacity would
 * have too.
 *
 * Mongo may be standalone here, so a transaction is not assumed. Instead the
 * claim is written first and then ranked: every overlapping entry is ordered by
 * _id (monotonic, so it is insertion order), and a claim is kept only if it
 * lands within the room type's capacity. Two racing requests therefore both
 * insert, both rank, and exactly the ones that fit survive — the rest remove
 * their own entry and are refused. Under-selling by one is possible only if a
 * winner crashes between insert and rank; overselling is not.
 */
export const claimAvailability = async ({ propertyId, roomTypeId, checkIn, checkOut, units = 1, roomType, referenceId }) => {
  const total = Number(roomType?.totalInventory || 0);
  if (total <= 0) {
    return { ok: false, availableUnits: 0, totalInventory: total };
  }

  const entry = await AvailabilityLedger.create({
    propertyId,
    roomTypeId,
    inventoryType: roomType.inventoryType || 'room',
    source: 'platform',
    referenceId,
    startDate: checkIn,
    endDate: checkOut,
    units,
    createdBy: 'system',
  });

  // Everything overlapping this stay, oldest first.
  const overlapping = await AvailabilityLedger.find({
    propertyId,
    roomTypeId,
    startDate: { $lt: checkOut },
    endDate: { $gt: checkIn },
  }).sort({ _id: 1 }).select('_id units').lean();

  let consumed = 0;
  for (const row of overlapping) {
    const rowUnits = Number(row.units || 0);
    if (String(row._id) === String(entry._id)) {
      // Ours fits only if everything ahead of it left room.
      if (consumed + rowUnits > total) {
        await AvailabilityLedger.deleteOne({ _id: entry._id });
        return { ok: false, availableUnits: Math.max(0, total - consumed), totalInventory: total };
      }
      return { ok: true, ledgerId: entry._id, availableUnits: Math.max(0, total - consumed - rowUnits), totalInventory: total };
    }
    consumed += rowUnits;
  }

  // Our own entry vanished (a concurrent release). Safer to refuse than to
  // assume the room is ours.
  await AvailabilityLedger.deleteOne({ _id: entry._id });
  return { ok: false, availableUnits: Math.max(0, total - consumed), totalInventory: total };
};

/** Give a booking's inventory back. Safe to call twice. */
export const releaseAvailability = async (referenceId) => {
  if (!referenceId) return 0;
  const result = await AvailabilityLedger.deleteMany({ source: 'platform', referenceId });
  return result?.deletedCount || 0;
};

/**
 * Resolve a coupon against this stay. Returns a zero discount rather than
 * throwing when the code does not apply — an invalid code must not block a
 * booking, only fail to discount it.
 */
export const resolveCoupon = async ({ couponCode, grossAmount, propertyType, userId }) => {
  if (!couponCode) return { discountAmount: 0, appliedCoupon: null, reason: null };

  const offer = await Offer.findOne({ code: couponCode, isActive: true });
  if (!offer) return { discountAmount: 0, appliedCoupon: null, reason: 'Coupon not found' };

  const isValidDate =
    (!offer.startDate || new Date() >= offer.startDate) &&
    (!offer.endDate || new Date() <= offer.endDate);
  const isValidAmount = grossAmount >= (offer.minBookingAmount || 0);

  const userUsageCount = await Booking.countDocuments({
    userId,
    couponCode: offer.code,
    bookingStatus: { $nin: ['cancelled', 'rejected'] },
  });
  const isUnderUserLimit = userUsageCount < (offer.userLimit || 1);

  const isAllowedType =
    !offer.allowedPropertyType ||
    offer.allowedPropertyType === 'all' ||
    offer.allowedPropertyType === propertyType;

  if (!isValidDate) return { discountAmount: 0, appliedCoupon: null, reason: 'This coupon has expired' };
  if (!isValidAmount) {
    return {
      discountAmount: 0,
      appliedCoupon: null,
      reason: `This coupon needs a booking of at least ₹${offer.minBookingAmount}`,
    };
  }
  if (!isUnderUserLimit) return { discountAmount: 0, appliedCoupon: null, reason: 'You have already used this coupon' };
  if (!isAllowedType) return { discountAmount: 0, appliedCoupon: null, reason: 'This coupon does not apply to this stay' };

  let discountAmount =
    offer.discountType === 'percentage'
      ? (grossAmount * offer.discountValue) / 100
      : offer.discountValue;

  if (offer.discountType === 'percentage' && offer.maxDiscount) {
    discountAmount = Math.min(discountAmount, offer.maxDiscount);
  }
  discountAmount = Math.floor(discountAmount);
  discountAmount = Math.min(discountAmount, grossAmount); // Cannot exceed gross

  return { discountAmount, appliedCoupon: offer.code, reason: null };
};

/**
 * Price a stay end to end.
 *
 * @returns everything the booking document stores and the quote endpoint shows.
 * @throws {Error & {statusCode}} on an unsellable stay, so the caller can pass
 *   the message straight through.
 */
export const quoteStay = async ({
  property,
  roomType,
  checkInDate,
  checkOutDate,
  guests = {},
  couponCode,
  userId,
  settings,
}) => {
  const gstRate = settings.taxRate || 12;

  // One platform commission for every partner. A paid plan used to be able to
  // override this with its own rate; without plans, the global setting is the
  // only rate there is.
  const commissionRate = settings.defaultCommission || 10;

  /*
   * Only a listed stay can be sold, and only its own rooms. A delisted or
   * unapproved property (or a room id from another property, or a room the
   * partner switched off) priced and booked as normal.
   */
  if (property.status !== 'approved' || property.isLive === false) {
    const error = new Error('This stay is not taking bookings right now');
    error.statusCode = 400;
    throw error;
  }
  if (String(roomType.propertyId || '') !== String(property._id)) {
    const error = new Error('That room does not belong to this stay');
    error.statusCode = 400;
    throw error;
  }
  if (roomType.isActive === false) {
    const error = new Error(`${roomType.name || 'This room'} is not available to book`);
    error.statusCode = 400;
    throw error;
  }

  const checkIn = new Date(checkInDate);
  const checkOut = new Date(checkOutDate);

  if (Number.isNaN(checkIn.getTime()) || Number.isNaN(checkOut.getTime())) {
    const error = new Error('Invalid check-in/check-out dates');
    error.statusCode = 400;
    throw error;
  }

  /*
   * A stay cannot start in the past.
   *
   * Only the night count was checked, so yesterday-to-tomorrow priced and
   * booked happily — it holds inventory for a night that has already gone and
   * puts a check-in date behind the front desk's own clock. Compared at day
   * granularity so a booking made later the same morning still works.
   */
  // Compared on IST calendar dates — the same days the night count uses — so
  // a booking made later the same morning still works wherever the server is.
  if (istCalendarDay(checkIn) < istCalendarDay(new Date())) {
    const error = new Error('Check-in cannot be a date in the past');
    error.statusCode = 400;
    throw error;
  }

  // One night count for the quote and the price (see countNights).
  const totalNights = countNights(checkIn, checkOut);

  if (!totalNights || totalNights <= 0) {
    const error = new Error('Check-out must be after check-in');
    error.statusCode = 400;
    throw error;
  }

  if (totalNights > MAX_STAY_NIGHTS) {
    const error = new Error(`A single booking can cover at most ${MAX_STAY_NIGHTS} nights`);
    error.statusCode = 400;
    throw error;
  }

  // Whole rooms only: this count is claimed from inventory and multiplies the price.
  const requiredUnits = Math.max(1, Math.floor(Number(guests.rooms) || 1));

  /*
   * The party has to fit the rooms being booked. Nothing compared the guest
   * count with the room's capacity, so twenty adults priced the same as two in
   * a two-adult room. maxChildren defaults to 0 for rooms that never set it,
   * so children are only capped when the property gave a figure.
   */
  const adultCount = Math.max(0, Math.floor(Number(guests.adults) || 0));
  const childCount = Math.max(0, Math.floor(Number(guests.children) || 0));
  const adultsPerUnit = Number(roomType.maxAdults) || 0;
  const childrenPerUnit = Number(roomType.maxChildren) || 0;
  if (adultsPerUnit > 0 && adultCount > adultsPerUnit * requiredUnits) {
    const error = new Error(
      `${roomType.name || 'This room'} fits ${adultsPerUnit} adult${adultsPerUnit === 1 ? '' : 's'} per room. Add a room or reduce the guests.`,
    );
    error.statusCode = 400;
    throw error;
  }
  if (childrenPerUnit > 0 && childCount > childrenPerUnit * requiredUnits) {
    const error = new Error(
      `${roomType.name || 'This room'} fits ${childrenPerUnit} child${childrenPerUnit === 1 ? '' : 'ren'} per room. Add a room or reduce the guests.`,
    );
    error.statusCode = 400;
    throw error;
  }

  const availability = await getAvailability({
    propertyId: property._id,
    roomTypeId: roomType._id,
    checkIn,
    checkOut,
    roomType,
  });

  if (availability.availableUnits < requiredUnits) {
    const error = new Error(
      `Only ${availability.availableUnits} rooms available for selected dates`,
    );
    error.statusCode = 400;
    throw error;
  }

  // Priced night by night so a stay crossing a seasonal rate boundary is
  // charged correctly on both sides.
  const units = requiredUnits;
  const stay = priceStay(roomType, checkIn, checkOut, units);
  const baseAmount = stay.total;
  const nightlyBreakdown = stay.nights.map((night) => ({
    date: night.date,
    rate: night.rate,
    season: night.season,
    units: night.units,
    amount: night.amount,
  }));
  // Recorded for reference; the nightly breakdown is the real basis.
  const pricePerNight = totalNights > 0 ? Math.round(baseAmount / totalNights / units) : 0;

  /*
   * Extra guests were read from guests.extraAdults / extraChildren, which no
   * client sends, so a third adult or any child was never charged. Worked out
   * here instead: the room rate covers up to INCLUDED_ADULTS_PER_ROOM adults
   * (fewer if the room fits fewer); each adult above that, up to the room's
   * capacity, pays extraAdultPrice. Every child pays extraChildPrice, when
   * the property set one.
   */
  const includedAdults = (adultsPerUnit > 0 ? Math.min(INCLUDED_ADULTS_PER_ROOM, adultsPerUnit) : INCLUDED_ADULTS_PER_ROOM) * units;
  const extraAdults = Math.max(0, adultCount - includedAdults);
  const extraChildren = childCount;
  const extraAdultPrice = (roomType.extraAdultPrice || 0) * extraAdults * totalNights;
  const extraChildPrice = (roomType.extraChildPrice || 0) * extraChildren * totalNights;
  const extraCharges = extraAdultPrice + extraChildPrice;

  const grossAmount = baseAmount + extraCharges;

  const coupon = await resolveCoupon({
    couponCode,
    grossAmount,
    propertyType: String(property.propertyType || '').toLowerCase(),
    userId,
  });

  // Tax is charged on gross, before the discount.
  const taxes = Math.round((grossAmount * gstRate) / 100);
  const taxableAmount = grossAmount - coupon.discountAmount;
  const totalAmount = taxableAmount + taxes;

  // This property's own commission (admin-set, like a food restaurant's) wins
  // over the platform default; the default keeps its minimum per booking.
  const override = property.commission;
  let adminCommission;
  if (override && Number.isFinite(Number(override.value)) && override.type === 'amount') {
    adminCommission = Math.round(Number(override.value));
  } else if (override && Number.isFinite(Number(override.value)) && override.type === 'percentage') {
    adminCommission = Math.round((grossAmount * Number(override.value)) / 100);
  } else {
    adminCommission = Math.round((grossAmount * commissionRate) / 100);
    if (adminCommission < PaymentConfig.minCommission) {
      adminCommission = PaymentConfig.minCommission;
    }
  }
  adminCommission = Math.min(adminCommission, grossAmount);

  // Coupons are the platform's (only admins create them), so the platform pays
  // for the discount: the hotel earns on the full stay, gross - commission.
  // It used to be total - tax - commission, i.e. the coupon came out of the
  // hotel's pocket.
  const partnerPayout = Math.floor(grossAmount - adminCommission);

  // A stay that prices to nothing (an unpriced room, a coupon that ate the
  // whole bill) must not be sold: the booking flow settles a zero balance as
  // already paid, so it would confirm a free room and pay out commission.
  if (!Number.isFinite(totalAmount) || totalAmount <= 0) {
    const error = new Error('This stay could not be priced. Please choose another room or dates.');
    error.statusCode = 400;
    throw error;
  }

  return {
    totalNights,
    units,
    pricePerNight,
    baseAmount,
    nightlyBreakdown,
    extraAdultPrice,
    extraChildPrice,
    extraCharges,
    grossAmount,
    gstRate,
    taxes,
    discount: coupon.discountAmount,
    couponCode: coupon.appliedCoupon,
    couponMessage: coupon.reason,
    taxableAmount,
    totalAmount,
    adminCommission,
    partnerPayout,
    availableUnits: availability.availableUnits,
  };
};

export default { quoteStay, getAvailability, resolveCoupon };

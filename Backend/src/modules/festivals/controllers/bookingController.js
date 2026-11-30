/**
 * Festival pass bookings.
 *
 * Every amount is computed here from the festival's own stored ticket price.
 * The client sends a category and a quantity and never a figure — the same
 * rule the tours and hotel quotes follow, for the same reason.
 *
 * Inventory is the interesting part: a pass allocation is finite, so the seat
 * take is a single conditional update rather than read-then-write. Two buyers
 * racing for the last pass cannot both win.
 */
import mongoose from 'mongoose';
import crypto from 'crypto';
import Festival, { bookingWindow, festivalStatus } from '../models/Festival.js';
import FestivalBooking from '../models/FestivalBooking.js';

const bookingRef = () => `FS-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
/**
 * The gate code, which is also what the pass QR encodes.
 *
 * 8 random bytes. It was 5 — about a trillion codes, few enough that a script
 * hitting the verify endpoint could plausibly land on a live pass. Codes
 * already issued at the old length keep working: lookup is by exact match.
 */
const issueQrCode = () => `DH-PASS-${crypto.randomBytes(8).toString('hex').toUpperCase()}`;

/** Load a sellable festival and the requested category. */
const loadCategory = async (festivalId, categoryId) => {
  if (!mongoose.Types.ObjectId.isValid(festivalId)) {
    const error = new Error('Festival not found');
    error.statusCode = 404;
    throw error;
  }

  const festival = await Festival.findOne({ _id: festivalId, isActive: true });
  if (!festival) {
    const error = new Error('Festival not found or no longer on sale');
    error.statusCode = 404;
    throw error;
  }

  const category = festival.ticketCategories.id(categoryId);
  if (!category || !category.isActive) {
    const error = new Error('That pass is not available');
    error.statusCode = 404;
    throw error;
  }

  return { festival, category };
};

const priceTickets = (category, count) => {
  const pricePerTicket = Number(category.price) || 0;
  const baseAmount = pricePerTicket * count;
  // No tax on festival passes today; the field exists so adding one later does
  // not change the booking shape.
  const taxRate = 0;
  const taxes = Math.round((baseAmount * taxRate) / 100);

  return { pricePerTicket, baseAmount, taxRate, taxes, totalAmount: baseAmount + taxes };
};

/**
 * @route POST /v1/festivals/bookings/quote
 * What the passes cost. No side effects, no inventory taken.
 */
export const getBookingQuote = async (req, res) => {
  try {
    const { festivalId, ticketCategoryId, ticketCount } = req.body;
    const count = Math.max(1, Number(ticketCount) || 1);

    const { festival, category } = await loadCategory(festivalId, ticketCategoryId);

    const window = bookingWindow(festival);
    if (!window.isOpen) {
      return res.status(409).json({ success: false, message: window.reason, bookingOpen: false });
    }

    if (count > category.maxPerBooking) {
      return res.status(400).json({
        success: false,
        message: `Up to ${category.maxPerBooking} passes per booking`,
      });
    }

    const remaining = Math.max(0, category.totalTickets - category.soldTickets);
    if (count > remaining) {
      return res.status(400).json({
        success: false,
        message: remaining === 0 ? 'This pass is sold out' : `Only ${remaining} left`,
      });
    }

    res.json({
      success: true,
      quote: {
        ticketCategoryName: category.name,
        ticketCount: count,
        ...priceTickets(category, count),
        remainingTickets: remaining,
        maxPerBooking: category.maxPerBooking,
        totalSeats: category.totalTickets,
        bookedSeats: category.soldTickets,
      },
      bookingOpen: true,
      bookingClosesAt: window.closesAt,
    });
  } catch (error) {
    const status = error.statusCode || 500;
    if (status === 500) console.error('Festival quote error:', error);
    res.status(status).json({ success: false, message: error.message || 'Failed to price these passes' });
  }
};

/**
 * Take `count` seats from one category, or return null if they are not there.
 *
 * The availability check and the decrement are a single conditional update, so
 * a race for the last seat has exactly one winner. Extracted so the single
 * booking and the basket checkout share one implementation — two copies of an
 * inventory guard is how oversells happen.
 */
const claimSeats = async (festivalId, categoryId, count) =>
  Festival.findOneAndUpdate(
    {
      _id: festivalId,
      isActive: true,
      ticketCategories: { $elemMatch: { _id: categoryId, isActive: true } },
      // The availability guard has to be a TOP-LEVEL $expr: Mongo rejects
      // $expr inside $elemMatch ("can only be applied to the top-level
      // document"), so the category is picked out with $filter instead.
      $expr: {
        $gte: [
          {
            $let: {
              vars: {
                cat: {
                  $first: {
                    $filter: {
                      input: '$ticketCategories',
                      as: 'c',
                      cond: { $eq: ['$$c._id', categoryId] },
                    },
                  },
                },
              },
              in: { $subtract: ['$$cat.totalTickets', '$$cat.soldTickets'] },
            },
          },
          count,
        ],
      },
    },
    { $inc: { 'ticketCategories.$[cat].soldTickets': count } },
    { new: true, arrayFilters: [{ 'cat._id': categoryId }] },
  );

/** Hand seats back to a category. */
const releaseSeats = (festivalId, categoryId, count) =>
  Festival.updateOne(
    { _id: festivalId },
    { $inc: { 'ticketCategories.$[cat].soldTickets': -count } },
    { arrayFilters: [{ 'cat._id': categoryId }] },
  );

/**
 * How long an unpaid basket keeps its seats.
 *
 * Comfortably longer than a payment session, short enough that a festival is
 * not locked up by people who wandered off. The buyer's own release call still
 * runs first whenever the browser manages to send it; this is the floor for
 * when it cannot.
 */
export const HOLD_MINUTES = 30;

/**
 * Give back the seats of every hold that has run out, for one festival.
 *
 * Called before anything reads or takes availability, so the counts heal
 * themselves without a scheduler to install, watch and forget. Paid bookings
 * are never touched — the filter is pending-and-not-cancelled only.
 *
 * Releasing first and marking second is deliberate: if this crashes in the
 * middle, the worst case is a seat released twice on the next sweep, which the
 * `bookingStatus` guard prevents. The reverse order would lose seats for good.
 */
export const sweepExpiredHolds = async (festivalId) => {
  if (!festivalId || !mongoose.Types.ObjectId.isValid(festivalId)) return 0;

  const now = new Date();
  const legacyCutoff = new Date(now.getTime() - HOLD_MINUTES * 60 * 1000);

  const expired = await FestivalBooking.find({
    festivalId,
    paymentStatus: 'pending',
    bookingStatus: { $ne: 'cancelled' },
    $or: [
      { holdExpiresAt: { $ne: null, $lt: now } },
      // Holds taken before this field existed carry no expiry. They are the
      // ones already sitting on seats nobody is paying for, so they are aged
      // out on the same clock rather than left holding forever.
      { holdExpiresAt: null, createdAt: { $lt: legacyCutoff } },
    ],
  });

  for (const booking of expired) {
    await cancelUnpaidHold(booking, 'Hold expired before payment');
  }

  return expired.length;
};

/**
 * Cancel an unpaid hold and give its seats back — only if it is still an
 * unpaid, uncancelled hold at the moment of the update.
 *
 * Release-then-save raced the payment verify: a payment confirmed between
 * the load and the save was overwritten to 'cancelled' (paid, with no pass),
 * and two sweeps could release the same seats twice.
 */
const cancelUnpaidHold = async (booking, reason) => {
  const cancelled = await FestivalBooking.findOneAndUpdate(
    { _id: booking._id, paymentStatus: 'pending', bookingStatus: { $ne: 'cancelled' } },
    { $set: { bookingStatus: 'cancelled', cancelledAt: new Date(), cancellationReason: reason } },
    { new: true }
  );
  if (!cancelled) return false;
  await releaseSeats(booking.festivalId, booking.ticketCategoryId, booking.ticketCount);
  return true;
};

/**
 * Take a booking's seats again after a sweep released them.
 *
 * Same conditional update as the original claim, so a race for the last pass
 * still has exactly one winner. Returns false when the seats are genuinely
 * gone, which the payment verify turns into a refusal rather than a pass.
 */
export const claimSeatsForBooking = async (booking) =>
  Boolean(await claimSeats(booking.festivalId, booking.ticketCategoryId, booking.ticketCount));

/** What is left in a category right now, for a useful refusal message. */
const remainingIn = async (festivalId, categoryId) => {
  const fresh = await Festival.findById(festivalId).lean();
  const current = fresh?.ticketCategories?.find((c) => String(c._id) === String(categoryId));
  return current ? Math.max(0, current.totalTickets - current.soldTickets) : 0;
};

/**
 * @route POST /v1/festivals/bookings
 *
 * Takes the inventory up front with a conditional update, so a race for the
 * last pass has exactly one winner. If payment never completes, the hold is
 * released by cancelling the booking.
 */
export const createBooking = async (req, res) => {
  try {
    const { festivalId, ticketCategoryId, ticketCount, attendee } = req.body;
    const count = Math.max(1, Number(ticketCount) || 1);

    const { festival, category } = await loadCategory(festivalId, ticketCategoryId);

    // Checked again here, not only on the quote: a screen left open past the
    // deadline would otherwise still be able to buy.
    const window = bookingWindow(festival);
    if (!window.isOpen) {
      return res.status(409).json({ success: false, message: window.reason });
    }

    if (count > category.maxPerBooking) {
      return res.status(400).json({
        success: false,
        message: `Up to ${category.maxPerBooking} passes per booking`,
      });
    }

    const pricing = priceTickets(category, count);

    const claimed = await claimSeats(festival._id, category._id, count);

    if (!claimed) {
      const remaining = await remainingIn(festival._id, category._id);
      return res.status(409).json({
        success: false,
        message: remaining === 0 ? 'This pass just sold out' : `Only ${remaining} left`,
        remainingTickets: remaining,
      });
    }

    const booking = await FestivalBooking.create({
      bookingId: bookingRef(),
      userId: req.user._id,
      userModel: req.user.constructor.modelName === 'FoodUser' ? 'FoodUser' : 'User',
      festivalId: festival._id,
      ticketCategoryId: category._id,
      ticketCategoryName: category.name,
      festivalName: festival.name,
      festivalDates: festival.dates,
      ticketCount: count,
      ...pricing,
      attendee: {
        name: attendee?.name || req.user.name || '',
        phone: attendee?.phone || req.user.phone || '',
        email: attendee?.email || req.user.email || '',
      },
      paymentMethod: 'razorpay',
    });

    res.status(201).json({
      success: true,
      message: 'Passes held. Complete payment to confirm.',
      booking,
      payable: pricing.totalAmount,
    });
  } catch (error) {
    const status = error.statusCode || 500;
    if (status === 500) console.error('Create festival booking error:', error);
    res.status(status).json({ success: false, message: error.message || 'Failed to book these passes' });
  }
};

/**
 * @route POST /v1/festivals/bookings/checkout
 *
 * A whole basket in one call: several categories, one payment.
 *
 * Each category still becomes its own booking — they are different
 * entitlements at the gate, each needs its own pass code, and each draws from
 * its own allocation — but they share an `orderGroupId`, so the group is
 * charged once and reads as one purchase in history.
 *
 * Seats are taken one category at a time. If a later one has sold out while
 * the basket sat on screen, every seat already taken for this basket is handed
 * straight back: a partial hold the buyer cannot pay for is worse than a clean
 * refusal, because those seats would sit unavailable until the hold expired.
 */
export const checkoutBasket = async (req, res) => {
  const taken = [];

  try {
    const { festivalId, items, attendee } = req.body;

    const requested = (Array.isArray(items) ? items : [])
      .map((i) => ({
        ticketCategoryId: i?.ticketCategoryId,
        count: Math.max(0, Number(i?.ticketCount) || 0),
      }))
      .filter((i) => i.ticketCategoryId && i.count > 0);

    if (!requested.length) {
      return res.status(400).json({ success: false, message: 'Select at least one pass' });
    }
    // The same category twice would take seats twice and bill twice.
    const unique = new Set(requested.map((i) => String(i.ticketCategoryId)));
    if (unique.size !== requested.length) {
      return res.status(400).json({ success: false, message: 'Each pass category can only appear once' });
    }

    // Validate everything before taking a single seat, so an obviously bad
    // basket never leaves a hold behind.
    // The id is checked for shape first: handing Mongo a malformed one throws a
    // CastError, which surfaced as a 500 rather than "not found".
    if (!mongoose.Types.ObjectId.isValid(festivalId)) {
      return res.status(404).json({ success: false, message: 'Festival not found' });
    }
    // Hand back anything that has run out before reading what is left, so a
    // basket is not refused over seats nobody is paying for.
    await sweepExpiredHolds(festivalId);

    const festival = await Festival.findOne({ _id: festivalId, isActive: true });
    if (!festival) return res.status(404).json({ success: false, message: 'Festival not found' });

    const window = bookingWindow(festival);
    if (!window.isOpen) {
      return res.status(409).json({ success: false, message: window.reason });
    }

    const lines = [];
    for (const item of requested) {
      if (!mongoose.Types.ObjectId.isValid(item.ticketCategoryId)) {
        return res.status(404).json({ success: false, message: 'That pass is not available' });
      }
      const category = festival.ticketCategories.id(item.ticketCategoryId);
      if (!category || !category.isActive) {
        return res.status(404).json({ success: false, message: 'That pass is not available' });
      }
      if (item.count > category.maxPerBooking) {
        return res.status(400).json({
          success: false,
          message: `Up to ${category.maxPerBooking} ${category.name} passes per booking`,
        });
      }
      lines.push({ category, count: item.count, pricing: priceTickets(category, item.count) });
    }

    const orderGroupId = `FG-${Date.now()}-${Math.floor(Math.random() * 9000 + 1000)}`;

    for (const line of lines) {
      const claimed = await claimSeats(festival._id, line.category._id, line.count);
      if (!claimed) {
        const remaining = await remainingIn(festival._id, line.category._id);
        // Hand back everything this basket has taken so far.
        for (const held of taken) {
          await releaseSeats(festival._id, held.categoryId, held.count);
        }
        return res.status(409).json({
          success: false,
          message: remaining === 0
            ? `${line.category.name} just sold out`
            : `Only ${remaining} ${line.category.name} passes left`,
          ticketCategoryId: line.category._id,
          remainingTickets: remaining,
        });
      }
      taken.push({ categoryId: line.category._id, count: line.count });
    }

    const who = {
      name: attendee?.name || req.user.name || '',
      phone: attendee?.phone || req.user.phone || '',
      email: attendee?.email || req.user.email || '',
    };

    const bookings = await FestivalBooking.insertMany(lines.map((line) => ({
      bookingId: bookingRef(),
      orderGroupId,
      userId: req.user._id,
      userModel: req.user.constructor.modelName === 'FoodUser' ? 'FoodUser' : 'User',
      festivalId: festival._id,
      ticketCategoryId: line.category._id,
      ticketCategoryName: line.category.name,
      festivalName: festival.name,
      festivalDates: festival.dates,
      ticketCount: line.count,
      ...line.pricing,
      attendee: who,
      paymentMethod: 'razorpay',
      holdExpiresAt: new Date(Date.now() + HOLD_MINUTES * 60 * 1000),
    })));

    const payable = bookings.reduce((sum, b) => sum + b.totalAmount, 0);

    res.status(201).json({
      success: true,
      message: 'Passes held. Complete payment to confirm.',
      orderGroupId,
      bookings,
      payable,
      totalTickets: bookings.reduce((sum, b) => sum + b.ticketCount, 0),
    });
  } catch (error) {
    // Anything unexpected after seats were taken must not keep them.
    for (const held of taken) {
      await releaseSeats(req.body?.festivalId, held.categoryId, held.count).catch(() => {});
    }
    console.error('Festival checkout error:', error);
    res.status(500).json({ success: false, message: 'Failed to hold these passes' });
  }
};

/**
 * @route POST /v1/festivals/bookings/checkout/:groupId/release
 *
 * Give a whole basket's seats back when the buyer walks away from the payment
 * window. Without this every abandoned checkout holds its seats indefinitely —
 * the seats read as unavailable to everyone else while nobody has paid for
 * them, and nothing expires them.
 *
 * Paid bookings in the group are left alone, so a partial failure cannot
 * cancel passes somebody already owns.
 */
export const releaseCheckout = async (req, res) => {
  try {
    const bookings = await FestivalBooking.find({
      orderGroupId: req.params.groupId,
      userId: req.user._id,
      paymentStatus: 'pending',
      bookingStatus: { $ne: 'cancelled' },
    });

    for (const booking of bookings) {
      await cancelUnpaidHold(booking, 'Payment not completed');
    }

    res.json({ success: true, released: bookings.length });
  } catch (error) {
    console.error('Festival release checkout error:', error);
    res.status(500).json({ success: false, message: 'Could not release these passes' });
  }
};

/** Give the held passes back. Used on cancel and on abandoned payment. */
export const releaseHold = async (booking) => {
  await releaseSeats(booking.festivalId, booking.ticketCategoryId, booking.ticketCount);
};

/** What a successful payment writes onto a booking. */
const paidFields = (booking, { paymentId, paymentMethod } = {}) => {
  const set = {
    paymentStatus: 'paid',
    bookingStatus: 'confirmed',
    amountPaid: booking.totalAmount,
    // The gate pass only exists once the money does.
    qrCode: booking.qrCode || issueQrCode(),
  };
  if (paymentId || booking.paymentId) set.paymentId = paymentId || booking.paymentId;
  if (paymentMethod) set.paymentMethod = paymentMethod;
  return set;
};

/**
 * Mark a booking paid and issue its QR. Shared by both payment paths.
 *
 * Only a booking still holding its seats (unpaid, not cancelled) is confirmed,
 * in one conditional update. This was check-then-save: two concurrent
 * verifies both passed, and a booking whose hold had expired — seats already
 * handed back — was confirmed without them, overselling the category.
 */
export const confirmBookingPayment = async (booking, opts = {}) => {
  const confirmed = await FestivalBooking.findOneAndUpdate(
    { _id: booking._id, paymentStatus: 'pending', bookingStatus: { $in: ['pending', 'confirmed'] } },
    { $set: paidFields(booking, opts) },
    { new: true }
  );
  if (confirmed) return confirmed;

  const current = await FestivalBooking.findById(booking._id).select('paymentStatus bookingStatus');
  const error = new Error(
    current?.paymentStatus === 'paid'
      ? 'This booking is already paid'
      : 'This booking was released before the payment completed'
  );
  error.statusCode = current?.paymentStatus === 'paid' ? 400 : 409;
  throw error;
};

/**
 * Confirm a paid booking whose seats were released (hold expired, checkout
 * abandoned) while the buyer was paying.
 *
 * Seats are taken back first with the same conditional claim as a new
 * booking; then the booking moves cancelled → paid in one update, so a
 * concurrent verify cannot revive it twice. If that update loses, the seats
 * just taken are returned.
 *
 * @returns {Promise<Object|null>} the confirmed booking, or null when the
 *   seats are genuinely gone (the caller reports a refund is due).
 */
export const confirmReleasedBookingPayment = async (booking, opts = {}) => {
  if (!(await claimSeatsForBooking(booking))) return null;

  const confirmed = await FestivalBooking.findOneAndUpdate(
    { _id: booking._id, paymentStatus: 'pending', bookingStatus: 'cancelled' },
    { $set: { ...paidFields(booking, opts), cancelledAt: null, cancellationReason: '' } },
    { new: true }
  );
  if (confirmed) return confirmed;

  await releaseSeats(booking.festivalId, booking.ticketCategoryId, booking.ticketCount);
  return confirmBookingPayment(booking, opts);
};

/** @route GET /v1/festivals/bookings/my */
export const getMyBookings = async (req, res) => {
  try {
    const bookings = await FestivalBooking.find({ userId: req.user._id })
      .sort({ createdAt: -1 })
      .populate('festivalId', 'name dates venue heroImage slug')
      .lean();
    res.json({ success: true, bookings });
  } catch (error) {
    console.error('Get festival bookings error:', error);
    res.status(500).json({ success: false, message: 'Failed to load your passes' });
  }
};

/** @route POST /v1/festivals/bookings/:id/cancel */
export const cancelBooking = async (req, res) => {
  try {
    const booking = await FestivalBooking.findOne({ _id: req.params.id, userId: req.user._id });
    if (!booking) return res.status(404).json({ success: false, message: 'Booking not found' });
    if (booking.bookingStatus === 'cancelled') {
      return res.status(400).json({ success: false, message: 'This booking is already cancelled' });
    }
    if (booking.bookingStatus === 'used') {
      return res.status(400).json({ success: false, message: 'This pass has already been used' });
    }
    if ((booking.admittedCount || 0) > 0) {
      return res.status(400).json({ success: false, message: 'Some of these passes have already been used at the gate' });
    }

    booking.bookingStatus = 'cancelled';
    booking.cancelledAt = new Date();
    booking.cancellationReason = String(req.body.reason || '').trim();
    await booking.save();

    // Whether it was paid or only held, the allocation goes back on sale.
    await releaseHold(booking);

    res.json({
      success: true,
      message: booking.paymentStatus === 'paid'
        ? 'Booking cancelled. A refund will be processed separately.'
        : 'Booking cancelled',
      booking,
    });
  } catch (error) {
    console.error('Cancel festival booking error:', error);
    res.status(500).json({ success: false, message: 'Failed to cancel this booking' });
  }
};

/* ------------------------------------------------------------------ *
 * Admin
 * ------------------------------------------------------------------ */

/**
 * @route POST /v1/festivals/admin/bookings/:id/cancel
 *
 * Support cancelling a pass on someone's behalf. The guest could already do
 * this for themselves; nobody could do it for them, so a pass bought in error
 * held its seat until the festival was over.
 *
 * The seats go back the same way a guest cancellation returns them.
 */
export const cancelBookingAsAdmin = async (req, res) => {
  try {
    const booking = await FestivalBooking.findById(req.params.id);
    if (!booking) return res.status(404).json({ success: false, message: 'Booking not found' });

    if (booking.bookingStatus === 'cancelled') {
      return res.status(400).json({ success: false, message: 'This booking is already cancelled' });
    }
    if (booking.bookingStatus === 'used') {
      return res.status(409).json({ success: false, message: 'This pass has already been used at the gate' });
    }
    if ((booking.admittedCount || 0) > 0) {
      return res.status(409).json({
        success: false,
        message: `${booking.admittedCount} of ${booking.ticketCount} on this pass have already been let in`,
      });
    }

    await releaseHold(booking);

    booking.bookingStatus = 'cancelled';
    booking.cancelledAt = new Date();
    booking.cancellationReason = req.body?.reason || 'Cancelled by support';
    // Records that money is owed back, not that it has been sent.
    if (booking.paymentStatus === 'paid') booking.paymentStatus = 'refunded';
    await booking.save();

    res.json({
      success: true,
      message: `Cancelled. ${booking.ticketCount} seat(s) returned to ${booking.ticketCategoryName}.`,
      booking,
    });
  } catch (error) {
    console.error('Admin cancel festival booking error:', error);
    res.status(500).json({ success: false, message: 'Could not cancel this booking' });
  }
};

/** @route GET /v1/festivals/admin/bookings */
export const getAdminBookings = async (req, res) => {
  try {
    const { festivalId, status } = req.query;
    const match = {};
    if (festivalId) match.festivalId = festivalId;
    if (status && status !== 'all') match.bookingStatus = status;

    const bookings = await FestivalBooking.find(match)
      .sort({ createdAt: -1 })
      .limit(500)
      .populate('festivalId', 'name dates')
      .populate('userId', 'name phone')
      .lean();

    res.json({ success: true, bookings, total: bookings.length });
  } catch (error) {
    console.error('Get admin festival bookings error:', error);
    res.status(500).json({ success: false, message: 'Failed to load bookings' });
  }
};

/**
 * @route GET /v1/festivals/admin/:id/bookings
 *
 * Everything an admin needs on one festival: what each category was configured
 * with, where those seats have gone, and every booking behind the numbers.
 *
 * Seat counts are derived from the bookings rather than read off `soldTickets`
 * alone. The counter is a single number that cannot say whether a seat is paid
 * for or merely held by an unpaid booking, and those are very different things
 * when an admin is deciding whether to release stock. `heldSeats` is the gap.
 *
 * Works for a festival that has already ended — that is exactly when someone
 * needs the attendee list.
 */
export const getFestivalBookingSummary = async (req, res) => {
  try {
    const festival = await Festival.findById(req.params.id).lean();
    if (!festival) return res.status(404).json({ success: false, message: 'Festival not found' });

    const { status } = req.query;
    const match = { festivalId: festival._id };
    if (status && status !== 'all') match.bookingStatus = status;

    const bookings = await FestivalBooking.find(match)
      .sort({ createdAt: -1 })
      .populate('userId', 'name phone email')
      .lean();

    // Counted over every booking, not the filtered view, so switching the
    // filter never changes the seat numbers.
    const all = status && status !== 'all'
      ? await FestivalBooking.find({ festivalId: festival._id }).select('ticketCategoryId ticketCount bookingStatus paymentStatus totalAmount').lean()
      : bookings;

    const byCategory = new Map();
    let paidSeats = 0;
    let heldSeats = 0;
    let revenue = 0;

    for (const booking of all) {
      const key = String(booking.ticketCategoryId);
      const row = byCategory.get(key) || { paid: 0, held: 0, cancelled: 0, revenue: 0 };

      if (booking.bookingStatus === 'cancelled') {
        row.cancelled += booking.ticketCount;
      } else if (booking.paymentStatus === 'paid') {
        row.paid += booking.ticketCount;
        row.revenue += booking.totalAmount || 0;
        paidSeats += booking.ticketCount;
        revenue += booking.totalAmount || 0;
      } else {
        // Booked but not paid — the seat is out of stock without being sold.
        row.held += booking.ticketCount;
        heldSeats += booking.ticketCount;
      }
      byCategory.set(key, row);
    }

    const categories = (festival.ticketCategories || []).map((c) => {
      const counts = byCategory.get(String(c._id)) || { paid: 0, held: 0, cancelled: 0, revenue: 0 };
      return {
        _id: c._id,
        name: c.name,
        price: c.price,
        isActive: c.isActive,
        maxPerBooking: c.maxPerBooking,
        configuredSeats: c.totalTickets || 0,
        // soldTickets is the counter the atomic take moves; the rest is what
        // the bookings say. They should agree, and a mismatch is worth seeing.
        bookedSeats: c.soldTickets || 0,
        paidSeats: counts.paid,
        heldSeats: counts.held,
        cancelledSeats: counts.cancelled,
        availableSeats: Math.max(0, (c.totalTickets || 0) - (c.soldTickets || 0)),
        revenue: counts.revenue,
      };
    });

    res.json({
      success: true,
      festival: {
        _id: festival._id,
        name: festival.name,
        dates: festival.dates,
        venue: festival.venue,
        startDate: festival.startDate,
        endDate: festival.endDate,
        heroImage: festival.heroImage,
        isActive: festival.isActive,
        status: festivalStatus(festival),
        bookingOpensAt: festival.bookingOpensAt,
        bookingClosesAt: festival.bookingClosesAt,
        bookingOpen: bookingWindow(festival).isOpen,
        bookingClosedReason: bookingWindow(festival).reason,
      },
      categories,
      totals: {
        configuredSeats: categories.reduce((n, c) => n + c.configuredSeats, 0),
        availableSeats: categories.reduce((n, c) => n + c.availableSeats, 0),
        paidSeats,
        heldSeats,
        revenue,
        bookings: all.length,
      },
      bookings,
    });
  } catch (error) {
    console.error('Festival booking summary error:', error);
    res.status(500).json({ success: false, message: 'Failed to load this festival' });
  }
};

/* ------------------------------------------------------------------ *
 * Gate check-in
 * ------------------------------------------------------------------ */

/**
 * The pass code out of whatever the scanner read.
 *
 * The QR holds the bare code today, but a camera also reads codes typed with
 * stray spaces, or a future QR that wraps the code in a link — so the code is
 * pulled out of the text rather than the text being taken as the code.
 */
const readPassCode = (raw) => {
  const text = String(raw || '').trim().toUpperCase();
  const match = text.match(/DH-PASS-[0-9A-F]+/);
  return match ? match[0] : text;
};

/** A legacy `used` pass has no count: it was spent whole. */
const admittedOf = (booking) => (booking.bookingStatus === 'used'
  ? booking.ticketCount
  : Math.min(booking.ticketCount, booking.admittedCount || 0));

/** What the gate screen shows about a pass, whatever the verdict. */
const gateView = (booking) => {
  const admitted = admittedOf(booking);
  return {
    _id: booking._id,
    bookingId: booking.bookingId,
    qrCode: booking.qrCode,
    festivalName: booking.festivalId?.name || booking.festivalName,
    festivalDates: booking.festivalId?.dates || booking.festivalDates,
    venue: booking.festivalId?.venue,
    ticketCategoryName: booking.ticketCategoryName,
    ticketCount: booking.ticketCount,
    admittedCount: admitted,
    remaining: booking.ticketCount - admitted,
    attendee: booking.attendee,
    paymentStatus: booking.paymentStatus,
    bookingStatus: booking.bookingStatus,
    usedAt: booking.usedAt,
    checkIns: booking.checkIns || [],
  };
};

/** Why a pass cannot be let in, or null when it can. */
const refusalFor = (booking) => {
  if (booking.paymentStatus !== 'paid') return { status: 400, message: 'This pass was never paid for' };
  if (booking.bookingStatus === 'cancelled') return { status: 400, message: 'This pass was cancelled' };
  if (booking.bookingStatus !== 'confirmed' || admittedOf(booking) >= booking.ticketCount) {
    const last = booking.usedAt || booking.checkIns?.[booking.checkIns.length - 1]?.at;
    return {
      status: 409,
      message: last
        ? `Already used on ${new Date(last).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}`
        : 'This pass has already been used',
    };
  }
  return null;
};

const findPass = (qrCode) => FestivalBooking.findOne({ qrCode }).populate('festivalId', 'name dates venue');

/**
 * @route POST /v1/festivals/admin/bookings/lookup
 * Gate scan, step one: what is this pass and how many can still come in.
 * Changes nothing, so the scanner can ask how many to admit from a group.
 */
export const lookupPass = async (req, res) => {
  try {
    const qrCode = readPassCode(req.body.qrCode);
    if (!qrCode) return res.status(400).json({ success: false, message: 'Scan a pass first' });

    const booking = await findPass(qrCode);
    if (!booking) return res.status(404).json({ success: false, valid: false, message: 'No pass matches that code' });

    const refusal = refusalFor(booking);
    if (refusal) {
      return res.status(refusal.status).json({ success: false, valid: false, message: refusal.message, booking: gateView(booking) });
    }
    res.json({ success: true, valid: true, message: 'Valid pass', booking: gateView(booking) });
  } catch (error) {
    console.error('Look up festival pass error:', error);
    res.status(500).json({ success: false, message: 'Failed to look up this pass' });
  }
};

/**
 * @route POST /v1/festivals/admin/bookings/verify
 * Gate scan: let `count` people in on a pass — every one still outstanding
 * when `count` is left out, which is what the older admin app sends.
 *
 * A single conditional update. This was find, check, save: two gates scanning
 * the same pass together both read it unused and both said "Pass accepted".
 * Now the count can only move while there is room for it, so exactly one of
 * two racing scans wins and the other is told it is already used.
 */
export const verifyPass = async (req, res) => {
  try {
    const qrCode = readPassCode(req.body.qrCode);
    if (!qrCode) return res.status(400).json({ success: false, message: 'Scan a pass first' });

    const hasCount = req.body.count !== undefined && req.body.count !== null && req.body.count !== '';
    const count = hasCount ? Number(req.body.count) : null;
    if (hasCount && (!Number.isInteger(count) || count < 1)) {
      return res.status(400).json({ success: false, message: 'Admit at least one person' });
    }

    const admitted = { $ifNull: ['$admittedCount', 0] };
    const admitting = hasCount ? count : { $subtract: ['$ticketCount', admitted] };
    const now = new Date();

    const updated = await FestivalBooking.findOneAndUpdate(
      {
        qrCode,
        paymentStatus: 'paid',
        bookingStatus: 'confirmed',
        $expr: hasCount
          ? { $lte: [{ $add: [admitted, count] }, '$ticketCount'] }
          : { $lt: [admitted, '$ticketCount'] },
      },
      [
        {
          $set: {
            checkIns: {
              $concatArrays: [
                { $ifNull: ['$checkIns', []] },
                [{
                  count: admitting,
                  at: now,
                  adminId: req.admin?._id || null,
                  adminName: req.admin?.name || req.admin?.email || '',
                }],
              ],
            },
            admittedCount: { $add: [admitted, admitting] },
          },
        },
        {
          $set: {
            bookingStatus: { $cond: [{ $gte: ['$admittedCount', '$ticketCount'] }, 'used', '$bookingStatus'] },
            usedAt: { $cond: [{ $gte: ['$admittedCount', '$ticketCount'] }, now, '$usedAt'] },
          },
        },
      ],
      { new: true, updatePipeline: true }
    ).populate('festivalId', 'name dates venue');

    if (updated) {
      const letIn = updated.checkIns[updated.checkIns.length - 1]?.count || 0;
      const view = gateView(updated);
      return res.json({
        success: true,
        valid: true,
        admitted: letIn,
        message: view.remaining > 0
          ? `Admit ${letIn} · ${view.remaining} of ${view.ticketCount} still to come`
          : `Admit ${letIn}`,
        booking: view,
      });
    }

    // Nothing moved — say why.
    const booking = await findPass(qrCode);
    if (!booking) return res.status(404).json({ success: false, valid: false, message: 'No pass matches that code' });
    const refusal = refusalFor(booking);
    if (refusal) {
      return res.status(refusal.status).json({ success: false, valid: false, message: refusal.message, booking: gateView(booking) });
    }
    const view = gateView(booking);
    return res.status(409).json({
      success: false,
      valid: false,
      message: `Only ${view.remaining} of ${view.ticketCount} left on this pass`,
      booking: view,
    });
  } catch (error) {
    console.error('Verify festival pass error:', error);
    res.status(500).json({ success: false, message: 'Failed to verify this pass' });
  }
};

export default {
  getBookingQuote,
  createBooking,
  getMyBookings,
  cancelBooking,
  getAdminBookings,
  verifyPass,
  lookupPass,
  confirmBookingPayment,
  releaseHold,
};

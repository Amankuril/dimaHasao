// models/Booking.js
import mongoose from "mongoose";

const guestSchema = new mongoose.Schema({
  adults: { type: Number, required: true },
  children: { type: Number, default: 0 }
});

const bookingSchema = new mongoose.Schema({

  // USER
  userModel: {
    type: String,
    required: true,
    enum: ['User', 'Partner'],
    default: 'User'
  },
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    refPath: 'userModel',
    required: true
  },

  bookingId: {
    type: String,
    required: true,
    unique: true
  },
  // The long BK-… reference, kept when scripts/hotel-short-booking-ids.js renames a booking.
  legacyBookingId: { type: String, default: undefined },

  // PROPERTY
  propertyId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Property",
    required: true
  },

  propertyType: {
    type: String,
    enum: ["hotel", "resort", "homestay", "lodge"],
    required: true
  },

  // ROOM / INVENTORY (REQUIRED FOR ALL)
  roomTypeId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "RoomType"
  },

  bookingUnit: {
    type: String,
    enum: ["entire", "room"]
  },

  // STAY DETAILS
  checkInDate: { type: Date },
  checkOutDate: { type: Date },
  totalNights: { type: Number },

  guests: guestSchema,

  // Who is staying, when it is not the account holder (booking for family or a
  // friend), and anything they asked the property for.
  guestContact: {
    name: { type: String, trim: true, maxlength: 100 },
    phone: { type: String, trim: true, maxlength: 20 },
    email: { type: String, trim: true, lowercase: true, maxlength: 254 }
  },
  specialRequest: { type: String, trim: true, maxlength: 500 },

  // PRICING (PER NIGHT LOGIC)
  pricePerNight: { type: Number }, // average nightly rate actually charged
  baseAmount: { type: Number }, // sum of the nightly breakdown

  /**
   * What each night of the stay cost, captured at booking time.
   *
   * Seasonal rates can be edited afterwards, so an invoice reprinted later has
   * to read these rather than recompute from the room type.
   */
  nightlyBreakdown: [
    {
      date: { type: Date, required: true },
      rate: { type: Number, required: true },
      season: { type: String, default: null },
      units: { type: Number, default: 1 },
      amount: { type: Number, required: true }
    }
  ],

  // Rooms (or units) booked. Only nightlyBreakdown[].units carried this before,
  // so screens printed a fixed "1 room"; older bookings fall back to that.
  rooms: { type: Number, default: 1, min: 1 },

  // Wallets move once, when the stay is over (services/staySettlement.service.js).
  // Unset on bookings made before that: they settled at booking time.
  settleAtCheckout: { type: Boolean, default: false },
  walletSettledAt: { type: Date, default: null },
  walletSettlement: { type: String, enum: ['checkout', 'auto', 'no_show', 'admin', null], default: null },

  extraAdultPrice: { type: Number, default: 0 },
  extraChildPrice: { type: Number, default: 0 },

  extraCharges: { type: Number, default: 0 }, // extra guests * nights

  taxes: { type: Number, default: 0 },
  discount: { type: Number, default: 0 },
  couponCode: String,

  adminCommission: { type: Number, default: 0 },
  partnerPayout: { type: Number, default: 0 },

  totalAmount: { type: Number },

  // PAYMENT
  paymentStatus: {
    type: String,
    enum: ["pending", "paid", "failed", "refunded", "partial"],
    default: "pending"
  },

  paymentId: String,
  paymentMethod: String,

  // BOOKING STATUS
  bookingStatus: {
    type: String,
    enum: ["pending", "awaiting_payment", "payment_expired", "confirmed", "checked_in", "checked_out", "cancelled", "no_show", "rejected", "completed"],
    default: "pending"
  },

  cancellationReason: String,
  cancelledAt: Date,

  // AUDIT
  createdBy: {
    type: String,
    enum: ["user", "admin"],
    default: "user"
  }

}, { timestamps: true });

export default mongoose.model("Booking", bookingSchema);
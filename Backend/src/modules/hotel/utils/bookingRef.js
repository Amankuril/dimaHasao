import crypto from 'crypto';

/*
 * Booking references guests and hotels read out loud: HB + 6 characters.
 * They were BK-<13-digit timestamp>-<n> (BK-1764573812345-482).
 * No 0/O or 1/I, so a reference read over the phone can't be misheard;
 * 32^6 ≈ 1 billion values, and createBooking retries the rare collision.
 */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export const newBookingRef = () => {
  const bytes = crypto.randomBytes(6);
  let out = 'HB';
  for (const b of bytes) out += ALPHABET[b % ALPHABET.length];
  return out;
};

/** A reference not yet used by any booking. */
export const uniqueBookingRef = async (Booking) => {
  for (let i = 0; i < 5; i += 1) {
    const ref = newBookingRef();
    if (!(await Booking.exists({ bookingId: ref }))) return ref;
  }
  // Five collisions in a row is practically impossible; fall back to a longer one.
  return `${newBookingRef()}${newBookingRef().slice(2, 4)}`;
};

/*
 * Developer feature flags, per module. Edited only from Global admin ->
 * Developer -> Feature Flags by accounts with isDeveloper (scripts/seed-dev-admin.js).
 *
 * A flow that is OFF is hidden by every client (user, partner, driver and
 * admin; web and APK) and refused or neutralised by the server. Bookings or
 * orders already made with it still finish. The client never gets the
 * developer login: a flow is built or fixed in code first, then switched on.
 */
export const FEATURE_CATALOGUE = Object.freeze({
  taxi: {
    label: 'Taxi',
    features: [
      { key: 'outstation', label: 'Outstation', description: 'Intercity trips: the Outstation screens, packages, tiles and banners, and outstation bookings.', default: true },
      { key: 'scheduling', label: 'Scheduled rides', description: 'Booking a ride for later ("Later" on local rides, "Schedule" on outstation).', default: false },
      { key: 'pooling', label: 'Pooling', description: 'Shared rides. No booking flow is built yet.', default: false },
      { key: 'rental', label: 'Rental', description: 'Hourly rental packages. No booking flow is built yet.', default: false },
      { key: 'bus', label: 'Bus', description: 'Bus tickets and the bus service. No booking flow is built yet.', default: false },
      { key: 'airport', label: 'Airport', description: 'Airport transfers, airport pricing and the Airport admin page. No booking flow is built yet.', default: false },
      { key: 'parcel', label: 'Parcel / delivery', description: 'Parcel delivery by taxi drivers. No booking flow is built yet.', default: false },
    ],
  },
  food: {
    label: 'Food',
    features: [
      { key: 'dining', label: 'Dining', description: 'Table booking at restaurants: the Dining tab and pages, restaurant dining settings, and the Dining admin pages.', default: false },
      { key: 'takeaway', label: 'Takeaway', description: 'Order ahead and collect: the Takeaway tab, takeaway checkout, and restaurant takeaway settings.', default: true },
      { key: 'multiorder', label: 'Multi-order delivery', description: 'Letting one delivery partner carry several orders at once. Off: the Multiorder Setting is hidden and every partner carries one order at a time.', default: false },
    ],
  },
});

export const FEATURE_MODULES = Object.keys(FEATURE_CATALOGUE);

export const defaultFlagsFor = (module) =>
  Object.fromEntries((FEATURE_CATALOGUE[module]?.features || []).map((f) => [f.key, f.default]));

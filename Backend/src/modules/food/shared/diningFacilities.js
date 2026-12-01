/*
 * The dining facilities a restaurant can switch on. The customer's dining page
 * used to show a fixed list ("Home delivery", "Less noisy"…) for every
 * restaurant, true or not. Keys are stored; labels are for display.
 */
export const DINING_FACILITIES = [
    { key: 'parking', label: 'Parking' },
    { key: 'ac', label: 'Air conditioned' },
    { key: 'wifi', label: 'Wi-Fi' },
    { key: 'outdoor_seating', label: 'Outdoor seating' },
    { key: 'live_music', label: 'Live music' },
    { key: 'wheelchair', label: 'Wheelchair access' },
    { key: 'card_payment', label: 'Card payment' },
    { key: 'bar', label: 'Bar' },
];

const KEYS = new Set(DINING_FACILITIES.map((f) => f.key));

export const sanitizeFacilities = (value) =>
    [...new Set((Array.isArray(value) ? value : []).map((v) => String(v || '').trim()))].filter((k) => KEYS.has(k));

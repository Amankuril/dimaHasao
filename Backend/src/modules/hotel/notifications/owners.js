/**
 * Hotel's notification owner types.
 *
 * Registered from this module so core/notifications never imports hotel models
 * — the dependency points module → core, the same way auth audiences work.
 *
 * Hotel stores `fcmTokens` as `{ app, web }` rather than the array shape food
 * and taxi use, so each type supplies a reader for that structure. Absorbing
 * the difference here means no data migration and no divergent send path.
 */
import User from '../models/User.js';
import Partner from '../models/Partner.js';
import Admin from '../models/Admin.js';
import { registerNotificationOwner } from '../../../core/notifications/firebase.service.js';

/**
 * @param {Object} doc
 * @param {'web'|'mobile'} [platform] - omitted means "every token"
 * @returns {string[]}
 */
const readHotelTokens = (doc, platform) => {
    const tokens = doc?.fcmTokens;

    if (!tokens) return [];

    // Tolerate the array shape too, in case a record was written by the
    // platform-wide helpers rather than hotel's own code.
    if (Array.isArray(tokens)) return tokens.filter(Boolean);

    if (platform === 'mobile') return [tokens.app].filter(Boolean);
    if (platform === 'web') return [tokens.web].filter(Boolean);

    return [tokens.app, tokens.web].filter(Boolean);
};

/*
 * Guests are the platform's shared user record (the consumer app signs in
 * once for food, taxi and hotels), which keeps phone tokens in
 * `fcmTokenMobile` and web tokens in the `fcmTokens` array, like food's USER.
 * Reading only `fcmTokens` here meant no hotel push (booking confirmed,
 * admin broadcasts) ever reached a guest's phone (#97).
 */
const readGuestTokens = (doc, platform) => {
    const list = (v) => (Array.isArray(v) ? v : v ? [v] : []).filter((t) => typeof t === 'string' && t);
    // Old hotel-only records kept { app, web } in fcmTokens.
    const legacy = doc?.fcmTokens && !Array.isArray(doc.fcmTokens) && typeof doc.fcmTokens === 'object' ? doc.fcmTokens : null;
    const mobile = [...list(doc?.fcmTokenMobile), ...list(legacy?.app)];
    const web = [...(legacy ? list(legacy.web) : list(doc?.fcmTokens)), ...list(doc?.fcmTokenWeb)];
    if (platform === 'mobile') return mobile;
    if (platform === 'web') return web;
    return [...mobile, ...web];
};

const HOTEL_OWNERS = [
    {
        ownerType: 'HOTEL_USER',
        model: User,
        aliases: ['HOTELUSER'],
        webField: 'fcmTokens',
        mobileField: 'fcmTokenMobile',
        selectFields: 'fcmTokens fcmTokenMobile fcmTokenWeb',
        readTokens: readGuestTokens,
    },
    { ownerType: 'HOTEL_PARTNER', model: Partner, aliases: ['PARTNER', 'HOTELPARTNER'] },
    { ownerType: 'HOTEL_ADMIN', model: Admin, aliases: ['HOTELADMIN'] },
];

export const registerHotelNotificationOwners = () => {
    for (const owner of HOTEL_OWNERS) {
        registerNotificationOwner({
            // Name the leaf inside the nested object, not the object itself.
            // Pointing both platforms at bare 'fcmTokens' made a save overwrite
            // the whole `{ app, web }` with one bare string, losing the other
            // platform's token. Mongoose updates only the named leaf.
            // 'app' is hotel's spelling of mobile — see readHotelTokens.
            webField: 'fcmTokens.web',
            mobileField: 'fcmTokens.app',
            selectFields: 'fcmTokens',
            readTokens: readHotelTokens,
            // Guests override all four (see readGuestTokens).
            ...owner,
        });
    }
};

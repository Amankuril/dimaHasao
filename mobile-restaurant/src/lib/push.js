import { useEffect } from 'react';
import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import { FCM_TOKEN_KEY, restaurantAPI } from '../api/restaurant';
import { localStore } from './storage';
import { navigateTo } from './webRouter';

/*
 * Push for the restaurant app, standing in for the slice of
 * Food/utils/firebaseMessaging.js the restaurant pages call. The token is the
 * device's own FCM token (google-services.json), saved with platform
 * "mobile" exactly as the old wrapper did, and sent back with logout.
 */

// The backend addresses its Android notifications to this channel id.
const CHANNEL_ID = 'default';
// New orders and table bookings: rings with the bundled alert tone (res/raw, from the
// expo-notifications "sounds" in app.json) even when the app is closed. The backend sends
// these pushes to this id (firebase.service.js RING_CHANNELS). A channel's sound is fixed
// once created, so a new id rather than reusing an old one.
export const ORDER_ALERT_CHANNEL_ID = 'restaurant_orders_v2';
const RINGING_TYPES = new Set(['new_order', 'new_dining_booking']);

// With the app open, the socket already rings in-app and shows the order/booking popup;
// letting the push sound as well rang twice.
Notifications.setNotificationHandler({
  handleNotification: async (notification) => {
    const request = notification?.request;
    const data = { ...(request?.trigger?.remoteMessage?.data || {}), ...(request?.content?.data || {}) };
    if (RINGING_TYPES.has(String(data.type || ''))) {
      return { shouldShowBanner: false, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false };
    }
    return { shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false };
  },
});

const withTimeout = (promise, ms, fallback) => Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve(fallback), ms))]);

/** The device token if notifications are allowed (asks once, at sign-in), else ''. Never throws. */
async function getDeviceToken() {
  if (Platform.OS !== 'android') return '';
  try {
    await Notifications.setNotificationChannelAsync(CHANNEL_ID, { name: 'Orders and updates', importance: Notifications.AndroidImportance.MAX, sound: 'default' });
    await Notifications.setNotificationChannelAsync(ORDER_ALERT_CHANNEL_ID, {
      name: 'New orders and table bookings',
      importance: Notifications.AndroidImportance.MAX,
      sound: 'restaurant_alert.mp3',
      vibrationPattern: [0, 400, 200, 400, 200, 400],
      enableVibration: true,
      bypassDnd: true,
      lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
      audioAttributes: { usage: Notifications.AndroidAudioUsage.ALARM, contentType: Notifications.AndroidAudioContentType.SONIFICATION },
    });
    let perm = await Notifications.getPermissionsAsync();
    if (!perm.granted && perm.canAskAgain !== false) perm = await Notifications.requestPermissionsAsync();
    if (!perm.granted) return '';
    const device = await Notifications.getDevicePushTokenAsync();
    const token = String(device?.data || '').trim();
    return token.length >= 20 ? token : '';
  } catch {
    return '';
  }
}

/** Web: collectFcmTokenFast(module). Resolves quickly so sign-in is never held up by push. */
export async function collectFcmTokenFast() {
  const fcmToken = await withTimeout(getDeviceToken(), 6000, '');
  return { fcmToken, platform: 'mobile' };
}

export const collectFcmTokenForSignup = collectFcmTokenFast;

/** Web: persistModuleFcmToken(module, { fcmToken }). Saves the token for the signed-in restaurant. */
export async function persistModuleFcmToken(_module, { fcmToken } = {}) {
  const token = String(fcmToken || (await getDeviceToken()) || '').trim();
  if (!token) return false;
  // The server can drop a token on its own (a logout anywhere, a failed send), and a plain
  // "already saved" cache then never sent it again: re-confirm it at most once a day.
  if (localStore.getItem(FCM_TOKEN_KEY) === token && Date.now() - Number(localStore.getItem(`${FCM_TOKEN_KEY}_at`) || 0) < 86400000) return true;
  await restaurantAPI.saveFcmToken(token, 'mobile');
  localStore.setItem(FCM_TOKEN_KEY, token);
  localStore.setItem(`${FCM_TOKEN_KEY}_at`, String(Date.now()));
  return true;
}

/** Web: syncPendingPartnerFcmQuick(). Best effort. */
export const syncPendingPartnerFcmQuick = () => persistModuleFcmToken('restaurant').catch(() => false);

/** The web cleared a signup-only token cache; the device token needs no such step. */
export const clearOnboardingFcmLocalState = () => {};

const linkOf = (response) => {
  const request = response?.notification?.request;
  const data = { ...(request?.trigger?.remoteMessage?.data || {}), ...(request?.content?.data || {}) };
  let link = String(data.link || data.url || '').trim();
  // The backend still writes web-era links (/restaurant/orders/:id); the app's routes live under /food.
  if (link.startsWith('/restaurant/')) link = `/food${link}`;
  if (!link && data.type === 'new_dining_booking') link = '/food/restaurant/reservations';
  return link.startsWith('/') && link !== '/' ? link : '';
};

/** Mounted once in the root layout: keeps the token saved while signed in and opens a tapped notification's link. */
export function usePushNotifications(isSignedIn) {
  useEffect(() => {
    if (!isSignedIn || Platform.OS !== 'android') return undefined;
    persistModuleFcmToken('restaurant').catch(() => {});
    const tokenSub = Notifications.addPushTokenListener((device) => {
      persistModuleFcmToken('restaurant', { fcmToken: device?.data }).catch(() => {});
    });
    const tapSub = Notifications.addNotificationResponseReceivedListener((response) => {
      const link = linkOf(response);
      // Restaurant links only; anything else just opens the app.
      if (link.includes('/restaurant')) navigateTo(link);
    });
    return () => {
      tokenSub.remove();
      tapSub.remove();
    };
  }, [isSignedIn]);
}

/** Web: true inside the old wrapper, where the native side raised the OS notification itself. */
export const isNativeAppWebView = () => false;

/** Web: de-duplicates a notification the service worker already showed. Nothing else shows one here. */
export const shouldSkipDuplicateOsNotification = () => false;

const HOTEL_FCM_TOKEN_KEY = 'fcm_registered_token_hotel';

/** Saves the device token against the signed-in hotel partner (the hotel half of a partner sign-in). */
async function persistHotelFcmToken(fcmToken) {
  const token = String(fcmToken || (await getDeviceToken()) || '').trim();
  if (!token) return false;
  if (localStore.getItem(HOTEL_FCM_TOKEN_KEY) === token && Date.now() - Number(localStore.getItem(`${HOTEL_FCM_TOKEN_KEY}_at`) || 0) < 86400000) return true;
  // Lazy: hotel's client pulls in the hotel session, which the restaurant-only paths here never need.
  const { hotelApi } = await import('../hotel/services/api');
  await hotelApi.put('/users/fcm-token', { fcmToken: token, platform: 'app' });
  localStore.setItem(HOTEL_FCM_TOKEN_KEY, token);
  localStore.setItem(`${HOTEL_FCM_TOKEN_KEY}_at`, String(Date.now()));
  return true;
}
// Cleared with the hotel session (AuthContext HOTEL_LOCAL_KEYS), so the next partner saves it again.

/*
 * Hotel partners only saved their push token when the hotel dashboard screen
 * mounted, and never on a token refresh (usePushNotifications runs for the
 * restaurant session only). A stale or missing token meant no booking push at
 * all; partners found new bookings only when they next opened the app.
 * Mounted in HotelShell, which stays mounted while the partner app runs.
 */
export function useHotelPushNotifications(isSignedIn) {
  useEffect(() => {
    if (!isSignedIn || Platform.OS !== 'android') return undefined;
    persistHotelFcmToken().catch(() => {});
    const tokenSub = Notifications.addPushTokenListener((device) => {
      localStore.removeItem(HOTEL_FCM_TOKEN_KEY);
      persistHotelFcmToken(device?.data).catch(() => {});
    });
    const tapSub = Notifications.addNotificationResponseReceivedListener((response) => {
      const request = response?.notification?.request;
      const data = { ...(request?.trigger?.remoteMessage?.data || {}), ...(request?.content?.data || {}) };
      if (data.type !== 'new_booking' && data.type !== 'booking') return;
      // Data values arrive JSON-stringified, so an ObjectId comes wrapped in quotes.
      const id = String(data.bookingId || '').replace(/"/g, '').trim();
      navigateTo(id ? `/hotel/partner/bookings/${id}` : '/hotel/partner/bookings');
    });
    return () => {
      tokenSub.remove();
      tapSub.remove();
    };
  }, [isSignedIn]);
}

import { useEffect } from 'react';
import { AppState, Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import { authAPI } from '../api/food';
import { localStore } from './storage';
import { navigateTo } from './webRouter';
import { dispatchNotificationInboxRefresh } from '../food/hooks/useNotificationInbox';

/*
 * Push registration. The web app registers an FCM token after login and saves
 * it with POST /fcm-tokens/mobile/save (platform "mobile" is what the old
 * wrapper app sent); logout sends the same token back so the server drops it.
 * Here the token is the device's own FCM token, issued through
 * google-services.json.
 */

// AuthContext reads this key on logout and clears it with the session.
const TOKEN_KEY = 'fcm_registered_token_user';
// The backend addresses its Android notifications to this channel id.
const CHANNEL_ID = 'default';

Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
});

let inFlight = null;

// When the token was last confirmed with the server (its own key: AuthContext sends TOKEN_KEY's value on logout).
const SAVED_AT_KEY = 'fcm_registered_token_user_at';
const RESAVE_AFTER_MS = 24 * 60 * 60 * 1000;

async function saveToken(token) {
  const value = String(token || '').trim();
  if (value.length < 20) return;
  // The server can drop a token on its own (a logout anywhere pulls it from every account; a failed
  // send prunes it), and this cache then stopped the app from ever saving it again, so broadcasts
  // and order updates never reached the phone. Re-confirm once a day; the server side is idempotent.
  const savedAt = Number(localStore.getItem(SAVED_AT_KEY) || 0);
  if (localStore.getItem(TOKEN_KEY) === value && Date.now() - savedAt < RESAVE_AFTER_MS) return;
  await authAPI.saveLoginFcmToken(value, 'mobile');
  localStore.setItem(TOKEN_KEY, value);
  localStore.setItem(SAVED_AT_KEY, String(Date.now()));
}

/** Asks for the notification permission (first signed-in launch) and saves the device token. Never throws. */
export function registerForPush() {
  if (Platform.OS !== 'android') return Promise.resolve();
  if (inFlight) return inFlight;
  inFlight = (async () => {
    try {
      await Notifications.setNotificationChannelAsync(CHANNEL_ID, { name: 'Notifications', importance: Notifications.AndroidImportance.HIGH });
      let perm = await Notifications.getPermissionsAsync();
      if (!perm.granted && perm.canAskAgain !== false) perm = await Notifications.requestPermissionsAsync();
      if (!perm.granted) return;
      const device = await Notifications.getDevicePushTokenAsync();
      await saveToken(device?.data);
    } catch {
      // No Play services, no network, or the save failed: the next signed-in launch tries again.
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}

const linkOf = (response) => {
  const data = response?.notification?.request?.content?.data || {};
  const link = String(data.link || data.url || '').trim();
  return link.startsWith('/') && link !== '/' ? link : '';
};

/** Mounted once in the root layout: registers while a user is signed in and opens a tapped notification's link. */
export function usePushNotifications(isSignedIn) {
  useEffect(() => {
    if (!isSignedIn || Platform.OS !== 'android') return undefined;
    registerForPush();
    const tokenSub = Notifications.addPushTokenListener((device) => {
      saveToken(device?.data).catch(() => {});
    });
    const tapSub = Notifications.addNotificationResponseReceivedListener((response) => {
      const link = linkOf(response);
      if (link) navigateTo(link);
    });
    // The bell and drawer read a cached inbox (60 s); nothing refreshed it when a
    // notification arrived or the app came back, so they stayed stale (#124).
    const receivedSub = Notifications.addNotificationReceivedListener(() => dispatchNotificationInboxRefresh());
    const appStateSub = AppState.addEventListener('change', (next) => {
      if (next === 'active') {
        dispatchNotificationInboxRefresh();
        registerForPush(); // re-confirms the token at most once a day (see saveToken)
      }
    });
    return () => {
      tokenSub.remove();
      tapSub.remove();
      receivedSub.remove();
      appStateSub.remove();
    };
  }, [isSignedIn]);
}

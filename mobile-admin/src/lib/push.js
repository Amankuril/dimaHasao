import { useEffect } from 'react';
import { AppState, Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import api from '../api/client';
import { localStore } from './storage';
import { navigateTo } from './webRouter';

/*
 * Admin push (SOS alerts, new registrations, security alerts). The admin APK
 * had no Firebase app and never registered a device token, so every admin
 * push went only to admins with the web panel open in a browser.
 *
 * The token is kept under the key AuthContext already sends to the logout call,
 * so signing out removes it from the server.
 */
const TOKEN_KEY = 'fcm_web_registered_token_admin';
const SAVED_AT_KEY = 'fcm_registered_token_admin_at';
const RESAVE_AFTER_MS = 24 * 60 * 60 * 1000;
// The backend addresses non-ringing notifications to this channel id.
const CHANNEL_ID = 'default';

Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
});

let inFlight = null;

async function saveToken(token) {
  const value = String(token || '').trim();
  if (value.length < 20) return;
  // Re-confirm once a day: the server drops tokens on its own (logout elsewhere, failed sends).
  const savedAt = Number(localStore.getItem(SAVED_AT_KEY) || 0);
  if (localStore.getItem(TOKEN_KEY) === value && Date.now() - savedAt < RESAVE_AFTER_MS) return;
  // No `platform` in the body: /mobile/save refuses it on servers before the fix.
  await api.post('/fcm-tokens/mobile/save', { token: value });
  localStore.setItem(TOKEN_KEY, value);
  localStore.setItem(SAVED_AT_KEY, String(Date.now()));
}

/** Asks for the notification permission and saves the device token. Never throws. */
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
      // No Play services, no network, or the save failed: the next launch or foreground tries again.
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

/** Mounted once in the root layout: registers while an admin is signed in and opens a tapped notification's link. */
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
    const appStateSub = AppState.addEventListener('change', (next) => {
      if (next === 'active') registerForPush();
    });
    return () => {
      tokenSub.remove();
      tapSub.remove();
      appStateSub.remove();
    };
  }, [isSignedIn]);
}

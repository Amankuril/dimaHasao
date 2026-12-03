import { useEffect } from 'react';
import { Alert, AppState, Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';
import * as SecureStore from 'expo-secure-store';
import IncomingAlert from '../../modules/incoming-alert';
import { API_URL } from '../api/client';
import taxiApi from '../driver/api/client';
import { localStore } from '../lib/storage';
import { navigateTo } from '../lib/webRouter';

/*
 * Incoming ride request while the app is closed or in the background.
 *
 * The server sends popup-capable builds a data-only push (type ride_request, popup "1"); this task
 * wakes on it and shows the native incoming-request popup: full screen over the lock screen, a
 * heads-up card with Accept / Reject otherwise, the ride ring looping until it is answered or the
 * request expires. Reject is sent by native code without opening the app; Accept opens the app and
 * useIncomingRideActions accepts the ride and opens the trip.
 *
 * Must be imported from the entry file (index.js) so the task exists when Android wakes a closed app.
 */
export const INCOMING_RIDE_TASK = 'driver-incoming-ride-request';
const REQUEST_CHANNEL_ID = 'ride_requests_v2';
const DRIVER_TOKEN_KEY = 'driver_accessToken';

const readMessageData = (payload) => {
  const raw = payload?.data ?? payload ?? {};
  if (typeof raw?.dataString === 'string') {
    try {
      return JSON.parse(raw.dataString) || {};
    } catch {
      return {};
    }
  }
  return raw?.data && typeof raw.data === 'object' ? raw.data : raw;
};

const money = (value) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? `₹${Math.round(n)}` : '';
};

export const showIncomingRidePopup = async (data) => {
  if (!IncomingAlert || !data?.rideId) return;
  const expiresAt = Date.parse(data.requestExpiresAt || '');
  const timeoutMs = Number.isFinite(expiresAt)
    ? expiresAt - Date.now()
    : (Number(data.expiresInSeconds) || 30) * 1000;
  if (timeoutMs < 3000) return; // already expired by the time it arrived

  const km = Number(data.distanceMeters) > 0 ? `${(Number(data.distanceMeters) / 1000).toFixed(1)} km` : '';
  const mins = Number(data.durationMinutes) > 0 ? `${Math.round(Number(data.durationMinutes))} min` : '';
  const pay = String(data.paymentMethod || '').toLowerCase() === 'cash' ? 'Cash' : data.paymentMethod ? 'Online' : '';
  const pickup = data.pickupAddress || 'Pickup nearby';
  const drop = data.dropAddress || '';
  const token = await SecureStore.getItemAsync(DRIVER_TOKEN_KEY).catch(() => null);

  IncomingAlert.show({
    id: `ride:${data.rideId}`,
    channelId: REQUEST_CHANNEL_ID,
    title: ['New ride request', money(data.fare)].filter(Boolean).join(' · '),
    text: pickup,
    // The themed card's fields (modules/incoming-alert layouts).
    label: 'New ride request',
    amount: money(data.fare) || 'New ride',
    pickup,
    drop,
    meta: [km, mins, pay].filter(Boolean).join(' · '),
    timeoutMs,
    acceptLabel: 'Accept',
    rejectLabel: 'Reject',
    rejectUrl: token ? `${API_URL}/taxi/drivers/rides/${encodeURIComponent(data.rideId)}/reject` : '',
    rejectMethod: 'POST',
    authorization: token ? `Bearer ${token}` : '',
    data: { type: 'ride_request', rideId: String(data.rideId) },
  });
};

if (Platform.OS === 'android' && IncomingAlert) {
  TaskManager.defineTask(INCOMING_RIDE_TASK, async ({ data: payload, error }) => {
    if (error) return;
    const data = readMessageData(payload);
    if (String(data?.popup) !== '1' || String(data?.type) !== 'ride_request') return;
    // Open in front of the driver: the in-app request popup and its ring already handle it.
    if (AppState.currentState === 'active') return;
    await showIncomingRidePopup(data).catch(() => {});
  });
}

/** Registers the task with expo-notifications (persists; safe to call on every launch). */
export const registerIncomingRideTask = () => {
  if (Platform.OS !== 'android' || !IncomingAlert) return;
  Notifications.registerTaskAsync(INCOMING_RIDE_TASK).catch(() => {});
};

/** True on builds that carry the native popup (the server then sends ride requests data-only). */
export const supportsIncomingPopup = () => Platform.OS === 'android' && Boolean(IncomingAlert);

const acceptFromPopup = async (rideId) => {
  try {
    await taxiApi.post(`/drivers/rides/${encodeURIComponent(rideId)}/accept`, {});
    navigateTo('/taxi/driver/active-trip', { replace: true, state: { rideId } });
  } catch (error) {
    navigateTo('/taxi/driver/home', { replace: true });
    Alert.alert('Ride not available', error?.response?.data?.message || error?.message || 'Another driver took this ride, or it was cancelled.');
  } finally {
    IncomingAlert?.releaseLockScreen?.();
  }
};

const handleAction = (event) => {
  const action = event?.action;
  const rideId = event?.data?.rideId;
  if (!action || !rideId) return;
  IncomingAlert?.cancelAll?.();
  if (action === 'accept') {
    acceptFromPopup(rideId);
    return;
  }
  // "open" (full screen on a locked phone, or a tap on the card): Home replays the request popup.
  navigateTo('/taxi/driver/home', { replace: true });
  setTimeout(() => IncomingAlert?.releaseLockScreen?.(), 60000);
};

/** Mounted once while signed in: runs Accept / open from the popup, and clears popups once the app is in front. */
export function useIncomingRideActions(isSignedIn) {
  useEffect(() => {
    if (!isSignedIn || !IncomingAlert) return undefined;
    registerIncomingRideTask();
    handleAction(IncomingAlert.getLaunchAction?.());
    const sub = IncomingAlert.addListener?.('onAction', handleAction);
    const appSub = AppState.addEventListener('change', (next) => {
      // In front, the socket request popup takes over: drop the native one so it does not ring twice.
      if (next === 'active') IncomingAlert.cancelAll?.();
    });
    return () => {
      sub?.remove?.();
      appSub.remove();
    };
  }, [isSignedIn]);
}

const SETUP_PROMPT_KEY = 'incoming_popup_setup_prompted_at';

/**
 * When the driver goes online: make sure requests can reach them with the app closed. Asks at most
 * once a day, and only for what is missing (full-screen permission on Android 14+, battery saver).
 */
export function promptIncomingPopupSetup() {
  if (!IncomingAlert) return;
  const last = Number(localStore.getItem(SETUP_PROMPT_KEY) || 0);
  if (Date.now() - last < 24 * 60 * 60 * 1000) return;
  const needsFullScreen = IncomingAlert.canUseFullScreenIntent?.() === false;
  const needsBattery = IncomingAlert.isIgnoringBatteryOptimizations?.() === false;
  if (!needsFullScreen && !needsBattery) return;
  localStore.setItem(SETUP_PROMPT_KEY, String(Date.now()));
  if (needsFullScreen) {
    Alert.alert(
      'Show ride requests on the lock screen',
      'Allow full-screen notifications so a new ride request appears even when your phone is locked.',
      [
        { text: 'Later', style: 'cancel' },
        { text: 'Allow', onPress: () => IncomingAlert.openFullScreenIntentSettings?.() },
      ],
    );
    return;
  }
  Alert.alert(
    'Keep ride requests coming',
    'Set battery usage for this app to "Unrestricted" (and allow Autostart if your phone has it) so requests reach you when the app is closed.',
    [
      { text: 'Later', style: 'cancel' },
      { text: 'Open settings', onPress: () => IncomingAlert.openBatteryOptimizationSettings?.() },
    ],
  );
}

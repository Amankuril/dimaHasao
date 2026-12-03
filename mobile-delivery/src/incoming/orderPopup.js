import { useEffect, useRef } from 'react';
import { AppState, Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';
import * as SecureStore from 'expo-secure-store';
import { router } from 'expo-router';
import IncomingAlert from '../../modules/incoming-alert';
import { API_URL } from '../api/client';
import { localStore } from '../lib/storage';
import { useOrderManager } from '../delivery/hooks/useOrderManager';
import { useDeliveryStore } from '../delivery/store/useDeliveryStore';

/*
 * Incoming order offer while the app is closed or in the background.
 *
 * The server sends popup-capable builds a data-only push (type new_order, popup "1"); this task
 * wakes on it and shows the native incoming-order popup: full screen over the lock screen, a
 * heads-up card with Accept / Reject otherwise, the order ring looping until answered or expired.
 * Reject is sent by native code without opening the app; Accept opens the app and
 * useIncomingOrderActions accepts the order the same way the Orders tab does.
 *
 * Must be imported from the entry file (index.js) so the task exists when Android wakes a closed app.
 */
export const INCOMING_ORDER_TASK = 'delivery-incoming-order';
const ORDER_CHANNEL_ID = 'delivery_orders_v2';
const ACCESS_TOKEN_KEY = 'delivery_accessToken';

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

export const showIncomingOrderPopup = async (data) => {
  const orderMongoId = data?.orderMongoId;
  if (!IncomingAlert || !orderMongoId) return;
  const timeoutMs = (Number(data.expiresInSeconds) || 60) * 1000;
  const earning = Number(data.earning) > 0 ? `Earn ₹${Math.round(Number(data.earning))}` : '';
  const distance = data.pickupDistanceKm ? `${data.pickupDistanceKm} km to pickup` : '';
  const pay = String(data.paymentMethod || '').toLowerCase() === 'cash' ? 'Cash order' : '';
  const restaurant = data.restaurantName || 'Restaurant nearby';
  const token = await SecureStore.getItemAsync(ACCESS_TOKEN_KEY).catch(() => null);

  IncomingAlert.show({
    id: `order:${orderMongoId}`,
    channelId: ORDER_CHANNEL_ID,
    title: ['New order', earning].filter(Boolean).join(' · '),
    text: [restaurant, distance].filter(Boolean).join(' · '),
    // The themed card's fields (modules/incoming-alert layouts).
    label: 'New delivery order',
    amount: earning || 'New order',
    pickup: restaurant,
    drop: data.dropArea || '',
    meta: [distance, pay, data.orderId ? `#${data.orderId}` : ''].filter(Boolean).join(' · '),
    timeoutMs,
    acceptLabel: 'Accept',
    rejectLabel: 'Reject',
    // POST alias of the reject route: native code cannot send PATCH.
    rejectUrl: token ? `${API_URL}/food/delivery/orders/${encodeURIComponent(orderMongoId)}/reject` : '',
    rejectMethod: 'POST',
    authorization: token ? `Bearer ${token}` : '',
    data: { type: 'new_order', orderMongoId: String(orderMongoId), orderId: String(data.orderId || '') },
  });
};

if (Platform.OS === 'android' && IncomingAlert) {
  TaskManager.defineTask(INCOMING_ORDER_TASK, async ({ data: payload, error }) => {
    if (error) return;
    const data = readMessageData(payload);
    if (String(data?.popup) !== '1' || String(data?.type) !== 'new_order') return;
    // Open in front of the rider: the in-app offer card and its ring already handle it.
    if (AppState.currentState === 'active') return;
    await showIncomingOrderPopup(data).catch(() => {});
  });
}

/** Registers the task with expo-notifications (persists; safe to call on every launch). */
export const registerIncomingOrderTask = () => {
  if (Platform.OS !== 'android' || !IncomingAlert) return;
  Notifications.registerTaskAsync(INCOMING_ORDER_TASK).catch(() => {});
};

/** True on builds that carry the native popup (the server then sends order offers data-only). */
export const supportsIncomingPopup = () => Platform.OS === 'android' && Boolean(IncomingAlert);

/** Mounted once in the signed-in shell: runs Accept / open from the popup, clears popups once the app is in front. */
export function useIncomingOrderActions() {
  const { acceptOrder } = useOrderManager();
  const acceptRef = useRef(acceptOrder);
  acceptRef.current = acceptOrder;

  useEffect(() => {
    if (!IncomingAlert) return undefined;
    registerIncomingOrderTask();

    const handle = async (event) => {
      const action = event?.action;
      const orderMongoId = event?.data?.orderMongoId;
      if (!action || !orderMongoId) return;
      IncomingAlert.cancelAll?.();
      if (action !== 'accept') {
        // "open": the Orders tab recovers the open offer and shows it with its slider.
        router.navigate('/food/delivery/orders');
        setTimeout(() => IncomingAlert.releaseLockScreen?.(), 60000);
        return;
      }
      const firstOrder = useDeliveryStore.getState().acceptedOrders.length === 0;
      try {
        await acceptRef.current({ _id: orderMongoId, orderMongoId, orderId: event.data.orderId || orderMongoId });
        if (firstOrder) {
          useDeliveryStore.getState().setFocusedOrder(orderMongoId);
          router.navigate('/food/delivery');
        } else {
          router.navigate('/food/delivery/orders');
        }
      } catch {
        // acceptOrder already told the rider why (taken, cash limit, …).
        router.navigate('/food/delivery/orders');
      } finally {
        IncomingAlert.releaseLockScreen?.();
      }
    };

    handle(IncomingAlert.getLaunchAction?.());
    const sub = IncomingAlert.addListener?.('onAction', handle);
    const appSub = AppState.addEventListener('change', (next) => {
      // In front, the in-app offer takes over: drop the native popup so it does not ring twice.
      if (next === 'active') IncomingAlert.cancelAll?.();
    });
    return () => {
      sub?.remove?.();
      appSub.remove();
    };
  }, []);
}

const SETUP_PROMPT_KEY = 'incoming_popup_setup_prompted_at';

/** When going online: ask (at most daily) for what a closed app needs to show offers. Returns a message or ''. */
export function incomingPopupSetupNeed() {
  if (!IncomingAlert) return null;
  const last = Number(localStore.getItem(SETUP_PROMPT_KEY) || 0);
  if (Date.now() - last < 24 * 60 * 60 * 1000) return null;
  const needsFullScreen = IncomingAlert.canUseFullScreenIntent?.() === false;
  const needsBattery = IncomingAlert.isIgnoringBatteryOptimizations?.() === false;
  if (!needsFullScreen && !needsBattery) return null;
  localStore.setItem(SETUP_PROMPT_KEY, String(Date.now()));
  return needsFullScreen
    ? {
        title: 'Show orders on the lock screen',
        message: 'Allow full-screen notifications so a new order appears even when your phone is locked.',
        open: () => IncomingAlert.openFullScreenIntentSettings?.(),
      }
    : {
        title: 'Keep orders coming',
        message: 'Set battery usage for this app to "Unrestricted" (and allow Autostart if your phone has it) so orders reach you when the app is closed.',
        open: () => IncomingAlert.openBatteryOptimizationSettings?.(),
      };
}

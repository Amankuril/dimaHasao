import { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, AppState, PanResponder, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import * as Notifications from 'expo-notifications';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { usePathname } from 'expo-router';
import { ArrowLeftRight } from 'lucide-react-native';
import { useAuth } from '../../context/AuthContext';
import { fetchPartnerProfiles } from '../../api/partner';
import { localStore } from '../../lib/storage';
import { useNavigate } from '../../lib/webRouter';
import { WORKSPACE, WORKSPACE_HOME, hasBothProfiles, hasHotelProfile, hasRestaurantProfile, setActiveWorkspace } from '../utils/partnerSession';
import { color } from '../../theme';

/*
 * Port of Frontend/src/shared/partner/PartnerWorkspaceSwitcher.jsx.
 *
 * Hop between the two businesses one partner runs. A floating circle in the
 * bottom corner (no layout cost) that can be dragged out of the way. Tap to
 * switch, drag to move; a drag only counts past DRAG_THRESHOLD. Renders only
 * for partners who hold both a restaurant and a hotel session, and never on a
 * single-purpose flow (sign-in, onboarding, wizards).
 */
const FLOW_SCREENS = ['/login', '/otp', '/signup', '/forgot-password', '/pending-verification', '/onboarding', '/add-hotel', '/partner/join', '/under-review'];
const isFlowScreen = (pathname = '') => FLOW_SCREENS.some((fragment) => String(pathname).includes(fragment));

const POSITION_KEY = 'partner_switcher_position';
// Set once the partner has seen (or used) the "switch dashboards" tip.
const HINT_SEEN_KEY = 'partner_switcher_hint_seen';
const SIZE = 56;
const DRAG_THRESHOLD = 6;
const EDGE_MARGIN = 12;
// Clear of the bottom nav AND the action bars above it (Inventory's "+ Add"
// / "Menu" sat right under the button at 96).
const DEFAULT_BOTTOM_GAP = 176;

const readStoredPosition = () => {
  try {
    const parsed = JSON.parse(localStore.getItem(POSITION_KEY) || 'null');
    return typeof parsed?.x === 'number' && typeof parsed?.y === 'number' ? parsed : null;
  } catch {
    return null;
  }
};

export default function PartnerWorkspaceSwitcher() {
  const navigate = useNavigate();
  const pathname = usePathname();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  // Both halves of the session, AND both approved: a business still under review has no panel to switch to.
  const { user, hotelUser, updateUser, updateHotelUser, signedInRestaurant, signedInHotel } = useAuth();
  const both = hasBothProfiles({ restaurant: user, hotel: hotelUser });
  const show = both && !isFlowScreen(pathname);

  /*
   * A partner holding both sessions with one business still under review gets no switcher. Re-read the
   * approvals when the app comes back to the foreground (and once on mount), so the switcher appears once
   * the admin approves, without signing in again.
   */
  const awaitingApproval = signedInRestaurant && signedInHotel && hasRestaurantProfile() && hasHotelProfile() && !both;
  useEffect(() => {
    if (!awaitingApproval) return undefined;
    let alive = true;
    const refresh = async () => {
      try {
        const data = await fetchPartnerProfiles();
        if (!alive) return;
        if (data?.restaurant?.status) updateUser({ status: data.restaurant.status });
        if (data?.hotel) updateHotelUser({ partnerApprovalStatus: data.hotel.partnerApprovalStatus, onboardingComplete: data.hotel.onboardingComplete });
      } catch {
        // keep the last known approvals
      }
    };
    refresh();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') refresh();
    });
    // While the app stays open: a slow poll, plus an immediate re-read when an
    // approval push lands, so the second dashboard appears without signing in again.
    const timer = setInterval(refresh, 30000);
    const pushSub = Notifications.addNotificationReceivedListener((n) => {
      const type = String(n?.request?.content?.data?.type || n?.request?.trigger?.remoteMessage?.data?.type || '');
      if (/approved|approval/i.test(type)) refresh();
    });
    return () => {
      alive = false;
      sub.remove();
      clearInterval(timer);
      pushSub.remove();
    };
  }, [awaitingApproval, updateUser, updateHotelUser]);

  // One-time tip the first time the button shows: what it is and that it switches dashboards.
  const [hintVisible, setHintVisible] = useState(false);
  useEffect(() => {
    if (!show) return undefined;
    if (localStore.getItem(HINT_SEEN_KEY) === '1') return undefined;
    const t = setTimeout(() => setHintVisible(true), 600);
    return () => clearTimeout(t);
  }, [show]);
  const dismissHint = () => {
    setHintVisible(false);
    localStore.setItem(HINT_SEEN_KEY, '1');
  };
  const [btnPos, setBtnPos] = useState(null);

  const clamp = (x, y) => ({
    x: Math.min(Math.max(x, EDGE_MARGIN), width - SIZE - EDGE_MARGIN),
    y: Math.min(Math.max(y, EDGE_MARGIN + insets.top), height - SIZE - EDGE_MARGIN - insets.bottom),
  });

  const pos = useRef(new Animated.ValueXY({ x: -200, y: -200 })).current;
  const current = useRef({ x: 0, y: 0 });
  const start = useRef({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const placed = useRef(false);

  // Place it once: stored spot, else bottom right clear of the bottom navs.
  useEffect(() => {
    if (!show || placed.current) return;
    const spot = readStoredPosition() || { x: width - SIZE - EDGE_MARGIN, y: height - SIZE - DEFAULT_BOTTOM_GAP - insets.bottom };
    const next = clamp(spot.x, spot.y);
    current.current = next;
    pos.setValue(next);
    setBtnPos(next);
    placed.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [show]);

  const active = pathname.startsWith('/hotel') ? WORKSPACE.HOTEL : WORKSPACE.RESTAURANT;
  const target = active === WORKSPACE.HOTEL ? WORKSPACE.RESTAURANT : WORKSPACE.HOTEL;
  const label = target === WORKSPACE.HOTEL ? 'Switch to Hotel' : 'Switch to Restaurant';

  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderGrant: () => {
          start.current = { ...current.current };
        },
        onPanResponderMove: (_, g) => {
          if (Math.hypot(g.dx, g.dy) < DRAG_THRESHOLD) return;
          setDragging(true);
          const next = clamp(start.current.x + g.dx, start.current.y + g.dy);
          current.current = next;
          pos.setValue(next);
        },
        onPanResponderRelease: (_, g) => {
          if (Math.hypot(g.dx, g.dy) < DRAG_THRESHOLD) {
            dismissHint();
            setActiveWorkspace(target);
            navigate(WORKSPACE_HOME[target]);
          } else {
            localStore.setItem(POSITION_KEY, JSON.stringify(current.current));
            setBtnPos({ ...current.current });
          }
          setDragging(false);
        },
        onPanResponderTerminate: () => setDragging(false),
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [target, width, height, insets.top, insets.bottom],
  );

  if (!show) return null;
  const hintWidth = Math.min(260, width - 2 * EDGE_MARGIN);
  return (
    <>
      {hintVisible && btnPos && !dragging ? (
        <Pressable
          onPress={dismissHint}
          accessibilityRole="button"
          accessibilityLabel={`Tip: ${label}. Tap the round button to move between your restaurant and hotel dashboards. Tap to dismiss.`}
          style={[
            styles.hint,
            {
              width: hintWidth,
              left: Math.min(Math.max(btnPos.x + SIZE - hintWidth, EDGE_MARGIN), width - hintWidth - EDGE_MARGIN),
              top: Math.max(btnPos.y - 96, EDGE_MARGIN + insets.top),
            },
          ]}
        >
          <Text style={styles.hintTitle}>Switch dashboards</Text>
          <Text style={styles.hintBody}>Tap this button to move between your restaurant and hotel. Drag it anywhere.</Text>
          <View style={styles.hintTail} />
        </Pressable>
      ) : null}
      <Animated.View
        {...responder.panHandlers}
        accessibilityRole="button"
        accessibilityLabel={`${label}. Drag to reposition.`}
        style={[styles.btn, { transform: [...pos.getTranslateTransform(), { scale: dragging ? 1.04 : 1 }] }]}
      >
        <ArrowLeftRight size={20} color={color.goldOnDark} strokeWidth={2.25} />
      </Animated.View>
    </>
  );
}

const styles = StyleSheet.create({
  hint: {
    position: 'absolute',
    zIndex: 1001,
    elevation: 13,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 12,
    backgroundColor: color.primaryDeep,
    borderWidth: 1,
    borderColor: color.gold,
  },
  hintTitle: { color: color.goldOnDark, fontSize: 14, fontFamily: 'Poppins_600SemiBold' },
  hintBody: { color: '#FFFFFF', fontSize: 13, lineHeight: 18, marginTop: 2, fontFamily: 'Poppins_400Regular' },
  hintTail: {
    position: 'absolute',
    bottom: -7,
    right: SIZE / 2 - 7,
    width: 14,
    height: 14,
    backgroundColor: color.primaryDeep,
    borderRightWidth: 1,
    borderBottomWidth: 1,
    borderColor: color.gold,
    transform: [{ rotate: '45deg' }],
  },
  btn: {
    position: 'absolute',
    left: 0,
    top: 0,
    width: SIZE,
    height: SIZE,
    borderRadius: SIZE / 2,
    backgroundColor: color.primaryDeep,
    borderWidth: 2,
    borderColor: color.gold,
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 12,
    zIndex: 1000,
    boxShadow: '0 10px 28px -8px rgba(6,28,14,0.35)',
  },
});

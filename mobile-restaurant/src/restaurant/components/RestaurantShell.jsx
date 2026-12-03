import { Redirect, Stack, usePathname } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { View } from 'react-native';
import { useAuth } from '../../context/AuthContext';
import { usePushNotifications } from '../../lib/push';
import { localStore } from '../../lib/storage';
import { setCurrentPath } from '../utils/alertPlatform';
import { HOTEL_HOME, hasHotelProfile, isHotelOpen } from '../utils/partnerSession';
import { color } from '../../theme';
import { foodFeatureForPath, useFoodFeatures } from '../../lib/foodFeatures';

/*
 * Web: Food/components/restaurant/RestaurantRouter.jsx. The routes that sit
 * outside <ProtectedRoute requiredRole="restaurant"> are listed here; every
 * other route sends a signed-out partner to the sign-in screen. (The
 * "Session Expired" toast the router raises on a failed refresh comes from
 * AuthContext, which owns the session.)
 */
const HOME = '/food/restaurant';
/** Web ProtectedRoute ALLOWED_BEFORE_APPROVAL: the stay can be set up while the restaurant is still pending (the "both" signup lands here). */
const ALLOWED_BEFORE_APPROVAL = ['add-hotel'];
const PUBLIC = new Set(['login', 'otp', 'signup', 'forgot-password', 'pending-verification', 'onboarding', 'privacy', 'terms', 'help-centre/support', 'help-content']);
/** Screens whose header is the green RestaurantNavbar run under the status bar; every other screen is white. */
const GREEN_HEADER = new Set(['', 'inventory', 'zone-setup']);

export default function RestaurantShell() {
  // `signedIn` is true for either half of a partner sign-in; this shell guards the restaurant half.
  const { signedInRestaurant: signedIn, signedInHotel, hotelUser, booting, user } = useAuth();
  const pathname = usePathname();
  usePushNotifications(!booting && signedIn);
  // Ported code that reads window.location.pathname asks alertPlatform for it.
  setCurrentPath(pathname);
  const foodFeatures = useFoodFeatures();
  if (booting) return null;
  /*
   * usePathname is the app-wide path, and this shell stays mounted under
   * screens outside it (/legal/terms opened from the sign-in screen). Judged
   * against that path it saw a signed-out visit to a guarded route, swapped
   * its stack for a redirect, and Back from Terms/Privacy hit the crash screen.
   * Paths that are not ours leave the stack exactly as it is.
   */
  const isOwnPath = pathname === HOME || pathname.startsWith(`${HOME}/`);
  if (!isOwnPath) {
    return (
      // Same element shape as the main return (status bar slot, then the stack) so the stack is not remounted.
      <View style={{ flex: 1, backgroundColor: color.bg }}>
        {null}
        <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: color.bg }, animation: 'fade', animationDuration: 120 }} />
      </View>
    );
  }
  const sub = pathname.replace(/\/+$/, '').slice(HOME.length + 1);
  const isPublic = PUBLIC.has(sub);
  // A hotel-only partner has no restaurant session: their panel is the hotel one (web: resolvePartnerHome).
  if (!signedIn && !isPublic && hasHotelProfile()) return <Redirect href="/hotel/partner/dashboard" />;
  if (!signedIn && !isPublic) return <Redirect href={`${HOME}/login`} />;

  // ProtectedRoute: a restaurant that is not approved yet (or was disabled) only sees the verification screen.
  if (signedIn && !isPublic) {
    const status = String(user?.status || '').toLowerCase();
    const allowedBeforeApproval = ALLOWED_BEFORE_APPROVAL.some((route) => sub === route || sub.startsWith(`${route}/`));
    /*
     * The restaurant home is where every "open the app" path lands. While the restaurant is still under
     * review, an approved hotel is the partner's working panel, so open that instead of the review screen.
     */
    if (sub === '' && status !== 'approved' && signedInHotel && isHotelOpen(hotelUser)) return <Redirect href={HOTEL_HOME} />;
    if ((status === 'pending' || status === 'rejected') && !allowedBeforeApproval) {
      localStore.setItem('restaurant_pendingStatus', status);
      localStore.setItem(
        'restaurant_pendingMessage',
        status === 'pending'
          ? 'Your restaurant registration is pending approval.'
          : user.rejectionReason
            ? `Your restaurant registration has been rejected. Reason: ${user.rejectionReason}`
            : 'Your restaurant registration has been rejected. Please contact support.',
      );
      return <Redirect href={`${HOME}/pending-verification`} />;
    }
    if (status === 'banned' || status === 'deleted') {
      localStore.setItem('restaurant_pendingStatus', 'banned');
      localStore.setItem('restaurant_pendingMessage', 'Your restaurant has been disabled. Reason: Disabled by admin');
      return <Redirect href={`${HOME}/pending-verification`} />;
    }
  }
  // Dining / takeaway switched off in Global admin -> Developer: their screens cannot be opened.
  const blockedFeature = sub.startsWith('reservations') ? 'dining' : foodFeatureForPath(sub);
  if (signedIn && blockedFeature && foodFeatures[blockedFeature] === false) return <Redirect href={HOME} />;
  return (
    <View style={{ flex: 1, backgroundColor: color.bg }}>
      {/* A screen that stays mounted under the stack keeps its own light bar; set it per route so a white screen never inherits it. */}
      {isPublic ? null : <StatusBar style={GREEN_HEADER.has(sub) ? 'light' : 'dark'} />}
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: color.bg }, animation: 'fade', animationDuration: 120 }} />
    </View>
  );
}

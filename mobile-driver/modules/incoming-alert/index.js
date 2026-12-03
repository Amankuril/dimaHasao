import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo';

/*
 * Incoming request popup (Android): an incoming-call style notification with Accept / Reject,
 * a ring that loops until it is answered or expires, and a full-screen launch over the lock screen.
 * Null on builds without the native module (web, an APK built before it), so callers can fall back.
 */
const native = Platform.OS === 'android' ? requireOptionalNativeModule('IncomingAlert') : null;

export const isIncomingAlertAvailable = () => Boolean(native);

export default native;

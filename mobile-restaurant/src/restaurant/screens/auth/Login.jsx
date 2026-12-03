import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, TextInput, View } from 'react-native';
import { Redirect } from 'expo-router';
import { Pencil } from 'lucide-react-native';
import AuthLegalLinks from '../../../components/AuthLegalLinks';
import { Press } from '../../../components/ui';
import { requestPartnerOtp, verifyPartnerOtp } from '../../../api/auth';
import { useAuth } from '../../../context/AuthContext';
import { events } from '../../../lib/events';
import { toast } from '../../../lib/notify';
import { collectFcmTokenFast, persistModuleFcmToken } from '../../../lib/push';
import { localStore, sessionStore } from '../../../lib/storage';
import { useLocation, useNavigate } from '../../../lib/webRouter';
import { color, radii, space, type } from '../../../theme';
import AuthShell, { AUTH, AuthTitle, authStyles } from '../../components/AuthShell';
import { checkOnboardingStatus, clearAllFilesFromDB, clearOnboardingFromLocalStorage, isRestaurantOnboardingComplete } from '../../utils/onboardingUtils';
import OnboardingChoice from '../../components/OnboardingChoice';
import { HOTEL_HOME, RESTAURANT_HOME, WORKSPACE, clearOnboardingIntent, getActiveWorkspace, isHotelOpen, resolvePartnerHome, setActiveWorkspace, storePartnerSession } from '../../utils/partnerSession';

const DEFAULT_COUNTRY_CODE = '+91';
const clean = (value) => String(value || '').replace(/\D/g, '');
const blockKey = (phone) => (clean(phone) ? `restaurant_block_expires_at_${clean(phone)}` : 'restaurant_block_expires_at');
const resendKey = (phone) => (clean(phone) ? `restaurant_resend_expires_at_${clean(phone)}` : 'restaurant_resend_expires_at');
const isBlockedMessage = (msg) => /blocked|too many attempts|try again after/i.test(msg);
const timer = (seconds) => `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
const setPendingPhone = (phone) => phone && localStore.setItem('restaurant_pendingPhone', String(phone));

/** Port of Food/pages/restaurant/auth/Login.jsx: the phone step at /food/restaurant/login, the code step at /food/restaurant/otp. */
export default function RestaurantLogin() {
  const navigate = useNavigate();
  const location = useLocation();
  const { signedInRestaurant, signedInHotel, hotelUser, user, booting } = useAuth();
  const isOtpStep = location.pathname.endsWith('/otp');

  const [phone, setPhone] = useState(() => sessionStore.getItem('restaurantLoginPhone') || '');
  const [loading, setLoading] = useState(false);
  const submitting = useRef(false);
  const [otp, setOtp] = useState(['', '', '', '']);
  const [otpError, setOtpError] = useState('');
  const [resendTimer, setResendTimer] = useState(0);
  const [blockTimer, setBlockTimer] = useState(0);
  const [authData, setAuthData] = useState(null);
  // A verified number that owns neither business picks what it is opening (web: signupToken).
  const [signupToken, setSignupToken] = useState('');
  const [contactInfo, setContactInfo] = useState('');
  const [focused, setFocused] = useState(false);
  const inputRefs = useRef([]);
  const hasSubmittedRef = useRef(false);
  const isSuccessRef = useRef(false);
  // A sign-in in progress navigates itself; the "already signed in" redirect must not race it.
  const [leaving, setLeaving] = useState(false);

  // A fresh visit to sign-in starts from a clean onboarding draft.
  useEffect(() => {
    clearOnboardingFromLocalStorage();
    clearAllFilesFromDB().catch(() => {});
  }, []);

  useEffect(() => {
    if (!isOtpStep) {
      setOtp(['', '', '', '']);
      setOtpError('');
      return;
    }
    const stored = sessionStore.getItem('restaurantAuthData');
    if (!stored) {
      navigate('/food/restaurant/login', { replace: true });
      return;
    }
    const data = JSON.parse(stored);
    setAuthData(data);
    const match = String(data.phone || '').match(/(\+\d+)\s*(.+)/);
    const formatted = match ? `${match[1]} ${clean(match[2])}` : data.phone || '';
    setContactInfo(formatted);

    const savedBlock = sessionStore.getItem(blockKey(formatted));
    if (savedBlock) {
      const remaining = Math.max(0, Math.floor((parseInt(savedBlock, 10) - Date.now()) / 1000));
      if (remaining > 0) setBlockTimer(remaining);
      else sessionStore.removeItem(blockKey(formatted));
    } else if (location.state?.initialBlockMins) {
      const seconds = Math.ceil(location.state.initialBlockMins * 60);
      setBlockTimer(seconds);
      sessionStore.setItem(blockKey(formatted), String(Date.now() + seconds * 1000));
    }

    const savedResend = sessionStore.getItem(resendKey(formatted));
    if (savedResend) {
      const remaining = Math.max(0, Math.floor((parseInt(savedResend, 10) - Date.now()) / 1000));
      if (remaining > 0) setResendTimer(remaining);
      else sessionStore.removeItem(resendKey(formatted));
    } else {
      setResendTimer(59);
      sessionStore.setItem(resendKey(formatted), String(Date.now() + 59 * 1000));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOtpStep]);

  useEffect(() => {
    if (resendTimer <= 0) return undefined;
    const id = setInterval(() => setResendTimer((prev) => (prev > 0 ? prev - 1 : 0)), 1000);
    return () => clearInterval(id);
  }, [resendTimer > 0]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (blockTimer <= 0) return undefined;
    const id = setInterval(() => setBlockTimer((prev) => (prev > 0 ? prev - 1 : 0)), 1000);
    return () => clearInterval(id);
  }, [blockTimer > 0]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!isOtpStep) return undefined;
    const id = setTimeout(() => inputRefs.current[0]?.focus(), 250);
    return () => clearTimeout(id);
  }, [isOtpStep]);

  /*
   * AuthRedirect module="restaurant": only a live restaurant session leaves the sign-in screen (a pending,
   * rejected or disabled restaurant goes to pending-verification, anything else to the restaurant home).
   * A hotel-only session stays here, exactly as on the web, so a partner who just logged out of the
   * restaurant half can sign in again.
   */
  if (!booting && signedInRestaurant && !leaving && !signupToken) {
    const status = String(user?.status || '').toLowerCase();
    const needsVerification = ['pending', 'rejected', 'banned', 'deleted'].includes(status);
    // A restaurant still under review must not hide an approved hotel behind its review screen.
    if (needsVerification && signedInHotel && isHotelOpen(hotelUser)) return <Redirect href={HOTEL_HOME} />;
    return <Redirect href={needsVerification ? `${RESTAURANT_HOME}/pending-verification` : RESTAURANT_HOME} />;
  }

  const validatePhone = (num) => {
    const digits = clean(num);
    return digits.length === 10 && ['6', '7', '8', '9'].includes(digits[0]);
  };

  const rememberAuthData = (fullPhone) => {
    sessionStore.setItem('restaurantAuthData', JSON.stringify({ method: 'phone', phone: fullPhone, isSignUp: false, module: 'restaurant' }));
    sessionStore.setItem('restaurantLoginPhone', phone);
  };

  const handleSendOTP = async () => {
    if (!validatePhone(phone)) {
      toast.error('Please enter a valid 10-digit mobile number');
      return;
    }
    if (submitting.current) return;
    submitting.current = true;
    setLoading(true);
    const fullPhone = `${DEFAULT_COUNTRY_CODE} ${phone}`.trim();
    try {
      await requestPartnerOtp(fullPhone);
      rememberAuthData(fullPhone);
      navigate('/food/restaurant/otp');
    } catch (apiErr) {
      const msg = apiErr?.response?.data?.error || apiErr?.response?.data?.message || apiErr?.message || 'Failed to send OTP.';
      if (isBlockedMessage(msg)) {
        let totalMins = 3;
        const timeMatch = msg.match(/(\d+)(?::(\d+))?/);
        if (timeMatch) totalMins = parseInt(timeMatch[1], 10) + (timeMatch[2] ? parseInt(timeMatch[2], 10) / 60 : 0);
        rememberAuthData(fullPhone);
        navigate('/food/restaurant/otp', { state: { initialBlockMins: totalMins } });
        return;
      }
      toast.error(msg);
    } finally {
      setLoading(false);
      submitting.current = false;
    }
  };

  const goPending = (phoneVal, { isRejected, isDisabled, message }) => {
    setPendingPhone(phoneVal);
    localStore.setItem('restaurant_pendingStatus', isDisabled ? 'banned' : isRejected ? 'rejected' : 'pending');
    localStore.setItem(
      'restaurant_pendingMessage',
      message || (isRejected ? 'Your restaurant registration has been rejected. Please contact support.' : 'Your restaurant registration is pending approval.'),
    );
    navigate('/food/restaurant/pending-verification', { replace: true, state: { phone: phoneVal || '', isRejected, isDisabled, ...(message ? { message } : {}) } });
  };

  const handleVerify = async (otpValue = null) => {
    const code = otpValue || otp.join('');
    if (code.length !== 4) {
      toast.error('Please enter the complete 4-digit code');
      hasSubmittedRef.current = false;
      return;
    }
    if (isSuccessRef.current || loading || blockTimer > 0 || hasSubmittedRef.current) return;
    setLoading(true);
    hasSubmittedRef.current = true;

    try {
      if (!authData) throw new Error('Session expired. Please login again.');
      const phoneVal = authData.phone;
      const { fcmToken, platform } = await collectFcmTokenFast('restaurant');
      const response = await verifyPartnerOtp(phoneVal, code, fcmToken, platform);
      const data = response?.data?.data || response?.data || {};

      const clearOtpSession = () => {
        sessionStore.removeItem('restaurantAuthData');
        sessionStore.removeItem(blockKey(phoneVal));
        sessionStore.removeItem(resendKey(phoneVal));
      };

      /*
       * A number that owns neither business gets the chooser, not a dashboard.
       * Nothing is created yet: the restaurant path runs its own wizard, and
       * the hotel path spends the signup ticket returned here.
       */
      if (data.nextStep === 'onboarding' || !(data.profiles || []).length) {
        isSuccessRef.current = true;
        setPendingPhone(phoneVal);
        clearOtpSession();
        setSignupToken(data.signupToken || '');
        setLoading(false);
        return;
      }

      isSuccessRef.current = true;
      setLeaving(true);
      const profiles = await storePartnerSession(data);
      clearOnboardingIntent();
      events.emit('restaurantAuthChanged');
      try {
        await persistModuleFcmToken('restaurant', { fcmToken, platform });
      } catch {
        // push can be registered later; sign-in continues
      }
      clearOtpSession();

      /*
       * Approval is per business now. A pending restaurant still gets a session,
       * because refusing it would also lock the partner out of an approved
       * hotel; the shell sends it to pending-verification, and the server
       * still refuses every restaurant route behind requireApprovedRestaurant.
       */
      const home = resolvePartnerHome(profiles);

      // Nothing approved yet: show the review screen of the business applied for last (restaurant by default).
      if (!home) {
        setLoading(false);
        const showHotel = profiles.includes(WORKSPACE.HOTEL) && (!profiles.includes(WORKSPACE.RESTAURANT) || getActiveWorkspace() === WORKSPACE.HOTEL);
        if (showHotel) {
          navigate('/hotel/partner/under-review', { replace: true });
          return;
        }
        const restaurantStatus = String(data.restaurant?.status || '').toLowerCase();
        goPending(phoneVal, { isRejected: restaurantStatus === 'rejected', isDisabled: restaurantStatus === 'banned' || restaurantStatus === 'deleted' });
        return;
      }

      setActiveWorkspace(home.startsWith('/hotel') ? WORKSPACE.HOTEL : WORKSPACE.RESTAURANT);

      if (profiles.includes(WORKSPACE.RESTAURANT) && home.startsWith('/food')) {
        if (!isRestaurantOnboardingComplete(data.restaurant?.user)) {
          const incompleteStep = await checkOnboardingStatus();
          if (incompleteStep) {
            navigate(`/food/restaurant/onboarding?step=${incompleteStep}`, { replace: true });
            return;
          }
        }
      }
      navigate(home, { replace: true });
    } catch (err) {
      const message = err?.response?.data?.error || err?.response?.data?.message || err?.message || 'Invalid OTP. Please try again.';
      setOtp(['', '', '', '']);
      if (isBlockedMessage(message)) {
        let totalSeconds = 180;
        const timeMatch = message.match(/(\d+)(?::(\d+))?/);
        if (timeMatch) totalSeconds = parseInt(timeMatch[1], 10) * 60 + (timeMatch[2] ? parseInt(timeMatch[2], 10) : 0);
        setBlockTimer(totalSeconds);
        sessionStore.setItem(blockKey(authData?.phone || ''), String(Date.now() + totalSeconds * 1000));
      } else if (/pending approval|rejected|disabled|banned/i.test(message)) {
        goPending(authData?.phone || contactInfo, { isRejected: /rejected/i.test(message), isDisabled: /disabled|banned/i.test(message), message });
        return;
      } else if (/invalid/i.test(message)) {
        setOtpError('Invalid OTP');
      } else {
        toast.error(message);
      }
      hasSubmittedRef.current = false;
      setLoading(false);
      setTimeout(() => inputRefs.current[0]?.focus(), 50);
    }
  };

  const handleResend = async () => {
    if (resendTimer > 0 || blockTimer > 0 || !authData) return;
    setLoading(true);
    try {
      await requestPartnerOtp(authData.phone);
      setResendTimer(59);
      sessionStore.setItem(resendKey(authData.phone), String(Date.now() + 59 * 1000));
      toast.success('OTP resent successfully.');
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to resend code');
    } finally {
      setLoading(false);
    }
  };

  const handleChange = (index, value) => {
    if (index === 0 && value) setOtpError('');
    if (value.length > 1) {
      // A pasted or auto-filled code lands in one box.
      const digits = clean(value).slice(0, 4 - index).split('');
      if (digits.length > 0) {
        const next = [...otp];
        digits.forEach((digit, i) => {
          if (index + i < 4) next[index + i] = digit;
        });
        setOtp(next);
        inputRefs.current[Math.min(3, index + digits.length)]?.focus();
      }
      return;
    }
    if (value && !/^\d$/.test(value)) return;
    const next = [...otp];
    next[index] = value;
    setOtp(next);
    if (value && index < 3) inputRefs.current[index + 1]?.focus();
  };

  const handleKeyPress = (index, key) => {
    if (key !== 'Backspace' || otp[index] || index === 0) return;
    inputRefs.current[index - 1]?.focus();
    const next = [...otp];
    next[index - 1] = '';
    setOtp(next);
  };

  const isOtpComplete = otp.every((digit) => digit !== '');
  const phoneDisabled = loading || phone.length < 10;
  const verifyDisabled = loading || !isOtpComplete || blockTimer > 0;

  if (signupToken) {
    return (
      <AuthShell>
        <OnboardingChoice phone={contactInfo} signupToken={signupToken} />
        <AuthLegalLinks module="food" containerStyle={{ marginTop: 32 }} style={styles.legal} linkStyle={styles.legal} />
      </AuthShell>
    );
  }

  return (
    <AuthShell>
      <AuthTitle title="Partner sign in" kicker={isOtpStep ? 'Verify' : 'Sign in'}>
        {!isOtpStep ? (
          <Text style={styles.lead}>Enter your mobile number to manage your restaurant or your stay.</Text>
        ) : (
          <View style={styles.sentRow}>
            <Text style={[styles.lead, { marginTop: 0, flexShrink: 1 }]}>We&apos;ve sent a code to {contactInfo}</Text>
            <Press onPress={() => navigate('/food/restaurant/login')} accessibilityLabel="Edit phone number" style={styles.edit}>
              <Pencil size={16} color={AUTH.gold} strokeWidth={2.5} />
            </Press>
          </View>
        )}
      </AuthTitle>

      {!isOtpStep ? (
        <View style={{ gap: 24 }}>
          <View>
            <Text style={authStyles.label}>Mobile number</Text>
            <View style={[authStyles.field, focused ? authStyles.fieldFocused : null]}>
              <Text style={styles.code}>{DEFAULT_COUNTRY_CODE}</Text>
              <TextInput
                value={phone}
                onChangeText={(text) => setPhone(clean(text).slice(0, 10))}
                onFocus={() => setFocused(true)}
                onBlur={() => setFocused(false)}
                onSubmitEditing={handleSendOTP}
                keyboardType="phone-pad"
                maxLength={10}
                autoFocus
                placeholder="98765 43210"
                placeholderTextColor={AUTH.muted}
                accessibilityLabel="Mobile number"
                style={[authStyles.input, { paddingHorizontal: space.lg }]}
              />
            </View>
          </View>
          <Press scale={0.99} disabled={phoneDisabled} onPress={handleSendOTP} accessibilityState={{ disabled: phoneDisabled, busy: loading }} style={[authStyles.button, phoneDisabled ? authStyles.buttonDisabled : null]}>
            {loading ? <ActivityIndicator size="small" color={AUTH.bg} /> : <Text style={authStyles.buttonText}>Log in</Text>}
          </Press>
        </View>
      ) : (
        <View style={{ gap: 24 }}>
          {otpError ? <Text style={styles.otpError} accessibilityRole="alert">{otpError}</Text> : null}
          <View style={styles.otpRow}>
            {[0, 1, 2, 3].map((index) => (
              <TextInput
                key={index}
                ref={(el) => {
                  inputRefs.current[index] = el;
                }}
                value={otp[index]}
                onChangeText={(value) => handleChange(index, value)}
                onKeyPress={({ nativeEvent }) => handleKeyPress(index, nativeEvent.key)}
                editable={!loading && blockTimer <= 0}
                keyboardType="number-pad"
                textContentType="oneTimeCode"
                autoComplete={index === 0 ? 'sms-otp' : 'off'}
                maxLength={index === 0 ? 4 : 1}
                placeholder="•"
                placeholderTextColor={AUTH.muted}
                accessibilityLabel={`Digit ${index + 1}`}
                style={[styles.otpBox, otp[index] ? styles.otpBoxFilled : null, otpError ? styles.otpBoxError : null, blockTimer > 0 ? styles.otpBoxBlocked : null]}
              />
            ))}
          </View>

          <View style={{ alignItems: 'center' }}>
            {blockTimer > 0 ? (
              <Text style={styles.resendOff}>Resend SMS</Text>
            ) : resendTimer > 0 ? (
              <Text style={styles.resendWait}>
                Resend SMS in <Text style={styles.resendTime}>{timer(resendTimer)}</Text>
              </Text>
            ) : (
              <Press onPress={handleResend} style={styles.resendBtn}>
                <Text style={styles.resendWait}>
                  Didn&apos;t receive SMS? <Text style={styles.resend}>Resend SMS</Text>
                </Text>
              </Press>
            )}
          </View>

          <Press scale={0.99} disabled={verifyDisabled} onPress={() => handleVerify()} accessibilityState={{ disabled: verifyDisabled, busy: loading }} style={[authStyles.button, verifyDisabled ? authStyles.buttonDisabled : null]}>
            {loading ? <ActivityIndicator size="small" color={AUTH.bg} /> : null}
            <Text style={authStyles.buttonText}>{loading ? 'Verifying…' : 'Verify & continue'}</Text>
          </Press>

          {blockTimer > 0 ? (
            <View style={styles.blocked} accessibilityRole="alert">
              <Text style={styles.blockedTitle}>Too many failed attempts</Text>
              <Text style={styles.blockedTime}>
                Try again after {Math.floor((blockTimer - 1) / 60)}:{String((blockTimer - 1) % 60).padStart(2, '0')}
              </Text>
            </View>
          ) : null}
        </View>
      )}

      <AuthLegalLinks module="food" containerStyle={{ marginTop: 32 }} style={styles.legal} linkStyle={styles.legal} />
    </AuthShell>
  );
}

const ERROR_ON_DARK = '#fca5a5'; // red-300: the only error tint with AA contrast on the deep-green panel

const styles = StyleSheet.create({
  lead: { marginTop: space.lg, ...type.body, color: AUTH.muted, textAlign: 'center' },
  sentRow: { marginTop: space.lg, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm },
  edit: { width: 44, height: 44, borderRadius: radii.md, borderWidth: 1, borderColor: 'rgba(202,168,62,0.35)', alignItems: 'center', justifyContent: 'center' },
  code: { borderRightWidth: 1, borderRightColor: 'rgba(202,168,62,0.25)', paddingHorizontal: space.lg, ...type.bodyStrong, fontSize: 16, color: AUTH.cream },
  otpError: { textAlign: 'center', ...type.bodyStrong, color: ERROR_ON_DARK },
  otpRow: { flexDirection: 'row', justifyContent: 'center', gap: space.md },
  otpBox: { width: 58, height: 60, borderRadius: radii.md, borderWidth: 1.5, borderColor: 'rgba(202,168,62,0.35)', backgroundColor: AUTH.field, textAlign: 'center', fontSize: 24, paddingVertical: 0, color: AUTH.cream, fontFamily: 'Poppins_700Bold' },
  otpBoxFilled: { borderColor: color.gold },
  otpBoxError: { borderColor: 'rgba(248,113,113,0.8)' },
  otpBoxBlocked: { borderColor: 'rgba(248,113,113,0.7)', opacity: 0.5 },
  resendOff: { ...type.label, color: AUTH.muted, opacity: 0.6 },
  resendWait: { ...type.label, color: AUTH.muted, textAlign: 'center' },
  resendTime: { color: color.goldOnDark, fontFamily: 'Poppins_700Bold' },
  resendBtn: { minHeight: 44, justifyContent: 'center', paddingHorizontal: space.sm },
  resend: { ...type.label, color: color.goldOnDark, textDecorationLine: 'underline' },
  blocked: { alignSelf: 'stretch', borderRadius: radii.md, borderWidth: 1, borderColor: 'rgba(248,113,113,0.35)', backgroundColor: 'rgba(239,68,68,0.12)', paddingHorizontal: space.xl, paddingVertical: space.md, alignItems: 'center', gap: 2 },
  blockedTitle: { ...type.label, color: ERROR_ON_DARK },
  blockedTime: { ...type.bodyStrong, color: AUTH.cream },
  legal: { ...type.caption, color: AUTH.muted, textAlign: 'center' },
});

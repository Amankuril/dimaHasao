import { useCallback, useEffect, useRef, useState } from 'react';
import { Animated, Easing, Image, Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import * as SplashScreen from 'expo-splash-screen';
import { useAnimatedValue } from '../lib/useAnimatedValue';

/*
 * The launch animation. Its first frame is the native splash (white, the logo at app.json's imageWidth), so the
 * hand-off does not jump. Then: the logo settles up with a little overshoot, a gold ring draws itself around it,
 * soft ripples pulse out, and the app's role slides in under a gold rule. The app renders underneath once `ready`;
 * the overlay zooms and fades out after the intro (about 1.5 s) or on a tap. It never holds a ready app longer
 * than the intro. Nothing that depends on stored values renders before `ready`.
 */
const LOGO = require('../../assets/images/splashLogo.png');
const LOGO_SIZE = 220; // = expo-splash-screen imageWidth in app.json
const CAPTION = 'Tours · Hotels · Food · Rides';
const GREEN = '#0A4D2B';
const GOLD = '#E5B33B';
const RED = '#B3261E';
const INTRO_MS = 1500;

const RING_SIZE = LOGO_SIZE * 0.98;
const RING_R = RING_SIZE / 2 - 3;
const RING_LEN = 2 * Math.PI * RING_R;
const AnimatedCircle = Animated.createAnimatedComponent(Circle);

export default function AnimatedSplash({ ready, children }) {
  const settle = useAnimatedValue(0); // logo lift + caption
  const ring = useAnimatedValue(0); // the gold ring drawing (an SVG prop: JS driver)
  const ripple = useAnimatedValue(0); // looping pulse
  const exit = useAnimatedValue(0);
  const [introDone, setIntroDone] = useState(false);
  const [gone, setGone] = useState(false);
  const [exiting, setExiting] = useState(false);
  const leaving = useRef(false);
  const nativeHidden = useRef(false);

  useEffect(() => {
    Animated.timing(settle, { toValue: 1, duration: 850, delay: 120, easing: Easing.out(Easing.back(1.6)), useNativeDriver: true }).start();
    Animated.timing(ring, { toValue: 1, duration: 1000, delay: 150, easing: Easing.inOut(Easing.cubic), useNativeDriver: false }).start();
    const pulse = Animated.loop(Animated.timing(ripple, { toValue: 1, duration: 1300, easing: Easing.out(Easing.quad), useNativeDriver: true }));
    pulse.start();
    const timer = setTimeout(() => setIntroDone(true), INTRO_MS);
    return () => {
      pulse.stop();
      clearTimeout(timer);
    };
  }, [settle, ring, ripple]);

  const leave = useCallback(() => {
    if (leaving.current) return;
    leaving.current = true;
    setExiting(true);
    Animated.timing(exit, { toValue: 1, duration: 320, easing: Easing.in(Easing.cubic), useNativeDriver: true }).start(() => setGone(true));
  }, [exit]);

  useEffect(() => {
    if (ready && introDone) leave();
  }, [ready, introDone, leave]);

  // Drop the native splash once this identical first frame is on screen.
  const onLayout = () => {
    if (nativeHidden.current) return;
    nativeHidden.current = true;
    SplashScreen.hideAsync().catch(() => {});
  };

  const lift = settle.interpolate({ inputRange: [0, 1], outputRange: [0, -34] });
  const logoScale = Animated.multiply(
    settle.interpolate({ inputRange: [0, 1], outputRange: [1, 0.86] }),
    exit.interpolate({ inputRange: [0, 1], outputRange: [1, 1.14] }),
  );
  const captionY = settle.interpolate({ inputRange: [0, 1], outputRange: [16, 0] });
  const captionOpacity = settle.interpolate({ inputRange: [0, 0.5, 1], outputRange: [0, 0, 1], extrapolate: 'clamp' });
  const rule = settle.interpolate({ inputRange: [0.3, 1], outputRange: [0, 1], extrapolate: 'clamp' });
  const dash = ring.interpolate({ inputRange: [0, 1], outputRange: [RING_LEN, 0] });
  const rippleScale = (offset) => ripple.interpolate({ inputRange: [0, 1], outputRange: [1 + offset, 1.45 + offset] });
  const rippleOpacity = ripple.interpolate({ inputRange: [0, 0.15, 1], outputRange: [0, 0.32, 0] });

  return (
    <View style={styles.flex}>
      {ready ? children : null}
      {!gone ? (
        <Animated.View
          onLayout={onLayout}
          pointerEvents={exiting ? 'none' : 'auto'}
          style={[styles.cover, { opacity: exit.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }) }]}
        >
          <Pressable style={styles.center} onPress={() => ready && leave()} accessibilityLabel="Skip intro">
            <Animated.View style={{ transform: [{ translateY: lift }] }}>
              <View style={styles.logoBox}>
                <Animated.View style={[styles.ripple, { borderColor: GOLD, opacity: rippleOpacity, transform: [{ scale: rippleScale(0) }] }]} />
                <Animated.View style={[styles.ripple, { borderColor: GREEN, opacity: rippleOpacity, transform: [{ scale: rippleScale(0.18) }] }]} />
                <Animated.View style={{ transform: [{ scale: logoScale }] }}>
                  <Image source={LOGO} style={styles.logo} resizeMode="contain" />
                  <Svg width={RING_SIZE} height={RING_SIZE} style={styles.ring}>
                    <AnimatedCircle
                      cx={RING_SIZE / 2}
                      cy={RING_SIZE / 2}
                      r={RING_R}
                      stroke={GOLD}
                      strokeWidth={3}
                      strokeLinecap="round"
                      fill="none"
                      strokeDasharray={`${RING_LEN} ${RING_LEN}`}
                      strokeDashoffset={dash}
                      transform={`rotate(-90 ${RING_SIZE / 2} ${RING_SIZE / 2})`}
                    />
                  </Svg>
                </Animated.View>
              </View>
              <Animated.View style={[styles.captionBox, { opacity: captionOpacity, transform: [{ translateY: captionY }] }]}>
                <Animated.View style={[styles.rule, { transform: [{ scaleX: rule }] }]} />
                <Text style={styles.caption}>{CAPTION}</Text>
              </Animated.View>
            </Animated.View>
          </Pressable>
          <Animated.View style={[styles.band, { transform: [{ scaleX: rule }] }]}>
            <View style={[styles.stripe, { backgroundColor: GREEN }]} />
            <View style={[styles.stripe, { backgroundColor: GOLD }]} />
            <View style={[styles.stripe, { backgroundColor: RED }]} />
          </Animated.View>
        </Animated.View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  cover: { ...StyleSheet.absoluteFill, backgroundColor: '#FFFFFF' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  logoBox: { width: LOGO_SIZE, height: LOGO_SIZE, alignItems: 'center', justifyContent: 'center' },
  logo: { width: LOGO_SIZE, height: LOGO_SIZE },
  ring: { position: 'absolute', left: (LOGO_SIZE - RING_SIZE) / 2, top: (LOGO_SIZE - RING_SIZE) / 2 },
  ripple: { position: 'absolute', width: LOGO_SIZE * 0.9, height: LOGO_SIZE * 0.9, borderRadius: LOGO_SIZE, borderWidth: 2 },
  captionBox: { alignItems: 'center', marginTop: 6 },
  rule: { width: 44, height: 3, borderRadius: 2, backgroundColor: GOLD, marginBottom: 10 },
  caption: { fontSize: 17, fontWeight: '700', color: GREEN, letterSpacing: 0.3 },
  band: { position: 'absolute', bottom: 56, alignSelf: 'center', width: 120, flexDirection: 'row', height: 4, borderRadius: 2, overflow: 'hidden' },
  stripe: { flex: 1 },
});

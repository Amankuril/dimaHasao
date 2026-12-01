/**
 * Gate scanner: point the phone at a festival pass and it checks in.
 *
 * Scanning is continuous. Each read looks the pass up first (that changes
 * nothing), then:
 *   - one person left on it  → admitted straight away, no tap;
 *   - a group with several   → "Admit how many?", all of them preselected,
 *                               so a whole group is still one tap;
 *   - refused                → the reason, in red.
 * The verdict stays up long enough to read and then the camera is live
 * again, so staff never press anything between people.
 *
 * The same code is ignored for a few seconds after it was read: a pass held
 * in front of the camera is decoded many times a second, and without this
 * the second read would come back "already used" over the first one's green.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Linking, Modal, Pressable, StyleSheet, Vibration, View, useWindowDimensions } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Check, Flashlight, FlashlightOff, Minus, Plus, X } from 'lucide-react-native';
import { Text } from '../../../../components/Text';
import festivalService from '../../../services/festivalService';
import { A, radii, space } from '../../../../admin/ui';

const SAME_CODE_QUIET_MS = 4000;
const ACCEPTED_SHOW_MS = 1800;
const REFUSED_SHOW_MS = 3000;

const passLine = (b) =>
  [b?.ticketCategoryName, b?.attendee?.name, b?.festivalName].filter(Boolean).join(' · ');

export default function GateScanner({ visible, onClose, onCheckedIn }) {
  const insets = useSafeAreaInsets();
  /*
   * Sized from the window, not by absolute-fill stretching. On the release APK
   * the overlay did not stretch to the Modal's height, so the box sat at the
   * very top under the status bar with the hint right below it.
   */
  const { width: winW, height: winH } = useWindowDimensions();
  const aimSize = Math.round(Math.min(winW * 0.72, winH * 0.42, 300));
  const aimTop = Math.max(insets.top + 96, Math.round((winH - aimSize) / 2) - 24);
  const [permission, requestPermission] = useCameraPermissions();
  const [torch, setTorch] = useState(false);
  // scanning | checking | choose | result
  const [phase, setPhase] = useState('scanning');
  const [pass, setPass] = useState(null);
  const [count, setCount] = useState(1);
  const [result, setResult] = useState(null);

  const phaseRef = useRef('scanning');
  const lastRead = useRef({ code: '', at: 0 });
  const resumeTimer = useRef(null);

  const go = useCallback((next) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  const resume = useCallback(() => {
    clearTimeout(resumeTimer.current);
    setResult(null);
    setPass(null);
    go('scanning');
  }, [go]);

  const show = useCallback(
    (verdict) => {
      setResult(verdict);
      go('result');
      Vibration.vibrate(verdict.ok ? 80 : [0, 250, 120, 250]);
      clearTimeout(resumeTimer.current);
      resumeTimer.current = setTimeout(resume, verdict.ok ? ACCEPTED_SHOW_MS : REFUSED_SHOW_MS);
    },
    [go, resume],
  );

  // Leave nothing behind on close, so the next open starts on a live camera.
  useEffect(() => {
    if (!visible) return undefined;
    return () => {
      lastRead.current = { code: '', at: 0 };
      resume();
    };
  }, [visible, resume]);

  const admit = useCallback(
    async (code, howMany) => {
      go('checking');
      try {
        const res = await festivalService.verifyFestivalPass(code, howMany);
        show({ ok: true, message: res.message, booking: res.booking });
        onCheckedIn?.(res);
      } catch (error) {
        show({ ok: false, message: error.message || 'Could not check this pass in', booking: error.booking });
      }
    },
    [go, show, onCheckedIn],
  );

  const onScanned = useCallback(
    async ({ data }) => {
      if (phaseRef.current !== 'scanning' || !data) return;
      const code = String(data).trim();
      const now = Date.now();
      if (code === lastRead.current.code && now - lastRead.current.at < SAME_CODE_QUIET_MS) return;
      lastRead.current = { code, at: now };

      go('checking');
      try {
        const res = await festivalService.lookupFestivalPass(code);
        const booking = res.booking;
        if ((booking?.remaining || 0) > 1) {
          setPass(booking);
          setCount(booking.remaining);
          Vibration.vibrate(40);
          go('choose');
        } else {
          await admit(booking?.qrCode || code, 1);
        }
      } catch (error) {
        show({ ok: false, message: error.message || 'Could not read this pass', booking: error.booking });
      }
    },
    [go, admit, show],
  );

  const cancelChoose = () => {
    // Let the same pass be read again straight away if they change their mind.
    lastRead.current = { code: '', at: 0 };
    resume();
  };

  const granted = permission?.granted;

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <View style={[styles.root, { width: winW, height: winH }]}>
        {granted ? (
          <CameraView
            style={StyleSheet.absoluteFill}
            facing="back"
            enableTorch={torch}
            active={visible}
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={phase === 'scanning' ? onScanned : undefined}
          />
        ) : (
          <View style={styles.permission}>
            <Text style={styles.permissionTitle}>Camera access is needed to scan passes</Text>
            <Text style={styles.permissionBody}>You can still type a pass code on the previous screen.</Text>
            {permission && !permission.canAskAgain ? (
              <Pressable style={styles.primaryBtn} onPress={() => Linking.openSettings()}>
                <Text style={styles.primaryBtnText}>Open settings</Text>
              </Pressable>
            ) : (
              <Pressable style={styles.primaryBtn} onPress={requestPermission}>
                <Text style={styles.primaryBtnText}>Allow camera</Text>
              </Pressable>
            )}
          </View>
        )}

        {/* Top bar */}
        <View style={[styles.topBar, { paddingTop: insets.top + space.sm }]}>
          <Pressable onPress={onClose} style={styles.roundBtn} accessibilityRole="button" accessibilityLabel="Close scanner">
            <X size={22} color="#fff" />
          </Pressable>
          <Text style={styles.topTitle}>Scan festival pass</Text>
          {granted ? (
            <Pressable
              onPress={() => setTorch((t) => !t)}
              style={styles.roundBtn}
              accessibilityRole="button"
              accessibilityLabel={torch ? 'Turn torch off' : 'Turn torch on'}
            >
              {torch ? <FlashlightOff size={20} color="#fff" /> : <Flashlight size={20} color="#fff" />}
            </Pressable>
          ) : (
            <View style={styles.roundBtnSpacer} />
          )}
        </View>

        {/* Aim box */}
        {granted && (phase === 'scanning' || phase === 'checking') ? (
          <View style={[styles.aimWrap, { top: aimTop }]} pointerEvents="none">
            <View style={[styles.aim, { width: aimSize, height: aimSize }]} />
            <Text style={styles.aimHint}>{phase === 'checking' ? 'Checking…' : 'Hold the pass QR inside the box'}</Text>
          </View>
        ) : null}

        {/* Group pass: how many to let in */}
        {phase === 'choose' && pass ? (
          <View style={[styles.sheet, { paddingBottom: insets.bottom + space.lg }]}>
            <Text style={styles.sheetTitle}>Admit how many?</Text>
            <Text style={styles.sheetLine}>{passLine(pass)}</Text>
            <Text style={styles.sheetLine}>
              {pass.remaining} of {pass.ticketCount} still to come in
            </Text>
            <View style={styles.stepper}>
              <Pressable
                onPress={() => setCount((n) => Math.max(1, n - 1))}
                disabled={count <= 1}
                style={[styles.stepBtn, count <= 1 && styles.stepBtnOff]}
                accessibilityLabel="One fewer"
              >
                <Minus size={22} color={A.text} />
              </Pressable>
              <Text style={styles.stepValue}>{count}</Text>
              <Pressable
                onPress={() => setCount((n) => Math.min(pass.remaining, n + 1))}
                disabled={count >= pass.remaining}
                style={[styles.stepBtn, count >= pass.remaining && styles.stepBtnOff]}
                accessibilityLabel="One more"
              >
                <Plus size={22} color={A.text} />
              </Pressable>
            </View>
            <Pressable style={styles.primaryBtn} onPress={() => admit(pass.qrCode, count)}>
              <Text style={styles.primaryBtnText}>Admit {count}</Text>
            </Pressable>
            <Pressable style={styles.secondaryBtn} onPress={cancelChoose}>
              <Text style={styles.secondaryBtnText}>Cancel</Text>
            </Pressable>
          </View>
        ) : null}

        {/* Verdict — tap to scan the next one sooner */}
        {phase === 'result' && result ? (
          <Pressable
            style={[styles.verdict, { backgroundColor: result.ok ? A.success : A.danger, paddingBottom: insets.bottom + space.xl }]}
            onPress={resume}
            accessibilityRole="button"
            accessibilityLabel="Scan the next pass"
          >
            <View style={styles.verdictIcon}>{result.ok ? <Check size={44} color="#fff" /> : <X size={44} color="#fff" />}</View>
            <Text style={styles.verdictTitle}>{result.ok ? 'Accepted' : 'Refused'}</Text>
            <Text style={styles.verdictMessage}>{result.message}</Text>
            {result.booking ? <Text style={styles.verdictLine}>{passLine(result.booking)}</Text> : null}
            <Text style={styles.verdictHint}>Tap to scan the next pass</Text>
          </Pressable>
        ) : null}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  topBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space.lg,
    paddingBottom: space.sm,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  topTitle: { color: '#fff', fontSize: 16, fontFamily: 'Poppins_600SemiBold' },
  roundBtn: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.15)' },
  roundBtnSpacer: { width: 44, height: 44 },
  aimWrap: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
  aim: { width: 250, height: 250, borderRadius: radii.lg, borderWidth: 3, borderColor: '#fff' },
  aimHint: {
    marginTop: space.lg,
    color: '#fff',
    fontSize: 14,
    fontFamily: 'Poppins_500Medium',
    backgroundColor: 'rgba(0,0,0,0.55)',
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radii.pill,
    overflow: 'hidden',
  },
  permission: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xxl, gap: space.md },
  permissionTitle: { color: '#fff', fontSize: 17, fontFamily: 'Poppins_600SemiBold', textAlign: 'center' },
  permissionBody: { color: '#CBD5E1', fontSize: 14, fontFamily: 'Poppins_400Regular', textAlign: 'center' },
  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: A.surface,
    borderTopLeftRadius: radii.lg,
    borderTopRightRadius: radii.lg,
    padding: space.xl,
    gap: space.sm,
  },
  sheetTitle: { color: A.text, fontSize: 20, fontFamily: 'Poppins_600SemiBold' },
  sheetLine: { color: A.textSecondary, fontSize: 14, fontFamily: 'Poppins_400Regular' },
  stepper: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.xxl, marginVertical: space.md },
  stepBtn: {
    width: 56,
    height: 56,
    borderRadius: 28,
    borderWidth: 1,
    borderColor: A.borderStrong,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepBtnOff: { opacity: 0.35 },
  stepValue: { color: A.text, fontSize: 36, fontFamily: 'Poppins_600SemiBold', minWidth: 56, textAlign: 'center' },
  primaryBtn: { height: 52, borderRadius: radii.md, backgroundColor: A.primary, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space.xl, alignSelf: 'stretch' },
  primaryBtnText: { color: '#fff', fontSize: 16, fontFamily: 'Poppins_600SemiBold' },
  secondaryBtn: { height: 48, alignItems: 'center', justifyContent: 'center' },
  secondaryBtnText: { color: A.textSecondary, fontSize: 15, fontFamily: 'Poppins_500Medium' },
  verdict: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    top: '35%',
    borderTopLeftRadius: radii.lg,
    borderTopRightRadius: radii.lg,
    alignItems: 'center',
    justifyContent: 'center',
    padding: space.xl,
    gap: space.sm,
  },
  verdictIcon: { width: 80, height: 80, borderRadius: 40, backgroundColor: 'rgba(255,255,255,0.2)', alignItems: 'center', justifyContent: 'center' },
  verdictTitle: { color: '#fff', fontSize: 30, fontFamily: 'Poppins_700Bold' },
  verdictMessage: { color: '#fff', fontSize: 18, fontFamily: 'Poppins_500Medium', textAlign: 'center' },
  verdictLine: { color: 'rgba(255,255,255,0.9)', fontSize: 15, fontFamily: 'Poppins_400Regular', textAlign: 'center' },
  verdictHint: { color: 'rgba(255,255,255,0.75)', fontSize: 13, fontFamily: 'Poppins_400Regular', marginTop: space.md },
});

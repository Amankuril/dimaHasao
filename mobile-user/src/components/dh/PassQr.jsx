import { useEffect } from 'react';
import { Modal, Platform, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import QRCode from 'react-native-qrcode-svg';
import * as Brightness from 'expo-brightness';
import Fa from '../Fa';
import { color, radii, space, type } from '../../theme';

/*
 * A festival pass as the gate scans it.
 *
 * The QR encodes the bare pass code — the same text printed under it — so a
 * gate that cannot scan can still type it. Medium error correction: enough
 * for a cracked screen or a thumb over a corner, without packing the code so
 * densely that a cheap phone camera struggles at arm's length.
 */

/** The QR on its own, white-backed so it scans in dark mode too. */
export function PassQrCode({ value, size = 220, dimmed = false }) {
  return (
    <View style={[styles.qrFrame, dimmed && { opacity: 0.25 }]}>
      <QRCode value={value} size={size} ecl="M" quietZone={8} color="#000000" backgroundColor="#FFFFFF" />
    </View>
  );
}

/**
 * Full-screen pass, brightness up while it is open.
 *
 * Screen brightness is the usual reason a gate scan fails at night or in sun.
 * Android takes the boost for this window only and gives the system setting
 * back on close; iOS has no per-window brightness, so the old level is put
 * back by hand.
 */
export function PassQrModal({ pass, onClose }) {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const visible = Boolean(pass?.qrCode);

  useEffect(() => {
    if (!visible || Platform.OS === 'web') return undefined;
    let previous = null;
    let cancelled = false;
    (async () => {
      try {
        if (!(await Brightness.isAvailableAsync())) return;
        previous = await Brightness.getBrightnessAsync();
        if (!cancelled) await Brightness.setBrightnessAsync(1);
      } catch {
        // Brightness is a nicety; the pass shows either way.
      }
    })();
    return () => {
      cancelled = true;
      (async () => {
        try {
          if (Platform.OS === 'android') await Brightness.restoreSystemBrightnessAsync();
          else if (previous !== null) await Brightness.setBrightnessAsync(previous);
        } catch {
          // Nothing to restore.
        }
      })();
    };
  }, [visible]);

  if (!pass) return null;
  const total = Number(pass.ticketCount) || 0;
  const admitted = Math.min(total, Number(pass.admittedCount) || 0);
  const used = pass.status === 'Used' || (total > 0 && admitted >= total);
  const size = Math.min(width - space.xxxl * 2 - 32, 300);

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <View style={[styles.screen, { paddingTop: insets.top + space.md, paddingBottom: insets.bottom + space.lg }]}>
        <View style={styles.top}>
          <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Close pass" hitSlop={12} style={styles.close}>
            <Fa name="fa-solid fa-xmark" size={20} color={color.text} />
          </Pressable>
        </View>

        <View style={styles.body}>
          <Text style={styles.festival} numberOfLines={2}>
            {pass.festivalName}
          </Text>
          <Text style={styles.meta} numberOfLines={2}>
            {[pass.ticketCategory, pass.dates].filter(Boolean).join(' · ')}
          </Text>

          <View style={styles.qrWrap}>
            <PassQrCode value={pass.qrCode} size={size} dimmed={used} />
            {used ? (
              <View style={styles.usedStamp} pointerEvents="none">
                <Text style={styles.usedText}>Used</Text>
              </View>
            ) : null}
          </View>

          <Text style={styles.code} selectable>
            {pass.qrCode}
          </Text>

          <View style={styles.countRow}>
            <Fa name="fa-solid fa-ticket" size={14} color={color.primary} />
            <Text style={styles.count}>
              {used
                ? `All ${total} let in`
                : admitted > 0
                  ? `${admitted} of ${total} let in · ${total - admitted} still to come`
                  : `Admits ${total} ${total === 1 ? 'person' : 'people'}`}
            </Text>
          </View>
        </View>

        <Text style={styles.hint}>
          {used ? 'This pass has been fully used at the gate.' : 'Show this at the entry gate. If it will not scan, staff can type the code.'}
        </Text>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.bg, paddingHorizontal: space.xl },
  top: { flexDirection: 'row', justifyContent: 'flex-end' },
  close: { width: 44, height: 44, borderRadius: radii.pill, alignItems: 'center', justifyContent: 'center', backgroundColor: color.surfaceMuted },
  body: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space.sm },
  festival: { ...type.heading, color: color.text, textAlign: 'center' },
  meta: { ...type.small, color: color.textSecondary, textAlign: 'center' },
  qrWrap: { marginTop: space.lg, marginBottom: space.md, alignItems: 'center', justifyContent: 'center' },
  qrFrame: { backgroundColor: '#FFFFFF', padding: space.lg, borderRadius: radii.lg, borderWidth: 1, borderColor: color.border },
  usedStamp: {
    position: 'absolute',
    paddingHorizontal: space.xl,
    paddingVertical: space.sm,
    borderWidth: 3,
    borderColor: color.danger,
    borderRadius: radii.md,
    transform: [{ rotate: '-12deg' }],
    backgroundColor: 'rgba(255,255,255,0.9)',
  },
  usedText: { ...type.heading, color: color.danger, textTransform: 'uppercase', letterSpacing: 2 },
  code: { ...type.bodyStrong, color: color.text, fontFamily: 'monospace', letterSpacing: 1 },
  countRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginTop: space.xs },
  count: { ...type.label, color: color.text },
  hint: { ...type.caption, color: color.textMuted, textAlign: 'center' },
});

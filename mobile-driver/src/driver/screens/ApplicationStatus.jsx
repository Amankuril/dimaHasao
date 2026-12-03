import { useEffect } from 'react';
import { Animated, Easing, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CheckCircle2, Clock, FileText, HelpCircle, ShieldCheck, TrendingUp } from 'lucide-react-native';
import { useNavigate } from '../../lib/webRouter';
import { useAnimatedValue } from '../../lib/useAnimatedValue';
import { outfit } from '../../theme';
import { BrandHero, LogoBadge, StatusBarBackdrop } from '../components/OnboardingShell';
import { obCard, up } from '../components/onboardingTheme';
import { Chip, CtaButton } from '../ui/Surface';
import { DT } from '../ui/dt';

/*
 * Port of driver/pages/registration/ApplicationStatus.jsx (/taxi/driver/status).
 * On the web the `taxi-*` colour classes (taxi-bg, taxi-text, taxi-secondary, taxi-primary)
 * are not defined anywhere, so the page inherits the taxi root colours (#1C2833 on #F9F9F9)
 * and the "pulsing ring" (bg-taxi-primary) is invisible. Kept as is.
 */

export default function ApplicationStatus() {
  const navigate = useNavigate();
  const insets = useSafeAreaInsets();

  // motion.div initial rotate -15deg / scale .8 / opacity 0 -> rest (default spring)
  const enter = useAnimatedValue(0);
  const pulse = useAnimatedValue(1);
  useEffect(() => {
    Animated.timing(enter, { toValue: 1, duration: 240, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 0.5, duration: 1000, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 1, duration: 1000, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
      ]),
    );
    // No idle pulse (unslop): the badge says "in review"; it is not live.
    return () => loop.stop();
  }, [enter, pulse]);

  const rotate = enter.interpolate({ inputRange: [0, 1], outputRange: ['-15deg', '0deg'] });
  const scale = enter.interpolate({ inputRange: [0, 1], outputRange: [0.8, 1] });

  return (
    <View style={{ flex: 1, backgroundColor: DT.bg }}>
      <ScrollView contentContainerStyle={{ flexGrow: 1, paddingBottom: 120 + insets.bottom }}>
        <BrandHero top={insets.top + 24} style={{ paddingBottom: 24 }}>
          <View style={styles.maxW}>
            <LogoBadge size={48} />
            <Text style={styles.h1} accessibilityRole="header">Application submitted</Text>
            <Text style={styles.lead}>
              Our team is currently reviewing your documents. This usually takes <Text style={{ color: DT.ink, ...outfit(500) }}>12–24 hours.</Text>
            </Text>
          </View>
        </BrandHero>

        <View style={[styles.maxW, { paddingHorizontal: 20, gap: 16 }]}>
          <View style={styles.statusCard}>
            <Animated.View style={[styles.hero, { opacity: enter, transform: [{ rotate }, { scale }] }]}>
              <Clock size={32} strokeWidth={1.75} color={DT.warnInk} />
              <View style={styles.badge}>
                <CheckCircle2 size={18} strokeWidth={3} color={DT.onBrand} />
              </View>
            </Animated.View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Chip label="In review" tone="warn" />
              <Text style={styles.statusText}>We will notify you as soon as there is a decision.</Text>
            </View>
          </View>

          <View style={styles.row}>
            <View style={styles.rowLeft}>
              <View style={[styles.rowIcon, { backgroundColor: DT.successSoft }]}>
                <FileText size={20} color={DT.success} />
              </View>
              <View style={{ gap: 2, flex: 1, minWidth: 0 }}>
                <Text style={styles.rowTitle}>KYC Verification</Text>
                <Text style={styles.rowSub}>{up('In Progress')}</Text>
              </View>
            </View>
            <Animated.View style={{ opacity: pulse }}>
              <TrendingUp size={18} color={DT.success} />
            </Animated.View>
          </View>

          <View style={styles.row}>
            <View style={styles.rowLeft}>
              <View style={[styles.rowIcon, { backgroundColor: DT.bgSoft }]}>
                <ShieldCheck size={20} color={DT.faint} />
              </View>
              <View style={{ gap: 2, opacity: 0.6, flex: 1, minWidth: 0 }}>
                <Text style={styles.rowTitle}>Background check</Text>
                <Text style={styles.rowSub}>{up('Waiting')}</Text>
              </View>
            </View>
          </View>
        </View>
      </ScrollView>

      <View style={[styles.bottom, { paddingBottom: 20 + insets.bottom }]}>
        <CtaButton
          variant="outline"
          title={up('Contact Support')}
          accessibilityLabel="Contact Support"
          onPress={() => navigate('/taxi/driver/help-support')}
          icon={<HelpCircle size={20} strokeWidth={2.5} color={DT.muted} />}
          style={styles.maxW}
        />
      </View>
      <StatusBarBackdrop />
    </View>
  );
}

const styles = StyleSheet.create({
  maxW: { width: '100%', maxWidth: 448, alignSelf: 'center' },
  statusCard: { ...obCard, padding: 20, flexDirection: 'row', alignItems: 'center', gap: 16 },
  hero: { width: 72, height: 72, backgroundColor: DT.warnSoft, borderRadius: DT.radius.lg, alignItems: 'center', justifyContent: 'center' },
  badge: { position: 'absolute', bottom: -6, right: -6, width: 32, height: 32, backgroundColor: DT.success, borderRadius: 16, borderWidth: 3, borderColor: DT.card, alignItems: 'center', justifyContent: 'center' },
  h1: { ...outfit(600), fontSize: 26, lineHeight: 34, color: DT.ink, marginTop: 24 },
  lead: { ...outfit(400), fontSize: 15, lineHeight: 22, color: DT.inkSoft, marginTop: 8 },
  statusText: { ...outfit(500), fontSize: 13, lineHeight: 19, color: DT.inkSoft, marginTop: 8 },
  row: { ...obCard, padding: 16, borderRadius: DT.radius.lg, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  rowLeft: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 16 },
  rowIcon: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  rowTitle: { ...outfit(500), fontSize: 14, lineHeight: 20, color: DT.ink },
  rowSub: { ...outfit(400), fontSize: 12, lineHeight: 16, color: DT.muted },
  bottom: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: 20, paddingTop: 12, backgroundColor: 'rgba(250,250,250,0.96)' },
});

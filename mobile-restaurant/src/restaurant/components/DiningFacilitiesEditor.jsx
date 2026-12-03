import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { restaurantAPI } from '../../api/restaurant';
import { toast } from '../../lib/notify';
import { color, space, type } from '../../theme';
import { Switch } from '../screens/inventory/partnerKit';

/*
 * The facilities shown on the restaurant's dining page for customers. That page
 * used to print the same fixed list for every restaurant; now it shows what is
 * switched on here. Each switch saves straight away (no admin review).
 */
export default function DiningFacilitiesEditor() {
  const [options, setOptions] = useState([]);
  const [selected, setSelected] = useState([]);
  const [saving, setSaving] = useState('');

  useEffect(() => {
    let alive = true;
    Promise.all([restaurantAPI.getDiningFacilityOptions(), restaurantAPI.getCurrentRestaurant()])
      .then(([opts, current]) => {
        if (!alive) return;
        setOptions(opts?.data?.data?.facilities || []);
        const r = current?.data?.data?.restaurant || current?.data?.restaurant || current?.data?.data || {};
        setSelected(Array.isArray(r?.diningSettings?.facilities) ? r.diningSettings.facilities : []);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const toggle = async (key, on) => {
    const next = on ? [...new Set([...selected, key])] : selected.filter((k) => k !== key);
    const previous = selected;
    setSelected(next);
    setSaving(key);
    try {
      const res = await restaurantAPI.updateDiningFacilities(next);
      const saved = res?.data?.data?.facilities;
      if (Array.isArray(saved)) setSelected(saved);
    } catch {
      setSelected(previous);
      toast.error('Could not save. Please try again.');
    } finally {
      setSaving('');
    }
  };

  if (!options.length) return null;
  return (
    <View style={styles.block}>
      <Text style={styles.label}>Facilities</Text>
      <Text style={styles.caption}>Shown to customers on your dining page.</Text>
      <View style={{ marginTop: space.sm }}>
        {options.map((opt) => (
          <View key={opt.key} style={styles.row}>
            <Text style={styles.name}>{opt.label}</Text>
            <Switch
              value={selected.includes(opt.key)}
              onValueChange={(v) => toggle(opt.key, v)}
              disabled={saving === opt.key}
              accessibilityLabel={opt.label}
            />
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  block: { gap: 2 },
  label: { ...type.bodyStrong, color: color.text },
  caption: { ...type.caption, color: color.textMuted },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 48, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.border },
  name: { ...type.body, color: color.text, flex: 1 },
});

import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import * as Location from 'expo-location';
import { LocateFixed, MapPin, Search, X } from 'lucide-react-native';
import { Press } from '../../components/ui';
import { outfit as fo, shadow } from '../../theme';
import { geocodeAPI } from '../../api/geocode';
import { DT } from '../ui/dt';

/*
 * Route booking: the driver picks the area they want requests from. It used to
 * pin wherever the phone was when the switch was flipped, without asking, and
 * name it by raw coordinates.
 */

const unwrap = (response) => response?.data?.data || response?.data || response || {};

/** "Halflong East, Haflong" from a Google reverse-geocode result list. */
export const placeNameFromGeocode = (results = []) => {
  const first = Array.isArray(results) ? results.find((r) => !(r?.types || []).includes('plus_code')) || results[0] : null;
  if (!first) return '';
  const parts = (first.address_components || [])
    .filter((c) => (c.types || []).some((t) => ['sublocality_level_1', 'sublocality', 'locality', 'neighborhood', 'route'].includes(t)))
    .map((c) => c.long_name);
  const unique = [...new Set(parts)].slice(0, 2);
  return unique.length ? unique.join(', ') : String(first.formatted_address || '').split(',').slice(0, 2).join(',').trim();
};

/** Area name for a [lng, lat] pair, or '' if the lookup fails. */
export const lookupPlaceName = async ([lng, lat]) => {
  try {
    const data = unwrap(await geocodeAPI.reverse(lat, lng));
    return placeNameFromGeocode(data?.results);
  } catch {
    return '';
  }
};

export default function RouteBookingPicker({ visible, onClose, onPick }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [locating, setLocating] = useState(false);
  const [error, setError] = useState('');
  const timer = useRef(null);

  useEffect(() => {
    if (!visible) {
      setQuery('');
      setResults([]);
      setError('');
    }
  }, [visible]);

  useEffect(() => {
    clearTimeout(timer.current);
    const text = query.trim();
    if (text.length < 3) {
      setResults([]);
      return undefined;
    }
    timer.current = setTimeout(async () => {
      setSearching(true);
      setError('');
      try {
        const data = unwrap(await geocodeAPI.textSearch({ query: text }));
        const places = (data?.places || [])
          .filter((p) => Number.isFinite(Number(p?.location?.latitude)) && Number.isFinite(Number(p?.location?.longitude)))
          .slice(0, 6)
          .map((p) => ({
            id: p.id,
            name: p.displayName?.text || p.formattedAddress || 'Place',
            address: p.formattedAddress || '',
            coordinates: [Number(p.location.longitude), Number(p.location.latitude)],
          }));
        setResults(places);
        if (!places.length) setError('No place found. Try a nearby landmark or town.');
      } catch {
        setError('Could not search right now. Check your connection.');
      } finally {
        setSearching(false);
      }
    }, 400);
    return () => clearTimeout(timer.current);
  }, [query]);

  const useCurrentLocation = async () => {
    setLocating(true);
    setError('');
    try {
      const permission = await Location.requestForegroundPermissionsAsync();
      if (!permission.granted) throw new Error('denied');
      const position = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
      const coordinates = [position.coords.longitude, position.coords.latitude];
      const name = await lookupPlaceName(coordinates);
      onPick({ coordinates, label: name || 'My current area' });
    } catch {
      setError('Allow location access, or search for the area instead.');
    } finally {
      setLocating(false);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={st.wrap}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Close" />
        <View style={st.sheet}>
          <View style={st.head}>
            <View style={{ flex: 1 }}>
              <Text style={st.title}>Where do you want rides from?</Text>
              <Text style={st.sub}>You will get requests that start near this area.</Text>
            </View>
            <Press onPress={onClose} accessibilityLabel="Close" style={st.close}>
              <X size={20} color={DT.muted} />
            </Press>
          </View>

          <View style={st.search}>
            <Search size={18} color={DT.muted} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Search a town, area or landmark"
              placeholderTextColor={DT.faint}
              autoFocus
              returnKeyType="search"
              accessibilityLabel="Search area"
              style={st.input}
            />
            {searching ? <ActivityIndicator size="small" color={DT.muted} /> : null}
          </View>

          <ScrollView style={{ maxHeight: 300 }} keyboardShouldPersistTaps="handled">
            <Press onPress={useCurrentLocation} disabled={locating} style={st.row} accessibilityLabel="Use my current location">
              <View style={st.rowIcon}>{locating ? <ActivityIndicator size="small" color={DT.ink} /> : <LocateFixed size={18} color={DT.ink} />}</View>
              <Text style={st.rowName}>Use my current location</Text>
            </Press>
            {results.map((place) => (
              <Press key={place.id} onPress={() => onPick({ coordinates: place.coordinates, label: place.name })} style={st.row} accessibilityLabel={place.name}>
                <View style={st.rowIcon}>
                  <MapPin size={18} color={DT.inkSoft} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={st.rowName} numberOfLines={1}>{place.name}</Text>
                  {place.address ? <Text style={st.rowAddr} numberOfLines={1}>{place.address}</Text> : null}
                </View>
              </Press>
            ))}
          </ScrollView>
          {error ? <Text style={st.error}>{error}</Text> : null}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const st = StyleSheet.create({
  wrap: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.45)', paddingHorizontal: 16, paddingBottom: 32 },
  sheet: { borderRadius: DT.radius.xl, backgroundColor: DT.card, padding: 20, gap: 12, ...shadow('2xl') },
  head: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  title: { fontSize: 18, lineHeight: 24, color: DT.ink, ...fo(600) },
  sub: { marginTop: 4, fontSize: 13, lineHeight: 18, color: DT.muted, ...fo(500) },
  close: { width: 44, height: 44, borderRadius: 22, backgroundColor: DT.bgSoft, alignItems: 'center', justifyContent: 'center' },
  search: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, paddingHorizontal: 14, borderRadius: DT.radius.md, borderWidth: 1, borderColor: DT.border, backgroundColor: DT.bg },
  input: { flex: 1, fontSize: 15, color: DT.ink, paddingVertical: 10, ...fo(500) },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: DT.border },
  rowIcon: { width: 36, height: 36, borderRadius: 18, backgroundColor: DT.bgSoft, alignItems: 'center', justifyContent: 'center' },
  rowName: { fontSize: 14, color: DT.ink, ...fo(600) },
  rowAddr: { marginTop: 2, fontSize: 12, color: DT.muted, ...fo(500) },
  error: { fontSize: 13, lineHeight: 18, color: DT.dangerInk, ...fo(600) },
});

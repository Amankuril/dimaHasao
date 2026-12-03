import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Fa from '../Fa';
import { BottomSheet } from '../kit';
import { Field, GreenButton } from './ui';
import { submitHotelReview } from '../../api/dh/hotelApi';
import { color, radii, space, type } from '../../theme';

const LABELS = ['', 'Poor', 'Fair', 'Good', 'Very good', 'Excellent'];

/** Star rating + comment for a stay that is over. The server re-checks eligibility. */
export default function ReviewSheet({ visible, onClose, propertyId, propertyName, onSubmitted }) {
  const insets = useSafeAreaInsets();
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (visible) {
      setRating(0);
      setComment('');
      setError('');
    }
  }, [visible]);

  const submit = async () => {
    if (!rating) return setError('Tap a star to rate your stay.');
    setSending(true);
    setError('');
    try {
      await submitHotelReview({ propertyId, rating, comment: comment.trim() });
      onSubmitted?.();
    } catch (e) {
      setError(e?.response?.data?.message || 'Could not post your review. Please try again.');
    } finally {
      setSending(false);
    }
    return undefined;
  };

  return (
    <BottomSheet visible={visible} onClose={onClose} panelStyle={{ width: '100%' }}>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        bounces={false}
        style={styles.panel}
        contentContainerStyle={{ padding: space.xl, paddingBottom: space.xl + insets.bottom, gap: space.lg }}
      >
        <View style={{ gap: 4 }}>
          <Text style={type.subheading}>Rate your stay</Text>
          {propertyName ? <Text style={[type.small, { color: color.textMuted }]}>{propertyName}</Text> : null}
        </View>

        <View style={{ alignItems: 'center', gap: space.sm }}>
          <View style={styles.stars} accessibilityRole="adjustable" accessibilityLabel={`Rating ${rating} of 5`}>
            {[1, 2, 3, 4, 5].map((n) => (
              <Pressable key={n} onPress={() => setRating(n)} hitSlop={6} accessibilityRole="button" accessibilityLabel={`${n} star${n === 1 ? '' : 's'}`}>
                <Fa name={n <= rating ? 'fa-solid fa-star' : 'fa-regular fa-star'} size={32} color={n <= rating ? color.gold : color.textDisabled} />
              </Pressable>
            ))}
          </View>
          <Text style={[type.small, { color: color.textMuted, minHeight: 18 }]}>{LABELS[rating]}</Text>
        </View>

        <Field
          label="Your review (optional)"
          placeholder="What did you like? Anything the next guest should know?"
          value={comment}
          onChangeText={setComment}
          multiline
          maxLength={2000}
        />

        {error ? <Text style={[type.small, { color: color.danger }]}>{error}</Text> : null}
        <GreenButton title="Post review" loading={sending} loadingTitle="Posting…" disabled={sending} onPress={submit} />
      </ScrollView>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  panel: { backgroundColor: color.surface, borderTopLeftRadius: radii.xl, borderTopRightRadius: radii.xl },
  stars: { flexDirection: 'row', gap: space.md },
});

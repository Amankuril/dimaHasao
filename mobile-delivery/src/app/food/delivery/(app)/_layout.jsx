import { Stack } from 'expo-router';
import { useDeliveryPush } from '../../../../delivery/push';
import { useBackgroundLocation } from '../../../../delivery/backgroundLocation';
import { DeliveryRealtimeShell } from '../../../../delivery/DeliveryRealtimeContext';
import { useIncomingOrderActions } from '../../../../incoming/orderPopup';

// Web: <ProtectedRoute><DeliveryRealtimeShell /></ProtectedRoute> around every signed-in page.
export default function DeliveryAppLayout() {
  useDeliveryPush();
  useBackgroundLocation();
  // Accept / open from the incoming-order popup shown while the app was closed.
  useIncomingOrderActions();
  return (
    <DeliveryRealtimeShell>
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: '#fff' } }}>
        <Stack.Screen name="(tabs)" />
      </Stack>
    </DeliveryRealtimeShell>
  );
}

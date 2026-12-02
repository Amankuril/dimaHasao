// The incoming order-offer task must be defined before anything else runs, including when
// Android wakes a closed app just to deliver a push.
import './src/incoming/orderPopup';
import 'expo-router/entry';

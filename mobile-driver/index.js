// The incoming ride-request task must be defined before anything else runs, including when
// Android wakes a closed app just to deliver a push.
import './src/incoming/rideRequestPopup';
import 'expo-router/entry';

import mongoose from 'mongoose';
import { asyncHandler } from '../../../../utils/asyncHandler.js';
import { ApiError } from '../../../../utils/ApiError.js';
import { RIDE_STATUS } from '../../constants/index.js';
import { Ride } from '../../user/models/Ride.js';
import { matchDrivers } from '../../services/matchingService.js';
import { acceptRideAssignment } from '../../services/rideService.js';
import { cancelRideByAdmin, notifyRideAccepted } from '../../services/dispatchService.js';
import { sendPushNotificationToEntities } from '../../services/pushNotificationService.js';

/*
 * Trip Requests ⋮ menu (admin): assign a driver to a ride that is still
 * searching, and cancel a ride. Track Trip is a client-side jump to Ongoing.
 * These buttons had no handlers at all.
 */
const loadRide = async (id) => {
  if (!mongoose.Types.ObjectId.isValid(String(id))) throw new ApiError(400, 'Invalid ride id');
  const ride = await Ride.findById(id).lean();
  if (!ride) throw new ApiError(404, 'Ride not found');
  return ride;
};

/** Online, approved, free drivers of the ride's vehicle type near its pickup. */
export const getAssignableDrivers = asyncHandler(async (req, res) => {
  const ride = await loadRide(req.params.id);
  if (ride.status !== RIDE_STATUS.SEARCHING || ride.driverId) {
    return res.json({ success: true, data: { drivers: [], reason: 'This ride is no longer looking for a driver.' } });
  }
  const coords = ride.pickupLocation?.coordinates;
  if (!Array.isArray(coords) || coords.length !== 2) {
    return res.json({ success: true, data: { drivers: [], reason: 'This ride has no pickup point.' } });
  }
  // matchDrivers resolves to { zone, drivers, ... }, not the list itself.
  const { drivers } = await matchDrivers(coords, {
    maxDistance: 15000,
    limit: 25,
    vehicleTypeId: ride.vehicleTypeId || null,
    vehicleTypeIds: ride.dispatchVehicleTypeIds || [],
    serviceLocationId: ride.service_location_id || null,
    rideCategory: ride.serviceType === 'intercity' ? 'outstation' : 'taxi',
  });
  res.json({
    success: true,
    data: {
      drivers: (drivers || []).map((d) => ({
        id: String(d._id),
        name: d.name || 'Driver',
        phone: d.phone || '',
        vehicleNumber: d.vehicleNumber || '',
        vehicleType: d.vehicleType || '',
        rating: d.rating ?? null,
        distanceMeters: Number.isFinite(d.distanceMeters) ? Math.round(d.distanceMeters) : null,
      })),
    },
  });
});

export const assignRideDriver = asyncHandler(async (req, res) => {
  const ride = await loadRide(req.params.id);
  const driverId = String(req.body?.driverId || '').trim();
  if (!mongoose.Types.ObjectId.isValid(driverId)) throw new ApiError(400, 'Choose a driver');
  if (ride.status !== RIDE_STATUS.SEARCHING || ride.driverId) {
    throw new ApiError(409, 'This ride is no longer looking for a driver.');
  }
  // Same transaction and checks as a driver accepting the request themselves.
  const accepted = await acceptRideAssignment({ rideId: ride._id, driverId });
  await notifyRideAccepted(accepted);
  sendPushNotificationToEntities({
    driverIds: [driverId],
    title: 'New ride assigned',
    body: 'The admin has assigned you a ride. Open the app to see the pickup.',
    data: { type: 'ride_assigned', rideId: String(accepted._id) },
  }).catch(() => null);
  res.json({ success: true, data: { id: String(accepted._id), status: accepted.status, driverId } });
});

export const cancelRideAsAdmin = asyncHandler(async (req, res) => {
  const ride = await loadRide(req.params.id);
  if ([RIDE_STATUS.COMPLETED, RIDE_STATUS.CANCELLED].includes(ride.status)) {
    throw new ApiError(409, `This ride is already ${ride.status}.`);
  }
  const reason = String(req.body?.reason || '').trim().slice(0, 200) || 'Cancelled by admin';
  const cancelled = await cancelRideByAdmin(ride._id, { reason });
  res.json({ success: true, data: { id: String(cancelled?._id || ride._id), status: cancelled?.status || RIDE_STATUS.CANCELLED } });
});

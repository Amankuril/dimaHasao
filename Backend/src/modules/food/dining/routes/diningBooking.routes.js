import express from 'express';
import {
    createBookingController,
    getMyBookingsController,
    getRestaurantBookingsController,
    updateBookingStatusController,
    createBookingReviewController,
    getMyBookingController,
    cancelMyBookingController
} from '../controllers/diningBooking.controller.js';
import { authMiddleware } from '../../../../core/auth/auth.middleware.js';
import { requireRoles } from '../../../../core/roles/role.middleware.js';
import { requireFeature } from '../../../../core/featureFlags/featureFlags.service.js';

const router = express.Router();

// User bookings endpoints
// Dining switched off (Global admin -> Developer): no new table bookings; existing ones still finish.
router.post('/', authMiddleware, requireRoles('USER'), requireFeature('food', 'dining'), createBookingController);
router.get('/', authMiddleware, requireRoles('USER'), getMyBookingsController);
router.post('/:bookingId/review', authMiddleware, requireRoles('USER'), createBookingReviewController);

// Shared booking view (User checking seating OR Restaurant viewing queue)
router.get('/by-restaurant/:restaurantIdentifier', authMiddleware, requireRoles('USER', 'RESTAURANT'), getRestaurantBookingsController);

// Restaurant status update
router.patch('/:bookingId/status', authMiddleware, requireRoles('RESTAURANT'), updateBookingStatusController);

// Guest: read one booking / cancel it (pending or accepted only). Registered
// after /by-restaurant so that path is never read as a booking id.
router.get('/:bookingId', authMiddleware, requireRoles('USER'), getMyBookingController);
router.patch('/:bookingId/cancel', authMiddleware, requireRoles('USER'), cancelMyBookingController);

export default router;

import Review from '../models/Review.js';
import Property from '../models/Property.js';
import mongoose from 'mongoose';
import Booking from '../models/Booking.js';

/*
 * Who may review a stay: a guest whose stay at this property is over.
 * Checked out, or the check-out date has passed on a booking that was paid
 * (online, or pay-at-hotel) and not cancelled. createReview took anyone's
 * review for any property before; the app's button was a fixed toast.
 */
const PAID_OR_AT_HOTEL = { $or: [{ paymentStatus: 'paid' }, { paymentMethod: 'pay_at_hotel' }] };
const findReviewableStay = (userId, propertyId) =>
  Booking.findOne({
    userId,
    propertyId,
    $or: [
      { bookingStatus: { $in: ['checked_out', 'completed'] } },
      { bookingStatus: { $in: ['confirmed', 'checked_in'] }, checkOutDate: { $lt: new Date() }, ...PAID_OR_AT_HOTEL },
    ],
  }).sort({ checkOutDate: -1 }).select('_id bookingId checkOutDate').lean();

/** GET /reviews/eligibility/:propertyId — may the signed-in guest review this property? */
export const getReviewEligibility = async (req, res) => {
  try {
    const { propertyId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(propertyId)) return res.status(404).json({ message: 'Property not found' });
    if (await Review.exists({ userId: req.user._id, propertyId })) {
      return res.json({ canReview: false, reason: 'already_reviewed', message: 'You have already reviewed this stay.' });
    }
    const stay = await findReviewableStay(req.user._id, propertyId);
    if (!stay) {
      const upcoming = await Booking.exists({ userId: req.user._id, propertyId, bookingStatus: { $in: ['confirmed', 'checked_in'] } });
      return res.json({
        canReview: false,
        reason: upcoming ? 'stay_not_over' : 'no_stay',
        message: upcoming ? 'You can review this stay after you check out.' : 'Only guests who have stayed here can write a review.',
      });
    }
    res.json({ canReview: true, bookingId: String(stay._id) });
  } catch (e) {
    res.status(500).json({ message: 'Could not check review eligibility' });
  }
};

export const getPropertyReviews = async (req, res) => {
  try {
    const { propertyId } = req.params;
    const reviews = await Review.find({ propertyId, status: 'approved' })
      .populate('userId', 'name') // Assuming User model has 'name' field
      .sort({ createdAt: -1 });
    res.json(reviews);
  } catch (e) {
    res.status(500).json({ message: e.message });
  }
};

export const createReview = async (req, res) => {
  try {
    const { propertyId, bookingId, rating, comment } = req.body;
    console.log(`Creating review for Property: ${propertyId}, Rating: ${rating}`);

    if (!propertyId || !rating) {
      return res.status(400).json({ message: 'Property ID and Rating are required' });
    }

    const stars = Math.round(Number(rating));
    if (!Number.isFinite(stars) || stars < 1 || stars > 5) {
      return res.status(400).json({ message: 'Rating must be between 1 and 5' });
    }
    if (!mongoose.Types.ObjectId.isValid(propertyId)) return res.status(404).json({ message: 'Property not found' });

    // Check if user already reviewed this property
    const existingReview = await Review.findOne({ userId: req.user._id, propertyId });
    if (existingReview) {
      return res.status(400).json({ message: 'You have already submitted a review for this property' });
    }

    const stay = await findReviewableStay(req.user._id, propertyId);
    if (!stay) {
      return res.status(403).json({ message: 'You can review a stay after you check out.' });
    }

    const review = await Review.create({
      userId: req.user._id,
      propertyId,
      bookingId: stay._id || bookingId,
      rating: stars,
      comment: String(comment || '').trim().slice(0, 2000),
      status: 'approved'
    });
    console.log('Review created:', review._id);

    // Calculate new stats directly from Reviews collection
    const objectId = new mongoose.Types.ObjectId(propertyId);

    const stats = await Review.aggregate([
      {
        $match: {
          propertyId: objectId,
          status: 'approved'
        }
      },
      {
        $group: {
          _id: '$propertyId',
          avgRating: { $avg: '$rating' },
          totalReviews: { $sum: 1 }
        }
      }
    ]);

    console.log('Aggregation Stats:', stats);

    let avgRating = rating;
    let totalReviews = 1;

    if (stats.length > 0) {
      avgRating = Math.round(stats[0].avgRating * 10) / 10;
      totalReviews = stats[0].totalReviews;
    }

    // Update Property with new stats
    await Property.findByIdAndUpdate(propertyId, {
      avgRating,
      totalReviews
    });
    console.log(`Property ${propertyId} updated: Avg ${avgRating}, Count ${totalReviews}`);

    res.status(201).json(review);
  } catch (e) {
    console.error("Review Submission Error:", e);
    res.status(500).json({ message: e.message });
  }
};

export const getPartnerReviewStats = async (req, res) => {
  try {
    // 1. Get all properties for this partner
    const properties = await Property.find({ partnerId: req.user._id }).select('_id');
    const propertyIds = properties.map(p => p._id);

    // 2. Count reviews that have no reply
    const pendingReviewsCount = await Review.countDocuments({
      propertyId: { $in: propertyIds },
      reply: { $exists: false }
    });

    // 3. Get Average Rating (Overall)
    const stats = await Review.aggregate([
      { $match: { propertyId: { $in: propertyIds } } },
      { $group: { _id: null, avgRating: { $avg: "$rating" } } }
    ]);

    res.json({
      success: true,
      pendingReviews: pendingReviewsCount,
      avgRating: stats.length > 0 ? stats[0].avgRating.toFixed(1) : 0
    });
  } catch (e) {
    res.status(500).json({ message: e.message });
  }
};

export const getPartnerReviews = async (req, res) => {
  try {
    const { status } = req.query; // optional filter: 'pending', 'replied'

    // Get all partner properties
    const properties = await Property.find({ partnerId: req.user._id }).select('_id propertyName');
    const propertyIds = properties.map(p => p._id);

    const query = { propertyId: { $in: propertyIds } };

    if (status === 'pending') {
      query.reply = { $exists: false };
    } else if (status === 'replied') {
      query.reply = { $exists: true };
    }

    const reviews = await Review.find(query)
      .populate('userId', 'name')
      .populate('propertyId', 'propertyName')
      .sort({ createdAt: -1 });

    res.json(reviews);
  } catch (e) {
    res.status(500).json({ message: e.message });
  }
};

export const replyToReview = async (req, res) => {
  try {
    const { reviewId } = req.params;
    const { reply } = req.body;

    if (!reply) return res.status(400).json({ message: 'Reply content is required' });

    const review = await Review.findById(reviewId).populate('propertyId');
    if (!review) return res.status(404).json({ message: 'Review not found' });

    // Verify ownership
    if (String(review.propertyId.partnerId) !== String(req.user._id)) {
      return res.status(403).json({ message: 'Not authorized to reply to this review' });
    }

    review.reply = reply;
    review.replyAt = new Date();
    await review.save();

    res.json({ success: true, review });
  } catch (e) {
    res.status(500).json({ message: e.message });
  }
};

export const toggleHelpful = async (req, res) => {
  try {
    const { reviewId } = req.params;
    const userId = req.user._id;

    const review = await Review.findById(reviewId);
    if (!review) return res.status(404).json({ message: 'Review not found' });

    // Ensure array exists
    if (!review.helpfulVotes) review.helpfulVotes = [];

    const index = review.helpfulVotes.indexOf(userId);
    let isHelpful = false;

    if (index === -1) {
      // Add vote
      review.helpfulVotes.push(userId);
      isHelpful = true;
    } else {
      // Remove vote
      review.helpfulVotes.splice(index, 1);
      isHelpful = false;
    }

    await review.save();

    res.json({
      success: true,
      helpfulCount: review.helpfulVotes.length,
      isHelpful
    });
  } catch (e) {
    res.status(500).json({ message: e.message });
  }
};

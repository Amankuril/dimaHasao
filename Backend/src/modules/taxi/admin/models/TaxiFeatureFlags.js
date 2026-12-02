import mongoose from 'mongoose';

/*
 * One document (key 'global') holding the developer-only switches for the taxi
 * flows beyond normal point-to-point rides. See services/featureFlagService.js
 * for the catalogue, defaults and enforcement.
 */
const taxiFeatureFlagsSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true, default: 'global' },
    flags: { type: mongoose.Schema.Types.Mixed, default: {} },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'FoodAdmin', default: null },
  },
  { timestamps: true, minimize: false },
);

export const TaxiFeatureFlags =
  mongoose.models.TaxiFeatureFlags || mongoose.model('TaxiFeatureFlags', taxiFeatureFlagsSchema);

export default TaxiFeatureFlags;

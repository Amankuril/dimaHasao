import mongoose from 'mongoose';

/** One document per module ('taxi', 'food') holding its developer feature flags. */
const featureFlagsSchema = new mongoose.Schema(
  {
    module: { type: String, required: true, unique: true, trim: true },
    flags: { type: mongoose.Schema.Types.Mixed, default: {} },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'FoodAdmin', default: null },
  },
  { timestamps: true, minimize: false },
);

export const PlatformFeatureFlags =
  mongoose.models.PlatformFeatureFlags || mongoose.model('PlatformFeatureFlags', featureFlagsSchema);

export default PlatformFeatureFlags;

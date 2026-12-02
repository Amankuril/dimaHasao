import crypto from "crypto";
import { isIssuedBeforePasswordChange } from "./tokenRevocation.js";
import ms from "ms";
import { FoodUser } from "../users/user.model.js";
import { FoodAdmin } from "../admin/admin.model.js";
import { ADMIN_LEVELS } from "../admin/adminHierarchy.constants.js";
import { serializeAdminContext } from "../admin/adminHierarchy.service.js";
import { AdminResetOtp } from "../admin/adminResetOtp.model.js";
import { FoodRestaurant } from "../../modules/food/restaurant/models/restaurant.model.js";
import { FoodDeliveryPartner } from "../../modules/food/delivery/models/deliveryPartner.model.js";
import { FoodReferralSettings } from "../../modules/food/admin/models/referralSettings.model.js";
import { FoodReferralLog } from "../../modules/food/admin/models/referralLog.model.js";
import { createOrUpdateOtp, verifyOtp } from "../otp/otp.service.js";
import { signAccessToken, signRefreshToken } from "./token.util.js";
import { buildUnifiedUserSession } from "./unifiedUserSession.js";
import { FoodRefreshToken } from "../refreshTokens/refreshToken.model.js";
import { ValidationError, AuthError } from "./errors.js";
import { config } from "../../config/env.js";
import { logger } from "../../utils/logger.js";
import { sendAdminResetOtpEmail } from "../../utils/email.js";
import mongoose from "mongoose";
import { ensureReferralCode, resolveReferrerId } from "../referrals/referralCode.js";
import { creditReferralReward } from "../../modules/food/user/services/userWallet.service.js";
import { ALL_ADMIN_MODULES } from "../admin/adminHierarchy.constants.js";

const ROLES = {
  USER: "USER",
  RESTAURANT: "RESTAURANT",
  DELIVERY_PARTNER: "DELIVERY_PARTNER",
  ADMIN: "ADMIN",
};

/** Constant-time string compare; hashing first makes the lengths equal. */
const otpMatches = (expected, given) => {
  const a = crypto.createHash("sha256").update(String(expected)).digest();
  const b = crypto.createHash("sha256").update(String(given)).digest();
  return crypto.timingSafeEqual(a, b);
};

const normalizePhone10 = (value) => String(value || "").replace(/\D/g, "").slice(-10);

const previewToken = (token) => {
  const normalized = String(token || "").trim();
  if (!normalized) return "<empty>";
  if (normalized.length <= 16) return normalized;
  return `${normalized.slice(0, 8)}...${normalized.slice(-8)}`;
};

const withTimeout = async (promise, timeoutMs, label) => {
  let timeoutId;
  const timeoutPromise = new Promise((_, reject) => {
    timeoutId = setTimeout(() => {
      reject(new Error(`${label} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    clearTimeout(timeoutId);
  }
};

export const requestUserOtp = async (phone) => {
  if (!phone) {
    throw new ValidationError("Phone is required");
  }

  const existingUser = await FoodUser.findOne({ phone }).select("_id name").lean();
  const otp = await createOrUpdateOtp(phone, "user");
  // TODO: integrate SMS provider here
  const shouldExposeOtp =
    config.nodeEnv !== "production" || config.useDefaultOtp;
  return {
    ...(shouldExposeOtp ? { otp } : {}),
    isExistingUser: Boolean(existingUser?._id),
    needsNamePrompt:
      !existingUser?._id ||
      !existingUser?.name ||
      String(existingUser.name).trim() === "" ||
      String(existingUser.name).toLowerCase() === "null",
  };
};

export const verifyUserOtpAndLogin = async (
  phone,
  otp,
  ref,
  fcmToken,
  platform,
  name,
) => {
  const loginStart = Date.now();
  logger.info(`[Auth Verify] Start verifyUserOtpAndLogin phone=${phone}`);
  const result = await verifyOtp(phone, otp, "user");
  logger.info(
    `[Auth Verify] OTP checked in ${Date.now() - loginStart}ms phone=${phone} valid=${result.valid}`,
  );

  if (!result.valid) {
    throw new AuthError(result.reason || "OTP verification failed");
  }

  let userDoc = await FoodUser.findOne({ phone });
  logger.info(
    `[Auth Verify] User lookup done in ${Date.now() - loginStart}ms phone=${phone}`,
  );
  
  // Ensure user exists and mark as verified on successful OTP.
  // Check if user is new or hasn't provided a name yet
  const needsNamePrompt = !userDoc || !userDoc.name || String(userDoc.name).trim() === "" || String(userDoc.name).toLowerCase() === "null";
  const isNewUser = needsNamePrompt;
  const trimmedName = typeof name === "string" ? name.trim() : "";

  if (!userDoc) {
    userDoc = await FoodUser.create({
      phone,
      isVerified: true,
      ...(trimmedName ? { name: trimmedName } : {}),
    });
  } else {
    let needsSave = false;
    if (!userDoc.isVerified) {
      userDoc.isVerified = true;
      needsSave = true;
    }
    if (trimmedName && !userDoc.name) {
      userDoc.name = trimmedName;
      needsSave = true;
    }
    if (needsSave) await userDoc.save();
  }

  // Block login for deactivated users
  if (userDoc.isActive === false) {
    throw new AuthError(
      "Your account has been deactivated. Please contact support.",
    );
  }

  // Update FCM token in background so login is not blocked on this write.
  if (fcmToken) {
    const tokenField = platform === "mobile" ? "fcmTokenMobile" : "fcmTokens";
    const existingCount = Array.isArray(userDoc?.[tokenField])
      ? userDoc[tokenField].length
      : 0;
    logger.info(
      `[Auth Verify] FCM login-save start userId=${userDoc._id} phone=${phone} platform=${platform || "web"} field=${tokenField} existingCount=${existingCount} tokenPreview=${previewToken(fcmToken)}`,
    );
    try {
      const updateResult = await FoodUser.updateOne(
        { _id: userDoc._id },
        { $addToSet: { [tokenField]: String(fcmToken).trim() } },
      );
      const refreshedUser = await FoodUser.findById(userDoc._id)
        .select(`${tokenField}`)
        .lean();
      const refreshedCount = Array.isArray(refreshedUser?.[tokenField])
        ? refreshedUser[tokenField].length
        : 0;
      logger.info(
        `[Auth Verify] FCM login-save success userId=${userDoc._id} field=${tokenField} matched=${updateResult?.matchedCount || 0} modified=${updateResult?.modifiedCount || 0} newCount=${refreshedCount}`,
      );
    } catch (err) {
      logger.warn(
        `[Auth Verify] FCM token update failed for user ${userDoc._id}: ${err.message}`,
      );
    }
  }

  await ensureReferralCode(userDoc);

  // Referral crediting: only for brand new accounts.
  const refRaw = typeof ref === "string" ? String(ref).trim() : "";
  if (isNewUser && refRaw) {
    try {
      const referrerId = await resolveReferrerId(FoodUser, refRaw);

      if (referrerId) {
        if (String(referrerId) !== String(userDoc._id)) {
          const [referrer, settingsDoc] = await Promise.all([
            FoodUser.findById(referrerId).select("_id referralCount").lean(),
            FoodReferralSettings.findOne({ isActive: true })
              .sort({ createdAt: -1 })
              .lean(),
          ]);

          if (referrer && settingsDoc) {
            const reward = Math.max(
              0,
              Number(settingsDoc.referralRewardUser) || 0,
            );
            const limit = Math.max(
              0,
              Number(settingsDoc.referralLimitUser) || 0,
            );

            if (
              reward > 0 &&
              limit > 0 &&
              Number(referrer.referralCount || 0) < limit
            ) {
              userDoc.referredBy = referrerId;
              await userDoc.save();

              const log = await FoodReferralLog.create({
                referrerId,
                refereeId: userDoc._id,
                role: "USER",
                rewardAmount: reward,
                status: "credited",
              });

              await Promise.all([
                FoodUser.updateOne(
                  { _id: referrerId },
                  { $inc: { referralCount: 1 } },
                ),
                creditReferralReward(referrerId, reward, {
                  role: "USER",
                  refereeId: String(userDoc._id),
                  referralLogId: String(log._id),
                }),
              ]);
            } else {
              await FoodReferralLog.create({
                referrerId,
                refereeId: userDoc._id,
                role: "USER",
                rewardAmount: reward,
                status: "rejected",
                reason:
                  reward <= 0
                    ? "reward_disabled"
                    : limit <= 0
                      ? "limit_disabled"
                      : "limit_reached",
              });
            }
          }
        }
      }
    } catch (e) {
      // Never fail login due to referral errors.
      logger?.warn?.({ err: e }, "Referral crediting failed (user)");
    }
  }

  const user = userDoc.toObject();
  const unifiedSession = buildUnifiedUserSession(userDoc);

  const accessToken = unifiedSession.accessToken;
  const refreshToken = unifiedSession.refreshToken;

  const ttlMs = ms(config.jwtRefreshExpiresIn || "7d");
  const expiresAt = new Date(Date.now() + ttlMs);

  try {
    await withTimeout(
      FoodRefreshToken.create({
        userId: user._id,
        token: refreshToken,
        expiresAt,
      }),
      1500,
      "FoodRefreshToken.create",
    );
  } catch (err) {
    logger.warn(
      `[Auth Verify] Refresh token persistence skipped due to slowdown for phone=${phone}: ${err.message}`,
    );
  }
  logger.info(
    `[Auth Verify] Login success phone=${phone} total=${Date.now() - loginStart}ms`,
  );

  return {
    accessToken,
    refreshToken,
    user,
    isNewUser,
    taxiAuth: unifiedSession.taxiAuth,
  };
};

export const adminLogin = async (email, password) => {
  if (!email || !password) {
    throw new ValidationError("Email and password are required");
  }

  const normalizedEmail = String(email).trim().toLowerCase();
  let admin = await FoodAdmin.findOne({ email: normalizedEmail });

  // A default superadmin used to be auto-created here on the first login with
  // a hardcoded email and password (both in git). On any database where that
  // email did not exist yet — production included — anyone could log in as a
  // brand-new platform superadmin. Admins are created by
  // scripts/seed-super-admin.js or from the admin panel.
  if (!admin) {
    throw new AuthError("Invalid credentials");
  }

  const isMatch = await admin.comparePassword(password);
  if (!isMatch) {
    throw new AuthError("Invalid credentials");
  }

  // Checked after the password so the response does not reveal which emails
  // belong to disabled accounts. /v1/admin already refused these; login did
  // not, so a deactivated admin could still sign in to every other panel.
  if (admin.isActive === false) {
    throw new AuthError("This admin account has been deactivated");
  }

  const payload = { userId: admin._id.toString(), role: "ADMIN" };

  const accessToken = signAccessToken(payload);
  const refreshToken = signRefreshToken(payload);

  const ttlMs = ms(config.jwtRefreshExpiresIn || "7d");
  const expiresAt = new Date(Date.now() + ttlMs);

  await FoodRefreshToken.create({
    userId: admin._id,
    token: refreshToken,
    expiresAt,
  });

  const userObj = admin.toObject();
  delete userObj.password;
  return {
    accessToken,
    refreshToken,
    user: {
      ...userObj,
      ...serializeAdminContext(userObj),
    },
  };
};

export const requestRestaurantOtp = async (phone) => {
  if (!phone) {
    throw new ValidationError("Phone is required");
  }
  const otp = await createOrUpdateOtp(phone, "restaurant");
  // Only expose OTP in response when in default/dev mode — never in production with real SMS
  const shouldExposeOtp =
    config.nodeEnv !== "production" || config.useDefaultOtp;
  return shouldExposeOtp ? { otp } : {};
};

export const verifyRestaurantOtpAndLogin = async (phone, otp, fcmToken, platform) => {
  const result = await verifyOtp(phone, otp, "restaurant");
  if (!result.valid) {
    throw new AuthError(result.reason || "OTP verification failed");
  }

  // Restaurants may store ownerPhone with country code or formatting.
  // Match by exact phone, last-10 digits, or suffix match to avoid false "needsRegistration".
  const digits = String(phone || "").replace(/\D/g, "");
  const last10 = digits.slice(-10);
  const phoneCandidates = [phone, digits, last10].filter(Boolean);
  const phoneOrFields = (field) => [
    { [field]: { $in: phoneCandidates } },
    ...(last10 ? [{ [field]: { $regex: new RegExp(last10 + "$") } }] : []),
  ];

  const restaurant = await FoodRestaurant.findOne({
    $or: [
      ...phoneOrFields("ownerPhone"),
      ...phoneOrFields("primaryContactNumber"),
    ],
  });
  let restaurantDoc = restaurant;

  if (!restaurantDoc) {
    // Phone has been successfully verified, but no restaurant exists yet.
    // Frontend will use this to redirect into registration/onboarding.
    return {
      needsRegistration: true,
      phone,
    };
  }

  // Update FCM token if provided
  if (fcmToken) {
    let isModified = false;
    if (platform === "mobile") {
      if (!restaurantDoc.fcmTokenMobile) restaurantDoc.fcmTokenMobile = [];
      if (!restaurantDoc.fcmTokenMobile.includes(fcmToken)) {
        restaurantDoc.fcmTokenMobile.push(fcmToken);
        isModified = true;
      }
    } else {
      if (!restaurantDoc.fcmTokens) restaurantDoc.fcmTokens = [];
      if (!restaurantDoc.fcmTokens.includes(fcmToken)) {
        restaurantDoc.fcmTokens.push(fcmToken);
        isModified = true;
      }
    }
    if (isModified) {
      await restaurantDoc.save();
    }
  }

  // If restaurant approval status is used, only allow login for approved restaurants.
  if (restaurantDoc.status && restaurantDoc.status !== "approved") {
    throw new AuthError(
      restaurantDoc.status === "pending"
        ? "Your restaurant registration is pending approval."
        : "Your restaurant registration has been rejected. Please contact support.",
    );
  }

  const payload = { userId: restaurantDoc._id.toString(), role: ROLES.RESTAURANT };
  const accessToken = signAccessToken(payload);
  const refreshToken = signRefreshToken(payload);
  const ttlMs = ms(config.jwtRefreshExpiresIn || "7d");
  const expiresAt = new Date(Date.now() + ttlMs);

  await FoodRefreshToken.create({
    userId: restaurantDoc._id,
    token: refreshToken,
    expiresAt,
  });

  return {
    accessToken,
    refreshToken,
    user: restaurantDoc,
    needsRegistration: false,
  };
};

export const requestDeliveryOtp = async (phone) => {
  if (!phone) {
    throw new ValidationError("Phone is required");
  }
  const otp = await createOrUpdateOtp(phone, "delivery");
  // Only expose OTP in response when in default/dev mode — never in production with real SMS
  const shouldExposeOtp =
    config.nodeEnv !== "production" || config.useDefaultOtp;
  return shouldExposeOtp ? { otp } : {};
};

const normalizePhoneForDelivery = (phone) => {
  const digits = String(phone || "").replace(/\D/g, "");
  return digits.slice(-10) || null;
};

export const verifyDeliveryOtpAndLogin = async (phone, otp, fcmToken, platform) => {
  const result = await verifyOtp(phone, otp, "delivery");
  if (!result.valid) {
    throw new AuthError(result.reason || "OTP verification failed");
  }

  const normalized = normalizePhoneForDelivery(phone);
  if (!normalized) {
    return { needsRegistration: true, phone };
  }

  let deliveryPartner = await FoodDeliveryPartner.findOne({
    $or: [
      { phone: normalized },
      { phone: { $regex: new RegExp(normalized + "$") } },
    ],
  });



  if (!deliveryPartner) {
    return { needsRegistration: true, phone };
  }

  // Update FCM token if provided - CRITICAL: do this BEFORE returning pendingApproval
  // so we can notify them when approved.
  if (fcmToken) {
    let isModified = false;
    if (platform === "mobile") {
      if (!deliveryPartner.fcmTokenMobile) deliveryPartner.fcmTokenMobile = [];
      if (!deliveryPartner.fcmTokenMobile.includes(fcmToken)) {
        deliveryPartner.fcmTokenMobile.push(fcmToken);
        isModified = true;
      }
    } else {
      if (!deliveryPartner.fcmTokens) deliveryPartner.fcmTokens = [];
      if (!deliveryPartner.fcmTokens.includes(fcmToken)) {
        deliveryPartner.fcmTokens.push(fcmToken);
        isModified = true;
      }
    }
    if (isModified) {
      await deliveryPartner.save();
    }
  }

  if (deliveryPartner.status && deliveryPartner.status !== "approved") {
    const isRejected = deliveryPartner.status === "rejected";
    return {
      pendingApproval: true,
      isRejected,
      rejectionReason: isRejected ? deliveryPartner.rejectionReason : null,
      message:
        isRejected
          ? (deliveryPartner.rejectionReason 
              ? `Your account was rejected: ${deliveryPartner.rejectionReason}`
              : "Your delivery account was not approved. Please contact support.")
          : "Your account is pending admin verification. You will be notified once approved.",
    };
  }

  const payload = {
    userId: deliveryPartner._id.toString(),
    role: ROLES.DELIVERY_PARTNER,
  };
  const accessToken = signAccessToken(payload);
  const refreshToken = signRefreshToken(payload);
  const ttlMs = ms(config.jwtRefreshExpiresIn || "7d");
  const expiresAt = new Date(Date.now() + ttlMs);

  await FoodRefreshToken.create({
    userId: deliveryPartner._id,
    token: refreshToken,
    expiresAt,
  });

  return {
    accessToken,
    refreshToken,
    user: deliveryPartner,
    needsRegistration: false,
  };
};

export const logout = async (refreshToken, fcmToken, platform) => {
  if (!refreshToken) {
    throw new ValidationError("Refresh token is required");
  }

  // 1. Remove specific FCM token from ALL collections if provided
  if (fcmToken) {
    console.log(`[FCM-Logout] Starting logout-driven token removal: platform=${platform}, tokenPreview=${fcmToken?.slice(0, 10)}...`);
    
    // We try to remove the token from all 4 possible models regardless of the user ID, 
    // ensuring no stale connections are left across any role or app the user was logged into.
    const field = platform === "mobile" ? "fcmTokenMobile" : "fcmTokens";
    const models = [FoodUser, FoodRestaurant, FoodDeliveryPartner, FoodAdmin];
    
    try {
      await Promise.all([
        ...models.map((model) =>
          model.updateMany(
            { [field]: fcmToken },
            { $pull: { [field]: fcmToken } },
          ),
        ),
        // The incoming-order popup capability goes with the token.
        FoodDeliveryPartner.updateMany({ pushPopupTokens: fcmToken }, { $pull: { pushPopupTokens: fcmToken } }),
      ]);
      console.log("[FCM-Logout] Token removed from all collections successfully");
    } catch (err) {
      logger.warn({ err }, "Failed to remove FCM token from all collections during logout");
    }
  }

  // 2. Invalidate the refresh token (standard logout procedure)
  const deleted = await FoodRefreshToken.deleteOne({ token: refreshToken });
  return { invalidated: deleted.deletedCount > 0 };
};

export const getProfile = async (userId, role) => {
  if (!userId || !role) {
    throw new AuthError("Invalid token payload");
  }
  let profile = null;
  const id = userId;

  switch (role) {
    case ROLES.USER:
      profile = await FoodUser.findById(id).lean();
      break;
    case ROLES.ADMIN:
      profile = await FoodAdmin.findById(id).select("-password").lean();
      break;
    case ROLES.RESTAURANT:
      {
        const doc = await FoodRestaurant.findById(id).lean();
        if (!doc) break;

        const location =
          doc.addressLine1 ||
          doc.addressLine2 ||
          doc.area ||
          doc.city ||
          doc.state ||
          doc.pincode ||
          doc.landmark
            ? {
                addressLine1: doc.addressLine1 || "",
                addressLine2: doc.addressLine2 || "",
                area: doc.area || "",
                city: doc.city || "",
                state: doc.state || "",
                pincode: doc.pincode || "",
                landmark: doc.landmark || "",
              }
            : null;

        const menuImages = Array.isArray(doc.menuImages)
          ? doc.menuImages
              .map((m) => (m && (typeof m === "string" ? m : m.url)) || null)
              .filter(Boolean)
              .map((url) => ({ url, publicId: null }))
          : [];

        profile = {
          id: doc._id,
          _id: doc._id,
          // Frontend expects "name" and "location" for restaurant screens.
          name: doc.restaurantName || "",
          restaurantName: doc.restaurantName || "",
          cuisines: Array.isArray(doc.cuisines) ? doc.cuisines : [],
          location,
          ownerName: doc.ownerName || "",
          ownerEmail: doc.ownerEmail || "",
          ownerPhone: doc.ownerPhone || "",
          primaryContactNumber: doc.primaryContactNumber || "",
          profileImage: doc.profileImage ? { url: doc.profileImage } : null,
          menuImages,
          coverImages: [],
          openingTime: doc.openingTime || null,
          closingTime: doc.closingTime || null,
          openDays: Array.isArray(doc.openDays) ? doc.openDays : [],
          status: doc.status || null,
          createdAt: doc.createdAt,
          updatedAt: doc.updatedAt,
          // These fields may not exist yet in DB, keep stable defaults for UI.
          rating: typeof doc.rating === "number" ? doc.rating : 0,
          totalRatings:
            typeof doc.totalRatings === "number" ? doc.totalRatings : 0,
        };
      }
      break;
    case ROLES.DELIVERY_PARTNER: {
      const partner = await FoodDeliveryPartner.findById(id).lean();
      if (!partner) break;
      const deliveryId = partner._id
        ? `DP-${partner._id.toString().slice(-8).toUpperCase()}`
        : null;
      profile = {
        ...partner,
        email: partner.email || null,
        deliveryId,
        status: partner.status === "rejected" ? "blocked" : partner.status,
        profileImage: partner.profilePhoto
          ? { url: partner.profilePhoto }
          : null,
        documents: {
          aadhar:
            partner.aadharPhoto || partner.aadharNumber
              ? {
                  number: partner.aadharNumber || null,
                  document: partner.aadharPhoto || null,
                }
              : null,
          pan:
            partner.panPhoto || partner.panNumber
              ? {
                  number: partner.panNumber || null,
                  document: partner.panPhoto || null,
                }
              : null,
          drivingLicense: partner.drivingLicensePhoto || partner.drivingLicenseNumber
            ? {
                number: partner.drivingLicenseNumber || null,
                document: partner.drivingLicensePhoto || null,
              }
            : null,
          bankDetails:
            partner.bankAccountHolderName ||
            partner.bankAccountNumber ||
            partner.bankIfscCode ||
            partner.bankName ||
            partner.upiId ||
            partner.upiQrCode
              ? {
                  accountHolderName: partner.bankAccountHolderName || null,
                  accountNumber: partner.bankAccountNumber || null,
                  ifscCode: partner.bankIfscCode || null,
                  bankName: partner.bankName || null,
                  upiId: partner.upiId || null,
                  upiQrCode: partner.upiQrCode || null,
                }
              : null,
        },
        location:
          partner.address || partner.city || partner.state
            ? {
                addressLine1: partner.address,
                city: partner.city,
                state: partner.state,
              }
            : null,
        vehicle:
          partner.vehicleType || partner.vehicleName || partner.vehicleNumber
            ? {
                type: partner.vehicleType,
                brand: partner.vehicleName,
                model: partner.vehicleName,
                number: partner.vehicleNumber,
              }
            : null,
      };
      break;
    }
    default:
      throw new AuthError("Unknown role");
  }

  if (!profile) {
    throw new AuthError("Profile not found");
  }
  return { user: profile };
};

// The same list the schema enums on. It used to be a hand-maintained copy that
// had fallen behind — it omitted 'quickCommerce', so a quick-commerce admin
// silently lost that access the next time they saved their profile.
const ADMIN_SERVICES_ALLOWED = ALL_ADMIN_MODULES;

/** Update admin profile (name, email, phone, profileImage). Only for ADMIN role. */
export const updateAdminProfile = async (userId, body) => {
  if (!userId) {
    throw new AuthError("Invalid token payload");
  }
  const admin = await FoodAdmin.findById(userId);
  if (!admin) {
    throw new AuthError("Profile not found");
  }
  if (body.name !== undefined) admin.name = String(body.name || "").trim();
  if (body.email !== undefined) {
    const normalizedEmail = String(body.email || "")
      .trim()
      .toLowerCase();
    if (!normalizedEmail) {
      throw new ValidationError("Email is required");
    }
    if (normalizedEmail !== admin.email) {
      const duplicateAdmin = await FoodAdmin.findOne({
        _id: { $ne: admin._id },
        email: normalizedEmail,
      })
        .select("_id")
        .lean();
      if (duplicateAdmin) {
        throw new ValidationError("Email is already in use");
      }
    }
    admin.email = normalizedEmail;
  }
  if (body.phone !== undefined) admin.phone = String(body.phone || "").trim();
  if (body.profileImage !== undefined)
    admin.profileImage = String(body.profileImage || "").trim();
  // Normalize servicesAccess so legacy values (e.g. 'zomato') don't fail schema validation on save
  if (Array.isArray(admin.servicesAccess)) {
    const valid = admin.servicesAccess.filter((s) =>
      ADMIN_SERVICES_ALLOWED.includes(s),
    );
    admin.servicesAccess = valid.length ? valid : ["food"];
  } else {
    admin.servicesAccess = ["food"];
  }
  await admin.save();
  const profile = admin.toObject();
  delete profile.password;
  return { user: profile };
};

/** Change admin password. Only for ADMIN role. */
export const changeAdminPassword = async (
  userId,
  currentPassword,
  newPassword,
) => {
  if (!userId) {
    throw new AuthError("Invalid token payload");
  }
  const admin = await FoodAdmin.findById(userId);
  if (!admin) {
    throw new AuthError("Profile not found");
  }
  const isMatch = await admin.comparePassword(currentPassword);
  if (!isMatch) {
    throw new AuthError("Current password is incorrect");
  }
  if (!newPassword || String(newPassword).length < 6) {
    throw new ValidationError("New password must be at least 6 characters");
  }
  admin.password = newPassword;
  await admin.save();

  // Every session made with the old password ends here: the access tokens by
  // passwordChangedAt (set in the model's pre-save), the refresh tokens now.
  // The admin who made the change keeps working on the fresh pair returned
  // below, which the panel stores.
  await FoodRefreshToken.deleteMany({ userId: admin._id });
  const sessionPayload = { userId: admin._id.toString(), role: "ADMIN" };
  const accessToken = signAccessToken(sessionPayload);
  const refreshToken = signRefreshToken(sessionPayload);
  await FoodRefreshToken.create({
    userId: admin._id,
    token: refreshToken,
    expiresAt: new Date(Date.now() + ms(config.jwtRefreshExpiresIn || "7d")),
  });

  try {
    const { notifyAdminsSafely } = await import("../../core/notifications/firebase.service.js");
    void notifyAdminsSafely({
      title: "Security Alert: Password Changed 🔐",
      body: `The password for admin account ${admin.email} has been changed. If this was not you, please contact support immediately.`,
      data: {
        type: "security_alert",
        subType: "password_change",
        email: admin.email
      }
    });
  } catch (e) {
    console.error("Failed to notify admins of password change:", e);
  }

  return { success: true, accessToken, refreshToken };
};

/** Admin forgot password: request OTP. Only accepts email that is registered as admin. */
export const requestAdminForgotPasswordOtp = async (email) => {
  const normalizedEmail = String(email || "")
    .trim()
    .toLowerCase();
  if (!normalizedEmail) {
    throw new ValidationError("Email is required");
  }

  const genericResponse = {
    success: true,
    message: "If this email is registered, you will receive an OTP shortly.",
  };

  // Same answer for unknown emails, so this cannot be used to discover which
  // addresses are admin accounts.
  const admin = await FoodAdmin.findOne({ email: normalizedEmail });
  if (!admin) {
    return genericResponse;
  }

  // Always random. USE_DEFAULT_OTP used to make this a fixed "123456", which —
  // with that flag on in production — let anyone reset any admin's password,
  // the superadmin's included. The flag is for consumer phone OTP testing only.
  const otp = String(crypto.randomInt(100000, 1000000));
  const ttlMs = (config.otpExpiryMinutes || 10) * 60 * 1000;
  const expiresAt = new Date(Date.now() + ttlMs);

  await AdminResetOtp.findOneAndUpdate(
    { email: normalizedEmail },
    { otp, expiresAt, attempts: 0 },
    { upsert: true, new: true },
  );

  const sent = await sendAdminResetOtpEmail(normalizedEmail, otp);
  if (!sent) {
    logger.warn(
      `Admin OTP not sent by email to ${normalizedEmail}; check SMTP config.`,
    );
  }

  return genericResponse;
};

/** Admin forgot password: verify OTP and set new password in one call. */
export const resetAdminPasswordWithOtp = async (email, otp, newPassword) => {
  const normalizedEmail = String(email || "")
    .trim()
    .toLowerCase();
  const otpStr = String(otp || "").replace(/\D/g, "");
  if (!normalizedEmail || !otpStr) {
    throw new ValidationError("Email and OTP are required");
  }
  if (!newPassword || String(newPassword).length < 6) {
    throw new ValidationError("New password must be at least 6 characters");
  }

  const record = await AdminResetOtp.findOne({ email: normalizedEmail });
  if (!record) {
    throw new AuthError("OTP not found or expired. Please request a new code.");
  }
  if (record.expiresAt < new Date()) {
    await record.deleteOne();
    throw new AuthError("OTP has expired. Please request a new code.");
  }
  // Count the attempt atomically before comparing. Incrementing in memory and
  // saving after let parallel guesses all read the same low count and blow
  // straight past the limit.
  const maxAttempts = config.otpMaxAttempts || 5;
  const counted = await AdminResetOtp.findOneAndUpdate(
    { _id: record._id, attempts: { $lt: maxAttempts } },
    { $inc: { attempts: 1 } },
    { new: true },
  );
  if (!counted) {
    throw new AuthError("Too many attempts. Please request a new code.");
  }
  if (!otpMatches(counted.otp, otpStr)) {
    throw new AuthError("Invalid OTP.");
  }

  const admin = await FoodAdmin.findOne({ email: normalizedEmail });
  if (!admin) {
    await record.deleteOne();
    throw new AuthError("Account not found.");
  }

  admin.password = newPassword;
  await admin.save();
  await record.deleteOne();
  // A reset is how a compromised account is recovered: end every session.
  await FoodRefreshToken.deleteMany({ userId: admin._id });

  try {
    const { notifyAdminsSafely } = await import("../../core/notifications/firebase.service.js");
    void notifyAdminsSafely({
      title: "Security Alert: Password Reset Successful 🔐",
      body: `The password for admin account ${admin.email} has been reset via OTP.`,
      data: {
        type: "security_alert",
        subType: "password_reset",
        email: admin.email
      }
    });
  } catch (e) {
    console.error("Failed to notify admins of password reset:", e);
  }

  return { success: true, message: "Password reset successfully." };
};

/*
 * Refresh-token rotation.
 *
 * Every refresh now issues a new refresh token and marks the old one rotated.
 * REFRESH_TOKEN_ROTATION decides what a rotated token is still good for:
 *
 *   compat (default) — it keeps working until it expires, exactly as before.
 *     Needed while installed apps still ignore the new token the response
 *     carries (the web app and mobile-delivery did, until this change).
 *   enforce — it works for a 60s grace window (two tabs refreshing at once),
 *     after which presenting it again is treated as theft: every refresh token
 *     the account holds is revoked.
 *
 * Flip to enforce once the app builds that store the rotated token are out.
 */
const ROTATION_GRACE_MS = 60 * 1000;
const rotationEnforced = () =>
  String(process.env.REFRESH_TOKEN_ROTATION || "compat").trim().toLowerCase() === "enforce";

/** The account behind a refresh token must still exist and be allowed in. */
const assertRefreshSubjectActive = async (payload, stored) => {
  const role = String(payload?.role || "").toUpperCase();
  if (role === "USER") {
    const u = await FoodUser.findById(payload.userId).select("isActive").lean();
    if (!u || u.isActive === false) throw new AuthError("User account is deactivated");
  } else if (role === "ADMIN") {
    // A deleted or disabled admin kept minting fresh ADMIN tokens from a
    // still-valid refresh token; and a refresh token from before a password
    // change must die with the old password.
    const a = await FoodAdmin.findById(payload.userId).select("isActive passwordChangedAt").lean();
    if (!a || a.isActive === false) throw new AuthError("Admin account is deactivated");
    if (isIssuedBeforePasswordChange(a, stored.createdAt)) {
      throw new AuthError("Session expired after a password change. Please sign in again.");
    }
  } else if (role === "RESTAURANT") {
    const r = await FoodRestaurant.findById(payload.userId).select("status").lean();
    if (!r || ["deleted", "banned"].includes(String(r.status || "").toLowerCase())) {
      throw new AuthError("Restaurant account is not active");
    }
  } else if (role === "DELIVERY_PARTNER") {
    const d = await FoodDeliveryPartner.findById(payload.userId).select("status isActive").lean();
    if (!d || d.isActive === false || String(d.status || "").toLowerCase() === "deleted") {
      throw new AuthError("Delivery partner account is not active");
    }
  }
};

export const refreshAccessToken = async (token) => {
  if (!token) {
    throw new ValidationError("Refresh token is required");
  }

  const stored = await FoodRefreshToken.findOne({ token }).lean();
  if (!stored) {
    throw new AuthError("Invalid refresh token");
  }

  const jwt = await import("jsonwebtoken");
  let payload;
  try {
    payload = jwt.default.verify(token, config.jwtRefreshSecret);
  } catch {
    throw new AuthError("Invalid refresh token");
  }

  await assertRefreshSubjectActive(payload, stored);

  const accessToken = signAccessToken({
    userId: payload.userId,
    role: payload.role,
  });

  // Already exchanged once.
  if (stored.rotatedAt) {
    if (rotationEnforced() && Date.now() - new Date(stored.rotatedAt).getTime() > ROTATION_GRACE_MS) {
      await FoodRefreshToken.deleteMany({ userId: stored.userId });
      logger.warn(`[auth] Rotated refresh token reused for ${payload.role}:${payload.userId}; all sessions revoked`);
      throw new AuthError("Session expired. Please sign in again.");
    }
    return { accessToken, refreshToken: stored.replacedBy || token };
  }

  // Exchange it. The claim is conditional so two concurrent refreshes with the
  // same token agree on one successor instead of minting two.
  const nextToken = signRefreshToken({ userId: payload.userId, role: payload.role });
  const ttlMs = ms(config.jwtRefreshExpiresIn || "7d");
  await FoodRefreshToken.create({
    userId: stored.userId,
    token: nextToken,
    device: stored.device || null,
    ipAddress: stored.ipAddress || null,
    expiresAt: new Date(Date.now() + ttlMs),
  });
  const claimed = await FoodRefreshToken.findOneAndUpdate(
    { _id: stored._id, rotatedAt: null },
    { $set: { rotatedAt: new Date(), replacedBy: nextToken } },
    { new: true },
  ).lean();
  if (!claimed) {
    await FoodRefreshToken.deleteOne({ token: nextToken });
    const winner = await FoodRefreshToken.findById(stored._id).select("replacedBy").lean();
    return { accessToken, refreshToken: winner?.replacedBy || token };
  }

  return { accessToken, refreshToken: nextToken };
};

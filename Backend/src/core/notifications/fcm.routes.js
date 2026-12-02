import express from 'express';
import { sendError } from '../../utils/response.js';
import {
    removeFirebaseDeviceToken,
    sendTestNotification,
    upsertFirebaseDeviceToken,
    upsertPendingFirebaseDeviceTokenByPhone,
    setPopupCapability
} from './firebase.service.js';
import { verifyAccessToken as verifyCoreAccessToken } from '../auth/token.util.js';
import { verifyAccessToken as verifyTaxiAccessToken } from '../../modules/taxi/services/tokenService.js';
import { FoodUser } from '../users/user.model.js';
import { logger } from '../../utils/logger.js';

const router = express.Router();

const MAX_TOKEN_LENGTH = 4096;
const ROLE_TO_OWNER_TYPE = {
    USER: 'USER',
    user: 'USER',
    RESTAURANT: 'RESTAURANT',
    restaurant: 'RESTAURANT',
    DELIVERY_PARTNER: 'DELIVERY_PARTNER',
    delivery_partner: 'DELIVERY_PARTNER',
    delivery: 'DELIVERY_PARTNER',
    ADMIN: 'ADMIN',
    admin: 'ADMIN',
    driver: 'DRIVER',
    // Hotel and tours sign with the same JWT_ACCESS_SECRET, so their tokens
    // always verified here — they just had no owner type, and an unmapped role
    // leaves the verifier loop reporting 'Invalid or expired token' for a
    // perfectly valid token. Both owner types are registered at boot from
    // their own modules (see routes/index.js).
    partner: 'HOTEL_PARTNER',
    operator: 'TOURS_OPERATOR'
};

const resolveOwnerType = (role) => ROLE_TO_OWNER_TYPE[String(role || '').trim()] || null;

const unifiedAuthMiddleware = (req, res, next) => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.substring(7).trim() : '';

    if (!token) {
        return sendError(res, 401, 'Authentication token missing');
    }

    const tokenVerifiers = [verifyCoreAccessToken, verifyTaxiAccessToken];
    for (const verifyToken of tokenVerifiers) {
        try {
            const decoded = verifyToken(token);
            const role = String(decoded?.role || '').trim();
            const userId = String(decoded?.userId || decoded?.sub || decoded?.id || '').trim();
            const ownerType = resolveOwnerType(role);

            if (!ownerType || !userId) {
                continue;
            }

            req.user = {
                userId,
                role,
                ownerType
            };
            return next();
        } catch (_error) {
            // Try next verifier
        }
    }

    return sendError(res, 401, 'Invalid or expired token');
};

const getOwnerContext = (req) => ({
    ownerType: req.user?.ownerType || resolveOwnerType(req.user?.role),
    ownerId: req.user?.userId
});

const readTokenFromBody = (req) => String(req.body?.token || '').trim();
const previewToken = (token) => {
    const normalized = String(token || '').trim();
    if (!normalized) return '<empty>';
    if (normalized.length <= 16) return normalized;
    return `${normalized.slice(0, 8)}...${normalized.slice(-8)}`;
};

const validateToken = (token) => {
    if (!token) return 'FCM token is required';
    if (token.length < 20) return 'FCM token looks invalid';
    if (token.length > MAX_TOKEN_LENGTH) return 'FCM token is too long';
    return null;
};

// Public health check for fcm-tokens service
router.get('/check', (req, res) => {
    res.status(200).json({ 
        success: true, 
        message: 'FCM tokens service is operational',
        timestamp: new Date().toISOString(),
        endpoints: ['/save', '/mobile/save', '/pending-save', '/remove', '/test']
    });
});

// GET /test-set-token/:phone/:token and /test-get-token/:phone were removed.
// Both were unauthenticated: the first attached any device to any consumer's
// push notifications by phone number, the second read a user's tokens.

router.post('/pending-save', async (req, res, next) => {
    try {
        const phone = String(req.body?.phone || '').trim();
        const token = readTokenFromBody(req);
        const platform = String(req.body?.platform || 'web').trim();
        const role = String(req.body?.role || '').trim();

        if (!phone) {
            return sendError(res, 400, 'phone is required');
        }
        if (!role) {
            return sendError(res, 400, 'role is required');
        }

        const tokenError = validateToken(token);
        if (tokenError) {
            return sendError(res, 400, tokenError);
        }

        logger.info(
            `[FCM Route] /pending-save hit role=${role} phoneSuffix=${phone.slice(-4)} platform=${platform} tokenPreview=${previewToken(token)}`
        );

        const result = await upsertPendingFirebaseDeviceTokenByPhone({
            phone,
            token,
            platform,
            role
        });

        return res.status(200).json({
            success: true,
            message: 'Pending FCM token saved',
            data: result
        });
    } catch (error) {
        if (error?.statusCode === 400) {
            return sendError(res, 400, error.message);
        }
        if (error?.statusCode === 404) {
            return sendError(res, 404, error.message);
        }
        if (error?.statusCode === 410) {
            return sendError(res, 410, error.message);
        }
        next(error);
    }
});

router.post('/save', unifiedAuthMiddleware, async (req, res, next) => {
    try {
        const { ownerType, ownerId } = getOwnerContext(req);
        const token = readTokenFromBody(req);
        const platform = String(req.body?.platform || '').trim();
        logger.info(
            `[FCM Route] /save hit role=${req.user?.role || 'unknown'} ownerType=${ownerType || 'unknown'} ownerId=${ownerId || 'unknown'} bodyPlatform=${platform || '<missing>'} tokenPreview=${previewToken(token)}`
        );

        if (!ownerType || !ownerId) {
            logger.warn('[FCM Route] /save rejected because auth context could not be resolved');
            return sendError(res, 401, 'Authentication required');
        }
        // The delivery app posts { platform: 'android' } here; that is a phone token, so store it
        // as mobile instead of refusing it (it was refused, so riders never got order pushes).
        const isPhone = ['android', 'ios', 'mobile', 'app'].includes(platform.toLowerCase());
        if (platform !== 'web' && !isPhone) {
            logger.warn(`[FCM Route] /save rejected due to invalid platform=${platform || '<missing>'}`);
            return sendError(res, 400, 'platform must be "web" or a phone platform');
        }
        const tokenError = validateToken(token);
        if (tokenError) {
            logger.warn(`[FCM Route] /save rejected due to token validation error="${tokenError}"`);
            return sendError(res, 400, tokenError);
        }

        await upsertFirebaseDeviceToken({ ownerType, ownerId, token, platform: isPhone ? 'mobile' : 'web' });
        logger.info(
            `[FCM Route] /save success ownerType=${ownerType} ownerId=${ownerId} platform=${isPhone ? 'mobile' : 'web'} tokenPreview=${previewToken(token)}`
        );
        return res.status(200).json({
            success: true,
            message: 'FCM token saved',
            data: { ownerType, ownerId, platform }
        });
    } catch (error) {
        next(error);
    }
});

router.post('/mobile/save', unifiedAuthMiddleware, async (req, res, next) => {
    try {
        const { ownerType, ownerId } = getOwnerContext(req);
        const token = readTokenFromBody(req);
        logger.info(
            `[FCM Route] /mobile/save hit role=${req.user?.role || 'unknown'} ownerType=${ownerType || 'unknown'} ownerId=${ownerId || 'unknown'} bodyPlatform=${req.body?.platform === undefined ? '<omitted>' : String(req.body?.platform)} tokenPreview=${previewToken(token)}`
        );

        if (!ownerType || !ownerId) {
            logger.warn('[FCM Route] /mobile/save rejected because auth context could not be resolved');
            return sendError(res, 401, 'Authentication required');
        }

        // The installed apps send { token, platform: 'mobile' } here. Rejecting any platform
        // meant no app ever saved a token after sign-in, so broadcasts and order pushes
        // reached only phones whose token rode along with the OTP login. Only "web" is wrong here.
        if (String(req.body?.platform || '').trim().toLowerCase() === 'web') {
            return sendError(res, 400, 'Use /fcm-tokens/save for a web token');
        }
        const tokenError = validateToken(token);
        if (tokenError) {
            logger.warn(`[FCM Route] /mobile/save rejected due to token validation error="${tokenError}"`);
            return sendError(res, 400, tokenError);
        }

        await upsertFirebaseDeviceToken({ ownerType, ownerId, token, platform: 'mobile' });
        // A build with the incoming-order popup says so (delivery partners only for now).
        await setPopupCapability({ ownerType, ownerId, token, popup: req.body?.popup === true || req.body?.popup === 'true' });
        logger.info(
            `[FCM Route] /mobile/save success ownerType=${ownerType} ownerId=${ownerId} platform=mobile tokenPreview=${previewToken(token)}`
        );
        return res.status(200).json({
            success: true,
            message: 'Mobile FCM token saved successfully',
            data: { ownerType, ownerId, platform: 'mobile' }
        });
    } catch (error) {
        next(error);
    }
});

const handleRemoveToken = async (req, res, next) => {
    try {
        const { ownerType, ownerId } = getOwnerContext(req);
        const token = String(req.params?.token || req.body?.token || '').trim();
        const platform = req.body?.platform === 'mobile' ? 'mobile' : req.body?.platform === 'web' ? 'web' : undefined;

        if (!ownerType || !ownerId) {
            return sendError(res, 401, 'Authentication required');
        }
        const tokenError = validateToken(token);
        if (tokenError) {
            return sendError(res, 400, tokenError);
        }

        await removeFirebaseDeviceToken({ ownerType, ownerId, token, platform });
        return res.status(200).json({
            success: true,
            message: 'FCM token removed'
        });
    } catch (error) {
        next(error);
    }
};

router.delete('/remove', unifiedAuthMiddleware, handleRemoveToken);
router.delete('/remove/:token', unifiedAuthMiddleware, handleRemoveToken);

router.post('/test', unifiedAuthMiddleware, async (req, res, next) => {
    try {
        const { ownerType, ownerId } = getOwnerContext(req);
        const platform = req.body?.platform === 'mobile' ? 'mobile' : req.body?.platform === 'web' ? 'web' : undefined;

        if (!ownerType || !ownerId) {
            return sendError(res, 401, 'Authentication required');
        }

        const result = await sendTestNotification({ ownerType, ownerId, platform });
        return res.status(200).json({
            success: true,
            message: 'Test notification sent',
            data: result
        });
    } catch (error) {
        next(error);
    }
});

export default router;

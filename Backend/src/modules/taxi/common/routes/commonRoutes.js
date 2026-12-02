import { Router } from 'express';
import * as commonController from '../controllers/commonController.js';

import { getPublicFeatureFlags } from '../../admin/controllers/developerController.js';

export const commonRouter = Router();

// Developer feature flags (outstation, scheduling, ...): every app hides switched-off flows.
commonRouter.get('/common/feature-flags', getPublicFeatureFlags);

// Universal image upload endpoint
commonRouter.post('/common/upload/image', commonController.uploadImage);
commonRouter.get('/common/referrals/settings', commonController.getReferralSettingsContent);
commonRouter.get('/common/payment-gateway', commonController.getPaymentGatewayConfig);
commonRouter.post('/common/payment-gateway/phonepe/callback', commonController.acknowledgePhonePeCallback);

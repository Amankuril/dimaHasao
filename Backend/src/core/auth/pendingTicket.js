import jwt from 'jsonwebtoken';
import { config } from '../../config/env.js';

/*
 * A partner the admin has not approved gets no session (see audiences.js), so
 * the "under review" screen had nothing to ask with and the partner had to sign
 * in again after approval. A pending ticket is the proof the screen keeps: it
 * is handed out only after an OTP was verified for that phone, it names one
 * account, and it is good for exactly one thing — asking whether that account
 * is approved yet and, once it is, collecting the real session.
 *
 * It carries `purpose`, so authMiddleware refuses it as a bearer token, and no
 * `role`/`userId`, so nothing can mistake it for a session.
 */

const PENDING_TICKET_TTL = '30d';

export const issuePendingTicket = (audienceKey, accountId) =>
    jwt.sign({ purpose: 'pending_status', audience: audienceKey, account: String(accountId) }, config.jwtAccessSecret, {
        expiresIn: PENDING_TICKET_TTL,
    });

/** The account id the ticket names, or null when it is invalid, expired or for another audience. */
export const readPendingTicket = (ticket, audienceKey) => {
    try {
        const decoded = jwt.verify(String(ticket || ''), config.jwtAccessSecret);
        if (decoded?.purpose !== 'pending_status' || decoded.audience !== audienceKey) return null;
        return decoded.account || null;
    } catch {
        return null;
    }
};

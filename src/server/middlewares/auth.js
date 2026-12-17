/**
 * @fileoverview Accumulation middle
 * @description Extracted from routes.js It's the logic of jurisdiction.
 */

import { sendApiError } from '../respond.js';
import { ERROR_CODES } from '../errors.js';

/**
 * Forensic inspection
 * @param {import('http').IncomingMessage} req - HTTP request
 * @param {string} authToken - Valid authentication tokens
 * @returns {boolean} Whether or not it's possible to pass through jurisdiction.
 */
export function checkAuth(req, authToken) {
    const authHeader = req.headers['authorization'];
    return authHeader === `Bearer ${authToken}`;
}

/**
 * Creates the intermediate of assurance
 * @param {string} authToken - Authenticate tokens
 * @returns {Function} Intermediate Functions
 */
export function createAuthMiddleware(authToken) {
    /**
     * Accumulation middle
     * @param {import('http').IncomingMessage} req
     * @param {import('http').ServerResponse} res
     * @returns {boolean} Whether or not it's possible to pass through jurisdiction.
     */
    return function authMiddleware(req, res) {
        // If... authToken Empty, skip authentication (allowing all requests))
        if (!authToken) {
            return true;
        }
        if (!checkAuth(req, authToken)) {
            sendApiError(res, { code: ERROR_CODES.UNAUTHORIZED });
            return false;
        }
        return true;
    };
}

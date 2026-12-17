/**
 * @fileoverview Error Normalization Module
 * @description Harmonize Page Levels and HTTP Level error, provide a retryable decision
 */

import { logger } from '../../utils/logger.js';
import { ADAPTER_ERRORS } from '../../server/errors.js';

// ==========================================
// Retryable
// ==========================================

/**
 * Whether or not to try again the error of judgment
 * @param {string} errorMessage - Error message
 * @returns {boolean}
 */
export function isRetryableError(errorMessage) {
    if (!errorMessage) return false;

    const retryablePatterns = [
        // Network error
        /network|net::|econnreset|econnrefused|etimedout/i,
        // Timeout (including legacy Chinese messages)
        /timeout|timed out|加载超时|请求超时/i, // Chinese alternatives match legacy error messages
        // Page Crash
        /crashed|crash/i,
        // 5xx Service Error
        /5\d{2}|internal server error|bad gateway|service unavailable/i,
        // Rate limit (probably temporary)
        /rate limit|too many requests|429/i,
    ];

    return retryablePatterns.some(pattern => pattern.test(errorMessage));
}

// ==========================================
// Page Error Normalization
// ==========================================

/**
 * Unique processing of page-level errors
 * @param {Error} err - Original Error
 * @param {object} [meta={}] - log metadata
 * @returns {{ error: string, code: string, retryable: boolean } | null}
 */
export function normalizePageError(err, meta = {}) {
    if (err.message === 'PAGE_CLOSED') {
        logger.error('adapter', 'Page closed', meta);
        return { error: 'Pages are closed, please do not refresh pages during the drawing', code: ADAPTER_ERRORS.PAGE_CLOSED, retryable: true };
    }
    if (err.message === 'PAGE_CRASHED') {
        logger.error('adapter', 'Page Crash', meta);
        return { error: 'Page crash, please try again', code: ADAPTER_ERRORS.PAGE_CRASHED, retryable: true };
    }
    if (err.message === 'PAGE_INVALID') {
        logger.error('adapter', 'Page Status Invalid', meta);
        return { error: 'Page status is invalid, please reinitialize', code: ADAPTER_ERRORS.PAGE_INVALID, retryable: true };
    }
    // API_TIMEOUT: waitApiResponse Overtime error after internal conversion
    if (err.message?.startsWith('API_TIMEOUT:')) {
        const timeoutMsg = err.message.replace('API_TIMEOUT: ', '');
        logger.error('adapter', timeoutMsg, meta);
        return { error: timeoutMsg, code: ADAPTER_ERRORS.TIMEOUT_ERROR, retryable: true };
    }
    // Page load timed out (gotoWithCheck Throwing Chinese timeout error)
    if (err.message?.includes('Page load timed out') || err.message?.includes('Page load failed') || err.message?.includes('页面加载超时') || err.message?.includes('页面加载失败')) { // Chinese alternatives match legacy error messages
        logger.error('adapter', err.message, meta);
        return { error: err.message, code: ADAPTER_ERRORS.TIMEOUT_ERROR, retryable: true };
    }
    // CLICK_TIMEOUT: safeClick Internal timeout
    if (err.message?.includes('CLICK_TIMEOUT')) {
        logger.error('adapter', `Click Operation Timeout: ${err.message}`, meta);
        return { error: err.message, code: ADAPTER_ERRORS.TIMEOUT_ERROR, retryable: true };
    }
    // Compatibility with natives TimeoutError (Playwright Element operation timed out.)
    if (err.name === 'TimeoutError' || err.message?.includes('Timeout')) {
        logger.error('adapter', `Page Operation Timeout: ${err.message}`, meta);
        return { error: 'Page Operation Timeout, Page may not be properly loaded or elements not found', code: ADAPTER_ERRORS.TIMEOUT_ERROR, retryable: true };
    }
    // PAGE_ERROR_DETECTED: waitApiResponse page UI Error keyword detected
    if (err.message?.startsWith('PAGE_ERROR_DETECTED:')) {
        const keyword = err.message.replace('PAGE_ERROR_DETECTED: ', '');
        logger.error('adapter', `Error detected on page: ${keyword}`, meta);
        return { error: `Content is blocked: ${keyword}`, code: ADAPTER_ERRORS.CONTENT_BLOCKED, retryable: false };
    }
    // API_ERROR_DETECTED: waitApiResponse API Error keyword detected in the response
    if (err.message?.startsWith('API_ERROR_DETECTED:')) {
        const keyword = err.message.replace('API_ERROR_DETECTED: ', '');
        logger.error('adapter', `API Response detected error: ${keyword}`, meta);
        return { error: `Content is blocked: ${keyword}`, code: ADAPTER_ERRORS.CONTENT_BLOCKED, retryable: false };
    }
    return null;
}

// ==========================================
// HTTP Error Normalization
// ==========================================

/**
 * Harmonized treatment HTTP Response error
 * @param {import('playwright-core').Response} response - HTTP Response Object
 * @param {string} [content=null] - Response content (optional))
 * @returns {{ error: string, code: string, retryable: boolean } | null}
 */
export function normalizeHttpError(response, content = null) {
    const status = response.status();

    // Try extracting specific error information from the response
    let detailError = null;
    if (content) {
        try {
            const json = JSON.parse(content);
            // format: {"error": "Request rejected:..."}
            if (json.error && typeof json.error === 'string') {
                detailError = json.error;
            }
            // format: {"error": {"message": "..."}}
            else if (json.error?.message) {
                detailError = json.error.message;
            }
        } catch {
            // Not JSON Format, try to use content directly
            if (content.length < 200) {
                detailError = content;
            }
        }
    }

    // Check if it's a content clearance denial. (Usually return 422 or 429 But it contains a rejection message.)
    const isContentRejection = detailError && (
        /reject|violat|terms|blocked|forbidden|unsafe|moderat/i.test(detailError) ||
        detailError === 'prompt failed'
    );
    if (isContentRejection) {
        return { error: `Content rejected: ${detailError}`, code: ADAPTER_ERRORS.CONTENT_BLOCKED, retryable: false };
    }

    // 429 Flow-restricted checks
    if (status === 429 || content?.includes('Too Many Requests')) {
        return { error: 'Trigger limit flow/Upstream busy.', code: ADAPTER_ERRORS.RATE_LIMITED, retryable: true };
    }

    // reCAPTCHA Authentication Failed
    if (content?.includes('recaptcha validation failed')) {
        return { error: 'Trigger Machine Authentication', code: ADAPTER_ERRORS.CAPTCHA_REQUIRED, retryable: false };
    }

    // 5xx Service-end error (retryable))
    if (status >= 500) {
        const msg = detailError
? `Upstream server error (${status}): ${detailError}`
: `Upstream server error,HTTP Error Code: ${status}`;
        return { error: msg, code: ADAPTER_ERRORS.HTTP_ERROR, retryable: true };
    }

    // 4xx Client error (not retrying))
    if (status >= 400) {
        const msg = detailError
? `Request denied. (${status}): ${detailError}`
: `Request error,HTTP Error Code: ${status}`;
        return { error: msg, code: ADAPTER_ERRORS.HTTP_ERROR, retryable: false };
    }

    return null;
}

// ==========================================
// Universal Error Normalization
// ==========================================

/**
 * Standardized error object (general))
 * @param {string} error - Error message
 * @returns {{error: string, code: string, retryable: boolean}}
 */
export function normalizeError(error) {
    const retryable = isRetryableError(error);

    let code = ADAPTER_ERRORS.NETWORK_ERROR;
    if (/timeout/i.test(error)) {
        code = ADAPTER_ERRORS.TIMEOUT_ERROR;
    } else if (/crashed/i.test(error)) {
        code = ADAPTER_ERRORS.PAGE_CRASHED;
    } else if (/closed/i.test(error)) {
        code = ADAPTER_ERRORS.PAGE_CLOSED;
    } else if (/5\d{2}|internal server/i.test(error)) {
        code = ADAPTER_ERRORS.HTTP_ERROR;
    } else if (/rate limit|429/i.test(error)) {
        code = ADAPTER_ERRORS.RATE_LIMITED;
    } else if (/captcha|recaptcha/i.test(error)) {
        code = ADAPTER_ERRORS.CAPTCHA_REQUIRED;
    }

    return { error, code, retryable };
}

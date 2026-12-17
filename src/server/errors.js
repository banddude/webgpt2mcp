/**
 * @fileoverview Error-code table and Chinese Message Map module
 * @description Harmonize server error codes and their corresponding Chinese messages and HTTP Status Code
 */

/**
 * Enumeration of error type (OpenAI Standard)
 * @readonly
 * @enum {string}
 */
export const ERROR_TYPES = {
    /** Invalid request */
    INVALID_REQUEST: 'invalid_request_error',
    /** Server error */
    SERVER_ERROR: 'server_error',
    /** flow-restriction error */
    RATE_LIMIT: 'rate_limit_error',
};

/**
 * Error code count count
 * @readonly
 * @enum {string}
 */
export const ERROR_CODES = {
    /** Invalid explicit command/configuration parameters. */
    INVALID_REQUEST_BODY: 'INVALID_REQUEST_BODY',
    /** Unauthorized (Token Invalid or missing) */
    UNAUTHORIZED: 'UNAUTHORIZED',
    /** Browser Not Initialized */
    BROWSER_NOT_INITIALIZED: 'BROWSER_NOT_INITIALIZED',
    /** Server busy (Queue full)) */
    SERVER_BUSY: 'SERVER_BUSY',
    /** Request parameters are missing messages */
    NO_MESSAGES: 'NO_MESSAGES',
    /** messages Missing role=user Message. */
    NO_USER_MESSAGES: 'NO_USER_MESSAGES',
    /** Number of pictures exceeded limit */
    TOO_MANY_IMAGES: 'TOO_MANY_IMAGES',
    /** Model invalid/Backend not supported */
    INVALID_MODEL: 'INVALID_MODEL',
    /** The model needs reference diagrams */
    IMAGE_REQUIRED: 'IMAGE_REQUIRED',
    /** The model does not support image input */
    IMAGE_FORBIDDEN: 'IMAGE_FORBIDDEN',
    /** Trigger Machine Authentication (reCAPTCHA) */
    RECAPTCHA: 'RECAPTCHA',
    /** Internal server error */
    INTERNAL_ERROR: 'INTERNAL_ERROR',
    /** generation failed */
    GENERATION_FAILED: 'GENERATION_FAILED',
};

/**
 * Error Details Map
 * @type {Record<string, {message: string, status: number, type: string}>}
 */
const ERROR_DETAILS = {
    [ERROR_CODES.INVALID_REQUEST_BODY]: {
        message: 'Invalid request body',
        status: 400,
        type: ERROR_TYPES.INVALID_REQUEST,
    },
    [ERROR_CODES.UNAUTHORIZED]: {
        message: 'Unauthorized (token invalid or missing)',
        status: 401,
        type: ERROR_TYPES.INVALID_REQUEST,
    },
    [ERROR_CODES.BROWSER_NOT_INITIALIZED]: {
        message: 'Browser not initialized',
        status: 503,
        type: ERROR_TYPES.SERVER_ERROR,
    },
    [ERROR_CODES.SERVER_BUSY]: {
        message: 'Server busy (queue is full)',
        status: 429,
        type: ERROR_TYPES.RATE_LIMIT,
    },
    [ERROR_CODES.NO_MESSAGES]: {
        message: 'Request body is missing the messages parameter',
        status: 400,
        type: ERROR_TYPES.INVALID_REQUEST,
    },
    [ERROR_CODES.NO_USER_MESSAGES]: {
        message: 'messages must contain at least one role=user message',
        status: 400,
        type: ERROR_TYPES.INVALID_REQUEST,
    },
    [ERROR_CODES.TOO_MANY_IMAGES]: {
        message: 'Too many images',
        status: 400,
        type: ERROR_TYPES.INVALID_REQUEST,
    },
    [ERROR_CODES.INVALID_MODEL]: {
        message: 'Invalid model or unsupported by the backend',
        status: 400,
        type: ERROR_TYPES.INVALID_REQUEST,
    },
    [ERROR_CODES.IMAGE_REQUIRED]: {
        message: 'This model requires a reference image',
        status: 400,
        type: ERROR_TYPES.INVALID_REQUEST,
    },
    [ERROR_CODES.IMAGE_FORBIDDEN]: {
        message: 'This model does not accept image input',
        status: 400,
        type: ERROR_TYPES.INVALID_REQUEST,
    },
    [ERROR_CODES.RECAPTCHA]: {
        message: 'Human verification triggered (reCAPTCHA)',
        status: 403,
        type: ERROR_TYPES.SERVER_ERROR,
    },
    [ERROR_CODES.INTERNAL_ERROR]: {
        message: 'Internal server error',
        status: 500,
        type: ERROR_TYPES.SERVER_ERROR,
    },
    [ERROR_CODES.GENERATION_FAILED]: {
        message: 'Image generation failed',
        status: 502,
        type: ERROR_TYPES.SERVER_ERROR,
    },
};

/**
 * Can not open message
 * @param {string} code - Error Code
 * @returns {string} Can not open message
 */
export function getErrorMessage(code) {
    return ERROR_DETAILS[code]?.message || 'Unknown error';
}

/**
 * Retrieving errors HTTP Status Code
 * @param {string} code - Error Code
 * @returns {number} HTTP Status Code
 */
export function getErrorStatus(code) {
    return ERROR_DETAILS[code]?.status || 500;
}

/**
 * Retrieving full error details
 * @param {string} code - Error Code
 * @returns {{message: string, status: number}} Error Details
 */
export function getErrorDetails(code) {
    return ERROR_DETAILS[code] || { message: 'Unknown error', status: 500 };
}

// ==========================================
// Error code for adapter layer (from) constants.js Unite Here)
// ==========================================

/**
 * Compatible Error Code
 * @readonly
 */
export const ADAPTER_ERRORS = {
    /** Page closed */
    PAGE_CLOSED: 'PAGE_CLOSED',

    /** Page Crash */
    PAGE_CRASHED: 'PAGE_CRASHED',

    /** Page Status Invalid */
    PAGE_INVALID: 'PAGE_INVALID',

    /** Network error */
    NETWORK_ERROR: 'NETWORK_ERROR',

    /** Timeout Error */
    TIMEOUT_ERROR: 'TIMEOUT_ERROR',

    /** HTTP error */
    HTTP_ERROR: 'HTTP_ERROR',

    /** Limited flow */
    RATE_LIMITED: 'RATE_LIMITED',

    /** Authentication code required */
    CAPTCHA_REQUIRED: 'CAPTCHA_REQUIRED',

    /** Login Required */
    AUTH_REQUIRED: 'AUTH_REQUIRED',

    /** Content is blocked (API/Page detected error keywords) */
    CONTENT_BLOCKED: 'CONTENT_BLOCKED',
};

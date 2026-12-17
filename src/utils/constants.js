/**
 * @fileoverview Global Constant Management
 * @description Centrally managed timeout, choicer, constants to facilitate uniform configuration and maintenance
 */

// ==========================================
// Timeout Constant (milliseconds)
// ==========================================

/**
 * Timeout Configuration
 * @readonly
 */
export const TIMEOUTS = {
    /** Element Click Timeout (safeClick) */
    ELEMENT_CLICK: 25000,

    /** Input frame waiting for timeout (waitForInput) */
    INPUT_WAIT: 20000,

    /** Navigation timeout (page jump) gotoWithCheck) */
    NAVIGATION: 20000,

    /** Element scrolling waiting for timeout (scrollToElement) */
    ELEMENT_SCROLL: 30000,

    /** Navigation timeout (extension, retest scenario)) */
    NAVIGATION_EXTENDED: 60000,

    /** Upload confirmation timeout */
    UPLOAD_CONFIRM: 60000,

    /** OAuth Login process timed out */
    OAUTH_FLOW: 60000,

    /** API Response timeout (photo generation) waitApiResponse) */
    API_RESPONSE: 120000,

    /** Heart beat interval */
    HEARTBEAT_INTERVAL: 3000,

    /** Interrogation interval (waitForInput etc.) */
    POLL_INTERVAL: 500,
};

// ==========================================
// Retry Configuration
// ==========================================

/**
 * Retry Configuration
 * @readonly
 */
export const RETRY = {
    /** Default maximum number of retries by adapter */
    MAX_ATTEMPTS: 2,

    /** Base number for retry interval (ms)) */
    BASE_DELAY: 1000,

    /** Error type to try again */
    RETRYABLE_ERRORS: [
        'NETWORK_ERROR',
        'TIMEOUT_ERROR',
        'PAGE_CRASHED',
    ],
};

// ==========================================
// Human Simulation Configuration
// ==========================================

/**
 * Simulate delayed configuration (ms))
 * @readonly
 */
export const HUMAN_DELAYS = {
    /** Short delay range */
    SHORT: { min: 500, max: 1000 },

    /** Medium delay range */
    MEDIUM: { min: 1000, max: 2000 },

    /** Long delay range (after page loading)) */
    LONG: { min: 1500, max: 2500 },

    /** Typing interval */
    TYPING: { min: 30, max: 100 },
};

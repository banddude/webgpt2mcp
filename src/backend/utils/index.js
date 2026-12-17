/**
 * @fileoverview Backend Tool Module Aggregation Export
 * @description Harmonize utility functions such as exporting pages to interact, standardize errors, download resources, etc.
 * 
 * Main functions:
 * - Page Interactive (page.js):
 *   - waitForPageAuth/lockPageAuth/unlockPageAuth: Page Authentication Locker
 *   - waitForInput: Waiting for input box to appear (automatically awaiting authentication))
 *   - gotoWithCheck: Navigator to URL & Test HTTP error
 *   - waitApiResponse: waiting API Response (with page off listening))
 * 
 * - Error Handling (error.js):
 *   - isRetryableError: Whether or not to try again the error of judgment
 *   - normalizePageError: Malformed Page Level Error
 *   - normalizeHttpError: Normalization HTTP Response error
 *   - normalizeError: Universal Error Normalization
 * 
 * - Resource Downloads (download.js):
 *   - useContextDownload: Download pictures using page context and convert them to Base64
 */

// Page Interactive
export {
    waitForPageAuth,
    lockPageAuth,
    unlockPageAuth,
    isPageAuthLocked,
    waitForInput,
    gotoWithCheck,
    tryGotoWithCheck,
    waitApiResponse,
    scrollToElement,
} from './page.js';

// Error Normalization
export {
    isRetryableError,
    normalizePageError,
    normalizeHttpError,
    normalizeError,
} from './error.js';

// Resource Downloads
export { useContextDownload } from './download.js';

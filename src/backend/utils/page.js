/**
 * @fileoverview Page Interactive Tool
 * @description Page authentication lock, input box waiting, form submission, etc.
 */

import { sleep, safeClick, isPageValid, createPageCloseWatcher, getRealViewport, clamp, random } from '../engine/utils.js';
import { TIMEOUTS } from '../../utils/constants.js';

// ==========================================
// Page Authentication Lock
// ==========================================

/**
 * Waiting for page authentication to complete
 * @param {import('playwright-core').Page} page - page object
 */
export async function waitForPageAuth(page) {
    while (page.authState?.isHandlingAuth) {
        await sleep(500, 1000);
    }
}

/**
 * Set page authentication lock (locking))
 * @param {import('playwright-core').Page} page - page object
 */
export function lockPageAuth(page) {
    if (page.authState) page.authState.isHandlingAuth = true;
}

/**
 * Release page authentication lock (lock unlocked))
 * @param {import('playwright-core').Page} page - page object
 */
export function unlockPageAuth(page) {
    if (page.authState) page.authState.isHandlingAuth = false;
}

/**
 * Check if the page is processing authentication
 * @param {import('playwright-core').Page} page - page object
 * @returns {boolean}
 */
export function isPageAuthLocked(page) {
    return page.authState?.isHandlingAuth === true;
}

// ==========================================
// Enter box and form
// ==========================================

/**
 * Waiting for input box to appear (automatically awaiting authentication))
 * @param {import('playwright-core').Page} page - page object
 * @param {string|import('playwright-core').Locator} selectorOrLocator - Enter box selector or Locator Object
 * @param {object} [options={}] - Options
 * @param {number} [options.timeout=60000] - Timeout (ms))
 * @param {boolean} [options.click=true] - Whether to click the input box when found
 * @returns {Promise<void>}
 */
export async function waitForInput(page, selectorOrLocator, options = {}) {
    const { timeout = TIMEOUTS.INPUT_WAIT, click = true } = options;

    const isLocator = typeof selectorOrLocator !== 'string';
    const displayName = isLocator ? 'Locator' : selectorOrLocator;
    const startTime = Date.now();

    // Waiting for authentication to complete
    while (isPageAuthLocked(page)) {
        if (Date.now() - startTime >= timeout) break;
        await sleep(500, 1000);
    }

    // Calculating remaining timeout
    const elapsed = Date.now() - startTime;
    const remainingTimeout = Math.max(timeout - elapsed, 5000);

    // Waiting for input frames to appear
    if (isLocator) {
        await selectorOrLocator.first().waitFor({ state: 'visible', timeout: remainingTimeout }).catch(() => {
            throw new Error(`No input box found (${displayName})`);
        });
    } else {
        await page.waitForSelector(selectorOrLocator, { timeout: remainingTimeout }).catch(() => {
            throw new Error(`No input box found (${displayName})`);
        });
    }

    if (click) {
        await safeClick(page, selectorOrLocator, { bias: 'input' });
        await sleep(500, 1000);
    }
}

// ==========================================
// Navigation and Mouse
// ==========================================

/**
 * Navigator to Specifie URL & Test HTTP error
 * @param {import('playwright-core').Page} page - page object
 * @param {string} url - Objective URL
 * @param {object} [options={}] - Options
 * @param {number} [options.timeout=30000] - Timeout (ms))
 * @throws {Error} Throw error when navigation failed
 */
export async function gotoWithCheck(page, url, options = {}) {
    const { timeout = TIMEOUTS.NAVIGATION_EXTENDED } = options;
    try {
        const response = await page.goto(url, {
            waitUntil: 'commit',
            timeout
        });
        if (!response) {
            throw new Error('Page load failed: No response');
        }
        const status = response.status();
        if (status >= 400) {
            throw new Error(`The website is not accessible (HTTP ${status})`);
        }
    } catch (e) {
        if (e.message.includes('Timeout')) {
            throw new Error('Page load timed out');
        }
        // If it's our own mistake, just do it. re-throw
        if (e.message.startsWith('Page') || e.message.startsWith('Website') || e.message.startsWith('页面') || e.message.startsWith('网站')) { // Chinese prefixes match legacy error messages
            throw e;
        }
        throw new Error(`Page load failed: ${e.message}`);
    }
}

/**
 * Try navigating to URL(Do not throw an abnormal version for a scene that needs to be collected.)
 * @param {import('playwright-core').Page} page - page object
 * @param {string} url - Objective URL
 * @param {object} [options={}] - Options
 * @returns {Promise<{success?: boolean, error?: string}>}
 */
export async function tryGotoWithCheck(page, url, options = {}) {
    try {
        await gotoWithCheck(page, url, options);
        return { success: true };
    } catch (e) {
        return { error: e.message };
    }
}

/**
 * Waiting for elements to appear and scroll to visual range
 * @param {import('playwright-core').Page} page - Playwright page object
 * @param {string|import('playwright-core').Locator} selectorOrLocator - CSS Selector or Locator Object
 * @param {object} [options={}] - Options
 * @param {number} [options.timeout=30000] - Timeout (ms))
 * @returns {Promise<import('playwright-core').ElementHandle|null>} Element handle, failed to return null
 */
export async function scrollToElement(page, selectorOrLocator, options = {}) {
    const { timeout = TIMEOUTS.ELEMENT_SCROLL } = options;
    try {
        const isLocator = typeof selectorOrLocator !== 'string';
        let element;

        if (isLocator) {
            // Locator Object (getByRole, getByText etc.)
            await selectorOrLocator.first().waitFor({ timeout, state: 'attached' });
            element = await selectorOrLocator.first().elementHandle();
        } else {
            // CSS Selector String
            element = await page.waitForSelector(selectorOrLocator, { timeout, state: 'attached' });
        }

        if (element) {
            await element.scrollIntoViewIfNeeded();
            return element;
        }
    } catch {
        // Element not found or timed out
    }
    return null;
}


/**
 * waiting API response (Close listening and error keyword detection with page)
 * Once the response is matched, the request will be completed. (requestfinished), use 60 Second Free Time Overtime Protection
 * @param {import('playwright-core').Page} page - Playwright page object
 * @param {object} options - Waiting Options
 * @param {string} options.urlMatch - URL Match String
 * @param {string|string[]} [options.urlContains] - URL Strings that must be added (optional, can be arrays))
 * @param {string} [options.method='POST'] - HTTP Methodology
 * @param {number} [options.timeout=120000] - Timeout for waiting for response (ms))
 * @param {string|string[]} [options.errorText] - Error keyword, page UI or API Immediately stop and return error when a response appears
 * @param {object} [options.meta={}] - log metadata
 * @returns {Promise<import('playwright-core').Response>} Response Object
 */
export function waitApiResponse(page, options = {}) {
    const promise = (async () => {
    const {
        urlMatch,
        urlContains,
        method = 'POST',
        timeout = TIMEOUTS.API_RESPONSE,
        errorText,
        meta = {}
    } = options;

    if (!isPageValid(page)) {
        throw new Error('PAGE_INVALID');
    }

    const pageWatcher = createPageCloseWatcher(page);
    const patterns = errorText ? (Array.isArray(errorText) ? errorText : [errorText]) : [];

    // page UI Error Keyword Detection
    let uiErrorPromise = null;
    if (patterns.length > 0) {
        let combinedLocator = null;
        for (const pattern of patterns) {
            const loc = page.getByText(pattern);
            combinedLocator = combinedLocator ? combinedLocator.or(loc) : loc;
        }
        if (combinedLocator) {
            uiErrorPromise = combinedLocator.first().waitFor({ timeout, state: 'attached' })
                .then(async () => {
                    const matchedText = await combinedLocator.first().textContent().catch(() => 'unknown error');
                    throw new Error(`PAGE_ERROR_DETECTED: ${matchedText}`);
                });
        }
    }

    // Timeout Control
    let timerId = null;
    let responseHandler = null;

    const cleanup = () => {
        if (timerId) clearTimeout(timerId);
        if (responseHandler) page.off('response', responseHandler);
        pageWatcher.cleanup();
    };

    try {
        const responsePromise = new Promise((resolve, reject) => {
            // Timeout timer (replaced when flow response received data))
            const resetTimer = () => {
                if (timerId) clearTimeout(timerId);
                timerId = setTimeout(() => {
                    reject(new Error(`API_TIMEOUT: Waiting for response timeout (${Math.round(timeout / 1000)}sec)`));
                }, timeout);
            };

            // Start initial timeout
            resetTimer();

            // Listen to the response.
            responseHandler = async (res) => {
                const url = res.url();

                // Base Match
                if (!url.includes(urlMatch)) return;

                // Extra URL Include Checks
                if (urlContains) {
                    const containsArray = Array.isArray(urlContains) ? urlContains : [urlContains];
                    if (!containsArray.every(str => url.includes(str))) return;
                }

                // Methods and status checks
                const reqMethod = res.request().method();
                const status = res.status();
                if (reqMethod !== method || (status !== 200 && status < 400)) return;

                // Match success, remove listening devices (only first matching response))
                page.off('response', responseHandler);
                responseHandler = null;

                // Unified waiting for request to be completed (flow or non-flow))
                // use timeout It's a free time to prevent the connection from holding infinity.
                let idleTimerId = null;

                // Cancel initial timeout, start free timeout
                if (timerId) {
                    clearTimeout(timerId);
                    timerId = null;
                }

                idleTimerId = setTimeout(() => {
                    page.off('requestfinished', finishedHandler);
                    page.off('requestfailed', failedHandler);
                    reject(new Error(`API_TIMEOUT: Response transfer timed out. (${Math.round(timeout / 1000)}Second not completed)`));
                }, timeout);

                const request = res.request();

                const finishedHandler = (req) => {
                    if (req === request) {
                        if (idleTimerId) clearTimeout(idleTimerId);
                        page.off('requestfinished', finishedHandler);
                        page.off('requestfailed', failedHandler);
                        resolve(res);
                    }
                };

                const failedHandler = (req) => {
                    if (req === request) {
                        if (idleTimerId) clearTimeout(idleTimerId);
                        page.off('requestfinished', finishedHandler);
                        page.off('requestfailed', failedHandler);
                        reject(new Error('NETWORK_FAILED: Request Failed'));
                    }
                };

                page.on('requestfinished', finishedHandler);
                page.on('requestfailed', failedHandler);
            };

            page.on('response', responseHandler);
        });

        const promises = [responsePromise, pageWatcher.promise];
        if (uiErrorPromise) promises.push(uiErrorPromise);

        const response = await Promise.race(promises);

        // API Response error keyword detection (Synchronize before returning)
        if (patterns.length > 0) {
            try {
                const bodyBuffer = await response.body();
                const body = bodyBuffer.toString('utf-8');
                for (const pattern of patterns) {
                    const keyword = typeof pattern === 'string' ? pattern : pattern.source;
                    if (body.includes(keyword)) {
                        throw new Error(`API_ERROR_DETECTED: ${keyword}`);
                    }
                }
                // Return Agent, Cache body To Support Callers Repeat Read
                const cachedResponse = Object.create(response);
                cachedResponse.text = async () => body;
                cachedResponse.json = async () => JSON.parse(body);
                cachedResponse.body = async () => bodyBuffer;
                return cachedResponse;
            } catch (e) {
                if (e.message.startsWith('API_ERROR_DETECTED')) throw e;
            }
        }

        return response;
    } catch (e) {
        // Detect timeout error, convert to standard error type
        if (e.name === 'TimeoutError' || e.message?.includes('TIMEOUT')) {
            throw new Error(`API_TIMEOUT: ${e.message}`);
        }
        throw e;
    } finally {
        cleanup();
    }
    })();

    // Critical repairs: Mounting of an empty catch Processor
    // Because the adapter usually calls first. waitApiResponse Got it. Promise, And then execute it. safeClick, Finally. await
    // If it was... safeClick Period Page Closes/Crash, this. Promise It's gonna be. reject, Trigger Node.js Uncaptured abnormal collapse
    promise.catch(() => {});

    return promise;
}


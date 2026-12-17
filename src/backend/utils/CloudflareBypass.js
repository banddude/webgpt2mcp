/**
 * @fileoverview Cloudflare Validation around tool
 * Provision of generic Cloudflare Turnstile Authentication Code Click function
 */

import { sleep, safeClick } from '../engine/utils.js';
import { logger } from '../../utils/logger.js';

/**
 * Recursively search with shadowRootUnl Sub-elements
 * @param {ElementHandle} hostHandle - Host element handle
 * @returns {Promise<ElementHandle|null>}
 */
async function findElementWithShadowRoot(hostHandle) {
    return await hostHandle.evaluateHandle(el => {
        for (const child of el.querySelectorAll('*')) {
            if (child.shadowRootUnl) {
                return child;
            }
        }
        return null;
    });
}

/**
 * Universal Cloudflare Turnstile Authentication Code Clicker
 * 
 * Supporting penetration through multiple layers closed shadow-root and iframe Find & Click checkbox
 * 
 * @param {Page} page - Playwright page Object
 * @param {string} hostSelector - host element selector, e. g. '#example-container5' or '.cf-turnstile'
 * @param {object} [options={}] - Configure Options
 * @param {number} [options.timeout=10000] - Waiting for overtime
 * @param {number} [options.waitAfterClick=5000] - Waiting time after clicking
 * @param {object} [options.meta={}] - log metadata
 * @returns {Promise<{success: boolean, error?: string}>}
 */
export async function clickTurnstile(page, hostSelector, options = {}) {
    const {
        timeout = 10000,
        waitAfterClick = 5000,
        meta = {}
    } = options;

    try {
        // 1. Fetch host elements
        logger.info('Human shields', 'Searching for host elements...', meta);
        const hostLocator = page.locator(hostSelector).first();

        await hostLocator.waitFor({ state: 'visible', timeout });
        const hostHandle = await hostLocator.elementHandle();

        if (!hostHandle) {
            return { success: false, error: 'Unable to retrieve host element handle' };
        }

        // 2. Find There shadowRootUnl Sub-elements
        logger.info('Human shields', 'Looking for shadowRootUnl Sub-elements...', meta);
        const childWithShadowHandle = await findElementWithShadowRoot(hostHandle);
        const childElement = childWithShadowHandle.asElement();

        if (!childElement) {
            return { success: false, error: 'I didn\'t find any. shadowRootUnl Sub-elements' };
        }

        logger.debug('Human shields', 'Found it. shadowRootUnl Sub-elements', meta);

        // 3. Get the first floor. shadow-root And find it. iframe
        const shadowRootHandle = await childElement.evaluateHandle(el => el.shadowRootUnl);
        const iframeHandle = await shadowRootHandle.evaluateHandle(root => root?.querySelector('iframe'));
        const iframeElement = iframeHandle.asElement();

        if (!iframeElement) {
            return { success: false, error: 'First floor shadow-root Unfinished iframe' };
        }

        logger.debug('Human shields', 'Found it. iframe, Entering....', meta);

        // 4. get iframe  contentFrame
        const frame = await iframeElement.contentFrame();

        // Auxiliary function: Coordinate click
        const clickByCoordinates = async () => {
            const box = await iframeElement.boundingBox();
            if (!box) return false;

            const checkboxX = box.x + 28;
            const checkboxY = box.y + box.height / 2;
            await page.mouse.move(checkboxX, checkboxY, { steps: 10 });
            await sleep(300, 500);
            await page.mouse.click(checkboxX, checkboxY);
            logger.info('Human shields', 'I\'m human.! (Coordinate Mode)', meta);
            return true;
        };

        if (!frame) {
            logger.warn('Human shields', 'Unable to access iframe contentFrame, Try Coordinate Click...', meta);
            if (await clickByCoordinates()) {
                await sleep(waitAfterClick, waitAfterClick + 3000);
                return { success: true };
            }
            return { success: false, error: 'Unable to access iframe Boundary Border' };
        }

        // 5. Yes. iframe Inner search available shadowRootUnl Elements
        logger.debug('Human shields', 'Looking for iframe Inside shadow-root...', meta);
        await sleep(1000, 2000);

        const bodyWithShadowHandle = await frame.evaluateHandle(() => {
            if (document.body && document.body.shadowRootUnl) {
                return document.body;
            }
            for (const el of document.querySelectorAll('*')) {
                if (el.shadowRootUnl) {
                    return el;
                }
            }
            return null;
        });

        const bodyElement = bodyWithShadowHandle.asElement();
        if (!bodyElement) {
            logger.warn('Human shields', 'iframe Unfinished shadowRootUnl Elements, try coordinate clicks...', meta);
            if (await clickByCoordinates()) {
                await sleep(waitAfterClick, waitAfterClick + 3000);
                return { success: true };
            }
            return { success: false, error: 'iframe Not found inside shadowRootUnl Elements' };
        }

        logger.debug('Human shields', 'Found it. iframe Inside shadowRootUnl Host', meta);

        // 6. get iframe Inside. shadow-root and find checkbox
        const innerShadowRootHandle = await bodyElement.evaluateHandle(el => el.shadowRootUnl);
        const checkboxHandle = await innerShadowRootHandle.evaluateHandle(root => {
            if (!root) return null;
            const checkbox = root.querySelector('input[type="checkbox"]');
            if (checkbox) return checkbox;
            return root.querySelector('input');
        });

        const checkboxElement = checkboxHandle.asElement();
        if (!checkboxElement) {
            logger.warn('Human shields', 'shadow-root Unfinished checkbox, Try Coordinate Click...', meta);
            if (await clickByCoordinates()) {
                await sleep(waitAfterClick, waitAfterClick + 3000);
                return { success: true };
            }
            return { success: false, error: 'iframe shadow-root Unfinished checkbox' };
        }

        // 7. Direct Click checkbox
        logger.info('Human shields', 'Found it. checkbox, Clicking...', meta);
        await safeClick(page, checkboxElement, { bias: 'random' });
        logger.info('Human shields', 'I\'m human.!(Element Mode)', meta);

        await sleep(waitAfterClick, waitAfterClick + 3000);
        return { success: true };

    } catch (err) {
        logger.error('Human shields', `Click Failed: ${err.message}`, meta);
        return { success: false, error: err.message };
    }
}

/**
 * @fileoverview Browser Automation Tool Functions
 * @description Envelope Playwright Page Common Operation for Backend Adapter Reuse.
 *
 * Boundary of responsibility:
 * - Browser atomic operation (click, input, upload, etc.))
 * - Page Status Check (isPageValid, createPageCloseWatcher)
 * - Humanization Interact (humanType, safeClick, safeScroll)
 * - Tool Functions (random, sleep, getMimeType)
 *
 * Note: Business logic should be placed backend/utils.js
 *
 * Main Functions:
 * - `random` / `sleep`: Random and Delay Tool
 * - `getMimeType`: Insumption from file extension MIME
 * - `getRealViewport` / `clamp`: Portals and coordinates (prevention of cross-border))
 * - `queryDeep`: Deep Query (includes) Shadow DOM / iframe)
 * - `safeClick` / `humanType`: Humanise Click and Input
 * - `pasteImages` / `uploadFilesViaChooser`: Picture Paste/Uploading support
 * - `isPageValid` / `createPageCloseWatcher`: Page Validity and Closing/Crashed listening.
 */

import path from 'path';
import { logger } from '../../utils/logger.js';
import { TIMEOUTS } from '../../utils/constants.js';

/**
 * Generate random numbers within specified ranges
 * @param {number} min - Min
 * @param {number} max - Maximum value
 * @returns {number} Random number
 */
export function random(min, max) {
    return Math.random() * (max - min) + min;
}

/**
 * A random hibernation for a while.
 * @param {number} min - Minimum milliseconds
 * @param {number} max - Maximum milliseconds
 * @returns {Promise<void>}
 */
export function sleep(min, max) {
    return new Promise(r => setTimeout(r, Math.floor(random(min, max))));
}

/**
 * Access by File Extension MIME type
 * @param {string} filePath - File Path
 * @returns {string} MIME type
 */
export function getMimeType(filePath) {
    const ext = path.extname(filePath).toLowerCase();
    const map = {
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.gif': 'image/gif',
        '.webp': 'image/webp'
    };
    return map[ext] || 'application/octet-stream';
}

/**
 * Unmarked access to the current page real-time view
 * Do it using a pure anonymous function, no contamination Global Scope
 * @param {import('playwright-core').Page} page - Playwright Page Examples
 * @returns {Promise<{width: number, height: number, safeWidth: number, safeHeight: number}>} Port-of-view dimensions and safety area
 */
export async function getRealViewport(page) {
    try {
        return await page.evaluate(() => {
            // Read standard properties only and do no writing operations
            const w = window.innerWidth;
            const h = window.innerHeight;
            return {
                width: w,
                height: h,
                // Retention 20px Buffer to prevent the mouse from moving to the scrollbar or pasting to trigger the original browser gesture
                safeWidth: w - 20,
                safeHeight: h
            };
        });
    } catch (e) {
        // Fallback: If context is lost, return safe conservative value
        return { width: 1280, height: 720, safeWidth: 1260, safeHeight: 720 };
    }
}

/**
 * Coordinate calculator function
 * Force the coordinates to be limited to a legitimate view, and prevent "Node is not visible" Wrong.
 * @param {number} value - Original Coordinate Value
 * @param {number} min - Min
 * @param {number} max - Maximum value
 * @returns {number} Amended Coordinate Value
 */
export function clamp(value, min, max) {
    return Math.min(Math.max(value, min), max);
}

/**
 * Depth Search Shadow DOM Elements in
 * @param {import('playwright-core').Page} page - Playwright Page Examples
 * @param {string} selector - CSS Selector
 * @param {import('playwright-core').ElementHandle} [rootHandle=null] - An optional root handle
 * @returns {Promise<import('playwright-core').ElementHandle|null>} Element handles found or null
 */
export async function queryDeep(page, selector, rootHandle = null) {
    // Playwright evaluateHandle Only one parameter is accepted, packaged into arrays for transfer
    return await page.evaluateHandle(([sel, root]) => {
        function find(node, s) {
            if (!node) return null;
            if (node instanceof Element && node.matches(s)) return node;
            let found = node.querySelector(s);
            if (found) return found;
            if (node.shadowRoot) {
                found = find(node.shadowRoot, s);
                if (found) return found;
            }
            const walker = document.createTreeWalker(node, NodeFilter.SHOW_ELEMENT, null, false);
            while (walker.nextNode()) {
                const child = walker.currentNode;
                if (child.shadowRoot) {
                    found = find(child.shadowRoot, s);
                    if (found) return found;
                }
            }
            return null;
        }
        return find(root || document.body, sel);
    }, [selector, rootHandle]);
}

/**
 * Calculating random click coordinates for humanisation
 * @param {object} box - Element Boundary {x, y, width, height}
 * @param {string} [type='random'] - Click Type:
 *   - 'input': Bottom of Left (5%-40% x, 60%-90% y)
 *   - 'center': Centre area (40%-60% x, 40%-60% y)
 *   - 'top-left': Top Left (10%-30% x, 10%-30% y)
 *   - 'top-right': Top to Right (70%-90% x, 10%-30% y)
 *   - 'bottom-right': Down right. (70%-90% x, 70%-90% y)
 *   - 'random'/'button': Randomly near the center. (20%-80% x, 20%-80% y)
 * @returns {{x: number, y: number}} Calculated Coordinates
 */
export function getHumanClickPoint(box, type = 'random') {
    // Ensure box It's got a good size.
    if (!box || box.width <= 0 || box.height <= 0) {
        return { x: box?.x || 0, y: box?.y || 0 };
    }

    let xRatio, yRatio;
    switch (type) {
        case 'input':
            // input box: Left (5% - 40% Width), Diagonal (60% - 90% Height)
            xRatio = random(0.05, 0.4);
            yRatio = random(0.60, 0.90);
            break;
        case 'center':
            // Centre area
            xRatio = random(0.4, 0.6);
            yRatio = random(0.4, 0.6);
            break;
        case 'top-left':
            // Top Left
            xRatio = random(0.1, 0.3);
            yRatio = random(0.1, 0.3);
            break;
        case 'top-right':
            // Top to Right
            xRatio = random(0.7, 0.9);
            yRatio = random(0.1, 0.3);
            break;
        case 'bottom-right':
            // Down right.
            xRatio = random(0.7, 0.9);
            yRatio = random(0.7, 0.9);
            break;
        default:
            // button/other: Randomly near the center. (20% - 80% Width/Height)
            xRatio = random(0.2, 0.8);
            yRatio = random(0.2, 0.8);
    }

    // Border check: ensure that the click position is within the range of elements (retention) 1px Margins)
    let x = box.x + box.width * xRatio;
    let y = box.y + box.height * yRatio;

    // Limit to the elemental boundary (remains on the left and right) 1px)
    x = Math.max(box.x + 1, Math.min(box.x + box.width - 1, x));
    // Limit to Element Boundaries (up and down) 1px)
    y = Math.max(box.y + 1, Math.min(box.y + box.height - 1, y));

    return { x, y };
}

/**
 * Waiting for element layout to stabilize (based on requestAnimationFrame)
 * @param {import('playwright-core').ElementHandle} element - Element handle
 * @param {number} stableFrames - There is a need for continuous and stable frames, and the recommendation is raised to 10 (Approximately 160ms)
 * @param {number} timeout - It's always time out. (ms)
 */
async function waitForElementStable(element, stableFrames = 20, timeout = 2000) {
    if (!element) return;

    try {
        await element.evaluate((targetEl, { stableFrames, timeout }) => {
            return new Promise((resolve) => {
                let lastRect = targetEl.getBoundingClientRect();
                let consecutiveStable = 0;
                const startTime = performance.now();

                function check() {
                    // 1. Timeout check: If the total time is exceeded, no longer wait for direct return to prevent the loop of death
                    if (performance.now() - startTime > timeout) {
                        resolve();
                        return;
                    }

                    const rect = targetEl.getBoundingClientRect();

                    // Check for changes in position and size (Portability 1px)
                    const isSame =
                        Math.abs(rect.x - lastRect.x) < 1 &&
                        Math.abs(rect.y - lastRect.y) < 1 &&
                        Math.abs(rect.width - lastRect.width) < 1 &&
                        Math.abs(rect.height - lastRect.height) < 1;

                    if (isSame) {
                        consecutiveStable++;
                        // 2. Only in succession. N I'm sure the frame won't move.
                        if (consecutiveStable >= stableFrames) {
                            resolve();
                            return;
                        }
                    } else {
                        // One move and the counter is zero. Start counting again.
                        consecutiveStable = 0;
                        lastRect = rect;
                    }

                    requestAnimationFrame(check);
                }

                // 3. Just a little delay in starting the test and leaving the response frame start time.
                setTimeout(() => {
                    requestAnimationFrame(check);
                }, 50);
            });
        }, { stableFrames, timeout });
    } catch (e) {
        // Ignore error. Continue.
    }
}

/**
 * Security Click Element (Include scrolling, humanized moves and clicks)
 * Support CSS selector, ElementHandle and Locator Three types of input
 * @param {import('playwright-core').Page} page - Playwright page object
 * @param {string|import('playwright-core').ElementHandle|import('playwright-core').Locator} target - CSS Selector, Element handle or Locator
 * @param {object} [options] - Click Options
 * @param {string} [options.bias='random'] - Offset Preference: 'input' or 'random'
 * @param {number} [options.clickCount=1] - Number of hits: 1=Click, 2=Double-click
 * @param {number} [options.timeout=15000] - Timeout (milliseconds)
 * @param {boolean} [options.waitStable=false] - Whether to wait for the element layout to stabilize before clicking
 * @returns {Promise<void>}
 */
export async function safeClick(page, target, options = {}) {
    const clickCount = options.clickCount || 1;
    const waitStable = options.waitStable!== false; // default true
    const selector = typeof target === 'string'? target: 'Elements';
    // humanizeCursorMode: false=Disable, true=ghost-cursor, "camou"=Camoufox Internal
    // Just... true _Other Organiser ghost-cursor, In other cases, native clicks are used.
    const useGhostCursor = page?._humanizeCursorMode === true && page?.cursor;
    const cursorSpeed = options.cursorSpeed ?? 40;

    // Dynamic calculation timeout: use ghost-cursor The slower the speed, the longer the time.
    // Formula: Base timeout + Extra time(50000ms / Speed)
    // Speed 40 Extra 1.25s, Speed 10 Extra 5s, Speed 5 Extra 10s
    const baseTimeout = options.timeout || TIMEOUTS.ELEMENT_CLICK;
    const timeout = useGhostCursor
        ? baseTimeout + Math.ceil(50000 / cursorSpeed)
        : baseTimeout;

    // Element positioning function (repeated to retrieve fresh) ElementHandle)
    const resolveElement = async () => {
        if (typeof target === 'string') {
            // CSS selector
            const el = await page.$(target);
            if (!el) throw new Error(`not found: ${target}`);
            return el;
        } else if (typeof target.elementHandle === 'function') {
            // Locator (From page.getByRole, page.getByText etc.)
            const el = await target.elementHandle();
            if (!el) throw new Error(`Locator No element matched`);
            return el;
        } else {
            // ElementHandle
            if (!target || !target.asElement()) throw new Error(`Element handle invalid`);
            return target;
        }
    };

    let aborted = false;

    const doClick = async () => {
        // 1. First acquisition of elements (for scrolling and waiting for stabilization))
        const logKey = `${selector} ${target} ${options.bias || 'random'}`;
        logger.debug('browser', `[safeClick] Start Searching: ${logKey}`);
        let el = await resolveElement();
        logger.debug('browser', `[safeClick] Found ${logKey}`);

        // 2. Make sure the elements are within visual range.
        logger.debug('browser', `[safeClick] Scroll to Visual Area...`);
        if (aborted) return;
        await el.scrollIntoViewIfNeeded().catch(() => { });
        if (aborted) return;

        // 3. If the layout is set to stabilize, wait for elements to stabilize.
        if (waitStable) {
            logger.debug('browser', `[safeClick] Waiting for elements to stabilize...`);
            await waitForElementStable(el);
            if (aborted) return;
            logger.debug('browser', `[safeClick] Element stabilized`);

            // 4. Retrieving element references (preventing waiting periods) DOM Change caused detached error)
            // Just right. Locator Type Retrieving,ElementHandle Unable to refresh
            if (typeof target.elementHandle === 'function') {
                logger.debug('browser', `[safeClick] Retrieving Element Reference...`);
                el = await resolveElement();
            }
        }

        if (aborted) return;
        // 5. Use self-maintenance ghost-cursor Drawr Mouse Trail (Only when humanizeCursor=true)
        if (useGhostCursor) {
            const box = await el.boundingBox();
            if (aborted) return;
            logger.debug('browser', `[safeClick] boundingBox: ${JSON.stringify(box)}`);
            if (box) {
                const { x, y } = getHumanClickPoint(box, options.bias || 'random');
                logger.debug('browser', `[safeClick] Move Mouse To (${x.toFixed(0)}, ${y.toFixed(0)})...`);
                await page.cursor.moveTo({ x, y }, { moveSpeed: cursorSpeed });
                if (aborted) return;
                logger.debug('browser', `[safeClick] Execute Click...`);
                await page.mouse.click(x, y, { clickCount });
                return;
            }
            // If you can't get it box, Decline to Default Click
            logger.debug('browser', `[safeClick] boundingBox Yes. null, Downgrade to cursor.click`);
            await page.cursor.click(el);
            return;
        }

        // 6. Use Native Click (humanizeCursor=false or "camou")
        const mode = page?._humanizeCursorMode;
        logger.debug('browser', `[safeClick] humanizeCursor=${mode} Use Native Click`);
        // force: true Skip actionability check (shield detection, etc.) to avoid jamming on complex pages
        await el.click({ clickCount, force: true });
    };

    // Timeout execution (removed retry mechanism))
    let timeoutId;
    try {
        const timeoutPromise = new Promise((_, reject) => {
            timeoutId = setTimeout(() => {
                aborted = true;
                reject(new Error('CLICK_TIMEOUT'));
            }, timeout);
        });

        await Promise.race([
            doClick().finally(() => clearTimeout(timeoutId)),
            timeoutPromise
        ]);
    } catch (err) {
        clearTimeout(timeoutId);
        throw new Error(`Click operation failed (${selector}): ${err.message}`);
    }
}


/**
 * Scroll safely (Include humanized moves and rolling wheels)
 * Support CSS selector, ElementHandle and Locator Three types of input
 * @param {import('playwright-core').Page} page - Playwright page object
 * @param {string|import('playwright-core').ElementHandle|import('playwright-core').Locator} target - CSS Selector, Element handle or Locator
 * @param {object} [options] - Scroll Options
 * @param {number} [options.deltaX=0] - Horizontal Scroll Distance (Positive to Right)
 * @param {number} [options.deltaY=0] - Vertical Scroll Distance (Positive Down)
 * @param {string} [options.bias='random'] - Offset Preference: 'input' or 'random'
 * @returns {Promise<void>}
 */
export async function safeScroll(page, target, options = {}) {
    try {
        let el;

        // Type of input judged
        if (typeof target === 'string') {
            // CSS selector
            el = await page.$(target);
            if (!el) throw new Error(`not found: ${target}`);
        } else if (typeof target.elementHandle === 'function') {
            // Locator (From page.getByRole, page.getByText etc.)
            el = await target.elementHandle();
            if (!el) throw new Error(`Locator No element matched`);
        } else {
            // ElementHandle
            el = target;
            if (!el || !el.asElement()) throw new Error(`Element handle invalid`);
        }

        const deltaX = options.deltaX || 0;
        const deltaY = options.deltaY || 0;

        // use ghost-cursor hover Scroll Back
        if (page.cursor) {
            const box = await el.boundingBox();
            if (box) {
                const { x, y } = getHumanClickPoint(box, options.bias || 'random');
                await page.cursor.moveTo({ x, y });
                await page.mouse.wheel(deltaX, deltaY);
                return;
            }
            // If you can't get it box, Scroll down to the center of the element
            await page.cursor.move(el);
            await page.mouse.wheel(deltaX, deltaY);
            return;
        }

        // Decline Logic: Directly on the elements. hover and scroll
        await el.hover();
        await page.mouse.wheel(deltaX, deltaY);
    } catch (err) {
        throw err;
    }
}

/**
 * Simulate human keyboard input
 * Support CSS selector and ElementHandle Two Inputs
 * @param {import('playwright-core').Page} page - Playwright page object
 * @param {string|import('playwright-core').ElementHandle|null} target - CSS Selector, element handle, or null(Need to cooperate. skipFocus use)
 * @param {string} text - Text to enter
 * @param {object} [options] - Optional Configuration
 * @param {boolean} [options.skipFocus=false] - Skip Element Positioning and focus, Direct input (for given focus scenes))
 * @returns {Promise<void>}
 */
export async function humanType(page, target, text, options = {}) {
    const { skipFocus = false } = options;

    // If you don't skip focus, Need to locate and focus the elements
    if (!skipFocus) {
        let el;

        // The judgment is... selector Or is it? ElementHandle
        if (typeof target === 'string') {
            el = await page.$(target);
            if (!el) throw new Error(`Element not found: ${target}`);
        } else {
            el = target;
            if (!el) throw new Error(`Element handle invalid`);
        }

        await el.focus();
    }

    // Smart Input Policy
    if (text.length < 50) {
        // Short Text: Keep humanized word-to-word input
        for (let i = 0; i < text.length; i++) {
            const char = text[i];
            const nextChar = text[i + 1];

            // Deal with line breaks (Avoid Trigger Sending)
            if (char === '\r' && nextChar === '\n') {
                // Windows Line Break (\r\n)
                await page.keyboard.down('Shift');
                await page.keyboard.press('Enter');
                await page.keyboard.up('Shift');
                i++; // Skip \n
                await sleep(30, 100);
                continue;
            } else if (char === '\n' || char === '\r') {
                // Unix/Mac Line Break (\n or \r)
                await page.keyboard.down('Shift');
                await page.keyboard.press('Enter');
                await page.keyboard.up('Shift');
                await sleep(30, 100);
                continue;
            }

            // Simulate false words (5% Probability)
            if (Math.random() < 0.05) {
                await page.keyboard.type('x', { delay: random(50, 150) });
                await sleep(100, 300);
                await page.keyboard.press('Backspace', { delay: random(50, 100) });
            }
            await page.keyboard.type(char, { delay: random(30, 100) });
            // Random key click interval
            await sleep(30, 100);
        }
    } else {
        // Long Text: Pretending to type -> Stop. -> Paste
        const fakeCount = Math.floor(random(3, 8));
        const fakeText = text.substring(0, fakeCount);

        // 1. Pretend to type several characters (Need to process line breaks to avoid trigger sending)
        for (let i = 0; i < fakeText.length; i++) {
            const char = fakeText[i];
            const nextChar = fakeText[i + 1];

            // Deal with line breaks (Avoid Trigger Sending)
            if (char === '\r' && nextChar === '\n') {
                await page.keyboard.down('Shift');
                await page.keyboard.press('Enter');
                await page.keyboard.up('Shift');
                i++; // Skip \n
                await sleep(30, 100);
                continue;
            } else if (char === '\n' || char === '\r') {
                await page.keyboard.down('Shift');
                await page.keyboard.press('Enter');
                await page.keyboard.up('Shift');
                await sleep(30, 100);
                continue;
            }

            await page.keyboard.type(char, { delay: random(30, 100) });
        }

        // 2. Stop thinking.
        await sleep(500, 1000);

        // 3. Select Remove All (macOS use Meta/Command, Windows/Linux use Control)
        const modifierKey = process.platform === 'darwin' ? 'Meta' : 'Control';
        await page.keyboard.down(modifierKey);
        await page.keyboard.press('A');
        await page.keyboard.up(modifierKey);
        await sleep(100, 300);
        await page.keyboard.press('Backspace');
        await sleep(100, 300);

        // 4. Paste all text instantaneously (Always use acquired ElementHandle, Support Shadow DOM)
        await page.evaluate((content) => {
            document.execCommand('insertText', false, content);
        }, text);
    }
}

/**
 * Find all file input boxes on the page (Including Shadow DOM)
 * @private
 * @param {import('playwright-core').Page} page - Playwright page object
 * @returns {Promise<import('playwright-core').ElementHandle[]>} File Input Box ElementHandle array
 */
async function findAllFileInputs(page) {
    // use Playwright  evaluateHandle Depth through the browser context
    const inputsHandle = await page.evaluateHandle(() => {
        const inputs = [];

        function traverse(root) {
            if (!root) return;

            // 1. Check under Current Node input
            const nodes = root.querySelectorAll('input[type="file"]');
            nodes.forEach(n => inputs.push(n));

            // 2. Walking Through Shadow DOM
            const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, null, false);
            while (walker.nextNode()) {
                const node = walker.currentNode;
                if (node.shadowRoot) {
                    traverse(node.shadowRoot);
                }
            }
        }

        traverse(document.body);
        return inputs;
    });

    const properties = await inputsHandle.getProperties();
    const handles = [];
    for (const prop of properties.values()) {
        const elementHandle = prop.asElement();
        if (elementHandle) handles.push(elementHandle);
    }
    return handles;
}

/**
 * Unified Image Uploading Entrance (Camoufox/Playwright Dedicated stabilization version)
 * Policy: Depth search for natives input[type="file"] -> setInputFiles
 * @param {import('playwright-core').Page} page - Playwright page object
 * @param {string|import('playwright-core').ElementHandle} target - CSS Selector or Element handle (For focus)
 * @param {string[]} filePaths - Image file path array
 * @param {Object} [options] - Optional Configuration
 * @param {Function} [options.uploadValidator] - Custom upload confirmation callback function, Received response parameters
 * @param {Object} [meta] - metadata (For Logs)
 * @returns {Promise<void>}
 */
export async function pasteImages(page, target, filePaths, options = {}, meta = {}) {
    if (!filePaths || filePaths.length === 0) return;
    logger.info('browser', `Processing ${filePaths.length} images...`, meta);

    // 1. Humanize.: Click on the target area first. (Make the backstage look like a user focus input box.)
    await safeClick(page, target, { bias: 'input' });
    await sleep(300, 500);

    try {
        logger.debug('browser', 'Scanning depth file uploading controls...');
        const fileInputs = await findAllFileInputs(page);

        if (fileInputs.length === 0) {
            throw new Error('None found input[type="file"] Controls,Unable to upload');
        }

        logger.info('browser', `Found it. ${fileInputs.length} File Input Box,Try uploading...`, meta);

        // LMArena Usually there's only one upload control for chatting, or we try the first available one.
        // If there are more than one, usually the last is the current dialogue box, or we can try all of it. (More violent, but effective.)
        let uploaded = false;

        for (const handle of fileInputs) {
            try {
                // Check if the element is connected to DOM Let's go.
                const isConnected = await handle.evaluate(el => el.isConnected);
                if (!isConnected) continue;

                // use Playwright Native Upload (I'm gonna go around everything.)
                await handle.setInputFiles(filePaths);
                uploaded = true;
                logger.debug('browser', 'Submitted pictures through original control');
                break; // Just one success will stop.
            } catch (e) {
                // Ignore inoperable input (For example, banned.)
                logger.debug('browser', `Skip unusable file input box: ${e.message}`);
            }
        }

        if (!uploaded) {
            throw new Error('All file controls cannot accept input');
        }

        // If a custom upload confirmation function is provided, use it
        if (options.uploadValidator && typeof options.uploadValidator === 'function') {
            const expectedUploads = filePaths.length;
            let validatedCount = 0;

            const uploadPromise = new Promise((resolve) => {
                const timeout = setTimeout(() => {
                    cleanup();
                    logger.warn('browser', `Picture upload waiting timeout (Confirmed: ${validatedCount}/${expectedUploads})`, meta);
                    resolve();
                }, 60000); // 60s timeout

                const onResponse = (response) => {
                    if (options.uploadValidator(response)) {
                        validatedCount++;
                        logger.info('browser', `Image Upload Progress: ${validatedCount}/${expectedUploads}`, meta);
                        if (validatedCount >= expectedUploads) {
                            cleanup();
                            resolve();
                        }
                    }
                };

                const cleanup = () => {
                    clearTimeout(timeout);
                    page.off('response', onResponse);
                };

                page.on('response', onResponse);
            });

            logger.info('browser', `Picture submitted, Pending upload confirmation...`, meta);
            await uploadPromise;
            logger.info('browser', `All pictures uploaded.`, meta);
        } else {
            // Default Behaviour: Waiting for upload preview to appear
            logger.info('browser', `Picture submitted, Waiting for preview generation...`, meta);
            await sleep(500, 1000);
        }

    } catch (e) {
        logger.error('browser', `Upload failed: ${e.message}`);
        throw e;
    }
}

/**
 * Pass. filechooser Uploading event files (Applicable to None DOM input The scene of elements, like: Firefox)
 * @param {import('playwright-core').Page} page - Playwright page object
 * @param {string|import('playwright-core').ElementHandle|import('playwright-core').Locator} triggerTarget - The button that triggers the file selection
 * @param {string[]} filePaths - File path array
 * @param {Object} [options] - Optional Configuration
 * @param {Function} [options.uploadValidator] - Custom upload confirmation callback function, Received response Parameters, return true The response represents a successful upload.
 * @param {number} [options.timeout=60000] - Upload timeout (milliseconds)
 * @param {string} [options.clickAction='click'] - Click Action: 'click' or 'dblclick'
 * @param {Object} [meta] - metadata (For Logs)
 * @returns {Promise<void>}
 */
export async function uploadFilesViaChooser(page, triggerTarget, filePaths, options = {}, meta = {}) {
    if (!filePaths || filePaths.length === 0) return;

    const timeout = options.timeout || 60000;
    const clickAction = options.clickAction || 'click';
    const expectedUploads = filePaths.length;
    let uploadedCount = 0;

    logger.info('browser', `Processing ${filePaths.length} images (filechooser Mode)...`, meta);

    // Set upload confirmation listening
    const uploadPromise = new Promise((resolve) => {
        if (!options.uploadValidator) {
            // No certifier, direct resolve
            resolve();
            return;
        }

        const timeoutId = setTimeout(() => {
            cleanup();
            logger.warn('browser', `Picture upload waiting timeout (Confirmed: ${uploadedCount}/${expectedUploads})`, meta);
            resolve();
        }, timeout);

        const onResponse = (response) => {
            if (options.uploadValidator(response)) {
                uploadedCount++;
                logger.info('browser', `Image Upload Progress: ${uploadedCount}/${expectedUploads}`, meta);
                if (uploadedCount >= expectedUploads) {
                    cleanup();
                    resolve();
                }
            }
        };

        const cleanup = () => {
            clearTimeout(timeoutId);
            page.off('response', onResponse);
        };

        page.on('response', onResponse);
    });

    // Setup Waiting filechooser Event (with timeout protection before clicking))
    const fileChooserPromise = page.waitForEvent('filechooser', { timeout: 30000 });

    // Click the trigger button (support click or double click))
    const clickCount = clickAction === 'dblclick' ? 2 : 1;
    await safeClick(page, triggerTarget, { bias: 'button', clickCount });

    // waiting filechooser Event and file setting (with abnormal protection))
    let fileChooser;
    try {
        fileChooser = await fileChooserPromise;
    } catch (e) {
        // filechooser Timeout usually means clicking without trigger file selector
        // Throw an identifiable error to the upper level to decide whether to try again
        const error = new Error(`File Selector Waits for Timeout: ${e.message}`);
        error.code = 'UPLOAD_FILECHOOSER_TIMEOUT';
        throw error;
    }

    await fileChooser.setFiles(filePaths);
    logger.debug('browser', 'It\'s passed. filechooser Submission of documents');

    // Pending upload completion (if there is a certifier))
    if (options.uploadValidator) {
        await uploadPromise;
        logger.info('browser', 'All pictures uploaded.', meta);
    }
}

/**
 * Check for validity of page
 * @param {import('playwright-core').Page} page
 * @returns {boolean}
 */
export function isPageValid(page) {
    try {
        return page && !page.isClosed();
    } catch {
        return false;
    }
}

/**
 * Create page close/Crashed listening.Promise
 * @param {import('playwright-core').Page} page
 * @returns {{promise: Promise, cleanup: Function}}
 */
export function createPageCloseWatcher(page) {
    let closeHandler, crashHandler;

    const promise = new Promise((_, reject) => {
        closeHandler = () => reject(new Error('PAGE_CLOSED'));
        crashHandler = () => reject(new Error('PAGE_CRASHED'));

        page.once('close', closeHandler);
        page.once('crash', crashHandler);
    });

    const cleanup = () => {
        if (closeHandler) page.off('close', closeHandler);
        if (crashHandler) page.off('crash', crashHandler);
    };

    return { promise, cleanup };
}

/**
 * Get All of the Current Page Cookies (Get from the browser in real time)
 * @param {import('playwright-core').Page} page - Playwright Page Examples
 * @returns {Promise<object[]>} Cookies array (JSON format)
 */
export async function getCookies(page) {
    const context = page.context();
    return await context.cookies();
}

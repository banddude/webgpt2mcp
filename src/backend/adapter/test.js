/**
 * @fileoverview Browser Test Adapter
 * Provide multiple browser testing features, including Cloudflare Turnstile Validation, fingerprinting, etc.
 * 
 * Model Type:
 * - cloudflare-turnstile: Click to check the screen
 * - other image type: After Loading Pages
 * - text type: Return page text content
 */

import { sleep } from '../engine/utils.js';
import {
    gotoWithCheck,
    normalizePageError
} from '../utils/index.js';
import { clickTurnstile } from '../utils/CloudflareBypass.js';
import { logger } from '../../utils/logger.js';

/**
 * Implementation Turnstile Verify and Screen
 */
async function handleTurnstile(page, meta) {
    const TARGET_URL = 'https://nopecha.com/captcha/turnstile';
    const HOST_SELECTOR = '#example-container5';

    logger.info('adapter', 'Enable Turnstile Test...', meta);
    await gotoWithCheck(page, TARGET_URL);

    // Waiting for Page Loading
    await sleep(3000, 4000);

    // Use generic Cloudflare Authentication Code Clicker
    const result = await clickTurnstile(page, HOST_SELECTOR, {
        timeout: 10000,
        waitAfterClick: 3000,
        meta
    });

    if (!result.success) {
        return { error: result.error };
    }

    // Block and return
    logger.info('adapter', 'Intercepting...', meta);
    const screenshot = await page.screenshot({ type: 'png', fullPage: true });
    const base64 = screenshot.toString('base64');

    return { image: `data:image/png;base64,${base64}` };
}

/**
 * Handle Normal image Type: Loading page behind screen
 */
async function handleImagePage(page, url, meta) {
    logger.info('adapter', `Loading Pages: ${url}`, meta);
    await gotoWithCheck(page, url);

    // Waiting for page loading to complete
    await sleep(3000, 5000);

    // Block and return
    logger.info('adapter', 'Intercepting...', meta);
    const screenshot = await page.screenshot({ type: 'png', fullPage: true });
    const base64 = screenshot.toString('base64');

    return { image: `data:image/png;base64,${base64}` };
}

/**
 * Processing ping0.cc: Test and process Cloudflare Validation screenshot
 */
async function handlePing0(page, url, meta) {
    logger.info('adapter', `Loading Pages: ${url}`, meta);
    await gotoWithCheck(page, url);

    // Waiting for Page Loading
    await sleep(2000, 3000);

    // Check if there's any. Cloudflare Authentication Code
    const cfElement = await page.$('#captcha-element');
    if (cfElement) {
        logger.info('adapter', 'Detected Cloudflare Authentication code, processing....', meta);

        const result = await clickTurnstile(page, '#captcha-element', {
            timeout: 10000,
            waitAfterClick: 5000,
            meta
        });

        if (!result.success) {
            logger.warn('adapter', `Cloudflare Authentication Failed: ${result.error}`, meta);
            // Continue the screen. It may be valuable to verify the page.
        }

        // Waiting for page to jump or refresh
        await sleep(3000, 5000);
    }

    // Block and return
    logger.info('adapter', 'Intercepting...', meta);
    const screenshot = await page.screenshot({ type: 'png', fullPage: true });
    const base64 = screenshot.toString('base64');

    return { image: `data:image/png;base64,${base64}` };
}

/**
 * Processing text Type: Return page text contents
 */
async function handleTextPage(page, url, meta) {
    logger.info('adapter', `Loading Pages: ${url}`, meta);
    await gotoWithCheck(page, url);

    // Waiting for page loading to complete
    await sleep(1000, 2000);

    // Get page text content
    const textContent = await page.evaluate(() => document.body.innerText);
    logger.info('adapter', `Get text content, length: ${textContent.length}`, meta);

    return { text: textContent.trim() };
}

/**
 * Main Generating Function
 */
async function generate(context, prompt, imgPaths, modelId, meta = {}) {
    const { page } = context;

    try {
        // Find Model Configuration
        const modelConfig = manifest.models.find(m => m.id === modelId);
        if (!modelConfig) {
            return { error: `Model configuration not found: ${modelId}` };
        }

        const { url, type } = modelConfig;

        // Based on the model ID and type of distribution processing
        switch (modelId) {
            case 'cloudflare-turnstile':
                return await handleTurnstile(page, meta);
            case 'ping0':
                return await handlePing0(page, url, meta);
            default:
                // Distribution by type
                return type === 'text'
                    ? await handleTextPage(page, url, meta)
                    : await handleImagePage(page, url, meta);
        }

    } catch (err) {
        const pageError = normalizePageError(err, meta);
        if (pageError) return pageError;

        logger.error('adapter', 'Mission Failed', {...meta, error: err.message });
        return { error: `Mission Failed: ${err.message}` };
    } finally { }
}

/**
 * adapter manifest
 */
export const manifest = {
    id: 'test',
    displayName: 'Browser Test, debugging only',
    description: 'Organisation Cloudflare Turnstile Validation tests, browser fingerprint tests,IP Purity query, etc., for debugging only.',

    getTargetUrl(config, workerConfig) {
        return 'https://abrahamjuliot.github.io/creepjs/';
    },

    models: [
        { id: 'cloudflare-turnstile', imagePolicy: 'forbidden', type: 'image', url: 'https://nopecha.com/captcha/turnstile' },
        { id: 'creepjs', imagePolicy: 'forbidden', type: 'image', url: 'https://abrahamjuliot.github.io/creepjs/' },
        { id: 'antibot', imagePolicy: 'forbidden', type: 'image', url: 'https://bot.sannysoft.com/' },
        { id: 'browserleaks-js', imagePolicy: 'forbidden', type: 'image', url: 'https://browserleaks.com/javascript' },
        { id: 'browserleaks-ip', imagePolicy: 'forbidden', type: 'image', url: 'https://browserleaks.com/ip' },
        { id: 'ip', imagePolicy: 'forbidden', type: 'text', url: 'https://api.ip.sb/ip' },
        { id: 'webgl', imagePolicy: 'forbidden', type: 'image', url: 'https://get.webgl.org/' },
        { id: 'ping0', imagePolicy: 'forbidden', type: 'image', url: 'https://ping0.cc/' },
    ],

    navigationHandlers: [],
    generate
};

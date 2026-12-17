/**
 * @fileoverview Gemini Business Text Generation Adapter
 */

import {
    sleep,
    humanType,
    safeClick,
    pasteImages
} from '../engine/utils.js';
import {
    normalizePageError,
    normalizeHttpError,
    waitApiResponse,
    waitForPageAuth,
    lockPageAuth,
    unlockPageAuth,
    isPageAuthLocked,
    waitForInput,
    gotoWithCheck,
    scrollToElement
} from '../utils/index.js';
import { logger } from '../../utils/logger.js';

// Gemini Biz Input Box Selector
const INPUT_SELECTOR = 'ucs-prosemirror-editor .ProseMirror';

/**
 * Handle Account Select Page Jump
 * @param {import('playwright-core').Page} page - Playwright page object
 * @param {string} targetUrl - Objective URL, Use to judge jump completion
 * @returns {Promise<boolean>} Whether or not to handle jumps
 */
async function handleAccountChooser(page) {
    // Prevention of duplicate processing
    if (isPageAuthLocked(page)) return false;

    try {
        const currentUrl = page.url();
        if (currentUrl.includes('auth.business.gemini.google/account-chooser')) {
            lockPageAuth(page);
            logger.info('adapter', '[login handler(gemini_biz)] The account selection page was detected, and an attempt was made to automatically confirm...');

            // Try to find submission buttons (It's usually standard. button[type="submit"])
            const submitBtn = await page.$('button[type="submit"]');
            if (submitBtn) {
                // Make sure the buttons are in visual area
                await submitBtn.scrollIntoViewIfNeeded();
                await sleep(300, 500);

                // use safeClick Simulate human click behaviour
                logger.info('adapter', '[login handler(gemini_biz)] Clicking on confirmation button...');
                await safeClick(page, submitBtn, { bias: 'button' });

                // Waiting after clicking to jump back to the target page
                logger.info('adapter', '[login handler(gemini_biz)] Waiting to jump back to target page...');
                try {
                    await page.waitForFunction(() => {
                        const href = window.location.href;
                        return !href.includes('accounts.google.com') &&
                            !href.includes('auth.business.gemini.google') &&
                            href.includes('business.gemini.google');
                    }, { timeout: 60000, polling: 1000 });

                    logger.info('adapter', `[login handler(gemini_biz)] Goes back to the target page`);
                } catch (timeoutErr) {
                    const finalUrl = page.url();
                    logger.warn('adapter', `[login handler(gemini_biz)] Waiting to jump back to target page timeout, try to continue... current URL: ${finalUrl}`);
                }

                // Additional buffer time to ensure that pages are fully loaded
                await sleep(2000, 3000);
                unlockPageAuth(page);
                return true;
            } else {
                // Buttons are not loaded. Keep the locks locked until next time.
                logger.debug('adapter', '[login handler(gemini_biz)] Button not loaded, waiting...');
                await sleep(500, 1000);
                unlockPageAuth(page); // Release the lock and let's try it next time.
                return true; // Back true Organisation"Still under processing"
            }
        }
    } catch (err) {
        logger.warn('adapter', `[login handler(gemini_biz)] Failed to process account selection page: ${err.message}`);
        unlockPageAuth(page);
    }
    return false;
}


/**
 * generated image
 * @param {object} context - Browser Context { page, client, config }
 * @param {string} prompt - prompt
 * @param {string[]} imgPaths - Reference picture path array
 * @param {string} modelId - model ID (Not currently used,Fixed to gemini-3-pro-preview)
 * @returns {Promise<{image?: string, error?: string}>} Generate Results
 */
async function generate(context, prompt, imgPaths, modelId, meta = {}) {
    const { page, config } = context;
    const waitTimeout = config?.backend?.pool?.waitTimeout ?? 120000;

    try {
        // Supporting new paths adapter.gemini_biz.entryUrl, Downward compatibility of old paths geminiBiz.entryUrl
        const targetUrl = config.backend?.adapter?.gemini_biz?.entryUrl || config.backend?.geminiBiz?.entryUrl;

        if (!targetUrl) {
            throw new Error('Unfilled gemini_biz Compatible. entry URL');
        }

        // Authentication URL Domain Name
        if (!targetUrl.includes('business.gemini.google')) {
            throw new Error('Invalid Gemini Business URL, Must Contain business.gemini.google Domain Name');
        }

        // Start a new conversation - Wait for possible ongoing login processing to be completed
        await waitForPageAuth(page);
        logger.info('adapter', 'Open New Session', meta);
        await gotoWithCheck(page, targetUrl);

        // If the account chooses to jump, wait for the global processor to be completed
        await waitForPageAuth(page);

        // 1. Waiting for input box to load
        logger.debug('adapter', 'Looking for input box...', meta);
        await waitForInput(page, INPUT_SELECTOR, { click: false });

        // 2. Upload pictures
        if (imgPaths && imgPaths.length > 0) {
            logger.info('adapter', `Start Uploading ${imgPaths.length} images...`, meta);
            await pasteImages(page, INPUT_SELECTOR, imgPaths, {
                uploadValidator: (response) => {
                    const url = response.url();
                    // Just track. widgetAddContextFile Request, each request represents a photo upload
                    return response.status() === 200 && url.includes('global/widgetAddContextFile');
                }
            }, meta);
            logger.info('adapter', 'Image upload complete', meta);
        }

        // 3. enter prompt
        logger.info('adapter', 'enter prompt...', meta);
        await safeClick(page, INPUT_SELECTOR, { bias: 'input' });
        await humanType(page, INPUT_SELECTOR, prompt);

        // 4. Set up the interceptor
        logger.debug('adapter', 'Enabled Request Interdiction', meta);
        await page.unroute('**/*').catch(() => { });

        await page.route(url => url.href.includes('global/widgetStreamAssist'), async (route) => {
            const request = route.request();
            if (request.method() !== 'POST') return route.continue();

            try {
                const postData = request.postDataJSON();
                if (postData) {
                    logger.debug('adapter', 'Intercepted requests under revision...', meta);
                    if (!postData.streamAssistRequest) postData.streamAssistRequest = {};
                    if (!postData.streamAssistRequest.assistGenerationConfig) postData.streamAssistRequest.assistGenerationConfig = {};

                    // Based on the model ID Selection toolsSpec
                    if (modelId && modelId.startsWith('veo-')) {
                        postData.streamAssistRequest.toolsSpec = { videoGenerationSpec: {} };
                        logger.info('adapter', 'Intercepted requests, use of video generation specifications', meta);
                    } else {
                        postData.streamAssistRequest.toolsSpec = { imageGenerationSpec: {} };
                        logger.info('adapter', 'Intercepted requests, image-generated specifications', meta);
                    }

                    await route.continue({ postData: JSON.stringify(postData) });
                    return;
                }
            } catch (e) {
                logger.error('adapter', 'Request to intercept failed.', {...meta, error: e.message });
            }
            await route.continue();
        });

        // 5. Start first. API listen
        logger.debug('adapter', 'start API listen...', meta);
        const apiResponsePromise = waitApiResponse(page, {
            urlMatch: 'global/widgetStreamAssist',
            method: 'POST',
            timeout: waitTimeout,
            errorText: ['modelArmorViolation'],
            meta
        });

        // 6. send prompt
        logger.info('adapter', 'send prompt...', meta);
        await safeClick(page, 'md-icon-button.send-button.submit, button[aria-label="Send"], .send-button', { bias: 'button' });

        logger.info('adapter', 'Waiting to produce results...', meta);

        // 7. waiting API response
        let apiResponse;
        try {
            apiResponse = await apiResponsePromise;
        } catch (e) {
            const pageError = normalizePageError(e, meta);
            if (pageError) return pageError;
            throw e;
        }

        // check API Response Status
        const httpError = normalizeHttpError(apiResponse);
        if (httpError) {
            logger.error('adapter', `Return error on request generation: ${httpError.error}`, meta);
            return { error: `Return error on request generation: ${httpError.error}` };
        }

        // 7. Waiting for photo download response 
        logger.info('adapter', 'Results obtained. Downloading pictures...', meta);

        let imageResponse;
        try {
            // Start the bug, then roll and trigger the lazy load, and avoid missing requests.
            const imageResponsePromise = waitApiResponse(page, {
                urlMatch: 'download/v1alpha/projects',
                method: 'GET',
                timeout: waitTimeout,
                errorText: ['is unable to reply as the prompt'],
                meta
            });

            // Waiting for graphic elements to appear and scroll to visual range, triggering lazy loads
            await scrollToElement(page, 'ucs-markdown-image', { timeout: 20000 });

            imageResponse = await imageResponsePromise;
        } catch (e) {
            const pageError = normalizePageError(e, meta);
            if (pageError) {
                if (e.name === 'TimeoutError') {
                    return { error: 'Result obtained, But the pictures were downloaded time-out. (120 sec)' };
                }
                return pageError;
            }
            throw e;
        }


        const base64 = await imageResponse.text();

        // Retrieving content type from response
        const contentType = imageResponse.headers()['x-goog-safety-content-type'] || 'image/png';
        logger.info('adapter', `Downloaded content, type: ${contentType}`, meta);

        const dataUri = `data:${contentType};base64,${base64}`;
        return { image: dataUri };


    } catch (err) {
        // Top Level Error Processing
        const pageError = normalizePageError(err, meta);
        if (pageError) return pageError;

        logger.error('adapter', 'task generation failed', {...meta, error: err.message });
        return { error: `task generation failed: ${err.message}` };
    } finally {
        // Clear the interceptors.
        await page.unroute('**/*').catch(() => { });
    }
}

/**
 * adapter manifest
 */
export const manifest = {
    id: 'gemini_biz',
    displayName: 'Gemini Business (Pictures, video generation)',
    description: 'use Gemini Business You need to provide access. URL And it\'s already on the business account. (For the first time, each Google account can be accessed on a free trial basis by clicking on the Internet.30 Day use qualification). ',

    // Configure Form Definition
    configSchema: [
        {
            key: 'entryUrl',
            label: 'entry point URL',
            type: 'string',
            required: true,
            placeholder: 'https://business.gemini.google/home/cid/8888a888-b6e0-88be-86e1-888cf3ee8cf4'
        }
    ],

    // entry point URL (Read from configuration to support old and new paths)
    getTargetUrl(config, workerConfig) {
        return config?.backend?.adapter?.gemini_biz?.entryUrl || config?.backend?.geminiBiz?.entryUrl || null;
    },

    // model list
    models: [
        { id: 'gemini-3-pro-image-preview', imagePolicy: 'optional' },
        { id: 'veo-3.1-generate-preview', imagePolicy: 'optional' },
    ],

    // Navigation processor
    navigationHandlers: [handleAccountChooser],

    // Core biograph methodology
    generate
};

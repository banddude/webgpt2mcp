/**
 * @fileoverview zAI Picture Generation Adapter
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
    useContextDownload,
    waitForPageAuth,
    lockPageAuth,
    unlockPageAuth,
    isPageAuthLocked,
    waitForInput,
    gotoWithCheck
} from '../utils/index.js';
import { logger } from '../../utils/logger.js';

// zai.is Input Box Selector
const INPUT_SELECTOR = '.tiptap.ProseMirror';

// entry point URL
const TARGET_URL = 'https://zai.is/';

/**
 * Processing Discord OAuth2 Login Process
 * @param {import('playwright-core').Page} page
 * @returns {Promise<boolean>} Whether login was processed or not
 */
async function handleDiscordAuth(page) {
    // Prevention of duplicate processing
    if (isPageAuthLocked(page)) return false;

    const currentUrl = page.url();

    // 1. Check if it's in zai.is/auth page
    if (currentUrl.includes('zai.is/auth')) {
        lockPageAuth(page);
        logger.info('adapter', '[login handler(zai_is)] Login page detected, processing Discord login...');

        try {
            // Waiting for page loading to finish, only click button Label
            await page.waitForSelector('button', { timeout: 30000 });
            await safeClick(page, 'button', { bias: 'button' });
            logger.info('adapter', '[login handler(zai_is)] Clicked to login button, waiting to jump to Discord...');

            // 2. Waiting to jump to Discord OAuth2 Authorized Pages
            await page.waitForURL(url => url.href.includes('discord.com/oauth2/authorize'), { timeout: 60000 });
            logger.info('adapter', '[login handler(zai_is)] Arrival Discord Authorized Pages');

            // 3. Scroll with Mouse Wheel main Element until authorized button is available
            // Authorized Button Selector: data-align="stretch"  div Last button in (Authorized button on the right)
            const authorizeBtnSelector = 'div[data-align="stretch"] button:last-child';

            for (let i = 0; i < 15; i++) {
                const authorizeBtn = await page.$(authorizeBtnSelector);
                if (authorizeBtn) {
                    const isDisabled = await authorizeBtn.evaluate(el => el.disabled).catch(() => true);
                    if (!isDisabled) {
                        logger.info('adapter', '[login handler(zai_is)] Permission button is available, clicking...');
                        await sleep(300, 500);
                        await safeClick(page, authorizeBtn, { bias: 'button' });
                        break;
                    }
                }
                // Use mouse wheel in main Scrolling in Elements
                const mainElement = await page.$('main');
                if (mainElement) {
                    const box = await mainElement.boundingBox();
                    if (box) {
                        // Move Mouse to main Element Center and Scroll
                        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
                        await page.mouse.wheel(0, 200);
                    }
                }
            }

            // 4. Waiting to jump back zai.is (_Other Organiser auth and discord)
            logger.info('adapter', '[login handler(zai_is)] Waiting to jump back to target page...');
            await page.waitForURL(url => {
                const href = url.href;
                return href.includes('zai.is') &&
                    !href.includes('/auth') &&
                    !href.includes('discord.com');
            }, { timeout: 60000 });

            logger.info('adapter', '[login handler(zai_is)] Discord Login Completed');
            await sleep(500, 1000);
            unlockPageAuth(page);
            return true;
        } catch (err) {
            logger.warn('adapter', `[login handler(zai_is)] Discord Login processing failed: ${err.message}`);
            unlockPageAuth(page);
        }
    }


    return false;
}


/**
 * generated image
 * @param {object} context - Browser Context { page, client, config }
 * @param {string} prompt - prompt
 * @param {string[]} imgPaths - Reference picture path array
 * @param {string} modelId - model ID
 * @param {object} meta - log metadata
 * @returns {Promise<{image?: string, error?: string}>} Generate Results
 */
async function generate(context, prompt, imgPaths, modelId, meta = {}) {
    const { page, config } = context;
    const waitTimeout = config?.backend?.pool?.waitTimeout ?? 120000;

    try {
        // Start a new conversation - Wait for possible ongoing login processing to be completed
        await waitForPageAuth(page);

        logger.info('adapter', 'Open New Session', meta);
        await gotoWithCheck(page, TARGET_URL);

        // If the login jump is triggered, wait for the global processor to be completed
        await waitForPageAuth(page);

        // 1. Waiting for input box to load
        logger.debug('adapter', 'Looking for input box...', meta);
        await waitForInput(page, INPUT_SELECTOR, { click: false });

        // 2. Upload pictures
        if (imgPaths && imgPaths.length > 0) {
            const expectedUploads = imgPaths.length;
            let uploadedCount = 0;

            logger.info('adapter', `Start Uploading ${expectedUploads} images`, meta);
            await pasteImages(page, INPUT_SELECTOR, imgPaths, {
                uploadValidator: (response) => {
                    const url = response.url();
                    if (response.status() === 200 && url.includes('v1/files')) {
                        uploadedCount++;
                        logger.info('adapter', `Image Upload Progress: ${uploadedCount}/${expectedUploads}`, meta);
                        if (uploadedCount >= expectedUploads) {
                            return true;
                        }
                    }
                    return false;
                }
            }, meta);
            logger.info('adapter', 'Image upload complete', meta);
        }

        // 3. enter prompt
        logger.info('adapter', 'enter prompt...', meta);
        await safeClick(page, INPUT_SELECTOR, { bias: 'input' });
        await humanType(page, INPUT_SELECTOR, prompt);

        // 4. Pass. UI Interactive selection model
        const modelConfig = manifest.models.find(m => m.id === modelId);
        const targetModel = modelConfig?.codeName || modelId;

        logger.debug('adapter', `Selecting model: ${targetModel}`, meta);

        // Click "Select a models" button
        const selectModelBtn = page.getByRole('button', { name: 'Select a model' });
        await selectModelBtn.waitFor({ timeout: 5000 });
        await safeClick(page, selectModelBtn, { bias: 'button' });
        await sleep(300, 500);

        // Yes. "Search In Models" Enter the model name in the text box
        const searchInput = page.getByRole('textbox', { name: 'Search In Models' });
        await searchInput.waitFor({ timeout: 5000 });
        await searchInput.fill(targetModel);
        await sleep(300, 500);

        // Make sure you're on your way back.
        await searchInput.press('Enter');
        await sleep(500, 1000);

        logger.info('adapter', `Selected Model: ${targetModel}`, meta);

        // 5. check GIF Generation Button Status, ensure that OFF
        const gifBtn = page.getByRole('button', { name: /^GIF Generation/ });
        const gifBtnExists = await gifBtn.count();
        if (gifBtnExists > 0) {
            const gifState = await gifBtn.evaluate(el => {
                const generic = el.querySelector('[role="generic"]') || el;
                return generic.textContent?.trim() || '';
            });

            if (!gifState.includes('OFF')) {
                logger.debug('adapter', `GIF Generation Current ${gifState}, Switching to OFF`, meta);
                await safeClick(page, gifBtn, { bias: 'button' });
                await sleep(300, 500);
            }
        }

        // 6. Set image size (If the model is configured, imageSize)
        if (modelConfig?.imageSize) {
            const targetSize = modelConfig.imageSize;  // e.g. "1K", "2K", "4K"
            logger.debug('adapter', `Setting image size: ${targetSize}`, meta);

            const imageSizeBtn = page.getByRole('button', { name: /^Image Size/ });
            const btnExists = await imageSizeBtn.count();

            if (btnExists > 0) {
                // Most clicked 4 Secondary Switches
                for (let i = 0; i < 4; i++) {
                    // Get Current Picture Size (From Button generic among the elements text leaf get)
                    const currentSize = await imageSizeBtn.evaluate(el => {
                        const generic = el.querySelector('[role="generic"]') || el;
                        return generic.textContent?.trim() || '';
                    });

                    if (currentSize.includes(targetSize)) {
                        logger.info('adapter', `Picture size set to: ${targetSize}`, meta);
                        break;
                    }

                    // Click to Switch
                    await safeClick(page, imageSizeBtn, { bias: 'button' });
                    await sleep(300, 500);
                }
            } else {
                logger.debug('adapter', 'not found Image Size button', meta);
            }
        }

        // 7. Submit
        logger.debug('adapter', 'Click Send...', meta);
        await safeClick(page, 'button[type="submit"]', { bias: 'button' });

        logger.info('adapter', 'Waiting to produce results...', meta);

        // 8. waiting v1/chats/new response (Status Code 200 And it's in the responder. id)
        let chatsNewResponse;
        try {
            chatsNewResponse = await waitApiResponse(page, {
                urlMatch: 'v1/chats/new',
                method: 'POST',
                timeout: 60000,
                meta
            });
        } catch (e) {
            const pageError = normalizePageError(e, meta);
            if (pageError) return pageError;
            throw e;
        }

        // check chats/new response
        const httpError = normalizeHttpError(chatsNewResponse);
        if (httpError) {
            logger.error('adapter', `Failed to create dialogue: ${httpError.error}`, meta);
            return { error: `Failed to create dialogue: ${httpError.error}` };
        }

        try {
            const chatsNewBody = await chatsNewResponse.json();
            if (!chatsNewBody.id) {
                logger.error('adapter', 'No response to creating dialogue id', meta);
                return { error: 'No response to creating dialogue id' };
            }
            logger.debug('adapter', `Dialogue was created successfully, id: ${chatsNewBody.id}`, meta);
        } catch (e) {
            logger.error('adapter', 'parse chats/new Failed to respond', {...meta, error: e.message });
            return { error: 'Parsing the dialogue response failed' };
        }


        // 9. waiting chat/completions response (Status Code 200 and status: true)
        let completionsResponse;
        try {
            completionsResponse = await waitApiResponse(page, {
                urlMatch: 'chat/completions',
                method: 'POST',
                timeout: waitTimeout,
                errorText: ['Model is unable to process your request', 'Rate limit reached'],
                meta
            });
        } catch (e) {
            const pageError = normalizePageError(e, meta);
            if (pageError) return pageError;
            throw e;
        }

        const completionsHttpError = normalizeHttpError(completionsResponse);
        if (completionsHttpError) {
            logger.error('adapter', `Failed to generate request: ${completionsHttpError.error}`, meta);
            return { error: `Failed to generate request: ${completionsHttpError.error}` };
        }

        try {
            const completionsBody = await completionsResponse.json();
            if (!completionsBody.status) {
                logger.error('adapter', 'Generate Response status No, it\'s not. true', meta);
                return { error: 'Failed to generate response status.' };
            }
            logger.debug('adapter', 'Generate request successfully', meta);
        } catch (e) {
            logger.error('adapter', 'parse completions Failed to respond', {...meta, error: e.message });
            return { error: 'Parsing to generate response failed' };
        }

        // 10. waiting chat/completed Response, extract photo links from
        logger.debug('adapter', 'Waiting for a complete response...', meta);

        let completedResponse;
        try {
            completedResponse = await waitApiResponse(page, {
                urlMatch: 'chat/completed',
                method: 'POST',
                timeout: waitTimeout,
                errorText: ['Model is unable to process your request', 'Rate limit reached'],
                meta
            });
        } catch (e) {
            const pageError = normalizePageError(e, meta);
            if (pageError) {
                if (e.name === 'TimeoutError') {
                    return { error: 'Waiting for response timeout (120 sec)' };
                }
                return pageError;
            }
            throw e;
        }

        // parse chat/completed response
        let completedBody;
        try {
            completedBody = await completedResponse.json();
        } catch (e) {
            logger.error('adapter', 'parse chat/completed Failed to respond', {...meta, error: e.message });
            return { error: 'Failed to parse response completed' };
        }

        // Yes. messages Find matching messages in arrays (id And the responder. id Same)
        const targetMessage = (completedBody.messages || []).find(msg => msg.id === completedBody.id);
        if (!targetMessage) {
            logger.error('adapter', `No matching messages found`, meta);
            return { error: 'No matching messages found' };
        }

        // check content
        const content = targetMessage.content;
        if (!content || content.trim() === '') {
            logger.warn('adapter', 'It\'s empty. It could trigger a violation./Limited flow', meta);
            return { error: 'It\'s empty. It could trigger a violation./Limited flow' };
        }

        // from content in which to extract a photo link (format:![...](https://zai.is/...))
        const imageUrlMatch = content.match(/!\[.*?\]\((https:\/\/zai\.is\/[^)]+)\)/);
        if (!imageUrlMatch || !imageUrlMatch[1]) {
            logger.warn('adapter', 'No photo link found in reply', meta);
            return { error: 'No photo link found in reply' };
        }

        const imageUrl = imageUrlMatch[1];
        logger.info('adapter', `Extracted photo links: ${imageUrl}`, meta);

        // Download Pictures
        const imgDlCfg = config?.backend?.pool?.failover || {};
        const downloadResult = await useContextDownload(imageUrl, page, {
            retries: imgDlCfg.imgDlRetry ? (imgDlCfg.imgDlRetryMaxRetries || 2) : 0
        });
        if (downloadResult.error) {
            return downloadResult;
        }

        logger.info('adapter', 'Downloaded pictures. Task completed.', meta);
        return { image: downloadResult.image };

    } catch (err) {
        // Top Level Error Processing
        const pageError = normalizePageError(err, meta);
        if (pageError) return pageError;

        logger.error('adapter', 'task generation failed', {...meta, error: err.message });
        return { error: `task generation failed: ${err.message}` };
    } finally { }
}

/**
 * adapter manifest
 */
export const manifest = {
    id: 'zai_is',
    displayName: 'zAI (image generation)',
    description: 'use zAI The platform generates pictures to support multiple image generation models and resolution selections. Discord Account login authorization.',

    // entry point URL
    getTargetUrl(config, workerConfig) {
        return TARGET_URL;
    },

    // model list
    models: [
        { id: 'gemini-3-pro-image-preview', codeName: 'Nano Banana Pro', imagePolicy: 'optional', imageSize: '1K' },
        { id: 'gemini-3-pro-image-preview-2k', codeName: 'Nano Banana Pro', imagePolicy: 'optional', imageSize: '2K' },
        { id: 'gemini-3-pro-image-preview-4k', codeName: 'Nano Banana Pro', imagePolicy: 'optional', imageSize: '4K' },
        { id: 'gemini-2.5-flash-image', codeName: 'Nano Banana', imagePolicy: 'optional' }
    ],

    // Navigation processor
    navigationHandlers: [handleDiscordAuth],

    // Core biograph methodology
    generate
};
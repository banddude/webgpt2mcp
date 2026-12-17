/**
 * @fileoverview zAI Text Generation Adapter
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
        logger.info('adapter', '[login handler(zai)] Login page detected, processing Discord login...');

        try {
            // Waiting for page loading to finish, only click button Label
            await page.waitForSelector('button', { timeout: 30000 });
            await safeClick(page, 'button', { bias: 'button' });
            logger.info('adapter', '[login handler(zai)] Clicked to login button, waiting to jump to Discord...');

            // 2. Waiting to jump to Discord OAuth2 Authorized Pages
            await page.waitForURL(url => url.href.includes('discord.com/oauth2/authorize'), { timeout: 60000 });
            logger.info('adapter', '[login handler(zai)] Arrival Discord Authorized Pages');

            // 3. Scroll with Mouse Wheel main Element until authorized button is available
            // Authorized Button Selector: data-align="stretch"  div Last button in (Authorized button on the right)
            const authorizeBtnSelector = 'div[data-align="stretch"] button:last-child';

            for (let i = 0; i < 15; i++) {
                const authorizeBtn = await page.$(authorizeBtnSelector);
                if (authorizeBtn) {
                    const isDisabled = await authorizeBtn.evaluate(el => el.disabled).catch(() => true);
                    if (!isDisabled) {
                        logger.info('adapter', '[login handler(zai)] Permission button is available, clicking...');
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
            logger.info('adapter', '[login handler(zai)] Waiting to jump back to target page...');
            await page.waitForURL(url => {
                const href = url.href;
                return href.includes('zai.is') &&
                    !href.includes('/auth') &&
                    !href.includes('discord.com');
            }, { timeout: 60000 });

            logger.info('adapter', '[login handler(zai)] Discord Login Completed');
            await sleep(500, 1000);
            unlockPageAuth(page);
            return true;
        } catch (err) {
            logger.warn('adapter', `[login handler(zai)] Discord Login processing failed: ${err.message}`);
            unlockPageAuth(page);
        }
    }


    return false;
}

/**
 * from content to remove the beginning <details> Thinking.
 * @param {string} content - Original content
 * @returns {string} Processed content
 */
function extractTextContent(content) {
    if (!content) return '';

    // Match the beginning <details type="reasoning"...>...</details> Blocks
    // Use non-greed matching and dotAll Mode (s flag)
    const detailsPattern = /^<details\s+type="reasoning"[^>]*>[\s\S]*?<\/details>\s*/;

    // Remove the beginning details Blocks, return the rest
    const result = content.replace(detailsPattern, '').trim();

    return result;
}


/**
 * Generate text
 * @param {object} context - Browser Context { page, client, config }
 * @param {string} prompt - prompt
 * @param {string[]} imgPaths - Reference picture path array
 * @param {string} modelId - model ID
 * @param {object} meta - log metadata
 * @returns {Promise<{text?: string, error?: string}>} Generate Results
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

        // 2. Upload pictures (If there's another picture, it'll be uploaded. Every time. v1/files POST request)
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

        logger.info('adapter', `Selected Model: ${targetModel}`, meta);

        // 5. send prompt
        logger.debug('adapter', 'send prompt...', meta);
        await safeClick(page, 'button[type="submit"]', { bias: 'button' });

        logger.info('adapter', 'Waiting to produce results...', meta);

        // 6. waiting v1/chats/new response (Status Code 200 And it's in the responder. id)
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

        // 7. waiting chat/completions response (Status Code 200 and status: true)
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

        // 8. waiting chat/completed Reply, extract text from it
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

        // Extract text contents (Remove the beginning <details> Thinking.)
        const textContent = extractTextContent(content);
        if (!textContent) {
            logger.warn('adapter', 'Extract text as empty', meta);
            return { error: 'Extract text as empty' };
        }

        logger.info('adapter', `Extracted text content (${textContent.length} characters)`, meta);
        logger.info('adapter', 'Text generation complete. Task completed.', meta);
        return { text: textContent };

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
    id: 'zai_is_text',
    displayName: 'zAI (text generation)',
    description: 'use zAI The platform generates text to support multiple language models. Discord Account login authorization.',

    // entry point URL
    getTargetUrl(config, workerConfig) {
        return TARGET_URL;
    },

    // model list - Text Generation Model
    models: [
        { id: 'glm-4.6', codeName: 'GLM 4.6', imagePolicy: 'optional' },
        { id: 'gemini-3-pro-preview', codeName: 'Gemini 3 Pro Preview', imagePolicy: 'optional' },
        { id: 'gemini-2.5-pro', codeName: 'Gemini 2.5 Pro', imagePolicy: 'optional' },
        { id: 'gemini-3-flash-preview', codeName: 'Gemini 3 Flash Preview', imagePolicy: 'optional' },
        { id: 'claude-sonnet-4.5', codeName: 'Claude Sonnet 4.5', imagePolicy: 'optional' },
        { id: 'claude-sonnet-4', codeName: 'Claude Sonnet 4', imagePolicy: 'optional' },
        { id: 'claude-haiku-4.5', codeName: 'Claude Haiku 4.5', imagePolicy: 'optional' },
        { id: 'gpt-5.1', codeName: 'GPT-5.1', imagePolicy: 'optional' },
        { id: 'gpt-5', codeName: 'GPT-5', imagePolicy: 'optional' },
        { id: 'gpt-4.1', codeName: 'GPT-4.1', imagePolicy: 'optional' },
        { id: 'gpt-5.2', codeName: 'GPT-5.2 Chat', imagePolicy: 'optional' },
        { id: 'o3-high', codeName: 'o3-high', imagePolicy: 'optional' },
        { id: 'o3-mini', codeName: 'o3-mini', imagePolicy: 'optional' },
        { id: 'o4-mini', codeName: 'o4-mini', imagePolicy: 'optional' },
        { id: 'grok-4.1-fast', codeName: 'Grok 4.1 Fast', imagePolicy: 'optional' },
        { id: 'grok-4', codeName: 'Grok 4', imagePolicy: 'optional' },
        { id: 'kimi-k2-thinking', codeName: 'Kimi K2 Thinking', imagePolicy: 'optional' },
    ],

    // Navigation processor
    navigationHandlers: [handleDiscordAuth],

    // Core Text Generation Method
    generate
};

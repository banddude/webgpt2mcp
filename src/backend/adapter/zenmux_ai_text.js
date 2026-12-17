/**
 * @fileoverview ZenMux Text Generation Adapter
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
    waitForInput,
    gotoWithCheck
} from '../utils/index.js';
import { logger } from '../../utils/logger.js';

// Zenmux AI Input Box Selector
const INPUT_SELECTOR = '.chat-input-container textarea';
const SEND_BUTTON_SELECTOR = '.input-actions-send button';

/**
 * Generate text
 * @param {object} context - Browser Context { page, client, config }
 * @param {string} prompt - prompt
 * @param {string[]} imgPaths - Reference picture path array
 * @param {string} modelId - model ID
 * @returns {Promise<{text?: string, error?: string}>} Generate Results
 */
async function generate(context, prompt, imgPaths, modelId, meta = {}) {
    const { page, config } = context;
    const waitTimeout = config?.backend?.pool?.waitTimeout ?? 120000;

    try {
        const targetUrl = 'https://zenmux.ai/settings/chat';

        // Parsing Model ID
        const modelConfig = manifest.models.find(m => m.id === modelId);
        const { codeName, providers } = modelConfig;

        // Navigate to Target Page
        logger.info('adapter', 'Open New Session', meta);
        await gotoWithCheck(page, targetUrl);

        // Click New Chat button to open a new dialogue
        try {
            const newChatBtn = page.locator('span').filter({ hasText: /New Chat/ }).locator('..').first();
            // Waiting buttons appear (maximum waiting) 5 sec)
            await newChatBtn.waitFor({ state: 'visible', timeout: 5000 });
            await safeClick(page, newChatBtn, { bias: 'button' });
            logger.debug('adapter', 'Clicked New Chat button', meta);
        } catch (e) {
            logger.debug('adapter', `New Chat Button not found or already in a new session: ${e.message}`, meta);
        }

        // 1. Waiting for input box to load
        logger.debug('adapter', 'Looking for input box...', meta);
        await waitForInput(page, INPUT_SELECTOR, { click: false });

        // 2. Upload pictures (If there is one...)
        if (imgPaths && imgPaths.length > 0) {
            const expectedUploads = imgPaths.length;
            let uploadedCount = 0;

            logger.info('adapter', `Start Uploading ${expectedUploads} images`, meta);

            await pasteImages(page, INPUT_SELECTOR, imgPaths, {
                uploadValidator: (response) => {
                    const url = response.url();
                    // listen oss/upload POST request
                    if (response.request().method() === 'POST' && url.includes('oss/upload')) {
                        if (response.status() === 200) {
                            uploadedCount++;
                            logger.info('adapter', `Image Upload Progress: ${uploadedCount}/${expectedUploads}`, meta);

                            // All pictures uploaded.
                            if (uploadedCount >= expectedUploads) {
                                return true;
                            }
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

        // 4. Set up request interceptor (modify model)ID and providers)
        logger.debug('adapter', 'Enabled Request Interdiction', meta);
        await page.unroute('**/*').catch(() => { });

        await page.route(url => url.href.includes('v1/chat/completions'), async (route) => {
            const request = route.request();
            if (request.method() !== 'POST') return route.continue();

            try {
                const postData = request.postDataJSON();
                if (postData) {
                    let modified = false;

                    // Modify Model ID(use codeName)
                    if (postData.model) {
                        logger.info('adapter', `Intercepted requests, modified models ID: ${postData.model} -> ${codeName}`, meta);
                        postData.model = codeName;
                        modified = true;
                    }

                    // Modify providers(If there's a model configuration providers)
                    if (providers && providers.length > 0) {
                        if (!postData.provider) postData.provider = {};
                        if (!postData.provider.routing) postData.provider.routing = {};

                        logger.info('adapter', `Intercepted requests, modified providers: ${JSON.stringify(postData.provider.routing.providers)} -> ${JSON.stringify(providers)}`, meta);
                        postData.provider.routing.providers = providers;
                        modified = true;
                    }

                    if (modified) {
                        await route.continue({ postData: JSON.stringify(postData) });
                        return;
                    }
                }
            } catch (e) {
                logger.error('adapter', 'Request to intercept failed.', {...meta, error: e.message });
            }
            await route.continue();
        });

        // 5. Start first. API listen
        logger.debug('adapter', 'start API listen...', meta);
        const apiResponsePromise = waitApiResponse(page, {
            urlMatch: 'v1/chat/completions',
            method: 'POST',
            timeout: waitTimeout,
            meta
        });

        // 6. send prompt
        logger.info('adapter', 'send prompt...', meta);
        await safeClick(page, SEND_BUTTON_SELECTOR, { bias: 'button' });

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

        // 6. Parsing Flow Response
        const content = await apiResponse.text();
        logger.debug('adapter', `Response received, length: ${content.length}`, meta);

        // parse EventStream Format Response
        let fullText = '';
        try {
            const lines = content.split('\n');

            for (const line of lines) {
                // Skip empty lines and [DONE] Tags
                if (!line.trim() || line.includes('[DONE]')) {
                    continue;
                }

                // parse data: Start Lines
                if (line.startsWith('data: ')) {
                    const jsonStr = line.substring(6); // Get rid of it. "data: " Prefix

                    try {
                        const parsed = JSON.parse(jsonStr);

                        // Ripping choices Medium content
                        if (parsed.choices && Array.isArray(parsed.choices)) {
                            for (const choice of parsed.choices) {
                                const content = choice?.delta?.content;

                                // Extract text with content only (jumping empty strings and thinking processes))
                                if (content && content.trim()) {
                                    fullText += content;
                                }
                            }
                        }
                    } catch (parseErr) {
                        // Single JSON Parsing failure does not affect the whole
                        logger.debug('adapter', `Could not close temporary folder:%s: ${parseErr.message}`, meta);
                    }
                }
            }
        } catch (e) {
            logger.error('adapter', 'Parsing Response Failed', {...meta, error: e.message });
            return { error: `Parsing Response Failed: ${e.message}` };
        }

        if (fullText) {
            logger.info('adapter', `Obtained text successfully, length: ${fullText.length}`, meta);
            return { text: fullText };
        } else {
            logger.warn('adapter', 'Could not close temporary folder:%s', {...meta, preview: content.substring(0, 200) });
            return { error: 'Could not close temporary folder:%s' };
        }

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
    id: 'zenmux_ai_text',
    displayName: 'Zenmux AI (text generation)',
    description: 'use Zenmux AI Platform generates text to support multiple language models. ZenMux Account.',

    // No additional configuration required
    configSchema: [],

    // entry point URL
    getTargetUrl() {
        return 'https://zenmux.ai/settings/chat';
    },

    // Model List (models available for non-member accounts only))
    models: [
        { id: 'gemini-3-flash-preview', codeName: 'google/gemini-3-flash-preview-free', imagePolicy: 'optional', type: 'text', providers: ["google-vertex"] },
        { id: 'mimo-v2-flash', codeName: 'xiaomi/mimo-v2-flash', imagePolicy: 'forbidden', type: 'text', providers: ["xiaomi"] },
        { id: 'glm-4.6v-flash', codeName: 'z-ai/glm-4.6v-flash', imagePolicy: 'optional', type: 'text', providers: ["z-ai"] },
        { id: 'mistral-large-2512', codeName: 'mistralai/mistral-large-2512', imagePolicy: 'optional', type: 'text', providers: ["azure"] },
        { id: 'deepseek-v3.2', codeName: 'deepseek/deepseek-chat', imagePolicy: 'forbidden', type: 'text', providers: ["deepseek"] },
        { id: 'deepseek-v3.2-thinking', codeName: 'deepseek/deepseek-reasoner', imagePolicy: 'forbidden', type: 'text', providers: ["deepseek"] },
        { id: 'grok-4.1-fast', codeName: 'x-ai/grok-4.1-fast', imagePolicy: 'optional', type: 'text', providers: ["x-ai"] },
        { id: 'grok-4.1-fast-non-reasoning', codeName: 'x-ai/grok-4.1-fast-non-reasoning', imagePolicy: 'optional', type: 'text', providers: ["x-ai"] },
        { id: 'gpt-5.1-codex-mini', codeName: 'openai/gpt-5.1-codex-mini', imagePolicy: 'optional', type: 'text', providers: ["openai"] },
        { id: 'ernie-5.0-thinking-preview', codeName: 'baidu/ernie-5.0-thinking-preview', imagePolicy: 'optional', type: 'text', providers: ["baidu"] },
        { id: 'doubao-seed-code', codeName: 'volcengine/doubao-seed-code', imagePolicy: 'optional', type: 'text', providers: ["volcengine"] },
        { id: 'kimi-k2-thinking', codeName: 'moonshotai/kimi-k2-thinking', imagePolicy: 'forbidden', type: 'text', providers: ["moonshotai"] },
        { id: 'minimax-m2', codeName: 'minimax/minimax-m2', imagePolicy: 'forbidden', type: 'text', providers: ["minimax"] },
        { id: 'kat-coder-pro-v1', codeName: 'kuaishou/kat-coder-pro-v1', imagePolicy: 'forbidden', type: 'text', providers: ["streamlake"] },
        { id: 'glm-4.6', codeName: 'z-ai/glm-4.6', imagePolicy: 'forbidden', type: 'text', providers: ["z-ai"] },
        { id: 'claude-sonnet-4.5', codeName: 'anthropic/claude-sonnet-4.5', imagePolicy: 'optional', type: 'text', providers: ["anthropic"] },
        { id: 'qwen3-max', codeName: 'qwen/qwen3-max', imagePolicy: 'forbidden', type: 'text', providers: ["alibaba"] },
        { id: 'grok-4-fast', codeName: 'x-ai/grok-4-fast', imagePolicy: 'optional', type: 'text', providers: ["x-ai"] },
        { id: 'grok-4-fast-non-reasoning', codeName: 'x-ai/grok-4-fast-non-reasoning', imagePolicy: 'optional', type: 'text', providers: ["x-ai"] },
        { id: 'grok-code-fast-1', codeName: 'x-ai/grok-code-fast-1', imagePolicy: 'forbidden', type: 'text', providers: ["x-ai"] },
        { id: 'deepseek-v3.1', codeName: 'deepseek/deepseek-chat-v3.1', imagePolicy: 'forbidden', type: 'text', providers: ["theta"] },
        { id: 'gpt-5-mini', codeName: 'openai/gpt-5-mini', imagePolicy: 'optional', type: 'text', providers: ["openai"] },
        { id: 'gpt-5-nano', codeName: 'openai/gpt-5-nano', imagePolicy: 'optional', type: 'text', providers: ["openai"] },
        { id: 'glm-4.5-air', codeName: 'z-ai/glm-4.5-air', imagePolicy: 'forbidden', type: 'text', providers: ["z-ai"] },
        { id: 'gemini-2.5-flash-lite', codeName: 'google/gemini-2.5-flash-lite', imagePolicy: 'optional', type: 'text', providers: ["google-vertex"] },
        { id: 'gemini-2.5-flash', codeName: 'google/gemini-2.5-flash', imagePolicy: 'optional', type: 'text', providers: ["google-vertex"] },
        { id: 'deepseek-r1-0528', codeName: 'deepseek/deepseek-r1-0528', imagePolicy: 'forbidden', type: 'text', providers: ["theta"] },
        { id: 'claude-sonnet-4', codeName: 'anthropic/claude-sonnet-4', imagePolicy: 'optional', type: 'text', providers: ["anthropic"] },
        { id: 'qwen3-14b', codeName: 'qwen/qwen3-14b', imagePolicy: 'optional', type: 'text', providers: ["theta"] },
        { id: 'o4-mini', codeName: 'openai/o4-mini', imagePolicy: 'optional', type: 'text', providers: ["openai"] },
        { id: 'gpt-4.1-mini', codeName: 'openai/gpt-4.1-mini', imagePolicy: 'optional', type: 'text', providers: ["openai"] },
        { id: 'gpt-4.1-nano', codeName: 'openai/gpt-4.1-nano', imagePolicy: 'optional', type: 'text', providers: ["openai"] },
        { id: 'gemini-2.0-flash-lite', codeName: 'google/gemini-2.0-flash-lite-001', imagePolicy: 'optional', type: 'text', providers: ["google-vertex"] },
        { id: 'claude-3.7-sonnet', codeName: 'anthropic/claude-3.7-sonnet', imagePolicy: 'optional', type: 'text', providers: ["anthropic"] },
        { id: 'gemini-2.0-flash', codeName: 'google/gemini-2.0-flash', imagePolicy: 'optional', type: 'text', providers: ["google-vertex"] },
        { id: 'claude-3.5-sonnet', codeName: 'anthropic/claude-3.5-sonnet', imagePolicy: 'optional', type: 'text', providers: ["anthropic"] },
    ],


    // No navigation processor required
    navigationHandlers: [],

    // Core method of generation
    generate
};

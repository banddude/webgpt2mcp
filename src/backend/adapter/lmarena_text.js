/**
 * @fileoverview LMArena Text Generation Adapter
 */

import {
    sleep,
    humanType,
    safeClick,
    pasteImages
} from '../engine/utils.js';
import {
    waitApiResponse,
    normalizePageError,
    normalizeHttpError,
    waitForInput,
    gotoWithCheck
} from '../utils/index.js';
import { logger } from '../../utils/logger.js';

// --- Configure Constant ---
const TARGET_URL = 'https://arena.ai/text/direct';
const TARGET_URL_SEARCH = 'https://arena.ai/search/direct';

/**
 * I'm on a biograph assignment.
 * @param {object} context - Browser Context { page, client }
 * @param {string} prompt - prompt
 * @param {string[]} imgPaths - Picture path array
 * @param {string} [modelId] - Specified model ID (Optional)
 * @param {object} [meta={}] - log metadata
 * @returns {Promise<{image?: string, text?: string, error?: string}>} Generate Results
 */
async function generate(context, prompt, imgPaths, modelId, meta = {}) {
    const { page, config } = context;
    const waitTimeout = config?.backend?.pool?.waitTimeout ?? 120000;
    const textareaSelector = 'textarea';

    // Worker Verifyed, Direct Parsing Model Configuration
    const modelConfig = manifest.models.find(m => m.id === modelId);
    const { search } = modelConfig || {};
    const targetUrl = search ? TARGET_URL_SEARCH : TARGET_URL;

    try {
        logger.info('adapter', `Open New Session... (Search Mode: ${!!search})`, meta);
        await gotoWithCheck(page, targetUrl);

        // 1. Waiting for input box to load
        await waitForInput(page, textareaSelector, { click: false });

        // 2. Select Model
        if (modelId) {
            logger.debug('adapter', `Select Model: ${modelId}`, meta);
            // Expand model selection box using keyboard navigation: press twice Shift+Tab And then... Enter
            await page.keyboard.down('Shift');
            await page.keyboard.press('Tab');
            await page.keyboard.press('Tab');
            await page.keyboard.up('Shift');
            await sleep(100, 200);
            await page.keyboard.press('Enter');

            // Get model configuration, give priority to use codeName, _Other Organiser id
            const searchText = modelConfig?.codeName || modelId;

            // Simulate the name of the paste input model
            await page.evaluate((text) => {
                document.execCommand('insertText', false, text);
            }, searchText);

            // Waiting for filter to complete: the first option contains the main of the target model ID
            // searchText Maybe. codeName(with parenthesis) but filtered options should include modelId
            try {
                await page.waitForFunction(
                    (targetId) => {
                        const firstOption = document.querySelector('[role="option"]');
                        return firstOption && firstOption.textContent?.includes(targetId);
                    },
                    modelId,
                    { timeout: 5000 }
                );
            } catch {
                // Timeout also continues. Maybe the list structure is different.
                logger.debug('adapter', `Waiting for model options to filter over time, continue`, meta);
            }
            await sleep(300, 500);
            await page.keyboard.press('Enter');
        }

        // 3. Upload pictures
        if (imgPaths && imgPaths.length > 0) {
            logger.info('adapter', `Start Uploading ${imgPaths.length} images`, meta);
            await pasteImages(page, textareaSelector, imgPaths, {}, meta);
            logger.info('adapter', 'Image upload complete', meta);
        }

        // 4. Fill in hints
        await safeClick(page, textareaSelector, { bias: 'input' });
        logger.info('adapter', 'enter prompt...', meta);
        await humanType(page, textareaSelector, prompt);

        // 5. Start first. API listen
        logger.debug('adapter', 'start API listen...', meta);
        const responsePromise = waitApiResponse(page, {
            urlMatch: '/nextjs-api/stream',
            method: 'POST',
            timeout: waitTimeout,
            meta
        });

        // 6. send prompt
        logger.info('adapter', 'send prompt...', meta);
        await safeClick(page, 'button[type="submit"]', { bias: 'button' });

        logger.info('adapter', 'Waiting for the results to be generated...', meta);

        // 7. waiting API response
        let response;
        try {
            response = await responsePromise;
        } catch (e) {
            // Use public error processing
            const pageError = normalizePageError(e, meta);
            if (pageError) return pageError;
            throw e;
        }

        // 7. Parsing Response Results
        const content = await response.text();

        // 8. check HTTP error
        const httpError = normalizeHttpError(response, content);
        if (httpError) {
            logger.error('adapter', `Return error on request generation: ${httpError.error}`, meta);
            return { error: `Return error on request generation: ${httpError.error}` };
        }

        // 9. Parsing Text Streams
        // SSE Format Description:
        // - a0: Response (final text))
        // - ag: Thinking process. (thinking/reasoning) - Only thinking There's a model.
        // - a2: heartbeat [{"type":"heartbeat"}]
        // - ad: End Tags {"finishReason":"stop"}
        // Example::
        // ag:"Let me think..."
        // a0:"Hello"
        // a0:" World"
        // ad:{"finishReason":"stop"}
        let fullText = '';
        let thinkingText = '';
        const lines = content.split('\n');

        for (const line of lines) {
            if (line.startsWith('a0:')) {
                try {
                    const textPart = JSON.parse(line.substring(3));
                    fullText += textPart;
                } catch (e) {
                    logger.warn('adapter', `Failed to parse text block: ${line}`, meta);
                }
            } else if (line.startsWith('ag:')) {
                // Content of the process of reflection
                try {
                    const thinkPart = JSON.parse(line.substring(3));
                    thinkingText += thinkPart;
                } catch (e) {
                    logger.warn('adapter', `Parsing Thinking Block failed: ${line}`, meta);
                }
            }
        }

        if (fullText) {
            logger.info('adapter', `Obtained text successfully, length: ${fullText.length}`, meta);
            const result = { text: fullText };
            // If you think about it, add it to reasoning Fields
            if (thinkingText.trim()) {
                logger.info('adapter', `Get the thought process, length: ${thinkingText.length}`, meta);
                result.reasoning = thinkingText;
            }
            return result;
        } else {
            logger.warn('adapter', 'Could not close temporary folder:%s', {...meta, preview: content.substring(0, 150) });
            // If you don't figure it out, a0, Try to go straight back to the original content.
            return { error: 'Could not close temporary folder:%s' };
        }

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
    id: 'lmarena_text',
    displayName: 'LMArena (text generation)',
    description: 'use LMArena Platform generates text that supports multiple language models and search modes. LMArena Account, with frequent ejection machine authentication codes and speed limits if not entered.',

    // entry point URL
    getTargetUrl(config, workerConfig) {
        return TARGET_URL;
    },

    // model list
    models: [
        // --- Text Model ---
        { id: 'claude-sonnet-4-5-20250929', imagePolicy: 'forbidden', type: 'text' },
        { id: 'gemini-2.5-pro', imagePolicy: 'optional', type: 'text' },
        { id: 'claude-haiku-4-5-20251001', imagePolicy: 'forbidden', type: 'text' },
        { id: 'gemini-3-flash', imagePolicy: 'optional', type: 'text' },
        { id: 'gpt-5.2-high', imagePolicy: 'optional', type: 'text' },
        { id: 'gpt-5.1', imagePolicy: 'optional', type: 'text' },
        { id: 'gpt-5.2', imagePolicy: 'optional', type: 'text' },
        { id: 'grok-4.20-beta-0309-reasoning', imagePolicy: 'optional', type: 'text' },
        { id: 'gpt-5.2-chat-latest', imagePolicy: 'optional', type: 'text' },
        { id: 'grok-4.20-multi-agent-beta-0309', imagePolicy: 'optional', type: 'text' },
        { id: 'grok-4.1-thinking', imagePolicy: 'forbidden', type: 'text' },
        { id: 'qwen3.5-max-preview', imagePolicy: 'forbidden', type: 'text' },
        { id: 'claude-sonnet-4-6', imagePolicy: 'optional', type: 'text' },
        { id: 'grok-4.1', imagePolicy: 'forbidden', type: 'text' },
        { id: 'gpt-5.4-mini-high', imagePolicy: 'optional', type: 'text' },
        { id: 'gpt-5.3-chat-latest', imagePolicy: 'forbidden', type: 'text' },
        { id: 'glm-5', imagePolicy: 'forbidden', type: 'text' },
        { id: 'gpt-5.1-high', imagePolicy: 'optional', type: 'text' },
        { id: 'claude-sonnet-4-5-20250929-thinking-32k', imagePolicy: 'forbidden', type: 'text' },
        { id: 'ernie-5.0-0110', imagePolicy: 'forbidden', type: 'text' },
        { id: 'mimo-v2-pro', imagePolicy: 'forbidden', type: 'text' },
        { id: 'longcat-flash-chat-2602-exp', imagePolicy: 'forbidden', type: 'text' },
        { id: 'glm-4.7', imagePolicy: 'forbidden', type: 'text' },
        { id: 'gemini-3.1-flash-lite-preview', imagePolicy: 'optional', type: 'text' },
        { id: 'qwen3-max-preview', imagePolicy: 'forbidden', type: 'text' },
        { id: 'gpt-5-high', imagePolicy: 'optional', type: 'text' },
        { id: 'kimi-k2.5-instant', imagePolicy: 'optional', type: 'text' },
        { id: 'o3-2025-04-16', imagePolicy: 'optional', type: 'text' },
        { id: 'grok-4-1-fast-reasoning', imagePolicy: 'optional', type: 'text' },
        { id: 'kimi-k2-thinking-turbo', imagePolicy: 'forbidden', type: 'text' },
        { id: 'gpt-5-chat', imagePolicy: 'optional', type: 'text' },
        { id: 'qwen3-max-2025-09-23', imagePolicy: 'forbidden', type: 'text' },
        { id: 'deepseek-v3.2', imagePolicy: 'forbidden', type: 'text' },
        { id: 'qwen3-235b-a22b-instruct-2507', imagePolicy: 'forbidden', type: 'text' },
        { id: 'deepseek-v3.2-thinking', imagePolicy: 'forbidden', type: 'text' },
        { id: 'grok-4-fast-chat', imagePolicy: 'forbidden', type: 'text' },
        { id: 'kimi-k2-0905-preview', imagePolicy: 'forbidden', type: 'text' },
        { id: 'qwen3.5-122b-a10b', imagePolicy: 'forbidden', type: 'text' },
        { id: 'kimi-k2-0711-preview', imagePolicy: 'forbidden', type: 'text' },
        { id: 'qwen3-vl-235b-a22b-instruct', imagePolicy: 'optional', type: 'text' },
        { id: 'mistral-large-3', imagePolicy: 'forbidden', type: 'text' },
        { id: 'gpt-4.1-2025-04-14', imagePolicy: 'optional', type: 'text' },
        { id: 'gemini-2.5-flash', imagePolicy: 'optional', type: 'text' },
        { id: 'mistral-medium-2508', imagePolicy: 'optional', type: 'text' },
        { id: 'grok-4-0709', imagePolicy: 'optional', type: 'text' },
        { id: 'grok-4-fast-reasoning', imagePolicy: 'forbidden', type: 'text' },
        { id: 'minimax-m2.5', imagePolicy: 'forbidden', type: 'text' },
        { id: 'qwen3.5-27b', imagePolicy: 'forbidden', type: 'text' },
        { id: 'minimax-m2.7', imagePolicy: 'forbidden', type: 'text' },
        { id: 'gpt-5.4-nano-high', imagePolicy: 'optional', type: 'text' },
        { id: 'qwen3-235b-a22b-no-thinking', imagePolicy: 'forbidden', type: 'text' },
        { id: 'qwen3-next-80b-a3b-instruct', imagePolicy: 'forbidden', type: 'text' },
        { id: 'longcat-flash-chat', imagePolicy: 'forbidden', type: 'text' },
        { id: 'qwen3.5-flash', imagePolicy: 'forbidden', type: 'text' },
        { id: 'qwen3-235b-a22b-thinking-2507', imagePolicy: 'forbidden', type: 'text' },
        { id: 'claude-sonnet-4-20250514-thinking-32k', imagePolicy: 'forbidden', type: 'text' },
        { id: 'hunyuan-vision-1.5-thinking', imagePolicy: 'optional', type: 'text' },
        { id: 'qwen3.5-35b-a3b', imagePolicy: 'forbidden', type: 'text' },
        { id: 'qwen3-vl-235b-a22b-thinking', imagePolicy: 'optional', type: 'text' },
        { id: 'mimo-v2-flash', imagePolicy: 'forbidden', type: 'text' },
        { id: 'mimo-v2-flash-thinking', codeName: 'mimo-v2-flash (thinking)', imagePolicy: 'forbidden', type: 'text' },
        { id: 'step-3.5-flash', imagePolicy: 'forbidden', type: 'text' },
        { id: 'o4-mini-2025-04-16', imagePolicy: 'optional', type: 'text' },
        { id: 'gpt-5-mini-high', imagePolicy: 'optional', type: 'text' },
        { id: 'claude-sonnet-4-20250514', imagePolicy: 'forbidden', type: 'text' },
        { id: 'qwen3-coder-480b-a35b-instruct', imagePolicy: 'forbidden', type: 'text' },
        { id: 'hunyuan-t1-20250711', imagePolicy: 'forbidden', type: 'text' },
        { id: 'claude-3-7-sonnet-20250219-thinking-32k', imagePolicy: 'forbidden', type: 'text' },
        { id: 'mistral-medium-2505', imagePolicy: 'optional', type: 'text' },
        { id: 'minimax-m2.1-preview', imagePolicy: 'forbidden', type: 'text' },
        { id: 'qwen3-30b-a3b-instruct-2507', imagePolicy: 'forbidden', type: 'text' },
        { id: 'gpt-4.1-mini-2025-04-14', imagePolicy: 'optional', type: 'text' },
        { id: 'trinity-large', imagePolicy: 'forbidden', type: 'text' },
        { id: 'qwen3-235b-a22b', imagePolicy: 'forbidden', type: 'text' },
        { id: 'claude-3-5-sonnet-20241022', imagePolicy: 'forbidden', type: 'text' },
        { id: 'claude-3-7-sonnet-20250219', imagePolicy: 'forbidden', type: 'text' },
        { id: 'qwen3-next-80b-a3b-thinking', imagePolicy: 'forbidden', type: 'text' },
        { id: 'gemma-3-27b-it', imagePolicy: 'optional', type: 'text' },
        { id: 'minimax-m1', imagePolicy: 'forbidden', type: 'text' },
        { id: 'grok-3-mini-high', imagePolicy: 'forbidden', type: 'text' },
        { id: 'gemini-2.0-flash-001', imagePolicy: 'optional', type: 'text' },
        { id: 'grok-3-mini-beta', imagePolicy: 'forbidden', type: 'text' },
        { id: 'mistral-small-2506', imagePolicy: 'optional', type: 'text' },
        { id: 'intellect-3', imagePolicy: 'forbidden', type: 'text' },
        { id: 'gpt-oss-120b', imagePolicy: 'forbidden', type: 'text' },
        { id: 'step-3', imagePolicy: 'optional', type: 'text' },
        { id: 'o3-mini', imagePolicy: 'forbidden', type: 'text' },
        { id: 'mercury-2', imagePolicy: 'forbidden', type: 'text' },
        { id: 'minimax-m2', imagePolicy: 'forbidden', type: 'text' },
        { id: 'ling-flash-2.0', imagePolicy: 'forbidden', type: 'text' },
        { id: 'nova-2-lite', imagePolicy: 'forbidden', type: 'text' },
        { id: 'gpt-5-nano-high', imagePolicy: 'optional', type: 'text' },
        { id: 'qwq-32b', imagePolicy: 'forbidden', type: 'text' },
        { id: 'olmo-3.1-32b-instruct', imagePolicy: 'forbidden', type: 'text' },
        { id: 'qwen3-30b-a3b', imagePolicy: 'forbidden', type: 'text' },
        { id: 'molmo-2-8b', imagePolicy: 'optional', type: 'text' },
        { id: 'ring-flash-2.0', imagePolicy: 'forbidden', type: 'text' },
        { id: 'gemma-3n-e4b-it', imagePolicy: 'forbidden', type: 'text' },
        { id: 'llama-3.3-70b-instruct', imagePolicy: 'forbidden', type: 'text' },
        { id: 'nvidia-nemotron-3-nano-30b-a3b-bf16', imagePolicy: 'forbidden', type: 'text' },
        { id: 'gpt-oss-20b', imagePolicy: 'forbidden', type: 'text' },
        { id: 'mercury', imagePolicy: 'forbidden', type: 'text' },
        { id: 'olmo-3-32b-think', imagePolicy: 'forbidden', type: 'text' },
        { id: 'mistral-small-3.1-24b-instruct-2503', imagePolicy: 'optional', type: 'text' },
        { id: 'ibm-granite-h-small', imagePolicy: 'forbidden', type: 'text' },
        { id: 'olmo-3.1-32b-think', imagePolicy: 'forbidden', type: 'text' },
        { id: 'ling-2.5-1t', imagePolicy: 'forbidden', type: 'text' },
        { id: 'ring-2.5-1t', imagePolicy: 'forbidden', type: 'text' },
        { id: 'seed-1.8', imagePolicy: 'optional', type: 'text' },
        { id: 'dola-seed-2.0-preview-vision', imagePolicy: 'optional', type: 'text' },
        { id: 'grok-4-1-fast-non-reasoning', imagePolicy: 'forbidden', type: 'text' },
        { id: 'amazon.nova-pro-v1:0', imagePolicy: 'optional', type: 'text' },
        { id: 'qwen3.6-plus', imagePolicy: 'forbidden', type: 'text' },
        { id: 'qwen3.5-397b-a17b', imagePolicy: 'forbidden', type: 'text' },
        { id: 'glm-5.1', imagePolicy: 'forbidden', type: 'text' },
        { id: 'trinity-large-thinking', imagePolicy: 'forbidden', type: 'text' },
        { id: 'mimo-v2-omni', imagePolicy: 'optional', type: 'text' },
        { id: 'kimi-k2.5', imagePolicy: 'optional', type: 'text' },
        { id: 'gpt-5-high-new-system-prompt', imagePolicy: 'optional', type: 'text' },
        { id: 'qwen3-vl-8b-thinking', imagePolicy: 'optional', type: 'text' },
        { id: 'ernie-5.0-preview-1220', imagePolicy: 'optional', type: 'text' },
        { id: 'qwen3-vl-8b-instruct', imagePolicy: 'optional', type: 'text' },
        { id: 'glm-5v-turbo', imagePolicy: 'forbidden', type: 'text' },
        { id: 'glm-4.7-flash', imagePolicy: 'forbidden', type: 'text' },
        { id: 'gemini-3-flash-thinking-minimal', codeName: 'gemini-3-flash (thinking-minimal)', imagePolicy: 'optional', type: 'text' },
        { id: 'mistral-small-2603', imagePolicy: 'optional', type: 'text' },
        { id: 'grok-4.20-beta1', imagePolicy: 'forbidden', type: 'text' },
        { id: 'dola-seed-2.0-preview-text', imagePolicy: 'forbidden', type: 'text' },
        { id: 'qwen3-max-2025-09-26', imagePolicy: 'forbidden', type: 'text' },
        { id: 'qwen3-omni-flash', imagePolicy: 'optional', type: 'text' },
        { id: 'qwen-vl-max-2025-08-13', imagePolicy: 'optional', type: 'text' },
        { id: 'minimax-m2-preview', imagePolicy: 'forbidden', type: 'text' },
        { id: 'qwen3-max-thinking', imagePolicy: 'forbidden', type: 'text' },
        { id: 'gemma-4-26b-a4b', imagePolicy: 'optional', type: 'text' },
        { id: 'gemma-4-31b', imagePolicy: 'optional', type: 'text' },

        // --- Search Model ---
        { id: 'claude-sonnet-4-6-search', imagePolicy: 'forbidden', type: 'text', search: true },
        { id: 'gpt-5.2-search', imagePolicy: 'forbidden', type: 'text', search: true },
        { id: 'gemini-3-flash-grounding', imagePolicy: 'forbidden', type: 'text', search: true },
        { id: 'grok-4.20-multi-agent-beta-0309', imagePolicy: 'forbidden', type: 'text', search: true },
        { id: 'grok-4.20-beta1', imagePolicy: 'forbidden', type: 'text', search: true },
        { id: 'gpt-5.1-search', imagePolicy: 'forbidden', type: 'text', search: true },
        { id: 'grok-4-1-fast-search', imagePolicy: 'forbidden', type: 'text', search: true },
        { id: 'gpt-5.2-search-non-reasoning', imagePolicy: 'forbidden', type: 'text', search: true },
        { id: 'grok-4-fast-search', imagePolicy: 'forbidden', type: 'text', search: true },
        { id: 'o3-search', imagePolicy: 'forbidden', type: 'text', search: true },
        { id: 'gemini-2.5-pro-grounding', imagePolicy: 'forbidden', type: 'text', search: true },
        { id: 'claude-sonnet-4-5-search', imagePolicy: 'forbidden', type: 'text', search: true },
        { id: 'grok-4-search', imagePolicy: 'forbidden', type: 'text', search: true },
        { id: 'ppl-sonar-reasoning-pro-high', imagePolicy: 'forbidden', type: 'text', search: true },
        { id: 'gpt-5-search', imagePolicy: 'forbidden', type: 'text', search: true },
        { id: 'gpt-5.1-search-sp', imagePolicy: 'forbidden', type: 'text', search: true },
    ],

    // No navigation processor required
    navigationHandlers: [],

    // Core biograph methodology
    generate
};

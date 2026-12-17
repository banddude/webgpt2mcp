/**
 * @fileoverview LMArena Picture Generation Adapter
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
    gotoWithCheck,
    useContextDownload
} from '../utils/index.js';
import { logger } from '../../utils/logger.js';

// --- Configure Constant ---
const TARGET_URL = 'https://arena.ai/image/direct';

/**
 * Extract pictures from response text URL
 * @param {string} text - Responding to text content
 * @returns {string|null} Extracted Pictures URL, Return if not found null
 */
function extractImage(text) {
    if (!text) return null;
    const lines = text.split('\n');
    for (const line of lines) {
        if (line.startsWith('a2:')) {
            try {
                const data = JSON.parse(line.substring(3));
                if (data?.[0]?.image) return data[0].image;
            } catch (e) { }
        }
    }
    return null;
}

/**
 * Can not open message
 * SSE Error Formatting:
 * - a3: Model provider error (Like OpenAI moderation_blocked)
 * - ae: Arena Platform error (Like content audits.)
 * @param {string} text - Responding to text content
 * @returns {string|null} Error information extracted, return if not found null
 */
function extractError(text) {
    if (!text) return null;
    const lines = text.split('\n');
    for (const line of lines) {
        // a3: Model provider error
        if (line.startsWith('a3:')) {
            try {
                const errorMsg = JSON.parse(line.substring(3));
                if (typeof errorMsg === 'string') {
                    // Try to extract the nested one JSON error
                    const jsonMatch = errorMsg.match(/\{[\s\S]*"error"[\s\S]*\}/);
                    if (jsonMatch) {
                        try {
                            const nested = JSON.parse(jsonMatch[0]);
                            if (nested.error?.message) {
                                return `[Model error] ${nested.error.message} (code: ${nested.error.code || 'unknown'})`;
                            }
                        } catch { }
                    }
                    return `[Model error] ${errorMsg}`;
                }
            } catch (e) { }
        }
        // ae: Arena Platform error
        if (line.startsWith('ae:')) {
            try {
                const errorData = JSON.parse(line.substring(3));
                if (errorData?.message) {
                    return `[Platform error] ${errorData.message}`;
                }
                if (typeof errorData === 'string') {
                    return `[Platform error] ${errorData}`;
                }
            } catch (e) { }
        }
    }
    return null;
}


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

    try {
        logger.info('adapter', 'Open New Session...', meta);
        await gotoWithCheck(page, TARGET_URL);

        // 1. Waiting for input box to load
        await waitForInput(page, textareaSelector, { click: true });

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
            const modelConfig = manifest.models.find(m => m.id === modelId);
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

        // 4. enter prompt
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
            return { error: `Return error on request generation: ${httpError.error}`, retryable: httpError.retryable };
        }

        // 8.5 check SSE error (a3/ae Okay.)
        const sseError = extractError(content);
        if (sseError) {
            logger.warn('adapter', `SSE error: ${sseError}`, meta);
            return { error: sseError, retryable: false };
        }

        // 9. Rip pictures URL
        const img = extractImage(content);
        if (img) {
            // Check if returned is configured URL
            const returnUrl = config?.backend?.adapter?.lmarena?.returnUrl || false;
            if (returnUrl) {
                logger.info('adapter', 'Results obtained, return URL', meta);
                return { image: img };
            }

            logger.info('adapter', 'Results obtained. Downloading pictures...', meta);
            const imgDlCfg = config?.backend?.pool?.failover || {};
            const result = await useContextDownload(img, page, {
                retries: imgDlCfg.imgDlRetry ? (imgDlCfg.imgDlRetryMaxRetries || 2) : 0
            });
            if (result.image) {
                logger.info('adapter', 'Downloaded pictures. Task completed.', meta);
            }
            return result;
        } else {
            logger.warn('adapter', 'No results obtained, no photo data in response', {...meta, preview: content.substring(0, 150) });
            return { error: `No results obtained, no photo data in response: ${content.substring(0, 200)}` };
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
    id: 'lmarena',
    displayName: 'LMArena (image generation)',
    description: 'use LMArena Platform generates pictures to support multiple image generation models. LMArena Account, with frequent ejection machine authentication codes and speed limits if not entered.',

    // Configure Item Mode
    configSchema: [
        {
            key: 'returnUrl',
            label: 'Return pictures URL',
            type: 'boolean',
            default: false,
            note: 'Return pictures directly after opening URL (But other adapters who do not support this option will still return Base64)'
        }
    ],

    // entry point URL
    getTargetUrl(config, workerConfig) {
        return TARGET_URL;
    },

    // model list
    models: [
        { id: 'gemini-3.1-flash-image-preview', codeName: 'gemini-3.1-flash-image-preview (nano-banana-2) [web-search]', imagePolicy: 'optional' },
        { id: 'gpt-image-1.5-high-fidelity', imagePolicy: 'optional' },
        { id: 'gemini-3-pro-image-preview-2k', codeName: 'gemini-3-pro-image-preview-2k (nano-banana-pro)', imagePolicy: 'optional' },
        { id: 'mai-image-2', imagePolicy: 'forbidden' },
        { id: 'reve-v1.5', imagePolicy: 'required' },
        { id: 'flux-2-max', imagePolicy: 'optional' },
        { id: 'flux-2-flex', imagePolicy: 'optional' },
        { id: 'flux-2-pro', imagePolicy: 'optional' },
        { id: 'hunyuan-image-3.0', imagePolicy: 'forbidden' },
        { id: 'flux-2-dev', imagePolicy: 'optional' },
        { id: 'seedream-4.5', imagePolicy: 'optional' },
        { id: 'qwen-image-2512', imagePolicy: 'forbidden' },
        { id: 'imagen-4.0-generate-001', imagePolicy: 'forbidden' },
        { id: 'wan2.5-t2i-preview', imagePolicy: 'forbidden' },
        { id: 'gpt-image-1', imagePolicy: 'optional' },
        { id: 'seedream-5.0-lite', imagePolicy: 'optional' },
        { id: 'seedream-4-high-res-fal', imagePolicy: 'optional' },
        { id: 'gpt-image-1-mini', imagePolicy: 'optional' },
        { id: 'recraft-v4', imagePolicy: 'forbidden' },
        { id: 'seedream-3', imagePolicy: 'forbidden' },
        { id: 'flux-2-klein-9b', imagePolicy: 'optional' },
        { id: 'qwen-image-prompt-extend', imagePolicy: 'forbidden' },
        { id: 'flux-1-kontext-pro', imagePolicy: 'optional' },
        { id: 'imagen-3.0-generate-002', imagePolicy: 'forbidden' },
        { id: 'ideogram-v3-quality', imagePolicy: 'forbidden' },
        { id: 'photon', imagePolicy: 'forbidden' },
        { id: 'p-image', imagePolicy: 'forbidden' },
        { id: 'flux-2-klein-4b', imagePolicy: 'optional' },
        { id: 'recraft-v3', imagePolicy: 'forbidden' },
        { id: 'runway-gen4', imagePolicy: 'forbidden' },
        { id: 'lucid-origin', imagePolicy: 'forbidden' },
        { id: 'dall-e-3', imagePolicy: 'forbidden' },
        { id: 'flux-1-kontext-dev', imagePolicy: 'optional' },
        { id: 'imagen-4.0-ultra-generate-001', imagePolicy: 'forbidden' },
        { id: 'p-image-edit', imagePolicy: 'required' },
        { id: 'hunyuan-image-2.1', imagePolicy: 'forbidden' },
        { id: 'reve-v1.1', imagePolicy: 'required' },
        { id: 'vidu-q2-image', imagePolicy: 'optional' },
        { id: 'imagen-4.0-fast-generate-001', imagePolicy: 'forbidden' },
        { id: 'qwen-image-2.0', imagePolicy: 'forbidden' },
        { id: 'qwen-image-2.0-pro', imagePolicy: 'forbidden' },
        { id: 'reve-v1.1-fast', imagePolicy: 'required' },
        { id: 'kling-image-o1', imagePolicy: 'forbidden' },
        { id: 'chatgpt-image-latest-high-fidelity', codeName: 'chatgpt-image-latest-high-fidelity (20251216)', imagePolicy: 'required' },
        { id: 'hunyuan-image-3.0-instruct', imagePolicy: 'required' },
        { id: 'wan2.7-image', imagePolicy: 'required' },
        { id: 'grok-imagine-image-pro', imagePolicy: 'forbidden' },
        { id: 'grok-imagine-image', imagePolicy: 'forbidden' },
        { id: 'wan2.7-image-pro', imagePolicy: 'required' },
        { id: 'qwen-image-edit-2511', imagePolicy: 'required' },
        { id: 'gemini-2.5-flash-image-preview', codeName: 'gemini-2.5-flash-image-preview (nano-banana)', imagePolicy: 'optional' },
        { id: 'wan2.5-i2i-preview', imagePolicy: 'required' },
        { id: 'qwen-image-edit', imagePolicy: 'required' },
        { id: 'wan2.6-image', imagePolicy: 'required' },
        { id: 'seededit-3.0', imagePolicy: 'required' },
        { id: 'wan2.6-t2i', imagePolicy: 'forbidden' },
    ],

    // No navigation processor required
    navigationHandlers: [],

    // Core biograph methodology
    generate
};

/**
 * @fileoverview Doubao. (Doubao) Picture Generation Adapter
 */

import {
    sleep,
    humanType,
    safeClick,
    uploadFilesViaChooser
} from '../engine/utils.js';
import {
    normalizePageError,
    waitForInput,
    gotoWithCheck,
    useContextDownload
} from '../utils/index.js';
import { logger } from '../../utils/logger.js';

// --- Configure Constant ---
const TARGET_URL = 'https://www.doubao.com/chat/';

/**
 * Execute the image generation task
 * @param {object} context - Browser Context { page, config }
 * @param {string} prompt - prompt
 * @param {string[]} imgPaths - Picture path array
 * @param {string} [modelId] - model ID
 * @param {object} [meta={}] - log metadata
 * @returns {Promise<{image?: string, error?: string}>}
 */
async function generate(context, prompt, imgPaths, modelId, meta = {}) {
    const { page, config } = context;

    // Get Model Configuration
    const modelConfig = manifest.models.find(m => m.id === modelId) || manifest.models[0];
    const { codeName } = modelConfig;

    try {
        logger.info('adapter', 'Open New Session...', meta);
        await gotoWithCheck(page, TARGET_URL);

        // 1. Click to enter image generation mode
        logger.debug('adapter', 'Enter image generation mode...', meta);
        const skillBtn = page.locator('button[data-skill-id="skill_bar_button_3"]');
        await skillBtn.waitFor({ state: 'visible', timeout: 30000 });
        await safeClick(page, skillBtn, { bias: 'button' });

        // 2. Select Model
        logger.debug('adapter', `Select Model: ${codeName}...`, meta);
        const modelBtn = page.locator('button').filter({ hasText: /Seedream/i }).first();
        await modelBtn.waitFor({ state: 'visible', timeout: 10000 });
        await safeClick(page, modelBtn, { bias: 'button' });
        await sleep(300, 500);

        const modelOption = page.getByRole('menuitem', { name: codeName });
        await modelOption.waitFor({ state: 'visible', timeout: 5000 });
        await safeClick(page, modelOption, { bias: 'button' });

        // 3. Upload reference pictures (If there is one...)
        if (imgPaths && imgPaths.length > 0) {
            logger.info('adapter', `Start Uploading ${imgPaths.length} images...`, meta);

            // Advance interception ApplyImageUpload Responsive, dynamic collection actually transmitting paths
            const expectedUploadPaths = new Set();
            const applyUploadHandler = async (response) => {
                try {
                    const url = response.url();
                    if (!url.includes('Action=ApplyImageUpload') || response.status() !== 200) return;
                    const json = await response.json();
                    const storeUri = json.Result?.UploadAddress?.StoreInfos?.[0]?.StoreUri;
                    if (storeUri) {
                        expectedUploadPaths.add(storeUri);
                        logger.debug('adapter', `Retrieved upload path: ${storeUri}`, meta);
                    }
                } catch { /* Ignore parsing error */ }
            };
            page.on('response', applyUploadHandler);

            try {
                const uploadBtn = page.locator('button').filter({ hasText: /Reference Image|参考图|參考圖/i }).first();
                await uploadBtn.waitFor({ state: 'visible', timeout: 10000 });

                await uploadFilesViaChooser(page, uploadBtn, imgPaths, {
                    uploadValidator: (response) => {
                        if (response.status() !== 200 || response.request().method() !== 'POST') return false;
                        const url = response.url();
                        for (const path of expectedUploadPaths) {
                            if (url.includes(path)) return true;
                        }
                        return false;
                    }
                }, meta);
            } finally {
                page.off('response', applyUploadHandler);
            }

            logger.info('adapter', 'Image upload complete', meta);
        }

        // 4. Fill in hints
        const inputLocator = page.locator('#input-engine-container div[role="textbox"]');
        await waitForInput(page, inputLocator, { click: true });
        await humanType(page, inputLocator, prompt);

        // 5. settings SSE listen
        logger.debug('adapter', 'start SSE listen...', meta);

        let imageUrl = null;
        let isResolved = false;

        const resultPromise = new Promise((resolve, reject) => {
            const timeout = setTimeout(() => {
                if (!isResolved) {
                    isResolved = true;
                    reject(new Error('API_TIMEOUT: Response timeout (180 sec)'));
                }
            }, 180000);

            const handleResponse = async (response) => {
                try {
                    const url = response.url();
                    if (!url.includes('chat/completion')) return;

                    const contentType = response.headers()['content-type'] || '';
                    if (!contentType.includes('text/event-stream')) return;

                    await response.finished();
                    const body = await response.text();
                    const extractedUrl = parseSSEForImage(body);

                    if (extractedUrl) {
                        imageUrl = extractedUrl;
                        if (!isResolved) {
                            isResolved = true;
                            clearTimeout(timeout);
                            page.off('response', handleResponse);
                            resolve();
                        }
                    }
                } catch (e) {
                    // Ignore parsing error
                }
            };

            page.on('response', handleResponse);
        });

        // 6. Click Send
        const sendBtn = page.locator('button#flow-end-msg-send');
        await sendBtn.waitFor({ state: 'visible', timeout: 10000 });
        logger.info('adapter', 'Click Send...', meta);
        await safeClick(page, sendBtn, { bias: 'button' });

        // 7. Waiting for a response
        logger.info('adapter', 'Waiting for pictures to be generated...', meta);
        await resultPromise;

        if (!imageUrl) {
            return { error: 'Unable to extract photo links from response' };
        }

        logger.info('adapter', 'Getting a photo link to start downloading...', meta);

        // 8. Download Pictures
        const imgDlCfg = config?.backend?.pool?.failover || {};
        const downloadResult = await useContextDownload(imageUrl, page, {
            retries: imgDlCfg.imgDlRetry ? (imgDlCfg.imgDlRetryMaxRetries || 2) : 0
        });
        if (downloadResult.error) {
            logger.error('adapter', downloadResult.error, meta);
            return downloadResult;
        }

        logger.info('adapter', 'Picture generation complete', meta);
        return { image: downloadResult.image };

    } catch (err) {
        const pageError = normalizePageError(err, meta);
        if (pageError) return pageError;

        logger.error('adapter', 'task generation failed', {...meta, error: err.message });
        return { error: `task generation failed: ${err.message}` };
    } finally { }
}

/**
 * parse SSE Response, extract photo links
 * SSE format: data: {"event_data": "<json_string>", "event_type": 2001}
 * event_data After parsing: {"message": {"content_type": 2074, "content": "<json_string>"}}
 * content After parsing: {"creations": [{"image": {"image_ori_raw": {"url": "..."}}}]}
 * @param {string} body - SSE Response
 * @returns {string|null} image URL
 */
function parseSSEForImage(body) {
    const lines = body.split('\n');

    for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;

        const dataStr = trimmed.substring(5).trim();
        if (!dataStr || dataStr === '{}') continue;

        try {
            const data = JSON.parse(dataStr);

            // New Format: event_data Embedded Structure
            if (data.event_data) {
                const eventData = typeof data.event_data === 'string'
                    ? JSON.parse(data.event_data) : data.event_data;
                const message = eventData?.message;
                if (message?.content_type === 2074 && message.content) {
                    const content = typeof message.content === 'string'
                        ? JSON.parse(message.content) : message.content;
                    const url = extractRawImage(content);
                    if (url) return url;
                }
                continue;
            }

            // Old Format: patch_op flat structure (Compatibility)
            const url = extractRawImage(data);
            if (url) return url;
        } catch (e) {
            // JSON Parsing failed, skipping
        }
    }

    return null;
}

/**
 * from SSE Extract original figure from message data Raw Link
 * Support both formats:
 * - patch_op format: {patch_op: [{patch_value: {content_block: [{block_type: 2074, content: {creation_block: {creations: [...]}}}]}}]}
 * - creations format: {creations: [{image: {image_ori_raw: {url: "..."}}}]}
 * @param {Object} sseData - After parsing data JSON Object
 * @returns {string|null} - Return pictures URL or null
 */
function extractRawImage(sseData) {
    if (!sseData) return null;

    // format 1: patch_op Structure
    if (Array.isArray(sseData.patch_op)) {
        for (const op of sseData.patch_op) {
            const contentBlocks = op.patch_value?.content_block;

            if (Array.isArray(contentBlocks)) {
                for (const block of contentBlocks) {
                    if (block.block_type === 2074) {
                        const url = extractRawImage(block.content?.creation_block);
                        if (url) return url;
                    }
                }
            }
        }
    }

    // format 2: creations Direct structure
    if (Array.isArray(sseData.creations)) {
        for (const creation of sseData.creations) {
            const rawUrl = creation.image?.image_ori_raw?.url;
            if (rawUrl) return rawUrl;
        }
    }

    return null;
}

/**
 * adapter manifest
 */
export const manifest = {
    id: 'doubao',
    displayName: 'Doubao. (image generation)',
    description: 'Generate pictures using ByteDance Doubao to support the uploading of models and reference pictures. Login is required for Doubao accounts.',

    getTargetUrl(config, workerConfig) {
        return TARGET_URL;
    },

    models: [
        { id: 'seedream-4.5', codeName: 'Seedream 4.5', imagePolicy: 'optional' },
        { id: 'seedream-4.0', codeName: 'Seedream 4.0', imagePolicy: 'optional' },
        { id: 'seedream-5.0-lite', codeName: 'Seedream 5.0 Lite', imagePolicy: 'optional' }
    ],

    navigationHandlers: [],

    generate
};

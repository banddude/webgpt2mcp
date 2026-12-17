/**
 * @fileoverview Doubao. (Doubao) Text Generation Adapter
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
    gotoWithCheck
} from '../utils/index.js';
import { logger } from '../../utils/logger.js';

// --- Configure Constant ---
const TARGET_URL = 'https://www.doubao.com/chat/';

/**
 * Execute text generation tasks
 * @param {object} context - Browser Context { page, config }
 * @param {string} prompt - prompt
 * @param {string[]} imgPaths - Picture path array
 * @param {string} [modelId] - model ID
 * @param {object} [meta={}] - log metadata
 * @returns {Promise<{text?: string, reasoning?: string, error?: string}>}
 */
async function generate(context, prompt, imgPaths, modelId, meta = {}) {
    const { page, config } = context;
    const waitTimeout = config?.backend?.pool?.waitTimeout ?? 120000;

    // Whether to use deep thinking mode
    const useThinking = modelId === 'seed-thinking' || modelId === 'seed-pro';

    // Map model IDs to menu-entry accessible names (English and Chinese site UI).
    const MODEL_MENU_MAP = {
        // Chinese alternatives match the Doubao site UI labels; keep them.
        'seed': /Fast Solves most questions|快速 适用于大部分情况|快速 適用於大部分情況/,
        'seed-thinking': /Think Solves more complex problems|思考 擅长解决更难的问题|思考 擅長解決更難的問題/,
        'seed-pro': /Pro Advanced Pro model|专家 研究级智能模型|專家 研究級智慧模型/
    };

    try {
        logger.info('adapter', 'Open New Session...', meta);
        await gotoWithCheck(page, TARGET_URL);

        // 1. Waiting for input box to load
        const inputLocator = page.locator('textarea.semi-input-textarea');
        await waitForInput(page, inputLocator, { click: false });

        // 2. Select Model
        const modelMenuName = MODEL_MENU_MAP[modelId] || MODEL_MENU_MAP['seed'];
        logger.debug('adapter', `Select Model: ${modelId} -> ${String(modelMenuName)}`, meta);
        await sleep(300, 500);

        // Give. 1 Second buffer time to wait React Render button
        await sleep(1000); // Make sure there's a certain amount of rendering time.
        const modelSelectorBtn = page.locator('#input-engine-container button[aria-haspopup="menu"]')
            .filter({ hasText: /Fast|Think|Pro|快速|思考|专家|專家/ })
            .first();
        let selectorExists = false;
        try {
            await modelSelectorBtn.waitFor({ state: 'attached', timeout: 5000 });
            selectorExists = true;
        } catch (e) {
            selectorExists = false;
        }

        if (selectorExists) {
            const menuItem = page.getByRole('menuitem', { name: modelMenuName });
            // Click on the model selection button and try again at most 3 Number of times (menu occasionally does not pop up))
            for (let attempt = 1; attempt <= 3; attempt++) {
                await sleep(500, 1000);
                await safeClick(page, modelSelectorBtn, { bias: 'button' });
                try {
                    await menuItem.waitFor({ state: 'visible', timeout: 3000 });
                    break; // Menu Popup, Exit Retry
                } catch {
                    logger.warn('adapter', `Model menu not popup, try again ${attempt}/3`, meta);
                    if (attempt === 3) throw new Error('Model selection menu not popup');
                }
            }
            await safeClick(page, menuItem, { bias: 'button' });
            await sleep(600, 1000); // Leave enough time to wait until the model selects the float window to close automatically to prevent the blocking of the uploading of the icon
        }

        // 3. Upload pictures (If there is one...)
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
                // Click on the upload menu button (excludes buttons with model names or with more files))
                const uploadMenuBtn = page.locator('#input-engine-container button[aria-haspopup="menu"]')
                    .filter({ hasNot: page.locator('text=/Fast|Think|Pro|快速|思考|专家|專家|更多/') })
                    .first();
                await safeClick(page, uploadMenuBtn, { bias: 'button' });
                await sleep(300, 500);

                // Click to upload file options
                const uploadItem = page.locator('div[role="menuitem"]').filter({ hasText: /上传文件或图片|上傳檔案或圖片|Upload File or Image/ });
                await uploadFilesViaChooser(page, uploadItem, imgPaths, {
                    uploadValidator: (response) => {
                        if (response.status() !== 200 || response.request().method() !== 'POST') return false;
                        const url = response.url();
                        for (const path of expectedUploadPaths) {
                            if (url.includes(path)) return true;
                        }
                        return false;
                    }
                }, meta);
            } catch (uploadErr) {
                logger.error('adapter', `Failed to upload pictures: ${uploadErr.message}`, meta);
                // Do not throw anomalies. Continue to try sending pure text.
            } finally {
                page.off('response', applyUploadHandler);
            }

            logger.info('adapter', 'Image upload complete', meta);
        }

        // 4. Fill in hints
        await safeClick(page, inputLocator, { bias: 'input' });
        await humanType(page, inputLocator, prompt);

        // 5. settings SSE listen
        logger.debug('adapter', 'start SSE listen...', meta);

        let resultText = '';
        let reasoningText = '';
        let isResolved = false;

        const resultPromise = new Promise((resolve, reject) => {
            const timeoutId = setTimeout(() => {
                if (!isResolved) {
                    isResolved = true;
                    reject(new Error(`API_TIMEOUT: Response timeout (${Math.round(waitTimeout / 1000)}sec)`));
                }
            }, waitTimeout);

            // Listening Page Response
            const handleResponse = async (response) => {
                try {
                    const url = response.url();
                    // Handle Only chat/completion The interface. SSE response
                    if (!url.includes('chat/completion')) return;

                    const contentType = response.headers()['content-type'] || '';
                    if (!contentType.includes('text/event-stream')) return;

                    // Read and parse the response SSE
                    const body = await response.text();
                    const result = parseSSEResponse(body, useThinking);

                    if (result.text) {
                        resultText = result.text;
                        reasoningText = result.reasoning || '';

                        if (!isResolved) {
                            isResolved = true;
                            clearTimeout(timeoutId);
                            page.off('response', handleResponse);
                            resolve();
                        }
                    }
                } catch (e) {
                    // Ignore parsing errors and keep waiting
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
        logger.info('adapter', 'Waiting for the results to be generated...', meta);
        await resultPromise;

        if (resultText) {
            logger.info('adapter', `Generate finished text length: ${resultText.length}`, meta);
            const result = { text: resultText };
            if (reasoningText) {
                result.reasoning = reasoningText;
            }
            return result;
        } else {
            return { error: 'Could not extract text from response' };
        }

    } catch (err) {
        const pageError = normalizePageError(err, meta);
        if (pageError) return pageError;

        logger.error('adapter', 'task generation failed', {...meta, error: err.message });
        return { error: `task generation failed: ${err.message}` };
    } finally { }
}

/**
 * parse SSE Responder, extract final text
 * @param {string} body - SSE Response
 * @param {boolean} useThinking - Whether to use deep thinking mode
 * @returns {{text: string, reasoning?: string}}
 */
function parseSSEResponse(body, useThinking) {
    const lines = body.split('\n');
    let resultText = '';
    let reasoningText = '';
    let inThinkingBlock = false;
    let thinkingBlockId = null;

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();

        // Parsing Event Type
        if (line.startsWith('event:')) {
            const eventType = line.substring(6).trim();

            // Find the right one. data Okay.
            if (i + 1 < lines.length && lines[i + 1].startsWith('data:')) {
                const dataLine = lines[i + 1].substring(5).trim();
                if (!dataLine || dataLine === '{}') continue;

                try {
                    const data = JSON.parse(dataLine);

                    // SSE_REPLY_END with end_type: 1  brief Just for the bottom.
                    if (eventType === 'SSE_REPLY_END' && data.end_type === 1) {
                        const brief = data.msg_finish_attr?.brief || '';
                        if (!resultText && brief) {
                            resultText = brief;
                        }
                    }

                    // STREAM_MSG_NOTIFY Test Depth Thinking Block
                    if (eventType === 'STREAM_MSG_NOTIFY') {
                        const blocks = data.content?.content_block || [];
                        for (const block of blocks) {
                            if (block.block_type === 10040 && block.content?.thinking_block) {
                                inThinkingBlock = true;
                                thinkingBlockId = block.block_id;
                            }
                        }
                    }

                    // STREAM_CHUNK Processing content blocks
                    if (eventType === 'STREAM_CHUNK' && data.patch_op) {
                        for (const op of data.patch_op) {
                            if (op.patch_object === 1 && op.patch_value?.content_block) {
                                for (const block of op.patch_value.content_block) {
                                    // Thinking Block End Mark
                                    if (block.block_type === 10040 && block.is_finish) {
                                        inThinkingBlock = false;
                                    }
                                    // Think about what you're doing. (parent_id Point thinking_block)
                                    if (useThinking && block.parent_id === thinkingBlockId) {
                                        const text = block.content?.text_block?.text || '';
                                        if (text) reasoningText += text;
                                    }
                                    // Text (block_type 10000, It's not a think piece.)
                                    else if (block.block_type === 10000 && block.parent_id !== thinkingBlockId) {
                                        const text = block.content?.text_block?.text || '';
                                        if (text) resultText += text;
                                    }
                                }
                            }
                        }
                    }

                    // CHUNK_DELTA Incremental Text
                    if (eventType === 'CHUNK_DELTA') {
                        const text = data.text || '';
                        if (text) {
                            if (useThinking && inThinkingBlock) {
                                reasoningText += text;
                            } else {
                                resultText += text;
                            }
                        }
                    }

                } catch (e) {
                    // JSON Parsing failed, skipping
                }
            }
        }
    }

    return { text: resultText, reasoning: reasoningText };
}

/**
 * adapter manifest
 */
export const manifest = {
    id: 'doubao_text',
    displayName: 'Doubao. (text generation)',
    description: 'Generate text using ByteDance Doubao to support in-depth thinking patterns and photo uploads. Login is required for Doubao accounts.',

    getTargetUrl(config, workerConfig) {
        return TARGET_URL;
    },

    models: [
        { id: 'seed', imagePolicy: 'optional', type: 'text' },
        { id: 'seed-thinking', imagePolicy: 'optional', type: 'text' },
        { id: 'seed-pro', imagePolicy: 'optional', type: 'text' }
    ],

    navigationHandlers: [],

    generate
};

/**
 * @fileoverview DeepSeek Text Generation Adapter
 */

import {
    sleep,
    humanType,
    safeClick
} from '../engine/utils.js';
import {
    normalizePageError,
    waitForInput,
    gotoWithCheck
} from '../utils/index.js';
import { logger } from '../../utils/logger.js';

// --- Configure Constant ---
const TARGET_URL = 'https://chat.deepseek.com/';
const INPUT_SELECTOR = 'textarea';

/**
 * Toggle function button status
 * @param {import('playwright-core').Page} page - page object
 * @param {string} buttonName - Button Name (DeepThink / Search)
 * @param {boolean} targetState - Target Status (true=Enable, false=Close)
 * @param {object} meta - log metadata
 * @returns {Promise<boolean>} Successful Switch
 */
async function toggleButton(page, buttonName, targetState, meta = {}) {
    try {
        const btn = page.getByRole('button', { name: buttonName });
        const btnCount = await btn.count();
        if (btnCount === 0) {
            logger.debug('adapter', `not found ${buttonName} button`, meta);
            return false;
        }

        // Get Current Status (check class Whether to include ds-toggle-button--selected)
        const isSelected = await btn.evaluate(el => el.classList.contains('ds-toggle-button--selected'));

        if (isSelected !== targetState) {
            logger.info('adapter', `Switch ${buttonName}: ${isSelected} -> ${targetState}`, meta);
            await safeClick(page, btn, { bias: 'button' });
            await sleep(300, 500);
            return true;
        } else {
            logger.debug('adapter', `${buttonName} Target status: ${targetState}`, meta);
            return true;
        }
    } catch (e) {
        logger.warn('adapter', `Switch ${buttonName} failed: ${e.message}`, meta);
        return false;
    }
}

/**
 * Configure Model function (thinking / search)
 * @param {import('playwright-core').Page} page - page object
 * @param {object} modelConfig - Model Configuration
 * @param {object} meta - log metadata
 */
async function configureModel(page, modelConfig, meta = {}) {
    const thinking = modelConfig?.thinking || false;
    const search = modelConfig?.search || false;

    // Switch DeepThink status
    await toggleButton(page, 'DeepThink', thinking, meta);
    await sleep(200, 400);

    // Switch Search status
    await toggleButton(page, 'Search', search, meta);
    await sleep(200, 400);
}

/**
 * Execute text generation tasks
 * @param {object} context - Browser Context { page, config }
 * @param {string} prompt - prompt
 * @param {string[]} imgPaths - Picture path array (This adapter is not supported)
 * @param {string} [modelId] - model ID
 * @param {object} [meta={}] - log metadata
 * @returns {Promise<{text?: string, reasoning?: string, error?: string}>}
 */
async function generate(context, prompt, imgPaths, modelId, meta = {}) {
    const { page, config } = context;
    const waitTimeout = config?.backend?.pool?.waitTimeout ?? 120000;

    try {
        logger.info('adapter', 'Open New Session...', meta);
        await gotoWithCheck(page, TARGET_URL);

        // 1. Waiting for input box to load
        await waitForInput(page, INPUT_SELECTOR, { click: false });

        // 1.5 Toggle Base/Professional Mode (Instant / Expert)
        try {
            const isExpert = modelId ? modelId.endsWith('-expert') : false;
            const targetType = isExpert ? 'expert' : 'default';
            const modeBtn = page.locator(`div[data-model-type="${targetType}"]`).first();
            
            if (await modeBtn.count() > 0) {
                logger.info('adapter', `Switch ${isExpert? 'Expert': 'Instant'} Mode...`, meta);
                await safeClick(page, modeBtn, { bias: 'button' });
                await sleep(300, 500);
            }
        } catch (e) {
            logger.debug('adapter', `Mode-to-shape anomaly (Part of the account number may not be here.): ${e.message}`, meta);
        }

        // 2. Configure Model function (thinking / search)
        const modelConfig = manifest.models.find(m => m.id === modelId);
        if (modelConfig) {
            await configureModel(page, modelConfig, meta);
        }

        // 3. enter prompt
        logger.info('adapter', 'enter prompt...', meta);
        await safeClick(page, INPUT_SELECTOR, { bias: 'input' });
        await humanType(page, INPUT_SELECTOR, prompt);
        await sleep(300, 500);

        // 4. Start first. API listen
        logger.debug('adapter', 'start API listen...', meta);

        let textContent = '';
        let thinkingContent = '';  // thinking Contents
        let isComplete = false;
        let isCollecting = false;  // Current Last fragment Whether it is RESPONSE type
        let isCollectingThinking = false;  // Whether or not it is being collected thinking

        const responsePromise = page.waitForResponse(async (response) => {
            const url = response.url();
            if (!url.includes('chat/completion')) return false;
            if (response.request().method() !== 'POST') return false;
            if (response.status() !== 200) return false;

            try {
                const body = await response.text();
                const lines = body.split('\n');

                for (const line of lines) {
                    // Skip event lines and empty lines
                    if (line.startsWith('event:') || !line.startsWith('data:')) continue;

                    const dataStr = line.slice(5).trim();
                    if (!dataStr || dataStr === '{}') continue;

                    try {
                        const data = JSON.parse(dataStr);

                        // --- Processing fragment List changes, updates isCollecting status ---

                        // Possible already in the initial response fragments (Like THINK / SEARCH / RESPONSE)
                        if (data.v?.response?.fragments && Array.isArray(data.v.response.fragments)) {
                            for (const fragment of data.v.response.fragments) {
                                if (fragment.type === 'RESPONSE') {
                                    isCollecting = true;
                                    isCollectingThinking = false;
                                    if (fragment.content) textContent += fragment.content;
                                } else if (fragment.type === 'THINK') {
                                    // DeepSeek use THINK (No, it's not. THINKING)
                                    isCollectingThinking = true;
                                    isCollecting = false;
                                    if (fragment.content) thinkingContent += fragment.content;
                                } else {
                                    isCollecting = false;
                                    isCollectingThinking = false;
                                }
                            }
                        }

                        // fragments APPEND - Add fragment (Not BATCH)
                        if (data.p === 'response/fragments' && data.o === 'APPEND' && Array.isArray(data.v)) {
                            for (const fragment of data.v) {
                                if (fragment.type === 'RESPONSE') {
                                    isCollecting = true;
                                    isCollectingThinking = false;
                                    if (fragment.content) textContent += fragment.content;
                                } else if (fragment.type === 'THINK') {
                                    isCollectingThinking = true;
                                    isCollecting = false;
                                    if (fragment.content) thinkingContent += fragment.content;
                                } else {
                                    isCollecting = false;
                                    isCollectingThinking = false;
                                }
                            }
                        }

                        // BATCH Operating fragments
                        if (data.o === 'BATCH' && data.p === 'response' && Array.isArray(data.v)) {
                            for (const item of data.v) {
                                if (item.p === 'fragments' && item.o === 'APPEND' && Array.isArray(item.v)) {
                                    for (const fragment of item.v) {
                                        if (fragment.type === 'RESPONSE') {
                                            isCollecting = true;
                                            isCollectingThinking = false;
                                            if (fragment.content) textContent += fragment.content;
                                        } else if (fragment.type === 'THINK') {
                                            isCollectingThinking = true;
                                            isCollecting = false;
                                            if (fragment.content) thinkingContent += fragment.content;
                                        } else {
                                            isCollecting = false;
                                            isCollectingThinking = false;
                                        }
                                    }
                                }
                                // Check for completion (quasi_status or status)
                                if ((item.p === 'status' || item.p === 'quasi_status') && item.v === 'FINISHED') {
                                    isComplete = true;
                                }
                            }
                        }

                        // --- Process text additions ---

                        // A path. content Operation (Like response/fragments/-1/content)
                        if (data.p && typeof data.v === 'string') {
                            const match = data.p.match(/response\/fragments\/(-?\d+)\/content/);
                            if (match) {
                                if (isCollecting) {
                                    textContent += data.v;
                                } else if (isCollectingThinking) {
                                    thinkingContent += data.v;
                                }
                            }
                        }

                        // Add Plain Text (Just... v String, no. p and o)
                        if (data.v && typeof data.v === 'string' && !data.p && !data.o) {
                            if (isCollecting) {
                                textContent += data.v;
                            } else if (isCollectingThinking) {
                                thinkingContent += data.v;
                            }
                        }

                        // --- Check the signal. ---

                        // Independent status SET Operation
                        if (data.p === 'response/status' && data.o === 'SET' && data.v === 'FINISHED') {
                            isComplete = true;
                        }
                    } catch {
                        // Ignore parsing error
                    }
                }

                return isComplete;
            } catch {
                return false;
            }
        }, { timeout: waitTimeout });

        // 5. send prompt
        logger.debug('adapter', 'send prompt...', meta);
        await page.keyboard.press('Enter');

        logger.info('adapter', 'Waiting for the results to be generated...', meta);

        // 6. waiting API response
        try {
            await responsePromise;
        } catch (e) {
            const pageError = normalizePageError(e, meta);
            if (pageError) return pageError;
            throw e;
        }

        if (!textContent || textContent.trim() === '') {
            logger.warn('adapter', 'Reply is empty', meta);
            return { error: 'Reply is empty' };
        }

        logger.info('adapter', `_Other Organiser (${textContent.length} characters)`, meta);
        logger.info('adapter', 'Text generation complete. Task completed.', meta);

        const trimmedThinking = thinkingContent.trim();
        const result = { text: textContent.trim() };

        // Return results (if any) thinking contains reasoning)
        if (trimmedThinking) {
            logger.info('adapter', `Retrieved thinking process (${trimmedThinking.length} characters)`, meta);
            result.reasoning = trimmedThinking;
        }
        return result;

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
    id: 'deepseek_text',
    displayName: 'DeepSeek (text generation)',
    description: 'use DeepSeek The official network generates text, which supports DeepThink Deep thinking and Search Search mode. Required login DeepSeek Account.',

    // entry point URL
    getTargetUrl(config, workerConfig) {
        return TARGET_URL;
    },

    // model list
    models: [
        { id: 'deepseek', imagePolicy: 'forbidden' },
        { id: 'deepseek-thinking', imagePolicy: 'forbidden', thinking: true },
        { id: 'deepseek-search', imagePolicy: 'forbidden', search: true },
        { id: 'deepseek-thinking-search', imagePolicy: 'forbidden', thinking: true, search: true },
        { id: 'deepseek-expert', imagePolicy: 'forbidden' },
        { id: 'deepseek-thinking-expert', imagePolicy: 'forbidden', thinking: true },
        { id: 'deepseek-search-expert', imagePolicy: 'forbidden', search: true },
        { id: 'deepseek-thinking-search-expert', imagePolicy: 'forbidden', thinking: true, search: true },
    ],

    // No navigation processor required
    navigationHandlers: [],

    // Core Text Generation Method
    generate
};

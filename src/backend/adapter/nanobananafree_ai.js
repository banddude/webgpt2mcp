/**
 * @fileoverview NanoBananaFree Picture Generation Adapter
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
const TARGET_URL = 'https://nanobananafree.ai/';


/**
 * I'm on a biograph assignment.
 * @param {object} context - Browser Context { page, client }
 * @param {string} prompt - prompt
 * @param {string[]} imgPaths - Picture path array (Take the first one only)
 * @param {string} [modelId] - Specified model ID (Optional, not currently used)
 * @param {object} [meta={}] - log metadata
 * @returns {Promise<{image?: string, text?: string, error?: string}>} Generate Results
 */
async function generate(context, prompt, imgPaths, modelId, meta = {}) {
    const { page, config } = context;
    const waitTimeout = config?.backend?.pool?.waitTimeout ?? 120000;
    const textareaSelector = 'textarea';

    try {
        logger.info('adapter', 'Open New Session', meta);
        await gotoWithCheck(page, TARGET_URL);

        // 1. Waiting for input box to load
        await waitForInput(page, textareaSelector, { click: false });
        //await sleep(1500, 2500);

        // 2. Upload pictures (Take the first one only)
        if (imgPaths && imgPaths.length > 0) {
            logger.info('adapter', `Start Uploading ${imgPaths.length} images`, meta);
            const singleImage = [imgPaths[0]];
            if (imgPaths.length > 1) {
                logger.warn('adapter', `Backend only supports 1 images, Discarded ${imgPaths.length - 1} Chang!`, meta);
            }
            await pasteImages(page, textareaSelector, singleImage, {}, meta);
            logger.info('adapter', 'Image upload complete', meta);
        }

        // 3. enter prompt
        logger.info('adapter', 'enter prompt...', meta);
        await safeClick(page, textareaSelector, { bias: 'input' });
        await humanType(page, textareaSelector, prompt);

        // 4. Start first. API listen
        logger.debug('adapter', 'start API listen...', meta);
        const responsePromise = waitApiResponse(page, {
            urlMatch: 'v1/generateContent',
            method: 'POST',
            timeout: waitTimeout,
            meta
        });

        // 5. send prompt
        logger.info('adapter', 'send prompt...', meta);
        await safeClick(page, 'div[class*="_sendButton_"]', { bias: 'button' });

        logger.info('adapter', 'Waiting for the results to be generated...', meta);

        // 6. waiting API response
        let response;
        try {
            response = await responsePromise;
        } catch (e) {
            // Use public error processing
            const pageError = normalizePageError(e, meta);
            if (pageError) return pageError;
            throw e;
        }

        // 6. Parsing Response Results
        // Try to get the response content for error resolution first
        let content = null;
        try {
            content = await response.text();
        } catch (e) { }

        // check HTTP error
        const httpError = normalizeHttpError(response, content);
        if (httpError) {
            logger.error('adapter', `Return error on request generation: ${httpError.error}`, meta);
            return { error: `Return error on request generation: ${httpError.error}` };
        }

        // Parsing successful response (using readable) content)
        let body;
        try {
            body = JSON.parse(content);
        } catch (e) {
            logger.error('adapter', 'Parsing Response JSON Error on time', meta);
            return { error: 'Parsing Response JSON Error on time' };
        }

        // 7. Ripping base64 image
        const inlineData = body?.data?.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;

        if (inlineData) {
            logger.info('adapter', 'Result obtained, Photo data obtained', meta);
            return { image: `data:image/png;base64,${inlineData}` };
        } else {
            logger.info('adapter', 'AI Returns non-photo responses', {...meta, preview: JSON.stringify(body).substring(0, 150) });
            return { text: JSON.stringify(body) };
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
    id: 'nanobananafree_ai',
    displayName: 'NanoBananaFree (image generation)',
    description: 'use NanoBananaFree The platform generates pictures, which support only leaflets. Google Account.',

    // entry point URL
    getTargetUrl(config, workerConfig) {
        return TARGET_URL;
    },

    // model list
    models: [
        { id: 'gemini-2.5-flash-image', imagePolicy: 'optional' }
    ],

    // No navigation processor required
    navigationHandlers: [],

    // Core biograph methodology
    generate
};

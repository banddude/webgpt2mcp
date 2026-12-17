/**
 * @fileoverview Google Flow Picture Generation Adapter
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
    waitApiResponse,
    useContextDownload
} from '../utils/index.js';
import { logger } from '../../utils/logger.js';
import sharp from 'sharp';

// --- Configure Constant ---
const TARGET_URL = 'https://labs.google/fx/zh/tools/flow';

/**
 * Test the width ratio according to the picture path, return '16:9' or '9:16'
 * @param {string} imgPath - Picture Path
 * @returns {Promise<string>} Size Scale
 */
async function detectImageAspect(imgPath) {
    try {
        const metadata = await sharp(imgPath).metadata();
        const { width, height } = metadata;
        // Kwang >= High It's a long, or a vertical one.
        return width >= height ? '16:9' : '9:16';
    } catch (e) {
        // Default sidebar for failure to detect
        return '16:9';
    }
}

/**
 * Execute the image generation task
 * @param {object} context - Browser Context { page, config }
 * @param {string} prompt - prompt
 * @param {string[]} imgPaths - Picture path array
 * @param {string} modelId - model ID
 * @param {object} [meta={}] - log metadata
 * @returns {Promise<{image?: string, error?: string}>}
 */
async function generate(context, prompt, imgPaths, modelId, meta = {}) {
    const { page, config } = context;
    const waitTimeout = config?.backend?.pool?.waitTimeout ?? 120000;

    // Get Model Configuration
    const modelConfig = manifest.models.find(m => m.id === modelId) || manifest.models[0];
    let { codeName, imageSize } = modelConfig;

    // If... imageSize Yes. '0', Make sizes based on the dynamics of the first picture
    if (imageSize === '0' && imgPaths && imgPaths.length > 0) {
        imageSize = await detectImageAspect(imgPaths[0]);
        logger.info('adapter', `We're gonna test the sizes from the pictures.: ${imageSize}`, meta);
    } else if (imageSize === '0') {
        // Default sidebar when no picture
        imageSize = '16:9';
    }

    try {
        // 1. Navigation to portal page
        logger.info('adapter', 'Open New Session...', meta);
        await gotoWithCheck(page, TARGET_URL);

        // 2. Create Item
        logger.debug('adapter', 'Create New Item...', meta);
        const addProjectBtn = page.getByRole('button', { name: /^add_2/ });
        await addProjectBtn.waitFor({ state: 'visible', timeout: 30000 });
        await safeClick(page, addProjectBtn, { bias: 'button' });

        // 3. Selection Images Mode (Pass. combobox + option Selection)
        logger.debug('adapter', 'Select Picture Production Mode...', meta);
        const modeCombo = page.getByRole('combobox').filter({
            has: page.locator('i', { hasText: 'arrow_drop_down' })
        });
        await modeCombo.first().waitFor({ state: 'visible', timeout: 30000 });
        await safeClick(page, modeCombo.first(), { bias: 'button' });

        const imageOption = page.getByRole('option').filter({
            has: page.locator('i', { hasText: 'add_photo_alternate' })
        });
        await safeClick(page, imageOption.first(), { bias: 'button' });

        // 4. Open Tune Menu Configuration
        logger.debug('adapter', 'Open Settings Menu...', meta);
        const tuneBtn = page.getByRole('button', { name: /^tune/ });
        await tuneBtn.waitFor({ state: 'visible', timeout: 30000 });
        await safeClick(page, tuneBtn, { bias: 'button' });
        await sleep(300, 500);

        // 4.1 Set Generate Number to 1 (Chain filter: Organisation 1-4, Exclude models and size keywords)
        logger.debug('adapter', 'Set Generate Number to 1...', meta);
        const countCombobox = page.getByRole('combobox')
            .filter({ hasText: /[1-4]/ })
            .filter({ hasNotText: /Banana|Imagen/i })
            .filter({ hasNotText: /16:9|9:16|1:1|4:3|3:4/ });

        if (await countCombobox.count() > 0) {
            await safeClick(page, countCombobox.first(), { bias: 'button' });
            await sleep(300, 500);
            await safeClick(page, page.getByRole('option', { name: '1' }), { bias: 'button' });
            logger.debug('adapter', 'Generate number set to 1', meta);
        } else {
            logger.warn('adapter', 'No number selection found combobox, Skip', meta);
        }

        // 4.2 Select Model (Finds who contains the model name combobox)
        logger.debug('adapter', `Select Model: ${codeName}...`, meta);
        const modelCombobox = page.getByRole('combobox')
            .filter({ hasText: /Nano Banana|Imagen 4/ });

        if (await modelCombobox.count() > 0) {
            await safeClick(page, modelCombobox.first(), { bias: 'button' });
            await sleep(300, 500);
            await safeClick(page, page.getByRole('option', { name: codeName, exact: true }), { bias: 'button' });
            logger.debug('adapter', `Model set to ${codeName}`, meta);
        }

        // 4.3 Select a vertical version (Find Proportional combobox)
        logger.debug('adapter', `Select Size: ${imageSize}...`, meta);
        const sizeCombobox = page.getByRole('combobox')
            .filter({ hasText: /16:9|9:16/ });

        if (await sizeCombobox.count() > 0) {
            await safeClick(page, sizeCombobox.first(), { bias: 'button' });
            await sleep(300, 500);
            const sizeOption = page.getByRole('option').filter({ hasText: imageSize });
            await safeClick(page, sizeOption.first(), { bias: 'button' });
            logger.debug('adapter', `Size set to ${imageSize}`, meta);
        }

        // 5. Upload pictures (If there is one...)
        if (imgPaths && imgPaths.length > 0) {
            logger.info('adapter', `Start Uploading ${imgPaths.length} images...`, meta);

            for (let i = 0; i < imgPaths.length; i++) {
                const imgPath = imgPaths[i];
                logger.debug('adapter', `Upload pictures ${i + 1}/${imgPaths.length}...`, meta);

                // 5.1 Click add button
                await sleep(300, 500);
                const addBtn = page.getByRole('button', { name: 'add' });
                await addBtn.waitFor({ state: 'visible', timeout: 30000 });
                await safeClick(page, addBtn, { bias: 'button' });

                // 5.1.1 Clear existing pictures, only keep upload buttons and adjust popup box styles
                await page.evaluate(() => {
                    const grid = document.querySelector('[class*="virtuoso-grid-list"]');
                    if (grid) {
                        const children = Array.from(grid.children);
                        children.slice(1).forEach(child => child.remove());
                    }
                    const popper = document.querySelector('[data-radix-popper-content-wrapper]');
                    if (popper) {
                        popper.style.height = '335px';
                        popper.style.transform = 'translate(0px, -391px)';
                    }
                });

                // 5.2 Click upload Button and select file (not waiting for upload to complete))
                const uploadBtn = page.getByRole('button', { name: /^upload/ });
                await uploadFilesViaChooser(page, uploadBtn, [imgPath], {}, meta);

                // 5.3 Start uploading, then clicking. crop button
                const uploadResponsePromise = waitApiResponse(page, {
                    urlMatch: 'v1:uploadUserImage',
                    method: 'POST',
                    timeout: 60000
                });

                const cropBtn = page.getByRole('button', { name: /^crop/ });
                await cropBtn.waitFor({ state: 'visible', timeout: 30000 });
                await safeClick(page, cropBtn, { bias: 'button' });

                // 5.4 Waiting for upload completion
                await uploadResponsePromise;
                logger.info('adapter', `image ${i + 1} Upload complete.`, meta);
            }

            logger.info('adapter', 'Image upload complete', meta);
        }

        // 6. enter prompt
        logger.info('adapter', 'enter prompt...', meta);
        const textarea = page.locator('textarea[placeholder]');
        await waitForInput(page, textarea, { click: true });
        await humanType(page, textarea, prompt);

        // 7. Start first. API Listen, click to send.
        logger.debug('adapter', 'start API listen...', meta);
        const apiResponsePromise = waitApiResponse(page, {
            urlMatch: 'flowMedia:batchGenerateImages',
            method: 'POST',
            timeout: waitTimeout,
            meta
        });

        // 8. send prompt
        logger.info('adapter', 'send prompt...', meta);
        const sendBtn = page.getByRole('button', { name: /^arrow_forward/ });
        await sendBtn.waitFor({ state: 'visible', timeout: 30000 });
        await safeClick(page, sendBtn, { bias: 'button' });

        // 9. waiting API response
        logger.info('adapter', 'Waiting for the results to be generated...', meta);
        const apiResponse = await apiResponsePromise;

        // 10. Parsing response to get pictures URL
        let imageUrl;
        try {
            const responseBody = await apiResponse.json();
            imageUrl = responseBody?.media?.[0]?.image?.generatedImage?.fifeUrl;

            if (!imageUrl) {
                logger.error('adapter', 'No pictures in the response URL', meta);
                return { error: 'Generate successful responses without pictures URL' };
            }

            logger.info('adapter', 'Retrieved photo links', meta);
        } catch (e) {
            logger.error('adapter', 'Parsing Response Failed', {...meta, error: e.message });
            return { error: `Parsing Response Failed: ${e.message}` };
        }

        // 11. Download pictures and convert them to base64
        logger.info('adapter', 'Downloading pictures...', meta);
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
    id: 'google_flow',
    displayName: 'Google Flow (image generation)',
    description: 'use Google Labs Flow Tools to generate pictures to support multiple reference images uploading and vertical selection. Login is required Google Account.',

    // entry point URL
    getTargetUrl(config, workerConfig) {
        return TARGET_URL;
    },

    // model list
    models: [
        // Retrieving the scale of pictures according to the first image dynamic that was uploaded
        { id: 'gemini-3-pro-image-preview', codeName: '🍌 Nano Banana Pro', imageSize: '0', imagePolicy: 'optional' },
        { id: 'gemini-2.5-flash-image-preview', codeName: '🍌 Nano Banana', imageSize: '0', imagePolicy: 'optional' },
        { id: 'imagen-4', codeName: 'Imagen 4', imageSize: '0', imagePolicy: 'optional' },
        // Specify the scale of pictures
        { id: 'gemini-3-pro-image-preview-landspace', codeName: '🍌 Nano Banana Pro', imageSize: '16:9', imagePolicy: 'optional' },
        { id: 'gemini-3-pro-image-preview-portrait', codeName: '🍌 Nano Banana Pro', imageSize: '9:16', imagePolicy: 'optional' },
        { id: 'gemini-2.5-flash-image-preview-landspace', codeName: '🍌 Nano Banana', imageSize: '16:9', imagePolicy: 'optional' },
        { id: 'gemini-2.5-flash-image-preview-portrait', codeName: '🍌 Nano Banana', imageSize: '9:16', imagePolicy: 'optional' },
        { id: 'imagen-4-landspace', codeName: 'Imagen 4', imageSize: '16:9', imagePolicy: 'optional' },
        { id: 'imagen-4-portrait', codeName: 'Imagen 4', imageSize: '9:16', imagePolicy: 'optional' }
    ],

    // No navigation processor required
    navigationHandlers: [],

    // Core Image Generation Method
    generate
};

/**
 * @fileoverview Sora Video Generation Adapter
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
const TARGET_URL = 'https://sora.chatgpt.com/profile';
const INPUT_SELECTOR = 'textarea';

/**
 * Execute Video Generation Task
 * @param {object} context - Browser Context { page, config }
 * @param {string} prompt - prompt
 * @param {string[]} imgPaths - Picture path array (Use only the first one)
 * @param {string} [modelId] - model ID (This adapter is not used)
 * @param {object} [meta={}] - log metadata
 * @returns {Promise<{video?: string, error?: string}>}
 */
async function generate(context, prompt, imgPaths, modelId, meta = {}) {
    const { page, config } = context;

    // For storage tasks ID And video. URL
    let taskId = null;
    let videoUrl = null;

    try {
        logger.info('adapter', 'Open New Session...', meta);
        await gotoWithCheck(page, TARGET_URL);

        // 1. Waiting for input box to load
        await waitForInput(page, INPUT_SELECTOR, { click: false });

        // 2. Upload pictures (Take the first one only)
        if (imgPaths && imgPaths.length > 0) {
            logger.info('adapter', `Start Uploading ${imgPaths.length} images`, meta);
            const singleImgPath = [imgPaths[0]];
            if (imgPaths.length > 1) {
                logger.warn('adapter', `Backend only supports 1 A picture, abandoned ${imgPaths.length - 1} Chang!`, meta);
            }

            logger.debug('adapter', 'Click on the upload file button...', meta);
            const attachBtn = page.getByRole('button', { name: 'Attach media' });

            await uploadFilesViaChooser(page, attachBtn, singleImgPath, {
                uploadValidator: (response) => {
                    const url = response.url();
                    if (response.status() === 200 && url.includes('project_y/file/upload')) {
                        return true;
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

        // 4. Set up a response monitor in advance (drafts Interface)
        // Because... drafts Request in pending/v2 We're gonna need an early wiretaps as soon as the mission disappears.
        let draftsResponsePromise = null;
        const startDraftsListener = () => {
            draftsResponsePromise = page.waitForResponse(async (response) => {
                const url = response.url();
                if (!url.includes('project_y/profile/drafts')) return false;
                if (response.request().method() !== 'GET') return false;
                if (response.status() !== 200) return false;
                return true;
            }, { timeout: 600000 });  // 10 Minute timeout
        };

        // 5. Click Create video Button and listen nf/create request
        logger.debug('adapter', 'Set up a listening video...', meta);
        const createBtn = page.getByRole('button', { name: 'Create video' });

        // settings create Requesting a wiretap.
        const createResponsePromise = page.waitForResponse(async (response) => {
            const url = response.url();
            if (!url.includes('nf/create')) return false;
            if (response.request().method() !== 'POST') return false;
            if (response.status() !== 200) return false;
            return true;
        }, { timeout: 60000 });

        // send prompt
        logger.info('adapter', 'send prompt...', meta);
        await safeClick(page, createBtn, { bias: 'button' });

        // waiting create response
        logger.info('adapter', 'Waiting for creation of task...', meta);
        const createResponse = await createResponsePromise;

        try {
            const createBody = await createResponse.json();
            taskId = createBody.id;
            if (!taskId) {
                logger.error('adapter', 'Cannot initialise Evolution\'s mail component. id', meta);
                return { error: 'Failed to create task: no response id' };
            }
            logger.info('adapter', `Job created, id: ${taskId}`, meta);
        } catch (e) {
            logger.error('adapter', 'parse create Failed to respond', {...meta, error: e.message });
            return { error: 'Parsing creation response failed' };
        }

        // 6. start drafts Listener (Listen up early.)
        startDraftsListener();

        // 7. listen nf/pending/v2 Waiting for task to be completed
        logger.info('adapter', 'Waiting for video generation to complete...', meta);

        let taskCompleted = false;
        const maxWaitTime = 300000; // 5 min
        const startTime = Date.now();

        while (!taskCompleted && (Date.now() - startTime) < maxWaitTime) {
            try {
                const pendingResponse = await page.waitForResponse(async (response) => {
                    const url = response.url();
                    if (!url.includes('nf/pending/v2')) return false;
                    if (response.request().method() !== 'GET') return false;
                    if (response.status() !== 200) return false;
                    return true;
                }, { timeout: 30000 });

                const pendingBody = await pendingResponse.json();

                // Check if the task is still on the list
                const taskInList = pendingBody.find(item => item.id === taskId);

                if (taskInList) {
                    const status = taskInList.status;
                    logger.debug('adapter', `Task Status: ${status}`, meta);
                    // preprocessing, queued, running, processing It's in progress.
                } else {
                    // _Other Organiser
                    logger.info('adapter', 'Job completed, awaiting access to video link...', meta);
                    taskCompleted = true;
                }
            } catch (e) {
                // Try again over time
                if (e.name === 'TimeoutError') {
                    logger.debug('adapter', 'waiting pending Response timed out. Keep waiting....', meta);
                } else {
                    throw e;
                }
            }
        }

        if (!taskCompleted) {
            logger.error('adapter', 'Waiting for video generation timeout (5 min)', meta);
            return { error: 'Waiting for video generation timeout (5 min)' };
        }

        // 8. get drafts Video in Response URL
        logger.debug('adapter', 'Get Video Links...', meta);

        try {
            const draftsResponse = await draftsResponsePromise;
            const draftsBody = await draftsResponse.json();

            // Yes. items Find in array task_id Matching Items
            const items = draftsBody.items || draftsBody;
            const targetItem = (Array.isArray(items) ? items : []).find(
                item => item.task_id === taskId
            );

            if (!targetItem) {
                logger.error('adapter', 'No matching video jobs found', meta);
                return { error: 'No matching video jobs found' };
            }

            videoUrl = targetItem.url;
            if (!videoUrl) {
                logger.error('adapter', 'It\'s not on video. url', meta);
                return { error: 'It\'s not on video. url' };
            }

            logger.info('adapter', 'Retrieved video link', meta);
        } catch (e) {
            logger.error('adapter', 'Failed to retrieve video link', {...meta, error: e.message });
            return { error: `Failed to retrieve video link: ${e.message}` };
        }

        // 9. Download video and convert it to base64
        logger.info('adapter', 'Downloading video...', meta);
        const imgDlCfg = config?.backend?.pool?.failover || {};
        const downloadResult = await useContextDownload(videoUrl, page, {
            retries: imgDlCfg.imgDlRetry ? (imgDlCfg.imgDlRetryMaxRetries || 2) : 0
        });

        if (downloadResult.error) {
            logger.error('adapter', downloadResult.error, meta);
            return downloadResult;
        }

        logger.info('adapter', 'Video generation complete. Mission completed.', meta);
        return { image: downloadResult.image };  // Reuse image Field Storage base64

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
    id: 'sora',
    displayName: 'Sora (Video Generation)',
    description: 'use OpenAI Sora Generates a video that only supports leaflets and reference pictures. ChatGPT Account.',

    // entry point URL
    getTargetUrl(config, workerConfig) {
        return TARGET_URL;
    },

    // model list
    models: [
        { id: 'sora-2', imagePolicy: 'optional' }
    ],

    // No navigation processor required
    navigationHandlers: [],

    // Core Video Generation Method
    generate
};

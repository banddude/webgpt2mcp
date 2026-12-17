/**
 * @fileoverview Google Gemini Picture, video generation adapter
 */

import {
    sleep,
    humanType,
    safeClick,
    uploadFilesViaChooser
} from '../engine/utils.js';
import {
    normalizePageError,
    normalizeHttpError,
    waitForInput,
    gotoWithCheck,
    waitApiResponse,
    useContextDownload
} from '../utils/index.js';
import { logger } from '../../utils/logger.js';

// --- Configure Constant ---
const TARGET_URL = 'https://gemini.google.com/app?hl=en';


/**
 * I'm on a biograph assignment.
 * @param {object} context - Browser Context { page, config }
 * @param {string} prompt - prompt
 * @param {string[]} imgPaths - Picture path array
 * @param {string} [modelId] - model ID (This adapter is not used)
 * @param {object} [meta={}] - log metadata
 * @returns {Promise<{image?: string, error?: string}>}
 */
async function generate(context, prompt, imgPaths, modelId, meta = {}) {
    const { page, config } = context;
    const waitTimeout = config?.backend?.pool?.waitTimeout ?? 120000;
    const inputLocator = page.getByRole('textbox');
    const sendBtnLocator = page.getByRole('button', { name: 'Send message' });

    try {
        logger.info('adapter', 'Open New Session...', meta);
        await gotoWithCheck(page, TARGET_URL);

        const useTempChat = config?.backend?.adapter?.gemini?.temporaryChat || false;
        if (useTempChat) {
            try {
                logger.debug('adapter', 'Try Click Temporary chat...', meta);
                const tempChatBtn = page.getByRole('button', { name: 'Temporary chat' });
                await safeClick(page, tempChatBtn, { bias: 'button', timeout: 3000 });
            } catch (e) {
                logger.debug('adapter', 'not found Temporary chat button or click failed, ignore', meta);
            }
        }

        // 1. Waiting for input box to load
        await waitForInput(page, inputLocator, { click: false });
        await sleep(300, 500);

        // 2. Upload pictures
        if (imgPaths && imgPaths.length > 0) {
            logger.info('adapter', `Start Uploading ${imgPaths.length} images...`, meta);
            logger.debug('adapter', 'Click on the plus button...', meta);
            const uploadMenuBtn = page.getByRole('button', { name: 'Open upload file menu' });
            await safeClick(page, uploadMenuBtn, { bias: 'button' });

            // Upload files using public functions
            const uploadFilesBtn = page.getByRole('menuitem', { name: /Upload files/ });
            await uploadFilesViaChooser(page, uploadFilesBtn, imgPaths, {
                uploadValidator: (response) => {
                    const url = response.url();
                    return response.status() === 200 &&
                        url.includes('google.com/upload/') &&
                        url.includes('upload_id=');
                }
            }, meta);
            logger.info('adapter', 'Image upload complete', meta);
        }

        // 3. Click Tools Button Enable Pictures/Video Generation
        logger.debug('adapter', 'Click Tools button...', meta);
        const toolsBtn = page.getByRole('button', { name: 'Tools' });
        await safeClick(page, toolsBtn, { bias: 'button' });

        // Check for video models
        const isVideoModel = modelId && modelId.startsWith('veo-');

        // 5. Click Create images / Create videos button
        if (isVideoModel) {
            logger.debug('adapter', 'Click Create video button...', meta);
            const createVideosBtn = page.getByRole('menuitemcheckbox', { name: 'Create video' });

            // Check if the button exists (some accounts may not have video generation))
            const btnCount = await createVideosBtn.count();
            if (btnCount === 0) {
                logger.error('adapter', 'not found Create videos button, the account may not support video generation', meta);
                return { error: 'The account does not support video generation (not found Create video button)' };
            }

            await safeClick(page, createVideosBtn, { bias: 'button' });
        } else {
            logger.debug('adapter', 'Click Create image button...', meta);
            const createImagesBtn = page.getByRole('menuitemcheckbox', { name: 'Create image' });
            await safeClick(page, createImagesBtn, { bias: 'button' });
        }

        // 4. enter prompt
        logger.info('adapter', 'enter prompt...', meta);
        await sleep(300, 500);
        await safeClick(page, inputLocator, { bias: 'input' });
        await humanType(page, inputLocator, prompt);

        // 6. Start first. API listen
        logger.debug('adapter', 'start API listen...', meta);
        const streamApiResponsePromise = waitApiResponse(page, {
            urlMatch: 'assistant.lamda.BardFrontendService/StreamGenerate',
            method: 'POST',
            timeout: waitTimeout,
            meta
        });

        // 7. send prompt
        logger.info('adapter', 'send prompt...', meta);
        await safeClick(page, sendBtnLocator, { bias: 'button' });

        logger.info('adapter', 'Waiting for the results to be generated...', meta);

        // 8. waiting StreamGenerate API
        let streamApiResponse;
        try {
            streamApiResponse = await streamApiResponsePromise;
        } catch (e) {
            const pageError = normalizePageError(e, meta);
            if (pageError) return pageError;
            throw e;
        }

        // check HTTP error
        const httpError = normalizeHttpError(streamApiResponse);
        if (httpError) {
            logger.error('adapter', `API Return error: ${httpError.error}`, meta);
            return { error: `API Return error: ${httpError.error}` };
        }

        // 8. Waiting for pictures/Video Response
        if (isVideoModel) {
            // Video mode: waiting for video download links
            logger.info('adapter', 'Generate request successfully, wait for video...', meta);

            let videoResponse;
            try {
                videoResponse = await waitApiResponse(page, {
                    urlMatch: 'contribution.usercontent.google.com/download',
                    urlContains: 'filename=video.mp4',
                    method: 'GET',
                    timeout: waitTimeout,
                    meta
                });
            } catch (e) {
                const pageError = normalizePageError(e, meta);
                if (pageError) return pageError;
                throw e;
            }

            // Get Video Data
            const buffer = await videoResponse.body();
            const base64 = buffer.toString('base64');
            const contentType = videoResponse.headers()['content-type'] || 'video/mp4';
            const videoData = `data:${contentType};base64,${base64}`;

            logger.info('adapter', 'Video acquired. Mission completed.', meta);
            return { image: videoData };

        } else {
            // Picture mode: Directly from StreamGenerate Response body parsing pictures URL
            logger.info('adapter', 'Generating request successfully. Parsing response....', meta);

            // Parsing the response, extracting the picture URL
            const bodyBuffer = await streamApiResponse.body();
            const imageUrls = extractImageUrlsFromResponse(bodyBuffer);

            if (imageUrls.length === 0) {
                // No pictures found URL, Trying to extract text as error message
                const errorText = extractAiTextFromResponse(bodyBuffer);
                const errorMsg = errorText.substring(0, 150) || 'Failed to generate, response does not contain pictures';
                logger.error('adapter', `No pictures found: ${errorMsg}`, meta);
                return { error: errorMsg };
            }

            // Take the first picture, add =d-I Retrieving full-scale original maps (not =s1024-rj Thumbnails)
            const imageUrl = imageUrls[0] + '=d-I';
            logger.info('adapter', `Found it. ${imageUrls.length} A picture. Start downloading....`, meta);

            // Extract a detailed description of the image generated (thinking)
            const thinking = extractImageThinking(bodyBuffer);
            if (thinking) {
                logger.info('adapter', `Extract to detailed description, length: ${thinking.length}`, meta);
            }

            // Use sealed download function
            const imgDlCfg = config?.backend?.pool?.failover || {};
            const result = await useContextDownload(imageUrl, page, {
                retries: imgDlCfg.imgDlRetry ? (imgDlCfg.imgDlRetryMaxRetries || 2) : 0
            });
            if (result.error) {
                logger.error('adapter', result.error, meta);
                return result;
            }

            logger.info('adapter', 'Getting pictures. Job accomplished.', meta);
            // Return pictures and thinking(If there is one...)
            return thinking ? { ...result, reasoning: thinking } : result;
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
    id: 'gemini',
    displayName: 'Google Gemini (Pictures, video generation)',
    description: 'use Google Gemini The official network generates pictures and videos to support the uploading of reference pictures. Google Account, free account image generation is limited and video generation must be accessible only to members\' accounts.',

    // Configure Item Mode
    configSchema: [
        {
            key: 'temporaryChat',
            label: 'temporary chat',
            type: 'boolean',
            default: false,
            note: 'The temporary chat mode will be used when it is open'
        }
    ],

    // entry point URL
    getTargetUrl(config, workerConfig) {
        return TARGET_URL;
    },

    // model list
    models: [
        { id: 'gemini-3-pro-image-preview', imagePolicy: 'optional' },
        { id: 'veo-3.1-generate-preview', imagePolicy: 'optional' }
    ],

    // No navigation processor required
    navigationHandlers: [],

    // Core biograph methodology
    generate
};

// ==========================================
// parse gRPC Batchexecute response
// ==========================================

/**
 * parse batchexecute/batch RPC Response (direct operation) Buffer)
 * @param {Buffer} buf - Response Buffer
 */
function parseLenFramedResponse(buf) {
    let i = 0;

    // Get rid of it.)]}' This one. XSSI Prefix (usually first line))
    if (buf.length >= 4 && buf[0] === 0x29 && buf[1] === 0x5d && buf[2] === 0x7d) {
        const firstNl = buf.indexOf(0x0a);
        if (firstNl !== -1) i = firstNl + 1;
    }

    const frames = [];

    const readLineBuf = () => {
        if (i >= buf.length) return null;
        const nl = buf.indexOf(0x0a, i);
        let line;
        if (nl === -1) {
            line = buf.slice(i);
            i = buf.length;
        } else {
            line = buf.slice(i, nl);
            i = nl + 1;
        }
        if (line.length && line[line.length - 1] === 0x0d) line = line.slice(0, -1);
        return line;
    };

    let pendingLen = null;

    while (true) {
        const lineBuf = readLineBuf();
        if (lineBuf === null) break;

        const lineStr = lineBuf.toString('utf8').trim();
        if (!lineStr) continue;

        if (pendingLen === null) {
            if (/^\d+$/.test(lineStr)) pendingLen = Number(lineStr);
            continue;
        }

        let chunkBuf = lineBuf;
        let chunkStr = chunkBuf.toString('utf8').trim();

        while (true) {
            try {
                frames.push(JSON.parse(chunkStr));
                break;
            } catch (e) {
                const msg = String(e && e.message || '');
                const looksTruncated = /Unexpected end of JSON input|Unterminated string/.test(msg);

                if (!looksTruncated) break;

                const savedPos = i;
                const next = readLineBuf();
                if (next === null) break;

                const nextStr = next.toString('utf8').trim();
                if (/^\d+$/.test(nextStr)) {
                    i = savedPos;
                    break;
                }

                chunkBuf = Buffer.concat([chunkBuf, Buffer.from('\n'), next]);
                chunkStr = chunkBuf.toString('utf8').trim();
            }
        }

        pendingLen = null;
    }

    return frames;
}

/**
 * Take it. frame Lee. payload Again. parse Once.
 */
function extractPayloads(frames) {
    const payloads = [];
    for (const frame of frames) {
        if (!Array.isArray(frame)) continue;

        for (const item of frame) {
            if (!Array.isArray(item)) continue;
            const payloadStr = item[2];
            if (typeof payloadStr !== 'string') continue;

            try {
                payloads.push(JSON.parse(payloadStr));
            } catch {
                // ignore
            }
        }
    }
    return payloads;
}

/**
 * Depth through. Find. googleusercontent.com/gg-dl Picture at the beginning URL
 * @param {any} root - People to go through.
 * @returns {string[]} image URL array
 */
function collectImageUrlsDeep(root) {
    const urls = [];
    const stack = [root];

    while (stack.length) {
        const cur = stack.pop();
        if (!cur) continue;

        if (typeof cur === 'string') {
            // Match googleusercontent.com/gg-dl image URL
            if (cur.includes('googleusercontent.com/gg-dl')) {
                urls.push(cur);
            }
        } else if (Array.isArray(cur)) {
            for (const v of cur) stack.push(v);
        } else if (typeof cur === 'object') {
            for (const v of Object.values(cur)) stack.push(v);
        }
    }

    return urls;
}

/**
 * Depth through. Find. rc_ Text content at the beginning
 */
function collectRcTextsDeep(root) {
    const bestByRc = new Map();
    const stack = [root];

    while (stack.length) {
        const cur = stack.pop();
        if (!cur) continue;

        if (Array.isArray(cur)) {
            const maybeRc = cur[0];
            const maybeArr = cur[1];
            if (typeof maybeRc === 'string' && maybeRc.startsWith('rc_') && Array.isArray(maybeArr)) {
                const text = maybeArr.filter(v => typeof v === 'string').join('');
                if (text) {
                    const prev = bestByRc.get(maybeRc) || '';
                    if (text.length >= prev.length) bestByRc.set(maybeRc, text);
                }
            }
            for (const v of cur) stack.push(v);
        } else if (typeof cur === 'object') {
            for (const v of Object.values(cur)) stack.push(v);
        }
    }

    return bestByRc;
}

/**
 * From Response Buffer to extract pictures URL
 * @param {Buffer} bodyBuffer - Response Buffer
 * @returns {string[]} image URL array
 */
function extractImageUrlsFromResponse(bodyBuffer) {
    const frames = parseLenFramedResponse(bodyBuffer);
    const payloads = extractPayloads(frames);

    const allUrls = [];
    for (const payload of payloads) {
        const urls = collectImageUrlsDeep(payload);
        allUrls.push(...urls);
    }

    // Go heavy.
    return [...new Set(allUrls)];
}

/**
 * From Response Buffer _Other Organiser AI Text (for error tips))
 * @param {Buffer} bodyBuffer - Response Buffer
 * @returns {string}
 */
function extractAiTextFromResponse(bodyBuffer) {
    const frames = parseLenFramedResponse(bodyBuffer);
    const payloads = extractPayloads(frames);

    let best = '';
    for (const payload of payloads) {
        const m = collectRcTextsDeep(payload);
        for (const text of m.values()) {
            if (text.length > best.length) best = text;
        }
    }
    return best;
}

/**
 * Depth through long text descriptions (photogram generated) thinking/Details)
 * Exclude URL, base64, Non-Descriptive Long Strings such as Catalogue Name
 * @param {any} root - People to go through.
 * @returns {string} Maximum description text, return empty string if not found
 */
function findLongDescriptionDeep(root) {
    const candidates = [];
    const stack = [root];

    while (stack.length) {
        const cur = stack.pop();
        if (!cur) continue;

        if (typeof cur === 'string') {
            if (cur.length > 200 &&
                !cur.startsWith('http') &&
                !cur.startsWith('data:') &&
                !cur.includes('googleapis.com') &&
                !cur.includes('googleusercontent.com') &&
                !/^[A-Za-z0-9+/=]{100,}$/.test(cur)) {
                candidates.push(cur);
            }
        } else if (Array.isArray(cur)) {
            for (const v of cur) stack.push(v);
        } else if (typeof cur === 'object') {
            for (const v of Object.values(cur)) stack.push(v);
        }
    }

    if (candidates.length === 0) return '';
    return candidates.reduce((a, b) => a.length >= b.length ? a : b, '');
}

/**
 * From Response Buffer in which to extract a detailed description of the image generated (thinking)
 * @param {Buffer} bodyBuffer - Response Buffer
 * @returns {string} Detailed description text, return empty string if not found
 */
function extractImageThinking(bodyBuffer) {
    const frames = parseLenFramedResponse(bodyBuffer);
    const payloads = extractPayloads(frames);

    let best = '';
    for (const payload of payloads) {
        const text = findLongDescriptionDeep(payload);
        if (text.length > best.length) {
            best = text;
        }
    }
    return best;
}
/**
 * @fileoverview Google Gemini Text Generation Adapter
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
    waitApiResponse
} from '../utils/index.js';
import { logger } from '../../utils/logger.js';

// --- Configure Constant ---
const TARGET_URL = 'https://gemini.google.com/app?hl=en';

/**
 * Execute text generation tasks
 * @param {object} context - Browser Context { page, config }
 * @param {string} prompt - prompt
 * @param {string[]} imgPaths - Picture path array
 * @param {string} [modelId] - model ID (This adapter is not used)
 * @param {object} [meta={}] - log metadata
 * @returns {Promise<{text?: string, reasoning?: string, error?: string}>}
 */
async function generate(context, prompt, imgPaths, modelId, meta = {}) {
    const { page, config } = context;
    const waitTimeout = config?.backend?.pool?.waitTimeout ?? 120000;
    const inputLocator = page.getByRole('textbox');
    const sendBtnLocator = page.getByRole('button', { name: 'Send message' });

    try {
        logger.info('adapter', 'Open New Session...', meta);
        await gotoWithCheck(page, TARGET_URL);

        const useTempChat = config?.backend?.adapter?.gemini_text?.temporaryChat || false;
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

        // 2. Upload pictures
        if (imgPaths && imgPaths.length > 0) {
            logger.info('adapter', `Start Uploading ${imgPaths.length} images...`, meta);
            logger.debug('adapter', 'Click on the plus button...', meta);
            const uploadMenuBtn = page.getByRole('button', { name: 'Open upload file menu' });
            await safeClick(page, uploadMenuBtn, { bias: 'button' });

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

        // 3. enter prompt
        logger.info('adapter', 'enter prompt...', meta);
        await safeClick(page, inputLocator, { bias: 'input' });
        await humanType(page, inputLocator, prompt);

        // 4. Select Model
        if (modelId) {
            try {
                logger.debug('adapter', `Prepare to select the model: ${modelId}`, meta);

                // Click to open the model selection menu
                const modePickerBtn = page.getByRole('button', { name: 'Open mode picker' });
                await safeClick(page, modePickerBtn, { bias: 'button' });
                await sleep(300, 500);

                // Get All menuitem text of the option
                const menuItemsLocator = page.getByRole('menuitem');
                const menuItemsCount = await menuItemsLocator.count();

                if (menuItemsCount === 0) {
                    logger.warn('adapter', 'Model options not found, use default model', meta);
                } else {
                    // Fetch text for all options (elimination blanks))
                    const itemTexts = await menuItemsLocator.allTextContents();

                    logger.debug('adapter', `Available Model Options: [${itemTexts.map(t => t.trim()).join('], [')}]`, meta);

                    // To judge if there is. Pro Options
                    const hasPro = itemTexts.some(text => text.trim().startsWith('Pro'));

                    // Determines the target option text prefix to select
                    let targetPrefix = null;

                    if (hasPro) {
                        // Yes. Pro _Other Organiser
                        if (modelId === 'gemini-3.1-pro') {
                            targetPrefix = 'Pro';
                        } else if (modelId === 'gemini-3.1-flash-thinking') {
                            targetPrefix = 'Thinking';
                        } else {
                            targetPrefix = 'Fast';
                        }
                    } else {
                        // Nothing. Pro _Other Organiser
                        if (modelId === 'gemini-3.1-pro' || modelId === 'gemini-3.1-flash-thinking') {
                            targetPrefix = 'Thinking';
                        } else {
                            targetPrefix = 'Fast';
                        }
                    }

                    logger.debug('adapter', `Target Model Prefix: "${targetPrefix}"`, meta);

                    // use locator Directly locate target options (avoid Cache element references) detached error)
                    const targetItem = menuItemsLocator.filter({ hasText: new RegExp(`^\\s*${targetPrefix}`) }).first();

                    if (await targetItem.count() > 0) {
                        const selectedText = (await targetItem.textContent() || '').trim();
                        await safeClick(page, targetItem, { bias: 'button' });
                        logger.info('adapter', `Selected Model: "${selectedText}"`, meta);
                    } else {
                        logger.warn('adapter', `No matching model options found (${targetPrefix}), Use default model`, meta);
                        // Press Escape Close Menu
                        await page.keyboard.press('Escape');
                    }
                }
            } catch (e) {
                logger.warn('adapter', `Model selection failed: ${e.message}, Continue to use default models`, meta);
                // Try to close the menu that may be opened
                try {
                    await page.keyboard.press('Escape');
                } catch { }
            }
        }

        // 5. Start first. API listen
        logger.debug('adapter', 'start API listen...', meta);
        const apiResponsePromise = waitApiResponse(page, {
            urlMatch: 'assistant.lamda.BardFrontendService/StreamGenerate',
            method: 'POST',
            timeout: waitTimeout,
            meta
        });

        // 6. send prompt
        logger.info('adapter', 'send prompt...', meta);
        await safeClick(page, sendBtnLocator, { bias: 'button' });

        logger.info('adapter', 'Waiting for the results to be generated...', meta);

        // 7. waiting API response
        let apiResponse;
        try {
            apiResponse = await apiResponsePromise;
        } catch (e) {
            const pageError = normalizePageError(e, meta);
            if (pageError) return pageError;
            throw e;
        }

        // check HTTP error
        const httpError = normalizeHttpError(apiResponse);
        if (httpError) {
            logger.error('adapter', `API Return error: ${httpError.error}`, meta);
            return { error: `API Return error: ${httpError.error}` };
        }

        // 6. Parsing Response
        const bodyBuffer = await apiResponse.body();
        logger.debug('adapter', `Response received, bytes: ${bodyBuffer.length}`, meta);

        const { text, reasoning } = getFinalAiTextFromResponse(bodyBuffer);

        if (text) {
            logger.info('adapter', `Parsing successfully, text length: ${text.length}, Think length: ${reasoning?.length || 0}`, meta);
            return reasoning ? { text, reasoning } : { text };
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
 * adapter manifest
 */
export const manifest = {
    id: 'gemini_text',
    displayName: 'Google Gemini (text generation)',
    description: 'use Google Gemini The official network generates text that supports multi-model switching and photo uploads. Google Account.',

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

    getTargetUrl(config, workerConfig) {
        return TARGET_URL;
    },

    models: [
        { id: 'gemini-3.1-flash', imagePolicy: 'optional', type: 'text' },
        { id: 'gemini-3.1-flash-thinking', imagePolicy: 'optional', type: 'text' },
        { id: 'gemini-3.1-pro', imagePolicy: 'optional', type: 'text' }
    ],

    navigationHandlers: [],

    generate
};

// ==========================================
// parse gRPC Batchexecute
// ==========================================

/**
 * parse batchexecute/batch RPC Response (direct operation) Buffer)
 * @param {Buffer} buf - Response Buffer
 */
function parseLenFramedResponse(buf) {
    let i = 0;

    // Get rid of it.)]} 'This one. XSSI Prefix (usually first line))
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
        // strip trailing \r
        if (line.length && line[line.length - 1] === 0x0d) line = line.slice(0, -1);
        return line;
    };

    let pendingLen = null;

    while (true) {
        const lineBuf = readLineBuf();
        if (lineBuf === null) break;

        const lineStr = lineBuf.toString('utf8').trim();
        if (!lineStr) continue;

        // First look for length lines (pure numbers))
        if (pendingLen === null) {
            if (/^\d+$/.test(lineStr)) pendingLen = Number(lineStr);
            continue;
        }

        // Read payload Lines;in most cases payload It's one-way. JSON. 
        // Here.**Not dependent** pendingLen The value (which sometimes doesn't) it's...:
        //   1) Try to parse the current line first
        //   2) If you report..."JSON "Unfinished" type of error, re-trying the follow-up line (frequently))
        let chunkBuf = lineBuf;
        let chunkStr = chunkBuf.toString('utf8').trim();

        while (true) {
            try {
                frames.push(JSON.parse(chunkStr));
                break;
            } catch (e) {
                // Only if it's clearly "cut."/If this is not finished, continue the next line
                const msg = String(e && e.message || '');
                const looksTruncated = /Unexpected end of JSON input|Unterminated string/.test(msg);

                if (!looksTruncated) {
                    const head = chunkStr.slice(0, 220);
                    const tail = chunkStr.slice(-220);
                    throw new Error(
                        `Chunk JSON parse failed: ${msg}\n` +
                        `Chunk head: ${head}\n` +
                        `Chunk tail: ${tail}\n` +
                        `LenHeader: ${pendingLen} | ActualBytes: ${Buffer.byteLength(chunkStr, 'utf8')}`
                    );
                }

                // Read the next line to spell, but if the next line is a "pure number length line", do not swallow it
                const savedPos = i;
                const next = readLineBuf();
                if (next === null) {
                    const head = chunkStr.slice(0, 220);
                    const tail = chunkStr.slice(-220);
                    throw new Error(
                        `Chunk JSON parse failed: ${msg} (EOF)\n` +
                        `Chunk head: ${head}\n` +
                        `Chunk tail: ${tail}\n` +
                        `LenHeader: ${pendingLen} | ActualBytes: ${Buffer.byteLength(chunkStr, 'utf8')}`
                    );
                }

                const nextStr = next.toString('utf8').trim();
                if (/^\d+$/.test(nextStr)) {
                    // Back up. Give it to the outside for the next section. length line
                    i = savedPos;
                    const head = chunkStr.slice(0, 220);
                    const tail = chunkStr.slice(-220);
                    throw new Error(
                        `Chunk JSON parse failed: ${msg} (hit next length line)\n` +
                        `Chunk head: ${head}\n` +
                        `Chunk tail: ${tail}\n` +
                        `LenHeader: ${pendingLen} | ActualBytes: ${Buffer.byteLength(chunkStr, 'utf8')}`
                    );
                }

                // Remove Separator \n Add it back.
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

        // frame Maybe. [["wrb.fr", null, "<jsonstr>"]] There could be more. item
        for (const item of frame) {
            if (!Array.isArray(item)) continue;
            const payloadStr = item[2];
            if (typeof payloadStr !== "string") continue;

            try {
                payloads.push(JSON.parse(payloadStr));
            } catch {
                // ignore non-payload frames
            }
        }
    }
    return payloads;
}

/**
 * In any embedded structure, look as if ["rc_xxx", ["text..."],...] Node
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
            if (
                typeof maybeRc === "string" &&
                maybeRc.startsWith("rc_") &&
                Array.isArray(maybeArr)
            ) {
                const text = maybeArr.filter(v => typeof v === "string").join("");
                if (text) {
                    const prev = bestByRc.get(maybeRc) || "";
                    if (text.length >= prev.length) bestByRc.set(maybeRc, text);
                }
            }

            for (const v of cur) stack.push(v);
        } else if (typeof cur === "object") {
            for (const v of Object.values(cur)) stack.push(v);
        }
    }

    return bestByRc;
}

/**
 * From Single payload in which to extract text and thinking Contents
 * @param {Array} payload - After parsing payload
 * @returns {{text: string, thinking: string}}
 */
function extractTextAndThinking(payload) {
    let text = '';
    let thinking = '';

    try {
        if (!Array.isArray(payload)) return { text, thinking };

        // Look. rc Nodes (Usually. payload[4][0])
        // Structure: payload[4][0] = ["rc_xxx", ["text..."],..., [37]: [[thinking]]]
        let rc = null;
        if (payload[4] && Array.isArray(payload[4][0]) &&
            typeof payload[4][0][0] === 'string' && payload[4][0][0].startsWith('rc_')) {
            rc = payload[4][0];
        }

        if (!rc) return { text, thinking };

        // Text in rc[1][0]
        if (Array.isArray(rc[1]) && typeof rc[1][0] === 'string') {
            text = rc[1][0];
        }

        // thinking Yes. rc[37][0][0]
        // Structure: rc[37] = [["**Thinking Title**\n\nThinking content..."]]
        try {
            if (rc[37] && Array.isArray(rc[37]) && rc[37][0] && Array.isArray(rc[37][0])) {
                if (typeof rc[37][0][0] === 'string') {
                    thinking = rc[37][0][0];
                }
            }
        } catch {
            // thinking Ripping failed, Ignore
        }
    } catch {
        // ignore
    }

    return { text, thinking };
}

/**
 * From Response Buffer _Other Organiser AI Text and thinking
 * @param {Buffer} bodyBuffer - Response Buffer
 * @returns {{text: string, reasoning: string}}
 */
function getFinalAiTextFromResponse(bodyBuffer) {
    const frames = parseLenFramedResponse(bodyBuffer);
    const payloads = extractPayloads(frames);

    let bestText = '';
    let bestThinking = '';

    // All over. payload, Keep the longest text And the corresponding one. thinking
    for (const payload of payloads) {
        const { text, thinking } = extractTextAndThinking(payload);
        if (text.length > bestText.length) {
            bestText = text;
            bestThinking = thinking;
        }
    }

    // If... extractTextAndThinking Not found (possibly not structured).),fallback Present. collectRcTextsDeep
    if (!bestText) {
        for (const payload of payloads) {
            const m = collectRcTextsDeep(payload);
            for (const text of m.values()) {
                if (text.length > bestText.length) bestText = text;
            }
        }
    }

    return { text: bestText, reasoning: bestThinking };
}
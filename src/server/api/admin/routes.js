import { confirmNewUserTurnWithRetry } from '../../chatgptNewTurnConfirmation.js';
/**
 * @fileoverview Admin API Route module
 * @description Provision of management interfaces, including system state, configuration management, adapter metadata, etc.
 */

import { sendJson, sendApiError } from '../../respond.js';
import { ERROR_CODES } from '../../errors.js';
import { logger } from '../../../utils/logger.js';
import { recordWorkerSpawn } from '../worker-registry.js';
import { mapConversationMessages } from './cloud-transcript.js';
import {
    getSystemStatus,
    getDataFolders,
    deleteDataFolders,
    clearTempFiles
} from '../../../utils/systemInfo.js';
import {
    getServerConfig,
    saveServerConfig,
    getBrowserConfig,
    saveBrowserConfig,
    getInstancesConfig,
    saveInstancesConfig,
    getAdaptersConfig,
    saveAdaptersConfig
} from '../../../config/manager.js';
import {
    validateServerConfig,
    validateBrowserConfig,
    validateInstancesConfig,
    validateAdaptersConfig
} from '../../../config/validator.js';
import { registry } from '../../../backend/registry.js';
import { sendRestartSignal, sendStopSignal, isUnderSupervisor, getVncInfo } from '../../../utils/ipc.js';
import { getTodayStats, getStatsRange, clearStatsRange } from '../../../utils/stats.js';
import {
    getList as getHistoryList,
    getDetail as getHistoryDetail,
    getDeleteTargetsByIds,
    getDeleteTargetsByDateRange,
    deleteRecords as deleteHistoryRecords,
    deleteByDateRange as deleteHistoryByDateRange,
    retryMediaDownload,
    getStats as getHistoryStats,
    getModelList as getHistoryModelList,
    getMediaDir
} from '../../../utils/history.js';
import path from 'path';
import fs from 'fs/promises';
import { useContextDownload } from '../../../backend/utils/download.js';
import {
    deleteChatGptConversation,
    renameChatGptConversation,
    setChatGptConversationArchived,
    listChatGptProjects,
    listChatGptProjectConversations,
    createChatGptProject,
    renameChatGptProject,
    deleteChatGptProject,
    moveChatGptConversationToProject,
    chatgptCloudRequest,
    isTransientChatGptBrowserError,
    parseChatGptConversationReference,
    resolveChatGptConversationUrl,
    selectChatGptModel,
    sanitizeModelSelectionDiagnostic,
    findChatInput,
    focusChatGptInput,
    findChatGptSendButton,
    waitForChatInput,
    readChatInputText,
    readCurrentChatGptDomTranscript,
    dismissStaleChatGptAuthDialog,
    CHATGPT_STOP_BUTTON_SELECTOR
} from '../../../backend/adapter/chatgpt_text.js';
import {
    navigateExactChatVerified,
    readStrayConversationAfterSubmit,
    waitForVerifiedComposerTarget,
} from '../../../backend/adapter/chatgpt-exact-send.js';
import { getBackend } from '../../../backend/index.js';
import { gotoWithCheck } from '../../../backend/utils/page.js';
import { safeClick } from '../../../backend/engine/utils.js';
import {
    ERROR_DETAIL_CODES,
    classifySubmitErrorCode,
    conversationIdFromCanonicalChatGptUrl,
    fillExactPrompt,
    isCanonicalChatGptNewChatUrl,
    prepareNewChatPrompt,
    sanitizeDiagnosticUrl,
    submitTurnOnce,
    verifyChatGptConversationTarget,
    verifyChatGptNewChatTarget,
} from '../../chatgptSubmit.js';
import { createChatGptSessionManager } from '../../chatgptSession.js';
import { selectChatGptControlPage } from '../../chatgptPageSelector.js';

/**
 * Read request body
 * @param {import('http').IncomingMessage} req
 * @returns {Promise<object>}
 */
async function readBody(req) {
    const chunks = [];
    for await (const chunk of req) {
        chunks.push(chunk);
    }
    const body = Buffer.concat(chunks).toString();
    return body ? JSON.parse(body) : {};
}

function firstText(...values) {
    for (const value of values) {
        if (typeof value === 'string' && value.trim()) return value.trim();
    }
    return null;
}

function getConversationKey(record) {
    if (!record?.conversationUrl) return null;
    const match = record.conversationUrl.match(/\/c\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
    return match ? match[1] : record.conversationUrl;
}

async function deleteCloudConversations(records, queueManager) {
    const targets = new Map();
    for (const record of records) {
        if (!record.conversationUrl) continue;
        const key = getConversationKey(record);
        if (!key) continue;
        if (!targets.has(key)) {
            targets.set(key, {
                conversationUrl: record.conversationUrl,
                recordIds: []
            });
        }
        targets.get(key).recordIds.push(record.id);
    }

    const summary = {
        requested: targets.size,
        deleted: 0,
        failed: 0,
        skipped: records.length - Array.from(targets.values()).reduce((sum, target) => sum + target.recordIds.length, 0),
        results: []
    };

    if (targets.size === 0) return summary;

    let poolContext = queueManager?.getPoolContext?.();
    if (!poolContext) {
        poolContext = await queueManager?.initializePool?.();
    }

    const page = await selectChatGptControlPage(poolContext);
    if (!page) {
        for (const target of targets.values()) {
            summary.failed++;
            summary.results.push({
                conversationUrl: target.conversationUrl,
                recordIds: target.recordIds,
                success: false,
                error: 'ChatGPT browser page unavailable'
            });
        }
        return summary;
    }

    for (const target of targets.values()) {
        const result = await deleteChatGptConversation(page, target.conversationUrl, {
            source: 'history-delete'
        });
        if (result.success) {
            summary.deleted++;
        } else {
            summary.failed++;
        }
        summary.results.push({
            conversationUrl: target.conversationUrl,
            conversationId: result.conversationId,
            recordIds: target.recordIds,
            success: result.success,
            status: result.status,
            error: result.error
        });
    }

    return summary;
}

/**
 * Create Admin Route processor
 * @param {object} context - Route Context
 * @param {object} context.config - full configuration object
 * @param {object} context.queueManager - Queue Manager
 * @param {string} context.tempDir - temporary directory
 * @returns {Function} Admin route handler
 */
export function createAdminRouter(context) {
    const { config, queueManager, tempDir, getSafeMode } = context;
    const chatGptSession = context.chatGptSession ?? createChatGptSessionManager({ queueManager });
    const recentDispatchDomReadUntil = new Map();
    const recentDispatchObservations = new Map();
    const recentDispatchDomReadTtlMs = 3 * 60 * 1000;

    // Mike (2026-09-17): browser control used to fail fast with 409 when another task held
    // the browser ("I can't take over the browser right now because another ChatGPT Web
    // task is using it"). The dispatch/steer/stop routes now await the FIFO mutex in
    // queue.js and take the browser in arrival order. Resolves to the release function,
    // or null when this request must not touch the browser: either its wait cap passed
    // (a 409 with queue_position/waited_ms was already sent) or the client hung up while
    // queued (nothing left to answer).
    async function acquireBrowserControl(res, reason, extraBody = {}) {
        const sendLocked409 = (error) => sendJson(res, 409, {
            success: false,
            error: 'browser_control_locked',
            queue_position: error?.queuePosition ?? null,
            waited_ms: error?.waitedMs ?? 0,
            ...extraBody,
        });
        if (typeof queueManager?.acquireControlLock !== 'function') { sendLocked409(null); return null; }
        const clientGone = new AbortController();
        res.on('close', () => { if (!res.writableEnded) clientGone.abort(); });
        try {
            return await queueManager.acquireControlLock(reason, { signal: clientGone.signal });
        } catch (error) {
            if (error?.code === 'BROWSER_CONTROL_WAIT_ABORTED') return null;
            if (error?.code !== 'BROWSER_CONTROL_WAIT_TIMEOUT') throw error;
            sendLocked409(error);
            return null;
        }
    }

    return async function handleAdminRequest(req, res, pathname) {
        const method = req.method;
        let sendAttempted = false;

        try {
            if (method === 'GET' && pathname === '/cookies') {
                const url = new URL(req.url, `http://${req.headers.host}`);
                sendJson(res, 200, await queueManager.getWorkerCookies(url.searchParams.get('name'), url.searchParams.get('domain')));
                return;
            }
            if (['/queue', '/config/pool', '/chatgpt/skill'].includes(pathname) || pathname.startsWith('/chatgpt/skill/')) {
                sendJson(res, 404, { error: 'Not Found' });
                return;
            }

            // The old browser_control_locked fast-fail for dispatch/steer is gone on
            // purpose: both routes now wait on the browser-control FIFO (see
            // acquireBrowserControl) instead of refusing while another task holds it.
            const isChatGptOperation = pathname.startsWith('/chatgpt/')
                && !['/chatgpt/status', '/chatgpt/login', '/chatgpt/session/persist'].includes(pathname);
            if (isChatGptOperation) {
                const sessionStatus = await chatGptSession.inspect();
                if (!sessionStatus.loggedIn) {
                    sendJson(res, 401, {
                        error: {
                            code: 'CHATGPT_LOGIN_REQUIRED',
                            message: 'ChatGPT login required. Run the bridge login command once, complete sign-in, then retry.',
                        },
                        session: sessionStatus,
                    });
                    return;
                }
            }

            // ==================== System management ====================

            // GET /admin/status - system status
            if (method === 'GET' && pathname === '/status') {
                const status = getSystemStatus();
                const safeMode = getSafeMode?.() || { enabled: false, reason: null };
                sendJson(res, 200, { ...status, safeMode });
                return;
            }

            // GET /admin/chatgpt/status - authenticated ChatGPT browser-session status
            if (method === 'GET' && pathname === '/chatgpt/status') {
                const status = await chatGptSession.inspect();
                sendJson(res, 200, status);
                return;
            }

            // POST /admin/chatgpt/login - open the existing bridge browser on ChatGPT login
            if (method === 'POST' && pathname === '/chatgpt/login') {
                const body = await readBody(req).catch(() => null);
                if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) {
                    sendJson(res, 400, { error: 'Unsupported login options; request status separately after signing in.' });
                    return;
                }
                const result = await chatGptSession.openLogin();
                const vnc = await getVncInfo().catch(() => null);
                sendJson(res, result.opened ? 200 : 503, { ...result, vnc });
                return;
            }

            // POST /admin/chatgpt/session/persist - explicit MCP success hook
            if (method === 'POST' && pathname === '/chatgpt/session/persist') {
                const persisted = await chatGptSession.persistAfterSuccess();
                sendJson(res, persisted ? 200 : 503, { persisted });
                return;
            }

            // POST /admin/restart - restart service
            if (method === 'POST' && pathname === '/restart') {
                // Parsing request body to get restart parameters
                let loginMode = null;
                let workerName = null;
                try {
                    const body = await readBody(req);
                    loginMode = body.loginMode || null;
                    workerName = body.workerName || null;
                } catch { /* Use default value when no request body */ }

                const modeDesc = loginMode
                    ? (workerName ? `login mode (${workerName})` : 'login mode')
                    : 'normal mode';
                sendJson(res, 200, { success: true, message: `Service is restarting in ${modeDesc}...` });
                logger.info('manager', `Restart requested: ${modeDesc}`);

                setTimeout(async () => {
                    // Build start-up parameters (entry mode only))
                    const extraArgs = [];
                    if (loginMode) {
                        extraArgs.push(workerName ? `-login=${workerName}` : '-login');
                    }

                    if (isUnderSupervisor()) {
                        // Supervisor Mode: Adoption IPC Send a restart signal with parameters
                        const sent = await sendRestartSignal(extraArgs);
                        if (!sent) {
                            logger.warn('manager', 'IPC Restarting signal transmission failed, trying to restart itself');
                            // Down to Restart
                            const { spawn } = await import('child_process');
                            const newArgs = process.argv.slice(1).filter(arg => !arg.startsWith('-login'));
                            newArgs.push(...extraArgs);
                            const child = spawn(process.execPath, newArgs, {
                                cwd: process.cwd(),
                                detached: true,
                                stdio: 'ignore',
                                env: process.env
                            });
                            child.unref();
                            setTimeout(() => process.exit(0), 500);
                        }
                    } else {
                        // Independent mode: use sub-processes to restart themselves
                        const { spawn } = await import('child_process');
                        const newArgs = process.argv.slice(1).filter(arg => !arg.startsWith('-login'));
                        newArgs.push(...extraArgs);
                        const child = spawn(process.execPath, newArgs, {
                            cwd: process.cwd(),
                            detached: true,
                            stdio: 'ignore',
                            env: process.env
                        });
                        child.unref();
                        setTimeout(() => process.exit(0), 500);
                    }
                }, 500);
                return;
            }

            // POST /admin/stop - stop service
            if (method === 'POST' && pathname === '/stop') {
                sendJson(res, 200, { success: true, message: 'Service is stopping....' });
                logger.info('manager', 'Request for cessation received, will be 1 Exit in seconds');

                setTimeout(() => process.exit(0), 1000);
                return;
            }

            // GET /admin/vnc/status - VNC status
            if (method === 'GET' && pathname === '/vnc/status') {
                const vncInfo = await getVncInfo();
                if (vncInfo) {
                    sendJson(res, 200, vncInfo);
                } else {
                    // Not Supervisor Mode or cannot get information
                    sendJson(res, 200, {
                        enabled: false,
                        port: 0,
                        display: '',
                        xvfbMode: false
                    });
                }
                return;
            }

            // ==================== Cache and data management ====================

            // POST /admin/cache/clear - clear cache
            if (method === 'POST' && pathname === '/cache/clear') {
                const result = clearTempFiles(tempDir);
                sendJson(res, 200, { success: true, cleaned: result.cleaned });
                return;
            }

            // GET /admin/logs - Read System Log
            if (method === 'GET' && pathname === '/logs') {
                const url = new URL(req.url, `http://${req.headers.host}`);
                const lines = parseInt(url.searchParams.get('lines') || '200', 10);
                const result = logger.readLogs(lines);
                sendJson(res, 200, result);
                return;
            }

            // DELETE /admin/logs - Clear System Log
            if (method === 'DELETE' && pathname === '/logs') {
                const success = logger.clearLogs();
                if (success) {
                    logger.info('manager', 'System log cleared');
                    sendJson(res, 200, { success: true, message: 'Logs cleared' });
                } else {
                    sendJson(res, 500, { success: false, message: 'Log Clearing Failed' });
                }
                return;
            }

            // GET /admin/data-folders - List Data Folders
            if (method === 'GET' && pathname === '/data-folders') {
                const workers = config.backend?.pool?.workers || [];
                const folders = getDataFolders(workers);
                sendJson(res, 200, folders);
                return;
            }

            // POST /admin/data-folders/delete - Delete Data Folder
            if (method === 'POST' && pathname === '/data-folders/delete') {
                const body = await readBody(req);
                if (!body.folders || !Array.isArray(body.folders)) {
                    sendApiError(res, { code: ERROR_CODES.INVALID_REQUEST_BODY, message: 'missing folders array' });
                    return;
                }
                const workers = config.backend?.pool?.workers || [];
                const result = deleteDataFolders(body.folders, workers);

                if (result.errors.length > 0) {
                    sendJson(res, 207, result); // 207 Multi-Status
                } else {
                    sendJson(res, 200, result);
                }
                return;
            }

            // ==================== Configuration Management ====================

            // GET/POST /admin/config/server
            if (pathname === '/config/server') {
                if (method === 'GET') {
                    sendJson(res, 200, getServerConfig());
                } else if (method === 'POST') {
                    const body = await readBody(req);

                    // Validate configuration
                    const validation = validateServerConfig(body);
                    if (!validation.valid) {
                        sendApiError(res, {
                            code: ERROR_CODES.INVALID_REQUEST_BODY,
                            message: `Configuration validation failed: ${validation.errors.join('; ')}`
                        });
                        return;
                    }

                    saveServerConfig(body);
                    sendJson(res, 200, { success: true, message: 'Configuration saved; restart the service for changes to take effect' });
                } else {
                    res.writeHead(405);
                    res.end();
                }
                return;
            }

            // GET/POST /admin/config/browser
            if (pathname === '/config/browser') {
                if (method === 'GET') {
                    sendJson(res, 200, getBrowserConfig());
                } else if (method === 'POST') {
                    const body = await readBody(req);

                    // Validate configuration
                    const validation = validateBrowserConfig(body);
                    if (!validation.valid) {
                        sendApiError(res, {
                            code: ERROR_CODES.INVALID_REQUEST_BODY,
                            message: `Configuration validation failed: ${validation.errors.join('; ')}`
                        });
                        return;
                    }

                    saveBrowserConfig(body);
                    sendJson(res, 200, { success: true, message: 'Configuration saved; restart the service for changes to take effect' });
                } else {
                    res.writeHead(405);
                    res.end();
                }
                return;
            }

            // GET/POST /admin/config/instances (Correspond to original design workers)
            if (pathname === '/config/instances' || pathname === '/config/workers') {
                if (method === 'GET') {
                    sendJson(res, 200, getInstancesConfig());
                } else if (method === 'POST') {
                    const body = await readBody(req);

                    // Verify Configuration (includes) Instance/Worker Name Unique)
                    const validation = validateInstancesConfig(body);
                    if (!validation.valid) {
                        sendApiError(res, {
                            code: ERROR_CODES.INVALID_REQUEST_BODY,
                            message: `Configuration validation failed: ${validation.errors.join('; ')}`
                        });
                        return;
                    }

                    saveInstancesConfig(body);
                    sendJson(res, 200, { success: true, message: 'Configuration saved; restart the service for changes to take effect' });
                } else {
                    res.writeHead(405);
                    res.end();
                }
                return;
            }

            // GET/POST /admin/config/adapters
            if (pathname === '/config/adapters') {
                if (method === 'GET') {
                    sendJson(res, 200, getAdaptersConfig());
                } else if (method === 'POST') {
                    const body = await readBody(req);

                    // Validate configuration
                    const validation = validateAdaptersConfig(body);
                    if (!validation.valid) {
                        sendApiError(res, {
                            code: ERROR_CODES.INVALID_REQUEST_BODY,
                            message: `Configuration validation failed: ${validation.errors.join('; ')}`
                        });
                        return;
                    }

                    saveAdaptersConfig(body);
                    sendJson(res, 200, { success: true, message: 'Configuration saved; restart the service for changes to take effect' });
                } else {
                    res.writeHead(405);
                    res.end();
                }
                return;
            }

            // ==================== metadata ====================

            // GET /admin/adapters - Retrieving list of adapters configSchema)
            if (method === 'GET' && pathname === '/adapters') {
                const adapters = [];
                const adapterIds = registry.getAdapterIds();
                const adapterConfig = getAdaptersConfig();

                for (const id of adapterIds) {
                    const adapter = registry.getAdapter(id);
                    if (adapter) {
                        const config = adapterConfig[id] || {};
                        adapters.push({
                            id: adapter.id,
                            displayName: adapter.displayName || adapter.id,
                            description: adapter.description || '',
                            modelCount: adapter.models?.length || 0,
                            models: (adapter.models || []).map(m => m.id),
                            modelFilter: config.modelFilter || { mode: 'blacklist', list: [] },
                            configSchema: adapter.configSchema || []
                        });
                    }
                }

                sendJson(res, 200, adapters);
                return;
            }

            // ==================== Statistics and monitoring ====================

            // GET /admin/stats - Basic statistics (includes success today)/failed)
            if (method === 'GET' && pathname === '/stats') {
                const instances = config.backend?.pool?.instances || [];
                const workers = config.backend?.pool?.workers || [];
                const todayStats = getTodayStats();

                sendJson(res, 200, {
                    instances: instances.length,
                    workers: workers.length,
                    success: todayStats.success,
                    failed: todayStats.failed
                });
                return;
            }

            // GET /admin/stats/range - Query Date Range Statistics
            if (method === 'GET' && pathname === '/stats/range') {
                const url = new URL(req.url, `http://${req.headers.host}`);
                const start = url.searchParams.get('start');
                const end = url.searchParams.get('end');

                if (!start || !end) {
                    sendApiError(res, { code: ERROR_CODES.INVALID_REQUEST_BODY, message: 'missing start or end parameters' });
                    return;
                }

                const result = await getStatsRange(start, end);
                sendJson(res, 200, result);
                return;
            }

            // DELETE /admin/stats/range - Delete date range statistics
            if (method === 'DELETE' && pathname === '/stats/range') {
                const url = new URL(req.url, `http://${req.headers.host}`);
                const start = url.searchParams.get('start');
                const end = url.searchParams.get('end');

                if (!start || !end) {
                    sendApiError(res, { code: ERROR_CODES.INVALID_REQUEST_BODY, message: 'missing start or end parameters' });
                    return;
                }

                const result = await clearStatsRange(start, end);
                sendJson(res, 200, { success: true, deleted: result.deleted });
                return;
            }


            // ChatGPT redirects conversations assigned to a project from the public
            // /c/<id> URL to /g/<project>/c/<id>. Keep exact-ID validation at the
            // request boundary, but compare the browser page by conversation ID so
            // that a legitimate project redirect is not reported as a mismatch.
            const normalizeChatUrl = (value) => {
                const raw = String(value || '').trim();
                try {
                    const parsed = new URL(raw);
                    if (parsed.hostname === 'chatgpt.com') {
                        const match = parsed.pathname.match(/\/c\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i);
                        if (match) return `https://chatgpt.com/c/${match[1].toLowerCase()}`;
                    }
                } catch { }
                return raw.replace(/\/$/, '');
            };

            // Conversation ID from any page or conversation URL form (/c/<id>
            // or project-scoped /g/<project>/c/<id>). Null when the URL shows
            // no single conversation.
            const conversationIdFromPageUrl = conversationIdFromCanonicalChatGptUrl;

            // The legacy URL-guessing candidate list (/c/<id> plus configured
            // project ids) was removed for issue #18 round 2: when the cloud
            // resolver cannot say where a conversation lives, guessing a URL
            // landed the browser on a project landing page whose composer
            // silently created a brand-new chat. Resolution now either
            // succeeds or navigation refuses.

            // Cloud resolution of where a conversation actually lives, cached
            // briefly because one dispatch navigates more than once. A
            // resolution failure is RETURNED as a failure: navigation never
            // guesses a URL to type into (issue #18 round 2 — a guessed /c/<id>
            // for a project conversation lands on the project landing page,
            // whose composer silently creates a brand-new chat).
            const conversationUrlResolutions = new Map();
            const conversationUrlResolutionTtlMs = 60 * 1000;
            const resolveConversationTargetUrl = async (page, conversationUrl) => {
                const reference = parseChatGptConversationReference(conversationUrl);
                if (!reference) return { ok: false, error: 'conversation_reference_invalid' };
                const cached = conversationUrlResolutions.get(reference.id);
                if (cached && cached.expires > Date.now()) return { ok: true, url: cached.url, cached: true };
                const resolved = await resolveChatGptConversationUrl(page, reference.url)
                    .catch(error => ({ ok: false, error: error?.message || String(error) }));
                if (!resolved?.ok || typeof resolved.url !== 'string') {
                    logger.info('Admin', `Conversation URL resolution failed for ${reference.id}: ${resolved?.error || 'unknown'}${resolved?.http ? ` (HTTP ${resolved.http})` : ''}`);
                    return { ok: false, error: resolved?.error || 'resolver_failed', http: resolved?.http || null };
                }
                conversationUrlResolutions.set(reference.id, { url: resolved.url, expires: Date.now() + conversationUrlResolutionTtlMs });
                return { ok: true, url: resolved.url };
            };

            // Use the same navigation and composer-wait helpers as the normal ChatGPT
            // adapter. Steering should not maintain a second browser-navigation stack.
            // The policy itself lives in chatgpt-exact-send.js and is unit-tested
            // there: an already-verified page needs no navigation; a resolver
            // failure is a loud refusal with no URL guessing; success requires
            // the target conversation id in the URL AND a rendered message
            // thread (a fresh composer under the target URL is NOT the target).
            const navigateExactChat = async (page, conversationUrl) => {
                const nav = await navigateExactChatVerified(page, conversationUrl, {
                    resolve: resolveConversationTargetUrl,
                    goto: (p, url) => gotoWithCheck(p, url, { timeout: 60000 }),
                    dismissDialog: dismissStaleChatGptAuthDialog,
                    waitForComposer: p => waitForChatInput(p, { click: false, timeout: 60000 }),
                    logger: {
                        info: message => logger.info('Admin', `Exact chat navigation: ${message}`),
                        warn: message => logger.warn('Admin', `Exact chat navigation: ${message}`),
                    },
                });
                if (!nav.ok && nav.error === 'conversation_navigation_mismatch') {
                    nav.ready = Boolean(await findChatInput(page).catch(() => null));
                }
                return nav;
            };

            // Map a navigateExactChat failure onto the API error codes,
            // surfacing resolver failures distinctly from mismatches.
            const navigateExactChatError = nav => (
                nav.error === 'conversation_url_resolution_failed' || nav.error === 'conversation_reference_invalid'
                    ? nav.error
                    : (nav.ready === false ? 'composer_unavailable' : 'conversation_navigation_mismatch')
            );

            // Read stream state with the same bearer-authenticated path the cloud conversation
            // listing uses. Cookie-only stream_status calls can return 429 and must never be
            // interpreted as "idle".
            const readChatGptStreamState = async (page, convId) => {
                const result = await chatgptCloudRequest(page, {
                    path: `/conversation/${convId}/stream_status`,
                    retries: 2,
                });
                if (result?.ok) return result.data || {};
                return { http: result?.http || null, error: result?.error || null };
            };

            // A cloud conversation may be streaming while this Oracle browser tab is stale and
            // shows a normal Send button. In that state clicking Send merely appends a turn to
            // history; it does NOT steer the live generation. Reattach the page and require the
            // real Stop control before calling an active-stream operation successful.
            const attachOraclePageToActiveStream = async (page, conversationUrl, convId) => {
                let state = await readChatGptStreamState(page, convId);
                let stopVisible = await page.locator(CHATGPT_STOP_BUTTON_SELECTOR).first().isVisible().catch(() => false);

                if (state?.status === 'IS_STREAMING' && !stopVisible) {
                    let navError = null;
                    try {
                        await page.reload({ waitUntil: 'commit', timeout: 8000 });
                    } catch (err) {
                        navError = err;
                    }
                    if (normalizeChatUrl(page.url()) !== normalizeChatUrl(conversationUrl)) {
                        const nav = await navigateExactChat(page, conversationUrl);
                        if (!nav.ok) {
                            return { state, stopVisible: false, error: `conversation_navigation_mismatch:${sanitizeDiagnosticUrl(page.url()) ?? 'redacted'}` };
                        }
                        navError = nav.lastError || navError;
                    } else {
                        await waitForChatInput(page, { click: false, timeout: 15000 }).catch(err => { navError = err; });
                    }

                    const deadline = Date.now() + 10000;
                    while (Date.now() < deadline) {
                        stopVisible = await page.locator(CHATGPT_STOP_BUTTON_SELECTOR).first().isVisible().catch(() => false);
                        state = await readChatGptStreamState(page, convId);
                        if (stopVisible || state?.status !== 'IS_STREAMING') break;
                        await page.waitForTimeout(250);
                    }
                    if (navError && !stopVisible && state?.status === 'IS_STREAMING') {
                        return { state, stopVisible, error: `active_stream_attach_navigation_failed:${navError.message}` };
                    }
                }

                return { state, stopVisible };
            };

            // ChatGPT may show a conversation-history rate-limit modal over an otherwise
            // valid live conversation. Try to dismiss it normally
            // without force-clicking; if any blocking overlay remains visible, callers MUST
            // fail closed and never activate controls synthetically or with a forced click.
            const clearConversationRateLimitModal = async (page) => {
                const modal = page.locator('[data-testid="modal-conversation-history-rate-limit"]');
                let visible = await modal.isVisible().catch(() => false);
                if (!visible) return { visible: false, dismissed: true };

                await page.keyboard.press('Escape').catch(() => {});
                await page.waitForTimeout(150).catch(() => {});
                visible = await modal.isVisible().catch(() => false);
                if (!visible) return { visible: false, dismissed: true };

                const buttons = modal.locator('button');
                const count = await buttons.count().catch(() => 0);
                for (let i = 0; i < count; i += 1) {
                    const button = buttons.nth(i);
                    const label = [
                        await button.getAttribute('aria-label').catch(() => ''),
                        await button.getAttribute('title').catch(() => ''),
                        await button.innerText().catch(() => ''),
                    ].filter(Boolean).join(' ').toLowerCase();
                    if (/close|dismiss|got it|okay|ok|cancel/.test(label)) {
                        await button.click({ timeout: 5000 }).catch(() => {});
                        await page.waitForTimeout(150).catch(() => {});
                        break;
                    }
                }

                visible = await modal.isVisible().catch(() => false);
                return { visible, dismissed: !visible };
            };

            const isConversationRateLimitModalVisible = async (page) => {
                const modal = page?.locator?.('[data-testid="modal-conversation-history-rate-limit"]');
                if (!modal || typeof modal.isVisible !== 'function') {
                    return { visible: false, unknown: true };
                }
                try {
                    const visible = await modal.isVisible();
                    if (typeof visible !== 'boolean') {
                        return { visible: false, unknown: true };
                    }
                    return { visible, unknown: false };
                } catch {
                    return { visible: false, unknown: true };
                }
            };

            const clickVerifiedChatGptControl = async (page, locator, { beforeActivate, activateTarget, revalidateTarget, getTarget, onBeforeClick } = {}) => {
                const failOverlay = (unknown = false) => ({
                    aborted: true,
                    forced: false,
                    overlay: unknown ? 'visibility_unknown' : 'conversation_history_rate_limit',
                    result: {
                        ok: false,
                        submitted: false,
                        submission_attempted: false,
                        retry_automatically: false,
                        error: unknown ? 'send_control_unavailable' : 'conversation_rate_limit_modal',
                        actual_url: sanitizeDiagnosticUrl(page?.url?.()),
                    },
                });
                const overlay = await clearConversationRateLimitModal(page);
                if (overlay?.visible) {
                    return failOverlay(false);
                }
                if (beforeActivate) {
                    const abort = await beforeActivate({ deferAttempt: typeof activateTarget === 'function' });
                    if (abort) return { aborted: true, result: abort };
                }
                const preProofOverlay = await isConversationRateLimitModalVisible(page);
                if (preProofOverlay.visible || preProofOverlay.unknown) {
                    return failOverlay(preProofOverlay.unknown);
                }
                if (typeof activateTarget === 'function') {
                    const activation = await activateTarget();
                    if (activation?.aborted) return { aborted: true, result: activation.result };
                    if (activation?.acted) {
                        return { forced: false, overlay: null };
                    }
                }
                const target = typeof getTarget === 'function' ? getTarget() : locator;
                if (!target || typeof target.click !== 'function') {
                    return {
                        aborted: true,
                        result: {
                            ok: false,
                            submitted: false,
                            submission_attempted: false,
                            retry_automatically: false,
                            error: 'send_control_unavailable',
                            actual_url: sanitizeDiagnosticUrl(page?.url?.()),
                        },
                    };
                }
                // Zero awaits between final exact target revalidation and normal native click.
                if (typeof revalidateTarget === 'function') {
                    const drift = revalidateTarget();
                    if (drift) return { aborted: true, forced: false, result: drift };
                }
                if (typeof onBeforeClick === 'function') {
                    onBeforeClick();
                }
                try {
                    await target.click({ timeout: 10000 });
                } catch {
                    const overlayNow = await isConversationRateLimitModalVisible(page);
                    const blockedByModal = overlayNow.visible && !overlayNow.unknown;
                    return {
                        aborted: true,
                        forced: false,
                        overlay: blockedByModal ? 'conversation_history_rate_limit' : (overlayNow.unknown ? 'visibility_unknown' : null),
                        result: {
                            ok: false,
                            submitted: null,
                            submission_attempted: true,
                            retry_automatically: false,
                            error: blockedByModal ? 'conversation_rate_limit_modal' : 'send_outcome_unknown',
                            actual_url: sanitizeDiagnosticUrl(page?.url?.()),
                        },
                    };
                }
                return { forced: false, overlay: null };
            };

            const submitVerifiedChatGptTurn = (page, { verifyTarget } = {}) => submitTurnOnce({
                page, findSendButton: findChatGptSendButton, clickControl: clickVerifiedChatGptControl,
                clearModal: clearConversationRateLimitModal,
                waitForComposer: p => waitForChatInput(p, { click: false, timeout: 5000 }),
                cancelled: () => !!(req.aborted || res.destroyed || sendAttempted),
                onAttempt: () => { sendAttempted = true; },
                verifyTarget,
            });

            const waitForStoppedStream = async (page, convId, timeoutMs = 20000) => {
                const deadline = Date.now() + timeoutMs;
                let state = null;
                let stableIdleUiChecks = 0;
                let last = null;
                while (Date.now() < deadline) {
                    const stopButton = page.locator(CHATGPT_STOP_BUTTON_SELECTOR).first();
                    const sendButton = await findChatGptSendButton(page, { requireEnabled: false });
                    const composer = await waitForChatInput(page, { click: false, timeout: 60000 });
                    const stopVisible = await stopButton.isVisible().catch(() => false);
                    const sendVisible = Boolean(sendButton);
                    const sendEnabled = sendButton ? await sendButton.isEnabled().catch(() => false) : false;
                    const composerVisible = await composer.isVisible().catch(() => false);
                    state = await readChatGptStreamState(page, convId);
                    last = { stopVisible, sendVisible, sendEnabled, composerVisible };

                    // This page was positively attached to a live stream before we clicked Stop.
                    // Immediately after Stop the composer is empty, so Send is normally DISABLED.
                    // The correct transition is simply: Stop disappeared and the normal composer
                    // is visible again. The send helper types the steering text next, and only then
                    // requires Send to become enabled.
                    if (!stopVisible && composerVisible) {
                        stableIdleUiChecks += 1;
                        if (stableIdleUiChecks >= 2) {
                            return { stopped: true, state, confirmed_by: 'idle_composer_ui', ui: last };
                        }
                    } else {
                        stableIdleUiChecks = 0;
                    }

                    // Cloud state is useful when it agrees, but it is not required because
                    // stream_status can lag the UI after a cross-browser Stop.
                    if (!stopVisible && state?.status && state.status !== 'IS_STREAMING' && composerVisible) {
                        return { stopped: true, state, confirmed_by: 'cloud_and_ui', ui: last };
                    }
                    await page.waitForTimeout(250);
                }
                return { stopped: false, state, ui: last };
            };

            const normalizeVisibleText = value => String(value || '')
                .replace(/\u00a0/g, ' ')
                .replace(/\s+/g, ' ')
                .trim();

            const describeChatInput = async (page, locator) => {
                const element = await locator.evaluate((el) => ({
                    tag: el.tagName,
                    id: el.id || null,
                    className: typeof el.className === 'string' ? el.className.slice(0, 160) : null,
                    placeholder: el.getAttribute('placeholder'),
                    ariaLabel: el.getAttribute('aria-label'),
                    role: el.getAttribute('role'),
                    contenteditable: el.getAttribute('contenteditable'),
                    disabled: !!el.disabled,
                    readOnly: !!el.readOnly,
                    valueLength: typeof el.value === 'string' ? el.value.length : null,
                    textLength: typeof el.innerText === 'string' ? el.innerText.length : null,
                })).catch(() => null);
                const active = await page.evaluate(() => {
                    const el = document.activeElement;
                    return el ? {
                        tag: el.tagName,
                        id: el.id || null,
                        ariaLabel: el.getAttribute?.('aria-label') || null,
                        placeholder: el.getAttribute?.('placeholder') || null,
                    } : null;
                }).catch(() => null);
                return { element, active };
            };

            const waitForExactUserTurn = async (page, conversationUrl, prompt, countBefore, timeoutMs = 10000) => {
                const userMessages = page.locator('[data-message-author-role="user"]');
                const composer = await waitForChatInput(page, { click: false, timeout: 60000 });
                const stopButton = page.locator(CHATGPT_STOP_BUTTON_SELECTOR).first();
                const targetUrl = normalizeChatUrl(conversationUrl);
                const deadline = Date.now() + timeoutMs;
                let lastText = '';
                let count = countBefore;
                const urlMismatch = () => {
                    const actualUrl = page.url();
                    if (normalizeChatUrl(actualUrl) !== targetUrl) {
                        return { accepted: false, count, lastText, error: 'conversation_navigation_mismatch', actual_url: sanitizeDiagnosticUrl(actualUrl) };
                    }
                    return null;
                };
                while (Date.now() < deadline) {
                    const beforeReadMismatch = urlMismatch();
                    if (beforeReadMismatch) return beforeReadMismatch;

                    count = await userMessages.count().catch(() => countBefore);
                    const afterCountMismatch = urlMismatch();
                    if (afterCountMismatch) return afterCountMismatch;
                    if (count > countBefore) {
                        lastText = (await userMessages.last().innerText().catch(() => '')).trim();
                        const afterTextMismatch = urlMismatch();
                        if (afterTextMismatch) return afterTextMismatch;
                        if (normalizeVisibleText(lastText) === normalizeVisibleText(prompt)) {
                            return { accepted: true, count, lastText, confirmed_by: 'dom' };
                        }
                    }

                    // Live UI confirmation does not depend on conversation-history APIs. We
                    // already verified the exact prompt text in the composer before clicking
                    // Send. If that composer is now empty and a Stop button has appeared, the
                    // exact target chat accepted the turn and began the new response.
                    const composerText = (await readChatInputText(composer)).trim();
                    const stopVisible = await stopButton.isVisible().catch(() => false);
                    const afterUiMismatch = urlMismatch();
                    if (afterUiMismatch) return afterUiMismatch;
                    if (!normalizeVisibleText(composerText) && stopVisible) {
                        return { accepted: true, count, lastText, confirmed_by: 'ui_new_generation' };
                    }

                    await page.waitForTimeout(200);
                }
                return { accepted: false, count, lastText };
            };

            // Single normal exact-send implementation. Steering is special only through the
            // Stop step; once the old stream is confirmed stopped, it hands off here exactly
            // like any other idle conversation continuation.
            const sendExactTurn = async (page, conversationUrl, convId, prompt) => {
                const nav = await navigateExactChat(page, conversationUrl);
                if (!nav.ok) {
                    return {
                        ok: false,
                        error: navigateExactChatError(nav),
                        actual_url: sanitizeDiagnosticUrl(nav.actualUrl || page.url()),
                        ...(nav.gateReason ? { gate_reason: nav.gateReason } : {}),
                        ...(nav.resolutionError ? { resolution_error: nav.resolutionError } : {}),
                        ...(nav.resolutionHttp ? { resolution_http: nav.resolutionHttp } : {}),
                    };
                }

                const userMessages = page.locator('[data-message-author-role="user"]');
                const userCountBefore = await userMessages.count().catch(() => 0);
                // Reacquire the post-Stop composer; never reuse a stale ElementHandle.
                const composer = await focusChatGptInput(page, { timeout: 15000 });

                // PRE-TYPE GATE (issue #18 round 2), immediately before any
                // keystroke: prove the focused composer belongs to the target
                // conversation. The URL alone is not proof — the live UI
                // hydrated a fresh new-chat composer under the target URL while
                // the resolver was 429ing, and the submit created a stray chat.
                const preType = await waitForVerifiedComposerTarget(page, convId, { timeoutMs: 5000 });
                logger.info('Admin', `Pre-type gate for ${convId}: ok=${preType.ok}${preType.reason ? ` reason=${preType.reason}` : ''} url=${sanitizeDiagnosticUrl(preType.url) ?? 'redacted'} conversationId=${preType.conversationId} threadMessages=${preType.threadMessages}`);
                if (!preType.ok) {
                    logger.warn('Admin', `Refusing to type into composer for ${convId}: pre-type gate failed (${preType.reason}); page is at ${sanitizeDiagnosticUrl(page.url()) ?? 'redacted'}`);
                    return {
                        ok: false,
                        error: 'pretype_composer_verification_failed',
                        reason: preType.reason,
                        actual_url: sanitizeDiagnosticUrl(page.url()),
                    };
                }

                // Replace any draft text and verify the entire supplied message before sending.
                let exact = false;
                try {
                    exact = await fillExactPrompt(composer, prompt, readChatInputText, {
                        page,
                        verifyTarget: p => verifyChatGptConversationTarget(p, convId),
                    });
                } catch (error) {
                    if (error?.name === 'TargetNavigationMismatchError' && error.mismatch) {
                        return error.mismatch;
                    }
                    throw error;
                }
                if (!exact) {
                        logger.warn('Admin', `composer mismatch expected=${prompt.length} actual=${(await readChatInputText(composer)).length}`);
                    return {
                        ok: false,
                        error: 'composer_text_mismatch',
                        expected_length: prompt.length,
                        actual_length: (await readChatInputText(composer)).length,
                        composer_diagnostic: await describeChatInput(page, composer),
                    };
                }

                const submission = await submitVerifiedChatGptTurn(page, {
                    verifyTarget: p => verifyChatGptConversationTarget(p, convId),
                });
                if (!submission.ok) {
                    return { ...submission, actual_url: sanitizeDiagnosticUrl(page.url()) };
                }
                logger.info('Admin', `Submitted exact turn for ${convId}; url after submit: ${sanitizeDiagnosticUrl(page.url()) ?? 'redacted'}`);

                const accepted = await waitForExactUserTurn(page, conversationUrl, prompt, userCountBefore);
                if (!accepted.accepted) {
                    if (accepted.error === 'conversation_navigation_mismatch') {
                        // The submit left the target conversation: ChatGPT
                        // created a chat of its own (issue #18 round 2). The
                        // turn WAS submitted, so report submitted: true with
                        // the actual URL and the stray conversation id instead
                        // of a bare mismatch that hides the stray chat.
                        const stray = await readStrayConversationAfterSubmit(page, convId, { settleMs: 6000 });
                        logger.warn('Admin', `Exact turn for ${convId} landed OUTSIDE the target conversation: url=${sanitizeDiagnosticUrl(stray.url) ?? 'redacted'} stray=${stray.isStray} strayConversationId=${stray.conversationId || 'none'}`);
                        return {
                            ok: false,
                            submitted: true,
                            error: 'conversation_navigation_mismatch',
                            actual_url: sanitizeDiagnosticUrl(stray.url),
                            ...(stray.conversationId && stray.conversationId !== convId ? { stray_conversation_id: stray.conversationId } : {}),
                        };
                    }
                    return { ok: false, submitted: null, submission_attempted: true, retry_automatically: false, error: accepted.error || 'exact_user_turn_not_confirmed', actual_url: sanitizeDiagnosticUrl(accepted.actual_url || page.url()) };
                }

                return {
                    ok: true,
                    submitted: true,
                    exact_user_turn_confirmed: true,
                    acceptance_confirmed_by: accepted.confirmed_by || null,
                    response_started: null,
                    stream_status_after: null,
                };
            };

            const navigateNewChat = async page => {
                const homeUrl = 'https://chatgpt.com/';
                const currentUrl = page.url();
                if (!isCanonicalChatGptNewChatUrl(currentUrl)) {
                    await gotoWithCheck(page, homeUrl, { timeout: 60000 });
                }
                if (!isCanonicalChatGptNewChatUrl(page.url())) {
                    return { ok: false, error: 'new_chat_navigation_mismatch', actualUrl: page.url() };
                }
                await dismissStaleChatGptAuthDialog(page);
                await waitForChatInput(page, { click: false, timeout: 60000 });
                return { ok: true, actualUrl: page.url() };
            };

            // Submit the first turn of a new chat and stop observing as soon as the
            // user turn is visible. The assistant response is intentionally not
            // awaited here; ChatGPT owns that generation after the browser click.
            const sendNewTurn = async (page, prompt, { model = null } = {}) => {
                try {
                    const nav = await navigateNewChat(page);
                    if (!nav.ok) return nav;

                    // New chats are Instant-only (Mike, 2026-12-15): this tool
                    // exists to spend quota outside his normal Codex quota, and
                    // ChatGPT's usage change made other models useless for that.
                    // Never fall back to the site default: if Instant cannot be
                    // positively selected, fail before submitting anything.
                    if (model !== undefined && model !== null && model !== 'gpt-instant') {
                        return { ok: false, error: 'new_chat_model_must_be_gpt_instant', submitted: false };
                    }
                    const modelSelection = await selectChatGptModel(page, 'Instant', { source: 'admin-dispatch' });
                    const modelConfirmed = modelSelection === true || modelSelection?.confirmed === true;
                    if (!modelConfirmed) {
                        logger.error('Admin', 'Instant model selection unconfirmed; refusing to send new chat on site default');
                        const modelDiagnostic = sanitizeModelSelectionDiagnostic(modelSelection);
                        return {
                            ok: false,
                            error: 'instant_model_selection_unconfirmed',
                            submitted: false,
                            ...(modelDiagnostic ? { model_diagnostic: modelDiagnostic } : {}),
                        };
                    }

                    const afterModelTarget = verifyChatGptNewChatTarget(page);
                    if (!afterModelTarget.ok) {
                        return { ok: false, error: afterModelTarget.error, submitted: false, submission_attempted: false, retry_automatically: false, actual_url: sanitizeDiagnosticUrl(afterModelTarget.actual_url) };
                    }

                    const userMessages = page.locator('[data-message-author-role="user"]');
                    const userCountBefore = await userMessages.count().catch(() => 0);
                    const afterCountTarget = verifyChatGptNewChatTarget(page);
                    if (!afterCountTarget.ok) {
                        return { ok: false, error: afterCountTarget.error, submitted: false, submission_attempted: false, retry_automatically: false, actual_url: sanitizeDiagnosticUrl(afterCountTarget.actual_url) };
                    }

                    const { composer, exact, aborted } = await prepareNewChatPrompt(
                        () => focusChatGptInput(page, { timeout: 15000 }),
                        prompt,
                        readChatInputText,
                        { page, verifyTarget: verifyChatGptNewChatTarget },
                    );
                    if (aborted) return aborted;
                    if (!exact) {
                        logger.warn('Admin', `composer mismatch expected=${prompt.length} actual=${(await readChatInputText(composer)).length}`);
                        return {
                        ok: false,
                        error: 'composer_text_mismatch',
                        expected_length: prompt.length,
                        actual_length: (await readChatInputText(composer)).length,
                        composer_diagnostic: await describeChatInput(page, composer),
                    };
                    }

                    const preSubmitUrl = page.url();
                    if (!isCanonicalChatGptNewChatUrl(preSubmitUrl)) {
                        return { ok: false, error: 'new_chat_navigation_mismatch', submitted: false, submission_attempted: false, retry_automatically: false, actual_url: sanitizeDiagnosticUrl(preSubmitUrl) };
                    }

                    try {
                        const submission = await submitVerifiedChatGptTurn(page, {
                            verifyTarget: verifyChatGptNewChatTarget,
                        });
                        if (!submission.ok) {
                            return { ...submission, actual_url: sanitizeDiagnosticUrl(page.url()) };
                        }
                        const deadline = Date.now() + 10000;
                        let latestUserText = '';
                        let stopVisible = false;
                        let capturedConversationId = null;
                        const urlDriftedFromCaptured = () => {
                            if (!capturedConversationId) return null;
                            const currentUrl = page.url();
                            if (conversationIdFromPageUrl(currentUrl) !== capturedConversationId) {
                                return {
                                    ok: false,
                                    submitted: null,
                                    submission_attempted: true,
                                    retry_automatically: false,
                                    error: 'conversation_navigation_mismatch',
                                    conversation_id: capturedConversationId,
                                    conversation_url: `https://chatgpt.com/c/${capturedConversationId}`,
                                    actual_url: sanitizeDiagnosticUrl(currentUrl),
                                };
                            }
                            return null;
                        };
                        while (Date.now() < deadline) {
                            // Only the post-click page URL identifies a new chat. A
                            // response event from the restored page can belong to an
                            // older conversation that ChatGPT is still loading.
                            if (!capturedConversationId) {
                                capturedConversationId = conversationIdFromPageUrl(page.url());
                            }
                            const beforeReadDrift = urlDriftedFromCaptured();
                            if (beforeReadDrift) return beforeReadDrift;
                            const count = await userMessages.count().catch(() => userCountBefore);
                            const afterCountDrift = urlDriftedFromCaptured();
                            if (afterCountDrift) return afterCountDrift;
                            if (count > userCountBefore) {
                                latestUserText = (await userMessages.last().innerText().catch(() => '')).trim();
                                const afterTextDrift = urlDriftedFromCaptured();
                                if (afterTextDrift) return afterTextDrift;
                                if (normalizeVisibleText(latestUserText) === normalizeVisibleText(prompt)) {
                                    if (!capturedConversationId) {
                                        await page.waitForTimeout(250);
                                        capturedConversationId = capturedConversationId || conversationIdFromPageUrl(page.url());
                                    }
                                    const afterWaitDrift = urlDriftedFromCaptured();
                                    if (afterWaitDrift) return afterWaitDrift;
                                    if (!capturedConversationId) continue;
                                    return {
                                        ok: true,
                                        submitted: true,
                                        conversation_id: capturedConversationId,
                                        conversation_url: capturedConversationId ? `https://chatgpt.com/c/${capturedConversationId}` : null,
                                        exact_user_turn_confirmed: true,
                                        acceptance_confirmed_by: 'dom',
                                        response_started: null,
                                        stream_status_after: null,
                                        model_selected: modelConfirmed,
                                    };
                                }
                            }

                            stopVisible = await page.locator(CHATGPT_STOP_BUTTON_SELECTOR).first().isVisible().catch(() => false);
                            const composerEmpty = !normalizeVisibleText(await readChatInputText(composer));
                            const afterUiDrift = urlDriftedFromCaptured();
                            if (afterUiDrift) return afterUiDrift;
                            if (capturedConversationId && composerEmpty && stopVisible) {
                                return {
                                    ok: true,
                                    submitted: true,
                                    conversation_id: capturedConversationId,
                                    conversation_url: `https://chatgpt.com/c/${capturedConversationId}`,
                                    exact_user_turn_confirmed: true,
                                    acceptance_confirmed_by: 'ui_new_generation',
                                    response_started: true,
                                    stream_status_after: null,
                                    model_selected: modelConfirmed,
                                };
                            }
                            await page.waitForTimeout(200);
                        }
                        // UI state can lag even when the exact turn was saved.
                        // Take bounded read-only snapshots of this new chat;
                        // a failure or mismatch stays uncertain and no send is retried.
                        const beforeCloudDrift = urlDriftedFromCaptured();
                        if (beforeCloudDrift) return beforeCloudDrift;
                        if (capturedConversationId
                            && await confirmNewUserTurnWithRetry(page, capturedConversationId, prompt, {
                                sleep: ms => page.waitForTimeout(ms),
                                log: (reason, status) => logger.warn('Admin', `New chat snapshot check: reason=${reason}${status === null ? '' : ` status=${status}`}`),
                            })) {
                            const afterCloudDrift = urlDriftedFromCaptured();
                            if (afterCloudDrift) return afterCloudDrift;
                            return {
                                ok: true, submitted: true,
                                conversation_id: capturedConversationId,
                                conversation_url: `https://chatgpt.com/c/${capturedConversationId}`,
                                exact_user_turn_confirmed: true,
                                acceptance_confirmed_by: 'cloud_exact_user_turn',
                                response_started: null, stream_status_after: null,
                                model_selected: modelConfirmed,
                            };
                        }
                        return {
                            ok: false,
                            submitted: null,
                            submission_attempted: true,
                            retry_automatically: false,
                            error: 'new_conversation_user_turn_not_confirmed',
                            conversation_id: capturedConversationId,
                            conversation_url: capturedConversationId ? `https://chatgpt.com/c/${capturedConversationId}` : null,
                            actual_url: sanitizeDiagnosticUrl(page.url()),
                        };
                    } finally {
                        // No response-body or stream listener is attached here. The
                        // dispatch path observes only the new page URL and user DOM,
                        // then leaves the assistant generation entirely alone.
                    }
                } catch (error) {
                    return { ok: false, submitted: sendAttempted ? null : false, submission_attempted: sendAttempted, retry_automatically: false, actual_url: sanitizeDiagnosticUrl(page.url()), error: 'new_conversation_submit_failed', detail: classifySubmitErrorCode(error, ERROR_DETAIL_CODES.SUBMIT_FAILED) };
                }
            };

            // POST /admin/chatgpt/stop - stop one exact active conversation without sending a replacement message
            if (method === 'POST' && pathname === '/chatgpt/stop') {
                const body = await readBody(req);
                const conversationUrl = body.conversation_url || body.conversationUrl;
                const convRef = parseChatGptConversationReference(conversationUrl);
                if (!convRef) {
                    sendApiError(res, { code: ERROR_CODES.INVALID_REQUEST_BODY, message: 'conversation_url must be an exact ChatGPT conversation URL (https://chatgpt.com/c/... or project-scoped https://chatgpt.com/g/g-p-.../c/...)' });
                    return;
                }

                const releaseControlLock = await acquireBrowserControl(res, 'chatgpt-stop', { conversation_url: conversationUrl });
                if (!releaseControlLock) return;

                try {
                    let poolContext = queueManager?.getPoolContext?.();
                    if (!poolContext) poolContext = await queueManager?.initializePool?.();
                    const page = await selectChatGptControlPage(poolContext);
                    if (!page) {
                        sendApiError(res, { code: ERROR_CODES.INTERNAL_ERROR, message: 'ChatGPT browser page unavailable' });
                        return;
                    }


                    const nav = await navigateExactChat(page, conversationUrl);
                    if (!nav.ok) {
                        sendJson(res, 503, {
                            success: false,
                            error: navigateExactChatError(nav),
                            ...(nav.gateReason ? { gate_reason: nav.gateReason } : {}),
                            ...(nav.resolutionError ? { resolution_error: nav.resolutionError } : {}),
                            ...(nav.resolutionHttp ? { resolution_http: nav.resolutionHttp } : {}),
                            actual_url: sanitizeDiagnosticUrl(nav.actualUrl || page.url()),
                            conversation_url: conversationUrl,
                        });
                        return;
                    }

                    const convId = convRef.id;
                    const attached = await attachOraclePageToActiveStream(page, conversationUrl, convId);
                    if (attached.error) {
                        sendJson(res, 409, { success: false, error: attached.error, stream_status_before: attached.state?.status || null });
                        return;
                    }
                    if (!attached.state?.status && !attached.stopVisible) {
                        sendJson(res, 503, { success: false, error: 'stream_status_unavailable', stream_http: attached.state?.http || null });
                        return;
                    }
                    if (attached.state?.status !== 'IS_STREAMING' && !attached.stopVisible) {
                        sendJson(res, 200, {
                            success: true,
                            already_idle: true,
                            conversation_url: conversationUrl,
                            stream_status_after: attached.state?.status || null,
                        });
                        return;
                    }
                    if (!attached.stopVisible) {
                        sendJson(res, 409, { success: false, error: 'active_stream_not_attached', stream_status_before: attached.state?.status || null });
                        return;
                    }

                    const stopClick = await clickVerifiedChatGptControl(page, page.locator(CHATGPT_STOP_BUTTON_SELECTOR).first());
                    if (stopClick?.aborted) {
                        sendJson(res, 409, { success: false, ...stopClick.result });
                        return;
                    }
                    const stopped = await waitForStoppedStream(page, convId);
                    if (!stopped.stopped) {
                        sendJson(res, 409, {
                            success: false,
                            error: 'stop_not_confirmed',
                            stream_status_after: stopped.state?.status || null,
                            stop_ui: stopped.ui || null,
                        });
                        return;
                    }

                    logger.info('Admin', `Stopped exact ChatGPT conversation: ${convId}`);
                    sendJson(res, 200, {
                        success: true,
                        already_idle: false,
                        conversation_url: conversationUrl,
                        stream_status_after: stopped.state?.status || null,
                    });
                    return;
                } finally {
                    releaseControlLock();
                }
            }

            // POST /admin/chatgpt/steer - bypass the generation queue to interrupt and steer an active stream
            if (method === 'POST' && pathname === '/chatgpt/steer') {
                const body = await readBody(req);
                const conversationUrl = body.conversation_url || body.conversationUrl;
                const prompt = typeof body.prompt === 'string' ? body.prompt : '';
                const convRef = parseChatGptConversationReference(conversationUrl);
                if (!convRef || !prompt.trim()) {
                    sendApiError(res, { code: ERROR_CODES.INVALID_REQUEST_BODY, message: 'prompt and an exact conversation_url (https://chatgpt.com/c/... or project-scoped https://chatgpt.com/g/g-p-.../c/...) are required' });
                    return;
                }

                const releaseControlLock = await acquireBrowserControl(res, 'chatgpt-steer', { active: null });
                if (!releaseControlLock) return;
                try {

                let poolContext = queueManager?.getPoolContext?.();
                if (!poolContext) poolContext = await queueManager?.initializePool?.();
                const page = await selectChatGptControlPage(poolContext);
                if (!page) {
                    sendApiError(res, { code: ERROR_CODES.INTERNAL_ERROR, message: 'ChatGPT browser page unavailable' });
                    return;
                }

                const nav = await navigateExactChat(page, conversationUrl);
                if (!nav.ok) {
                    sendJson(res, 503, {
                        success: false,
                        active: false,
                        error: navigateExactChatError(nav),
                        ...(nav.gateReason ? { gate_reason: nav.gateReason } : {}),
                        ...(nav.resolutionError ? { resolution_error: nav.resolutionError } : {}),
                        ...(nav.resolutionHttp ? { resolution_http: nav.resolutionHttp } : {}),
                        actual_url: sanitizeDiagnosticUrl(nav.actualUrl || page.url()),
                    });
                    return;
                }

                const convId = convRef.id;
                const attached = await attachOraclePageToActiveStream(page, conversationUrl, convId);
                if (attached.error) {
                    sendJson(res, 409, { success: false, active: true, error: attached.error, stream_status: attached.state?.status || null });
                    return;
                }
                if (!attached.state?.status && !attached.stopVisible) {
                    sendJson(res, 503, { success: false, active: null, error: 'stream_status_unavailable', stream_http: attached.state?.http || null });
                    return;
                }
                if (attached.state?.status !== 'IS_STREAMING' && !attached.stopVisible) {
                    sendJson(res, 200, { success: false, active: false, stream_status: attached.state?.status || null });
                    return;
                }
                if (!attached.stopVisible) {
                    sendJson(res, 409, { success: false, active: true, error: 'active_stream_not_attached', stream_status: attached.state?.status || null });
                    return;
                }

                const assistantMessages = page.locator('[data-message-author-role="assistant"]');

                // Cross-browser steering is intentionally Stop -> paste -> Send. A normal Send
                // while a stale page only knows cloud IS_STREAMING can create a transcript turn
                // without interrupting the generation the user is actually watching.
                const stopButton = page.locator(CHATGPT_STOP_BUTTON_SELECTOR).first();
                const stopClick = await clickVerifiedChatGptControl(page, stopButton);
                if (stopClick?.aborted) {
                    sendJson(res, 409, { success: false, active: true, ...stopClick.result });
                    return;
                }
                const stopped = await waitForStoppedStream(page, convId);
                if (!stopped.stopped) {
                    sendJson(res, 409, { success: false, active: true, error: 'stop_not_confirmed', stream_status_after_stop: stopped.state?.status || null, stop_ui: stopped.ui || null });
                    return;
                }

                // The active-stream special case ends here. From this point onward use the
                // same exact-send function as a normal stopped/idle conversation.
                const sent = await sendExactTurn(page, conversationUrl, convId, prompt);
                if (!sent.ok) {
                    sendJson(res, sent.submitted ? 502 : 409, {
                        success: false,
                        active: false,
                        ...sent,
                        conversation_url: conversationUrl,
                    });
                    return;
                }

                logger.info('Admin', `Steered active ChatGPT conversation (stop-then-exact-send): ${convId}`);
                sendJson(res, 200, {
                    success: true,
                    active: true,
                    submitted: true,
                    mode: 'stop_then_send',
                    conversation_url: conversationUrl,
                    stream_status_before: attached.state?.status || null,
                    stream_status_after: sent.stream_status_after || null,
                    exact_user_turn_confirmed: true,
                    response_started: null,
                    stop_click_forced: !!stopClick.forced,
                });
                return;
                } finally {
                    releaseControlLock();
                }
            }

            // POST /admin/chatgpt/dispatch - submit a new or exact existing turn,
            // confirm the user turn, and return without waiting for the assistant.
            if (method === 'POST' && pathname === '/chatgpt/dispatch') {
                const body = await readBody(req);
                const allowed = new Set(['prompt', 'model', 'conversation_url', 'conversationUrl', 'spawner', 'task', 'metadata']);
                const unsupported = Object.keys(body).filter(key => !allowed.has(key));
                if (unsupported.length) {
                    sendJson(res, 400, { success: false, submitted: false, error: 'unsupported_send_options', fields: unsupported });
                    return;
                }
                const hasConversation = Object.hasOwn(body, 'conversation_url') || Object.hasOwn(body, 'conversationUrl');
                const requestedConversationUrl = body.conversation_url ?? body.conversationUrl;
                const prompt = typeof body.prompt === 'string' ? body.prompt : '';
                const convRef = parseChatGptConversationReference(requestedConversationUrl);
                if ((hasConversation && !convRef) || !prompt.trim()) {
                    sendJson(res, 400, { success: false, submitted: false, error: 'invalid_send_target_or_prompt' });
                    return;
                }

                if (body.model !== undefined && (body.model !== 'gpt-instant' || convRef)) {
                    sendJson(res, 400, { success: false, submitted: false, error: 'new_chat_model_must_be_gpt_instant' });
                    return;
                }
                try {
                    const releaseControlLock = await acquireBrowserControl(res, 'chatgpt-dispatch', { submitted: false, retry_automatically: false });
                    if (!releaseControlLock) return;
                    try {
                        let poolContext = queueManager?.getPoolContext?.();
                        if (!poolContext) poolContext = await queueManager?.initializePool?.();
                        const page = await selectChatGptControlPage(poolContext);
                        if (!page) {
                            sendApiError(res, { code: ERROR_CODES.INTERNAL_ERROR, message: 'ChatGPT browser page unavailable' });
                            return;
                        }

                        const spawnerHint = firstText(body.spawner, body.metadata?.spawner);
                        const taskHint = firstText(body.task, body.metadata?.task, body.metadata?.task_description);
                        const isNewConversation = !convRef;
                        let conversationUrl = convRef?.url || requestedConversationUrl || null;
                        let convId = convRef?.id || null;
                        let attached = { state: null, stopVisible: false };
                        let wasActive = false;
                        let mode = isNewConversation ? 'create' : 'dispatch';
                        let sent = null;

                        if (isNewConversation) {
                            sent = await sendNewTurn(page, prompt, { model: body.model });
                            if (!sent.ok || !sent.conversation_id) {
                                // A post-click URL identifies a conversation, not proof that
                                // the turn was accepted. Expose it for inspection without retry.
                                const observedId = sent.conversation_id || (sendAttempted ? conversationIdFromPageUrl(sent.actual_url || page.url()) : null);
                                if (sendAttempted && observedId) {
                                    sent.conversation_id = observedId;
                                    sent.conversation_url = `https://chatgpt.com/c/${observedId}`;
                                    recentDispatchObservations.set(observedId, { time: Date.now(), confirmed: false });
                                }
                                logger.warn('Admin', `New ChatGPT dispatch failed during submission (${sent.error || 'conversation ID unavailable'})`);
                                sendJson(res, sent.submitted ? 502 : 503, {
                                    success: false,
                                    submitted: sent.submitted ?? (sendAttempted ? null : false),
                                    detached: false,
                                    ...sent,
                                });
                                return;
                            }
                            convId = sent.conversation_id;
                            conversationUrl = sent.conversation_url;
                            recentDispatchDomReadUntil.set(convId, Date.now() + recentDispatchDomReadTtlMs);
                            recentDispatchObservations.set(convId, { time: Date.now(), confirmed: true });
                        } else {

                            const nav = await navigateExactChat(page, conversationUrl);
                            if (!nav.ok) {
                                logger.warn('Admin', `Exact ChatGPT dispatch composer unavailable: ${convId} (${nav.lastError?.message || nav.error || 'unknown'})`);
                                sendJson(res, 503, {
                                    success: false,
                                    submitted: false,
                                    detached: false,
                                    error: navigateExactChatError(nav),
                            ...(nav.gateReason ? { gate_reason: nav.gateReason } : {}),
                            ...(nav.resolutionError ? { resolution_error: nav.resolutionError } : {}),
                            ...(nav.resolutionHttp ? { resolution_http: nav.resolutionHttp } : {}),
                                    actual_url: sanitizeDiagnosticUrl(nav.actualUrl || page.url()),
                                    conversation_url: conversationUrl,
                                });
                                return;
                            }

                            attached = await attachOraclePageToActiveStream(page, conversationUrl, convId);
                            if (attached.error) {
                                sendJson(res, 409, { success: false, submitted: false, detached: false, active_before: true, error: attached.error, stream_status_before: attached.state?.status || null });
                                return;
                            }
                            if (!attached.state?.status && !attached.stopVisible) {
                                sendJson(res, 503, { success: false, submitted: false, detached: false, error: 'stream_status_unavailable', stream_http: attached.state?.http || null });
                                return;
                            }

                            wasActive = attached.state?.status === 'IS_STREAMING' || attached.stopVisible;
                            const assistantMessages = page.locator('[data-message-author-role="assistant"]');

                            if (wasActive) {
                                if (!attached.stopVisible) {
                                    sendJson(res, 409, {
                                        success: false,
                                        submitted: false,
                                        detached: false,
                                        active_before: true,
                                        error: 'active_stream_not_attached',
                                        stream_status_before: attached.state?.status || null,
                                    });
                                    return;
                                }
                                mode = 'interrupt';
                                const stopClick = await clickVerifiedChatGptControl(page, page.locator(CHATGPT_STOP_BUTTON_SELECTOR).first());
                                if (stopClick?.aborted) {
                                    sendJson(res, 409, { success: false, submitted: false, detached: false, active_before: true, ...stopClick.result });
                                    return;
                                }
                                const stopped = await waitForStoppedStream(page, convId);
                                if (!stopped.stopped) {
                                    sendJson(res, 409, {
                                        success: false,
                                        submitted: false,
                                        detached: false,
                                        active_before: true,
                                        error: 'stop_not_confirmed',
                                        stream_status_after_stop: stopped.state?.status || null,
                                        stop_ui: stopped.ui || null,
                                    });
                                    return;
                                }
                            }

                            sent = await sendExactTurn(page, conversationUrl, convId, prompt);
                            if (!sent.ok) {
                                logger.warn('Admin', `Exact ChatGPT dispatch failed after navigation/stop: ${convId} (${sent.error || 'unknown'})`);
                                sendJson(res, sent.submitted ? 502 : 409, {
                                    success: false,
                                    submitted: sent.submitted ?? (sendAttempted ? null : false),
                                    detached: false,
                                    active_before: wasActive,
                                    ...sent,
                                    conversation_url: conversationUrl,
                                    actual_url: sanitizeDiagnosticUrl(page.url()),
                                });
                                return;
                            }
                        }

                        // New-chat dispatches are worker launches even when a caller does
                        // not supply optional attribution. Exact existing-chat sends remain
                        // out of the worker registry unless explicitly attributed.
                        if (isNewConversation || spawnerHint || taskHint) {
                            recordWorkerSpawn({
                                conversationId: convId,
                                url: conversationUrl,
                                spawner: spawnerHint || 'unknown',
                                task: taskHint || (isNewConversation ? prompt.slice(0, 200) : ''),
                                model: body.model,
                                prompt,
                            });
                        }

                        logger.info('Admin', `Dispatched prompt to ChatGPT (${mode}); browser handoff complete: ${convId}`);
                        sendJson(res, 200, {
                            success: true,
                            submitted: true,
                            detached: true,
                            completion_polling: false,
                            browser_lane_released: 'after_submission',
                            active_before: wasActive,
                            mode,
                            conversation_id: convId,
                            conversation_url: conversationUrl,
                            stream_status_before: attached.state?.status || null,
                            stream_status_after: sent.stream_status_after || null,
                            exact_user_turn_confirmed: !!sent.exact_user_turn_confirmed,
                            acceptance_confirmed_by: sent.acceptance_confirmed_by || null,
                            response_started: sent.response_started,
                            model_selected: sent.model_selected ?? null,

                        });
                    } finally { releaseControlLock(); }
                } catch (error) {
                    logger.error('Admin', 'ChatGPT dispatch failed', { error: error?.message || String(error) });
                    if (!res.writableEnded) {
                        sendJson(res, error?.status || 500, {
                            success: false,
                            submitted: false,
                            detached: false,
                            error: error?.message || 'chatgpt_dispatch_failed',
                            submitted: sendAttempted ? null : false,
                            submission_attempted: sendAttempted,
                            retry_automatically: false,
                        });
                    }
                }
                return;
            }

            // ==================== Request History ====================

            // GET /admin/chatgpt/conversations - List Recent ChatGPT session
            if (method === 'GET' && pathname === '/chatgpt/conversations') {
                const url = new URL(req.url, `http://${req.headers.host}`);
                const offset = parseInt(url.searchParams.get('offset') || '0', 10);
                const limit = parseInt(url.searchParams.get('limit') || '28', 10);
                const includeStatus = url.searchParams.get('include_status') === '1';
                const includeLastMessage = url.searchParams.get('include_last_message') === '1';

                let poolContext = queueManager?.getPoolContext?.();
                if (!poolContext) poolContext = await queueManager?.initializePool?.();
                const page = await selectChatGptControlPage(poolContext);
                if (!page) {
                    sendApiError(res, { code: ERROR_CODES.INTERNAL_ERROR, message: 'ChatGPT browser page unavailable' });
                    return;
                }

                const result = await page.evaluate(async ({ offset: o, limit: l, includeStatus, includeLastMessage }) => {
                    try {
                        let headers = {};
                        try {
                            const sessionRes = await fetch('/api/auth/session', { credentials: 'include', cache: 'no-store' });
                            if (sessionRes.ok) {
                                const session = await sessionRes.json();
                                if (session?.accessToken) headers = { Authorization: `Bearer ${session.accessToken}` };
                            }
                        } catch { }
                        const res = await fetch(`https://chatgpt.com/backend-api/conversations?offset=${o}&limit=${l}&order=updated`, { credentials: 'include', headers });
                        if (!res?.ok) return { error: `api failed: ${res?.status || 'unknown'}` };
                        const data = await res.json();
                        const items = (data.items || []).map(c => ({
                            id: c.id,
                            title: c.title,
                            // Expose project membership so sorters can skip
                            // already-sorted chats (2026-08-30). Upstream field
                            // is gizmo_id; null means unfiled.
                            project_id: c.gizmo_id || null,
                            is_archived: c.is_archived === true,
                            create_time: c.create_time,
                            update_time: c.update_time,
                            model: c.model || null
                        }));

                        const visibleMessage = (msg) => {
                            if (!msg?.content) return null;
                            const role = msg.author?.role;
                            if (role !== 'user' && role !== 'assistant') return null;
                            if (role === 'assistant' && ['analysis', 'thinking'].includes(msg.channel)) return null;
                            const type = msg.content.content_type;
                            if (type !== 'text' && type !== 'multimodal_text' && type !== 'image_asset_pointer') return null;
                            const parts = Array.isArray(msg.content.parts) ? msg.content.parts : [];
                            const text = parts.map(part => typeof part === 'string' ? part : (typeof part?.text === 'string' ? part.text : '')).join('').trim();
                            const hasImage = type === 'image_asset_pointer' || parts.some(part => part && typeof part === 'object' && part.asset_pointer);
                            if (!text && !hasImage) return null;
                            return { role, text: text || '[image]', create_time: msg.create_time || null };
                        };

                        await Promise.all(items.map(async item => {
                            if (includeStatus) {
                                try {
                                    const sr = await fetch(`https://chatgpt.com/backend-api/conversation/${item.id}/stream_status`, { credentials: 'include', headers });
                                    if (sr.ok) item.stream_status = (await sr.json())?.status || null;
                                    else item.stream_status = `HTTP_${sr.status}`;
                                } catch { item.stream_status = null; }
                            }
                            if (includeLastMessage) {
                                try {
                                    const cr = await fetch(`https://chatgpt.com/backend-api/conversation/${item.id}`, { credentials: 'include', headers });
                                    if (!cr.ok) return;
                                    const conv = await cr.json();
                                    const visible = Object.values(conv.mapping || {}).map(n => visibleMessage(n?.message)).filter(Boolean);
                                    visible.sort((a, b) => (a.create_time || 0) - (b.create_time || 0));
                                    const last = visible.at(-1);
                                    item.message_count = visible.length;
                                    item.turn_count = visible.filter(m => m.role === 'user').length;
                                    if (last) {
                                        item.last_message_role = last.role;
                                        item.last_message_time = last.create_time ? new Date(last.create_time * 1000).toISOString() : null;
                                        item.last_message_preview = last.text.slice(0, 240);
                                    }
                                } catch { }
                            }
                        }));

                        return { items };
                    } catch (e) { return { error: e.message }; }
                }, { offset, limit, includeStatus, includeLastMessage });

                if (result.error) {
                    sendApiError(res, { code: ERROR_CODES.INTERNAL_ERROR, message: result.error });
                } else {
                    // The upstream recent list can lag a new dispatch. Surface
                    // bounded local observations with their confirmation status on the
                    // first page without hiding upstream entries or claiming send.
                    const now = Date.now();
                    for (const [id, observed] of recentDispatchObservations) {
                        if (now - observed.time > recentDispatchDomReadTtlMs) recentDispatchObservations.delete(id);
                    }
                    if (offset === 0) {
                        const present = new Set(result.items.map(item => item.id));
                        const observed = [...recentDispatchObservations].filter(([id]) => !present.has(id))
                            .map(([id, observation]) => ({ id, title: null, conversation_url: `https://chatgpt.com/c/${id}`,
                                update_time: new Date(observation.time).toISOString(), submission_confirmed: observation.confirmed, source: 'local_dispatch_observation' }));
                        result.items = [...observed, ...result.items];
                        result.local_observations_added = observed.length;
                    }
                    sendJson(res, 200, result);
                }
                return;
            }

            // GET /admin/chatgpt/search - Search ChatGPT conversation content
            if (method === 'GET' && pathname === '/chatgpt/search') {
                const url = new URL(req.url, `http://${req.headers.host}`);
                const query = (url.searchParams.get('q') || url.searchParams.get('query') || '').trim();
                const cursor = (url.searchParams.get('c') || url.searchParams.get('cursor') || '').trim();
                if (!query) {
                    sendJson(res, 400, { error: 'q is required' });
                    return;
                }

                let poolContext = queueManager?.getPoolContext?.();
                if (!poolContext) poolContext = await queueManager?.initializePool?.();
                const page = await selectChatGptControlPage(poolContext);
                if (!page) {
                    sendApiError(res, { code: ERROR_CODES.INTERNAL_ERROR, message: 'ChatGPT browser page unavailable' });
                    return;
                }

                const result = await page.evaluate(async ({ query: q, cursor: c }) => {
                    try {
                        let headers = {};
                        try {
                            const sessionRes = await fetch('/api/auth/session', { credentials: 'include', cache: 'no-store' });
                            if (sessionRes.ok) {
                                const session = await sessionRes.json();
                                if (session?.accessToken) headers = { Authorization: `Bearer ${session.accessToken}` };
                            }
                        } catch { }
                        const searchUrl = new URL('https://chatgpt.com/backend-api/conversations/search');
                        searchUrl.searchParams.set('query', q);
                        if (c) searchUrl.searchParams.set('cursor', c);

                        const res = await fetch(searchUrl.toString(), { credentials: 'include', headers });
                        if (!res?.ok) return { error: `api failed: ${res?.status || 'unknown'}` };
                        return await res.json();
                    } catch (e) { return { error: e.message }; }
                }, { query, cursor });

                if (result.error) {
                    sendApiError(res, { code: ERROR_CODES.INTERNAL_ERROR, message: result.error });
                } else {
                    sendJson(res, 200, result);
                }
                return;
            }

            // GET /admin/chatgpt/conversation?conversation=<exact id> or
            // GET /admin/chatgpt/conversation/:id - Get a full history of the given session
            // GET /admin/chatgpt/file/<file_id> - fetch one ChatGPT-hosted file (image
            // replies) through the logged-in page and stream the bytes back. One request,
            // on demand, never a poll. The download URL is cookie-gated on chatgpt.com,
            // so it can only be read from inside the browser session.
            const fileMatch = pathname.match(/^\/chatgpt\/file\/(file[_-][A-Za-z0-9_-]+)$/);
            if (method === 'GET' && fileMatch) {
                const fileId = fileMatch[1];
                let filePool = queueManager?.getPoolContext?.();
                if (!filePool) filePool = await queueManager?.initializePool?.();
                const filePage = await selectChatGptControlPage(filePool);
                if (!filePage) {
                    sendApiError(res, { code: ERROR_CODES.INTERNAL_ERROR, message: 'ChatGPT browser page unavailable' });
                    return;
                }
                let file;
                try {
                    file = await filePage.evaluate(async (id) => {
                        // Same auth as the conversation reader: the files API wants the
                        // session bearer, cookies alone answer 403.
                        let headers = {};
                        try {
                            const sessionRes = await fetch('/api/auth/session', { credentials: 'include', cache: 'no-store' });
                            if (sessionRes.ok) {
                                const session = await sessionRes.json();
                                if (session?.accessToken) headers = { Authorization: `Bearer ${session.accessToken}` };
                            }
                        } catch { }
                        const meta = await fetch(`/backend-api/files/download/${id}`, { credentials: 'include', headers });
                        if (!meta.ok) return JSON.stringify({ error: `download lookup failed: ${meta.status}` });
                        const info = await meta.json();
                        const url = info?.download_url;
                        if (!url) return JSON.stringify({ error: 'no download_url for file' });
                        let r = await fetch(url, { credentials: 'include', headers });
                        if (!r.ok && r.status !== 404) r = await fetch(url, { credentials: 'include' });
                        if (!r.ok) return JSON.stringify({ error: `download failed: ${r.status}` });
                        const blob = await r.blob();
                        // Return one primitive string: Playwright cannot serialize page-realm
                        // objects out of the Firefox (camoufox) page ("Permission denied to access
                        // property constructor"), and FileReader yields base64 without huge apply().
                        const dataUrl = await new Promise((resolve, reject) => {
                            const reader = new FileReader();
                            reader.onload = () => resolve(String(reader.result || ''));
                            reader.onerror = () => reject(reader.error || new Error('read failed'));
                            reader.readAsDataURL(blob);
                        });
                        const comma = dataUrl.indexOf(',');
                        return JSON.stringify({ content_type: String(blob.type || r.headers.get('content-type') || 'application/octet-stream'), size: blob.size, file_name: info && info.file_name ? String(info.file_name) : null, base64: comma >= 0 ? dataUrl.slice(comma + 1) : '' });
                    }, fileId);
                    file = typeof file === 'string' ? JSON.parse(file) : file;
                } catch (e) {
                    file = { error: e?.message || String(e) };
                }
                if (!file || file.error) {
                    sendApiError(res, { code: ERROR_CODES.INTERNAL_ERROR, message: file?.error || 'file fetch failed' });
                    return;
                }
                const bytes = Buffer.from(file.base64, 'base64');
                res.writeHead(200, { 'Content-Type': file.content_type, 'Content-Length': bytes.length, 'X-File-Name': encodeURIComponent(file.file_name || fileId) });
                res.end(bytes);
                return;
            }

            const convDetailMatch = pathname.match(/^\/chatgpt\/conversation\/([0-9a-f-]+)$/);
            let convDetailId = convDetailMatch?.[1] || null;
            if (method === 'GET' && pathname === '/chatgpt/conversation') {
                const url = new URL(req.url, `http://${req.headers.host}`);
                const requestedId = (url.searchParams.get('conversation') || '').trim();
                if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestedId)) {
                    sendApiError(res, { code: ERROR_CODES.INVALID_REQUEST_BODY, message: 'conversation must be an exact ChatGPT conversation ID' });
                    return;
                }
                convDetailId = requestedId.toLowerCase();
            }
            if (method === 'GET' && convDetailId) {
                const convId = convDetailId;

                let poolContext = queueManager?.getPoolContext?.();
                if (!poolContext) poolContext = await queueManager?.initializePool?.();
                const page = await selectChatGptControlPage(poolContext);
                if (!page) {
                    sendApiError(res, { code: ERROR_CODES.INTERNAL_ERROR, message: 'ChatGPT browser page unavailable' });
                    return;
                }

                const domReadUntil = recentDispatchDomReadUntil.get(convId) || 0;
                if (domReadUntil > Date.now()) {
                    const domResult = await readCurrentChatGptDomTranscript(page, convId);
                    if (domResult?.messages?.length) {
                        sendJson(res, 200, domResult);
                        return;
                    }
                } else if (domReadUntil) {
                    recentDispatchDomReadUntil.delete(convId);
                }

                let result;
                    try {
                        result = await page.evaluate(async ({ id, mapperSrc }) => {
                        const mapConversationMessages = new Function(`return (${mapperSrc})`)();
                    try {
                        let headers = {};
                        try {
                            const sessionRes = await fetch('/api/auth/session', { credentials: 'include', cache: 'no-store' });
                            if (sessionRes.ok) {
                                const session = await sessionRes.json();
                                if (session?.accessToken) headers = { Authorization: `Bearer ${session.accessToken}` };
                            }
                        } catch { }
                        const res = await fetch(`https://chatgpt.com/backend-api/conversation/${id}`, {
                            credentials: 'include',
                            headers,
                        });
                        if (!res.ok) {
                            let retryAfterMs = null;
                            if (res.status === 429) {
                                const retryAfter = res.headers.get('retry-after');
                                if (retryAfter) {
                                    const seconds = Number(retryAfter);
                                    if (Number.isFinite(seconds)) retryAfterMs = Math.max(0, seconds * 1000);
                                    else {
                                        const at = Date.parse(retryAfter);
                                        if (Number.isFinite(at)) retryAfterMs = Math.max(0, at - Date.now());
                                    }
                                }
                            }
                            return { error: `api failed: ${res.status}`, retry_after_ms: retryAfterMs };
                        }
                        const data = await res.json();

                        const messages = mapConversationMessages(data.mapping || {});
                        // Resolve image parts to downloadable URLs, once, on demand (never a poll).
                        let imageBudget = 8;
                        for (const m of messages) {
                            for (const im of (m.images || [])) {
                                if (imageBudget <= 0 || !im.file_id) { im.download_url = null; continue; }
                                imageBudget -= 1;
                                try {
                                    const fr = await fetch(`https://chatgpt.com/backend-api/files/download/${im.file_id}`, { credentials: 'include', headers });
                                    im.download_url = fr.ok ? ((await fr.json())?.download_url || null) : null;
                                } catch { im.download_url = null; }
                            }
                        }

                        let stream_status = null;
                        try {
                            const sr = await fetch(`https://chatgpt.com/backend-api/conversation/${id}/stream_status`, { credentials: 'include', headers });
                            stream_status = sr.ok ? ((await sr.json())?.status || null) : `HTTP_${sr.status}`;
                        } catch { }

                        return {
                            id: data.id || id,
                            title: data.title,
                            create_time: data.create_time || null,
                            update_time: data.update_time || null,
                            is_archived: data.is_archived === true,
                            project_id: data.gizmo_id || null,
                            stream_status,
                            messages,
                        };
                    } catch (e) { return { error: e.message }; }
                        }, { id: convId, mapperSrc: mapConversationMessages.toString() });
                    } catch (e) {
                        result = { error: e.message };
                    }
                if (result.error) {
                    sendApiError(res, { code: ERROR_CODES.INTERNAL_ERROR, message: result.error });
                } else {
                    sendJson(res, 200, result);
                }
                return;
            }

            // DELETE /admin/chatgpt/conversation - Delete only ChatGPT cloud session
            if (method === 'DELETE' && pathname === '/chatgpt/conversation') {
                const body = await readBody(req);
                const urls = Array.isArray(body.conversation_urls)
                    ? body.conversation_urls
                    : Array.isArray(body.conversationUrls)
                        ? body.conversationUrls
                        : [body.conversation_url || body.conversationUrl].filter(Boolean);

                if (urls.length === 0) {
                    sendApiError(res, {
                        code: ERROR_CODES.INVALID_REQUEST_BODY,
                        message: 'conversation_url or conversation_urls is required'
                    });
                    return;
                }

                const cloud = await deleteCloudConversations(
                    urls.map((conversationUrl, index) => ({
                        id: `manual-${index}`,
                        conversationUrl
                    })),
                    queueManager
                );
                sendJson(res, 200, { success: cloud.failed === 0, cloud });
                return;
            }

            // Shared helper for the management operations below. They only issue
            // authenticated backend-api fetches inside the already-logged-in page;
            // they never navigate and never touch the DOM, so they must not take
            // the browser control lock and can run while a generation streams.
            const getManagementPage = async () => {
                let poolContext = queueManager?.getPoolContext?.();
                if (!poolContext) poolContext = await queueManager?.initializePool?.();
                return await selectChatGptControlPage(poolContext);
            };

            // Verified live: ChatGPT web projects are "snorlax" gizmos with g-p-*
            // ids, surfaced as https://chatgpt.com/g/<g-p-id>[-slug] URLs.
            const PROJECT_ID_RE = /^g-p-[0-9a-z]+$/i;
            const PROJECT_URL_RE = /^https:\/\/chatgpt\.com\/g\/(g-p-[0-9a-z]+)/i;

            // Accept an exact conversation UUID, an exact /c/ URL, or the
            // project-scoped /g/<g-p-id>[-slug]/c/<id> URL form. Titles and
            // fuzzy references are rejected: every mutating operation in this
            // family must target exactly one known conversation.
            const parseExactConversationRef = (value) => {
                const reference = parseChatGptConversationReference(value);
                if (!reference) return null;
                return { id: reference.id, url: reference.url };
            };

            const parseExactProjectRef = (value) => {
                const raw = typeof value === 'string' ? value.trim() : '';
                if (!raw) return null;
                if (PROJECT_ID_RE.test(raw)) return raw;
                const match = raw.match(PROJECT_URL_RE);
                if (match) return match[1];
                return null;
            };

            // POST /admin/chatgpt/rename - rename one exact conversation
            if (method === 'POST' && pathname === '/chatgpt/rename') {
                const body = await readBody(req);
                const ref = parseExactConversationRef(body.conversation_url || body.conversationUrl || body.conversation);
                const title = typeof body.title === 'string' ? body.title.trim() : '';
                if (!ref) {
                    sendApiError(res, { code: ERROR_CODES.INVALID_REQUEST_BODY, message: 'conversation must be an exact ChatGPT conversation ID, an exact https://chatgpt.com/c/... URL, or an exact project-scoped https://chatgpt.com/g/g-p-.../c/... URL; titles are not accepted' });
                    return;
                }
                if (!title) {
                    sendApiError(res, { code: ERROR_CODES.INVALID_REQUEST_BODY, message: 'title is required' });
                    return;
                }
                const page = await getManagementPage();
                if (!page) {
                    sendApiError(res, { code: ERROR_CODES.INTERNAL_ERROR, message: 'ChatGPT browser page unavailable' });
                    return;
                }
                const result = await renameChatGptConversation(page, ref.id, title);
                if (!result.success) {
                    sendJson(res, 502, { success: false, conversation_url: ref.url, error: result.error });
                    return;
                }
                logger.info('Admin', `Renamed exact ChatGPT conversation: ${ref.id} -> "${title}"`);
                sendJson(res, 200, {
                    success: true,
                    conversation_url: ref.url,
                    conversation_id: ref.id,
                    title: result.title,
                    verified: result.verified !== false,
                    is_archived: result.isArchived
                });
                return;
            }

            // POST /admin/chatgpt/archive - archive or restore one exact conversation
            if (method === 'POST' && pathname === '/chatgpt/archive') {
                const body = await readBody(req);
                const ref = parseExactConversationRef(body.conversation_url || body.conversationUrl || body.conversation);
                const archived = body.archived === true || body.archive === true;
                const unarchive = body.archived === false || body.unarchive === true;
                if (!ref) {
                    sendApiError(res, { code: ERROR_CODES.INVALID_REQUEST_BODY, message: 'conversation must be an exact ChatGPT conversation ID, an exact https://chatgpt.com/c/... URL, or an exact project-scoped https://chatgpt.com/g/g-p-.../c/... URL; titles are not accepted' });
                    return;
                }
                if (!archived && !unarchive) {
                    sendApiError(res, { code: ERROR_CODES.INVALID_REQUEST_BODY, message: 'archived=true or archived=false is required' });
                    return;
                }
                const targetState = archived === true;
                const page = await getManagementPage();
                if (!page) {
                    sendApiError(res, { code: ERROR_CODES.INTERNAL_ERROR, message: 'ChatGPT browser page unavailable' });
                    return;
                }
                const result = await setChatGptConversationArchived(page, ref.id, targetState);
                if (!result.success) {
                    sendJson(res, 502, { success: false, conversation_url: ref.url, error: result.error });
                    return;
                }
                logger.info('Admin', `${targetState ? 'Archived' : 'Restored'} exact ChatGPT conversation: ${ref.id}`);
                sendJson(res, 200, {
                    success: true,
                    conversation_url: ref.url,
                    conversation_id: ref.id,
                    title: result.title,
                    verified: result.verified !== false,
                    is_archived: result.isArchived
                });
                return;
            }

            // GET /admin/chatgpt/projects - list ChatGPT projects
            if (method === 'GET' && pathname === '/chatgpt/projects') {
                const url = new URL(req.url, `http://${req.headers.host}`);
                // Verified live: the upstream gizmo endpoints reject limit > 50.
                const limit = Math.max(1, Math.min(parseInt(url.searchParams.get('limit') || '50', 10) || 50, 50));
                const page = await getManagementPage();
                if (!page) {
                    sendApiError(res, { code: ERROR_CODES.INTERNAL_ERROR, message: 'ChatGPT browser page unavailable' });
                    return;
                }
                const result = await listChatGptProjects(page, { limit });
                if (!result.success) {
                    sendJson(res, 502, { success: false, error: result.error });
                    return;
                }
                sendJson(res, 200, {
                    success: true,
                    projects: result.projects.map(project => ({
                        ...project,
                        url: `https://chatgpt.com/g/${project.id}`
                    }))
                });
                return;
            }

            // GET /admin/chatgpt/projects/:id/conversations - list conversations in one project
            const projectConversationsMatch = pathname.match(/^\/chatgpt\/projects\/([^/]+)\/conversations$/);
            if (method === 'GET' && projectConversationsMatch) {
                const projectId = parseExactProjectRef(decodeURIComponent(projectConversationsMatch[1]));
                if (!projectId) {
                    sendApiError(res, { code: ERROR_CODES.INVALID_REQUEST_BODY, message: 'project must be an exact ChatGPT project ID (g-p-...) or exact https://chatgpt.com/g/g-p-... URL' });
                    return;
                }
                const url = new URL(req.url, `http://${req.headers.host}`);
                // Verified live: the upstream gizmo endpoints reject limit > 50.
                const limit = Math.max(1, Math.min(parseInt(url.searchParams.get('limit') || '28', 10) || 28, 50));
                const page = await getManagementPage();
                if (!page) {
                    sendApiError(res, { code: ERROR_CODES.INTERNAL_ERROR, message: 'ChatGPT browser page unavailable' });
                    return;
                }
                const result = await listChatGptProjectConversations(page, projectId, { limit });
                if (!result.success) {
                    sendJson(res, 502, { success: false, project_id: projectId, error: result.error });
                    return;
                }
                sendJson(res, 200, {
                    success: true,
                    project_id: projectId,
                    conversations: result.conversations.map(conversation => ({
                        ...conversation,
                        url: `https://chatgpt.com/c/${conversation.id}`
                    }))
                });
                return;
            }

            // POST /admin/chatgpt/projects - create a new ChatGPT project by name
            if (method === 'POST' && pathname === '/chatgpt/projects') {
                const body = await readBody(req);
                const name = typeof body.name === 'string' ? body.name.trim() : '';
                const instructions = typeof body.instructions === 'string' ? body.instructions : '';
                if (!name) {
                    sendApiError(res, { code: ERROR_CODES.INVALID_REQUEST_BODY, message: 'name is required' });
                    return;
                }
                const page = await getManagementPage();
                if (!page) {
                    sendApiError(res, { code: ERROR_CODES.INTERNAL_ERROR, message: 'ChatGPT browser page unavailable' });
                    return;
                }
                const result = await createChatGptProject(page, name, { instructions });
                if (!result.success) {
                    sendJson(res, 502, { success: false, error: result.error });
                    return;
                }
                logger.info('Admin', `Created ChatGPT project "${name}": ${result.project.id}`);
                sendJson(res, 200, {
                    success: true,
                    project: {
                        ...result.project,
                        url: `https://chatgpt.com/g/${result.project.id}`
                    },
                    verified: result.verified !== false
                });
                return;
            }

            // POST /admin/chatgpt/projects/rename - rename one exact project.
            // The patch must resend the project's emoji/theme/instructions, so
            // they are read from the sidebar and preserved by the adapter.
            if (method === 'POST' && pathname === '/chatgpt/projects/rename') {
                const body = await readBody(req);
                const projectId = parseExactProjectRef(typeof body.project === 'string' ? body.project.trim() : '');
                const name = typeof body.name === 'string' ? body.name.trim() : '';
                if (!projectId) {
                    sendApiError(res, { code: ERROR_CODES.INVALID_REQUEST_BODY, message: 'project must be an exact ChatGPT project ID (g-p-...) or exact https://chatgpt.com/g/g-p-... URL' });
                    return;
                }
                if (!name) {
                    sendApiError(res, { code: ERROR_CODES.INVALID_REQUEST_BODY, message: 'name is required' });
                    return;
                }
                const page = await getManagementPage();
                if (!page) {
                    sendApiError(res, { code: ERROR_CODES.INTERNAL_ERROR, message: 'ChatGPT browser page unavailable' });
                    return;
                }
                const result = await renameChatGptProject(page, projectId, name);
                if (!result.success) {
                    sendJson(res, 502, { success: false, project_id: projectId, error: result.error });
                    return;
                }
                logger.info('Admin', `Renamed exact ChatGPT project: ${projectId} -> "${name}"`);
                sendJson(res, 200, {
                    success: true,
                    project_id: projectId,
                    project: result.project ? { ...result.project, url: `https://chatgpt.com/g/${projectId}` } : null,
                    verified: result.verified !== false
                });
                return;
            }

            // DELETE /admin/chatgpt/projects - delete one exact project.
            // Verified live: deleting a project also deletes every
            // conversation inside it; this route is destructive beyond the
            // project itself and callers must surface that.
            if (method === 'DELETE' && pathname === '/chatgpt/projects') {
                // DISABLED 2026-08-30 by Mike's standing order: "There's no need
                // to ever delete a project." A project deletion cascades to its
                // contained conversations, and a false-empty membership read from
                // upstream cost real threads today. Archive instead.
                sendApiError(res, { code: ERROR_CODES.INVALID_REQUEST_BODY, message: 'Project deletion is disabled by standing order (2026-08-30). Archive conversations or rename the project instead.' });
                return;
            }
            if (false && method === 'DELETE' && pathname === '/chatgpt/projects') {
                const body = await readBody(req);
                const projectId = parseExactProjectRef(
                    typeof (body.project || body.project_id) === 'string' ? (body.project || body.project_id).trim() : ''
                );
                if (!projectId) {
                    sendApiError(res, { code: ERROR_CODES.INVALID_REQUEST_BODY, message: 'project must be an exact ChatGPT project ID (g-p-...) or exact https://chatgpt.com/g/g-p-... URL' });
                    return;
                }
                const page = await getManagementPage();
                if (!page) {
                    sendApiError(res, { code: ERROR_CODES.INTERNAL_ERROR, message: 'ChatGPT browser page unavailable' });
                    return;
                }
                const result = await deleteChatGptProject(page, projectId);
                if (!result.success) {
                    sendJson(res, 502, { success: false, project_id: projectId, error: result.error });
                    return;
                }
                logger.info('Admin', `Deleted exact ChatGPT project: ${projectId}`);
                sendJson(res, 200, {
                    success: true,
                    project_id: projectId,
                    verified: result.verified !== false
                });
                return;
            }

            // POST /admin/chatgpt/move - move one exact conversation into a project,
            // or out of any project when project is explicitly null
            if (method === 'POST' && pathname === '/chatgpt/move') {
                const body = await readBody(req);
                const ref = parseExactConversationRef(body.conversation_url || body.conversationUrl || body.conversation);
                if (!ref) {
                    sendApiError(res, { code: ERROR_CODES.INVALID_REQUEST_BODY, message: 'conversation must be an exact ChatGPT conversation ID, an exact https://chatgpt.com/c/... URL, or an exact project-scoped https://chatgpt.com/g/g-p-.../c/... URL; titles are not accepted' });
                    return;
                }
                let projectId = null;
                if (body.project === null || body.project === undefined) {
                    sendApiError(res, { code: ERROR_CODES.INVALID_REQUEST_BODY, message: 'project is required: an exact project ID/URL to move into, or "none" to move the conversation out of any project' });
                    return;
                }
                if (typeof body.project === 'string' && body.project.trim().toLowerCase() === 'none') {
                    projectId = null;
                } else {
                    const rawProject = typeof body.project === 'string' ? body.project.trim() : '';
                    projectId = parseExactProjectRef(rawProject);
                    if (!projectId) {
                        sendApiError(res, { code: ERROR_CODES.INVALID_REQUEST_BODY, message: 'project must be an exact ChatGPT project ID (g-p-...) or exact https://chatgpt.com/g/g-p-... URL' });
                        return;
                    }
                }
                const page = await getManagementPage();
                if (!page) {
                    sendApiError(res, { code: ERROR_CODES.INTERNAL_ERROR, message: 'ChatGPT browser page unavailable' });
                    return;
                }
                const result = await moveChatGptConversationToProject(page, ref.id, projectId);
                if (!result.success) {
                    sendJson(res, 502, { success: false, conversation_url: ref.url, error: result.error });
                    return;
                }
                logger.info('Admin', `Moved exact ChatGPT conversation ${ref.id} ${projectId ? `into project ${projectId}` : 'out of any project'}`);
                sendJson(res, 200, {
                    success: true,
                    conversation_url: ref.url,
                    conversation_id: ref.id,
                    project_id: result.projectId,
                    verified: result.verified !== false,
                    moved_to: result.projectId ? `https://chatgpt.com/g/${result.projectId}` : null
                });
                return;
            }

            // TEMPORARY live endpoint probe for development. Executes one
            // authenticated backend-api request in the logged-in page and returns
            // the raw status/body. Restricted to GET/PATCH/POST/DELETE under
            // /backend-api/. Remove this route once the management endpoints are
            // verified against the live session.
            if (method === 'POST' && pathname === '/chatgpt/probe') {
                const body = await readBody(req);
                const probeMethod = String(body.method || 'GET').toUpperCase();
                const probePath = String(body.path || '');
                if (!['GET', 'PATCH', 'POST', 'DELETE'].includes(probeMethod) || !probePath.startsWith('/backend-api/')) {
                    sendApiError(res, { code: ERROR_CODES.INVALID_REQUEST_BODY, message: 'probe requires method GET/PATCH/POST/DELETE and a path starting with /backend-api/' });
                    return;
                }
                // chatgptCloudRequest prefixes backend-api/ itself; accept the
                // full path form for convenient probing.
                const normalizedProbePath = probePath.replace(/^\/backend-api\/?/, '/');
                const page = await getManagementPage();
                if (!page) {
                    sendApiError(res, { code: ERROR_CODES.INTERNAL_ERROR, message: 'ChatGPT browser page unavailable' });
                    return;
                }
                const result = await chatgptCloudRequest(page, {
                    method: probeMethod,
                    path: normalizedProbePath,
                    query: body.query || null,
                    body: body.body === undefined ? null : body.body,
                    retries: 0
                });
                sendJson(res, 200, { success: true, probe: { method: probeMethod, path: probePath }, result });
                return;
            }

            // GET /admin/history - History List
            if (method === 'GET' && pathname === '/history') {
                const url = new URL(req.url, `http://${req.headers.host}`);
                const page = parseInt(url.searchParams.get('page') || '1', 10);
                const pageSize = parseInt(url.searchParams.get('pageSize') || '20', 10);
                const filters = {
                    status: url.searchParams.get('status') || null,
                    modelId: url.searchParams.get('model') || null,
                    search: url.searchParams.get('search') || null,
                    startDate: url.searchParams.get('startDate') || null,
                    endDate: url.searchParams.get('endDate') || null
                };

                const result = getHistoryList(filters, page, pageSize);
                sendJson(res, 200, result);
                return;
            }

            // GET /admin/history/stats - Historical statistical abstract
            if (method === 'GET' && pathname === '/history/stats') {
                const url = new URL(req.url, `http://${req.headers.host}`);
                const filters = {
                    startDate: url.searchParams.get('startDate') || null,
                    endDate: url.searchParams.get('endDate') || null
                };

                const stats = getHistoryStats(filters);
                sendJson(res, 200, stats);
                return;
            }

            // GET /admin/history/models - Get a list of models used in history
            if (method === 'GET' && pathname === '/history/models') {
                const models = getHistoryModelList();
                sendJson(res, 200, models);
                return;
            }

            // GET /admin/history/media/:filepath - Static media documentation services
            if (method === 'GET' && pathname.startsWith('/history/media/')) {
                const filepath = pathname.replace('/history/media/', '');
                if (!filepath || filepath.includes('..')) {
                    sendApiError(res, { code: ERROR_CODES.INVALID_REQUEST_BODY, message: 'Invalid filename' });
                    return;
                }

                try {
                    const fullPath = path.join(getMediaDir(), filepath);
                    const data = await fs.readFile(fullPath);
                    const ext = path.extname(filepath).toLowerCase();
                    const mimeTypes = {
                        '.png': 'image/png',
                        '.jpg': 'image/jpeg',
                        '.jpeg': 'image/jpeg',
                        '.gif': 'image/gif',
                        '.webp': 'image/webp',
                        '.mp4': 'video/mp4',
                        '.webm': 'video/webm'
                    };
                    res.writeHead(200, {
                        'Content-Type': mimeTypes[ext] || 'application/octet-stream',
                        'Content-Length': data.length,
                        'Cache-Control': 'public, max-age=31536000'
                    });
                    res.end(data);
                } catch (e) {
                    sendApiError(res, { code: ERROR_CODES.NOT_FOUND, message: 'File does not exist', status: 404 });
                }
                return;
            }

            // GET /admin/history/:id - Single Record Details
            const historyDetailMatch = pathname.match(/^\/history\/([^/]+)$/);
            if (method === 'GET' && historyDetailMatch && !pathname.includes('/retry-media')) {
                const id = historyDetailMatch[1];
                const record = getHistoryDetail(id);
                if (record) {
                    sendJson(res, 200, record);
                } else {
                    sendApiError(res, { code: ERROR_CODES.NOT_FOUND, message: 'record not found', status: 404 });
                }
                return;
            }

            // POST /admin/history/:id/retry-media - Try downloading media again
            const retryMediaMatch = pathname.match(/^\/history\/([^/]+)\/retry-media$/);
            if (method === 'POST' && retryMediaMatch) {
                const id = retryMediaMatch[1];
                const body = await readBody(req);
                const mediaIndex = body.mediaIndex ?? 0;

                // use Pool Browser downloads (if available))
                let downloadFn = null;
                try {
                    const poolContext = queueManager?.getPoolContext?.();
                    const page = poolContext?.getFirstPage?.();
                    if (page) {
                        downloadFn = (url) => useContextDownload(url, page, { retries: 1 });
                    }
                } catch { /* Pool Uninitiated, use backup scheme */ }

                const result = await retryMediaDownload(id, mediaIndex, downloadFn);
                if (result.success) {
                    sendJson(res, 200, result);
                } else {
                    sendApiError(res, { code: ERROR_CODES.INTERNAL_ERROR, message: result.message });
                }
                return;
            }

            // DELETE /admin/history - Batch Delete Record
            if (method === 'DELETE' && pathname === '/history') {
                const url = new URL(req.url, `http://${req.headers.host}`);
                const startDate = url.searchParams.get('startDate');
                const endDate = url.searchParams.get('endDate');
                const queryDeleteCloud = url.searchParams.get('deleteCloud') === 'true';

                // Delete by Date Range supported
                if (startDate && endDate) {
                    if (queryDeleteCloud) {
                        const targets = getDeleteTargetsByDateRange(startDate, endDate);
                        const cloud = await deleteCloudConversations(targets, queueManager);
                        const failedIds = new Set(cloud.results
                            .filter(item => !item.success)
                            .flatMap(item => item.recordIds));
                        const idsToDelete = targets
                            .filter(item => !failedIds.has(item.id))
                            .map(item => item.id);
                        const deleted = await deleteHistoryRecords(idsToDelete);
                        sendJson(res, 200, { success: true, deleted, cloud });
                    } else {
                        const deleted = await deleteHistoryByDateRange(startDate, endDate);
                        sendJson(res, 200, { success: true, deleted });
                    }
                    return;
                }

                // Support to press ID List Delete
                const body = await readBody(req);
                if (body.ids && Array.isArray(body.ids)) {
                    if (body.deleteCloud === true) {
                        const targets = getDeleteTargetsByIds(body.ids);
                        const cloud = await deleteCloudConversations(targets, queueManager);
                        const failedIds = new Set(cloud.results
                            .filter(item => !item.success)
                            .flatMap(item => item.recordIds));
                        const idsToDelete = targets
                            .filter(item => !failedIds.has(item.id))
                            .map(item => item.id);
                        const deleted = await deleteHistoryRecords(idsToDelete);
                        sendJson(res, 200, { success: true, deleted, cloud });
                    } else {
                        const deleted = await deleteHistoryRecords(body.ids);
                        sendJson(res, 200, { success: true, deleted });
                    }
                    return;
                }

                sendApiError(res, { code: ERROR_CODES.INVALID_REQUEST_BODY, message: 'missing ids Arguments for array or date range' });
                return;
            }

            // 404
            res.writeHead(404);
            res.end(JSON.stringify({ error: 'Not Found' }));

        } catch (err) {
            logger.error('manager', `Request processing failed: ${err.message}`);
            sendApiError(res, {
                code: ERROR_CODES.INTERNAL_ERROR,
                message: err.message
            });
        }
    };
}

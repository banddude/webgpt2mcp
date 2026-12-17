/** HTTP server for explicit authenticated website controls and saved history. */

import http from 'http';
import { execSync } from 'node:child_process';

// ==================== Self-check before startup ====================
import { runPreflight } from './preflight.js';
runPreflight();
// ==================== Loading Other Dependencies ====================
const { getBackend } = await import('../backend/index.js');
const { logger } = await import('../utils/logger.js');
const { createQueueManager, createGlobalRouter } = await import('./index.js');
const { isUnderSupervisor } = await import('../utils/ipc.js');
const { loadTodayStats } = await import('../utils/stats.js');
const { initHistoryDb } = await import('../utils/history.js');

// ==================== Initialise Configuration ====================

/**
 * Retrieving configurations and functions from a unified backend
 */
let backend;
try {
    backend = getBackend();
} catch (err) {
    logger.error('server', 'Configure Load Failed', { error: err.message });
    logger.error('server', 'Initialize configuration first: copy config.example.yaml Yes. config.yaml');
    process.exit(78);  // use 78 Exit Code,supervisor Do not automatically restart
}

const { config, initBrowser, TEMP_DIR } = backend;

/** @type {number} Server Port */
const PORT = config.server?.port || 3000;

/** @type {string} Authenticate tokens */
const AUTH_TOKEN = config.server?.auth;

// Browser initialization and exclusive ownership, with no generation queue.
const queueManager = createQueueManager({}, {
    initBrowser, config,
    getCookies: backend.getCookies ? (workerName, domain) => backend.getCookies(workerName, domain) : null,
});

// ==================== Create route ====================

/**
 * Checking for login mode
 */
const isLoginMode = process.argv.some(arg => arg.startsWith('-login'));

/**
 * Security Mode Status
 * ♪ When ♪ Pool Enter security mode when initialization fails, at which point:
 * - HTTP Server is active.
 * - Admin API and WebUI Available
 * - Browser commands report unavailable
 */
let safeMode = false;
let safeModeReason = null;

const routedRequest = createGlobalRouter({
    authToken: AUTH_TOKEN,
    tempDir: TEMP_DIR,
    queueManager,
    config,
    loginMode: isLoginMode,
    getSafeMode: () => ({ enabled: safeMode, reason: safeModeReason })
});
// ONESHOT: after any browser-facing request finishes, close the browser (debounced so a
// burst of calls, e.g. dispatch then conversation_read, does not relaunch between them).
const ONESHOT_CLOSE_DELAY_MS = Number(process.env.WEBGPT2MCP_CLOSE_DELAY_MS || 3000);
let oneshotCloseTimer = null;
function oneshotScheduleClose(pathname) {
    // Only browser-facing calls: the MCP tools go through /admin/chatgpt/* and the OpenAI-style /v1/*.
    if (!pathname || !(pathname.startsWith('/admin/chatgpt/') || pathname.startsWith('/v1/'))) return;
    if (oneshotCloseTimer) clearTimeout(oneshotCloseTimer);
    oneshotCloseTimer = setTimeout(async () => {
        oneshotCloseTimer = null;
        // A queued control caller (dispatch/steer/stop) may be mid-turn even though an
        // earlier response already finished; skip this tick — the still-running response
        // schedules its own close on finish/close, so one-shot still lands 3s after the
        // last browser work instead of under it.
        if (queueManager.isControlLocked?.()) return;
        try { await queueManager.resetPool?.(); logger.info('server', 'ONESHOT: browser closed after call'); }
        catch (e) { logger.warn('server', `ONESHOT close failed: ${e.message}`); }
    }, ONESHOT_CLOSE_DELAY_MS);
}
// ONESHOT backstop: whatever launched the browser (a path the hook does not match, a WebSocket
// upgrade, an internal call), close it after ONESHOT_IDLE_MS with no browser-facing request.
// ONESHOT orphan sweep: see the idle interval. Only runs when no pool exists and no init is in flight.
function oneshotSweepOrphans() {
    try {
        const pids = execSync('pgrep -x camoufox-bin || true', { encoding: 'utf8' }).split(/\s+/).filter(Boolean);
        if (pids.length === 0) return;
        for (const pid of pids) { try { process.kill(Number(pid), 'SIGTERM'); } catch { /* already gone */ } }
        logger.warn('server', `ONESHOT: killed ${pids.length} orphan browser process(es): ${pids.join(',')}`);
    } catch (e) { logger.warn('server', `ONESHOT orphan sweep failed: ${e.message}`); }
}
const ONESHOT_IDLE_MS = Number(process.env.WEBGPT2MCP_IDLE_CLOSE_MS || 90000);
let oneshotLastActivity = Date.now();
setInterval(async () => {
    try {
        const pm = queueManager.getPoolContext?.()?.poolManager;
        if (!pm || !pm.initialized) {
            // No pool and no init in flight: any camoufox process is an orphan from an abandoned
            // launch (a client that timed out mid-init). Kill it so they cannot pile up.
            if (!queueManager.isInitializing?.()) oneshotSweepOrphans();
            return;
        }
        if (Date.now() - oneshotLastActivity < ONESHOT_IDLE_MS) return;
        // Same deal: a queued or in-flight control caller is live activity even when its
        // request arrived longer ago than ONESHOT_IDLE_MS; the last response to finish
        // schedules the normal debounced close.
        if (queueManager.isControlLocked?.()) return;
        await queueManager.resetPool?.();
        logger.info('server', `ONESHOT: browser closed after ${Math.round(ONESHOT_IDLE_MS/1000)}s idle`);
    } catch (e) { logger.warn('server', `ONESHOT idle close failed: ${e.message}`); }
}, 15000).unref?.();
function handleRequest(req, res) {
    let pathname = '';
    try { pathname = new URL(req.url, `http://${req.headers.host || 'localhost'}`).pathname; } catch (e) { /* ignore */ }
    if (pathname && (pathname.startsWith('/admin/chatgpt/') || pathname.startsWith('/v1/'))) { oneshotLastActivity = Date.now(); if (oneshotCloseTimer) { clearTimeout(oneshotCloseTimer); oneshotCloseTimer = null; } }
    // 'finish' never fires when the client times out or aborts; 'close' does. Debounced, so both is safe.
    res.on('finish', () => oneshotScheduleClose(pathname));
    res.on('close', () => oneshotScheduleClose(pathname));
    return routedRequest(req, res);
}

// ==================== Start Server ====================

/**
 * start HTTP server
 * @returns {Promise<void>}
 */
async function startServer() {
    // Load Statistics for Today
    await loadTodayStats();

    // Initialization of the historical records database
    try {
        await initHistoryDb();
    } catch (err) {
        logger.warn('server', 'Initialization of historical records database failed, and functionality may not be available', { error: err.message });
    }

    // Login Mode Hint
    if (isLoginMode) {
        logger.info('server', 'Login mode is in place, please complete the login in the browser');
        logger.info('server', 'You can close the browser window directly after completion or press Ctrl+C Exit');
    }

    // ONESHOT (Mike, 2026-09-17): the browser is launched on the first tool call and
    // closed after each call, so nothing runs between calls. Eager launch only if asked.
    try {
        if (process.env.WEBGPT2MCP_EAGER_BROWSER === '1') await queueManager.initializePool();
    } catch (err) {
        logger.error('server', 'Initialization of work pool failed', { error: err.message });
        logger.warn('server', 'Access to secure mode:WebUI and Admin API remain available; browser commands require recovery');
        logger.warn('server', 'Please pass. Profile or WebUI Restart service after changing the correct configuration');
        safeMode = true;
        safeModeReason = err.message;
    }

    // Create and start HTTP server
    const server = http.createServer(handleRequest);

    // Processing WebSocket Requests for promotion (VNC proxy)
    server.on('upgrade', async (req, socket, head) => {
        const url = new URL(req.url, `http://${req.headers.host}`);

        // Handle Only /admin/vnc Path
        if (url.pathname === '/admin/vnc') {
            const { handleVncUpgrade } = await import('./api/admin/vncProxy.js');
            await handleVncUpgrade(req, socket, head, AUTH_TOKEN);
        } else {
            socket.destroy();
        }
    });

    server.listen(PORT, () => {
        const mode = isUnderSupervisor()? 'Supervisor Host': 'Run independently';
        const modeExtra = isLoginMode? ' (login mode)': '';
        logger.info('server', `HTTP Server started, port: ${PORT}${modeExtra}`);
        logger.info('server', `Run Mode: ${mode}`);

    });
}

// Start Server
startServer();

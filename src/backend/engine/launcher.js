/**
 * @fileoverview Browser Launch and Life Cycle Management
 * @description I'm in charge of starting. Camoufox(Playwright kernels, fingerprints and agents, and resource clean-up when process exits.
 *              The navigation and preheat behaviour is performed by the work pool, and this module only activates the browser.
 *
 * A promise.:
 * - Login mode will be kept as much as possible Profile(User Data Catalogue)
 * - Clean-up with Level 3 exit:Playwright close -> SIGTERM -> SIGKILL
 */

import { Camoufox } from 'camoufox-js';
import { sampleWebGL } from 'camoufox-js/dist/webgl/sample.js';
import { FingerprintGenerator } from 'fingerprint-generator';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { createCursor } from 'ghost-cursor-playwright-port';
import { getRealViewport, clamp, random, sleep } from './utils.js';
import { logger } from '../../utils/logger.js';
import { getBrowserProxy, cleanupProxy } from '../../utils/proxy.js';
import { cleanupStaleFirefoxProfileLock } from './profile-lock.js';

// Global status: used to manage residual process and reuse context under login mode
let globalBrowserProcess = null;
let globalContext = null; // Alternative globalBrowser

/**
 * Clear browser resources and processes
 * Achieving a three-tier exit mechanism: Playwright close -> SIGTERM -> SIGKILL
 * @returns {Promise<void>}
 */
export async function cleanup() {

    // Level 1: Pass. Playwright The protocol's off with grace. Context, Save Profile
    if (globalContext) {
        try {
            logger.debug('browser', 'Disconnecting remote debugging connection and saving Profile...');
            await globalContext.close();
            globalContext = null;
            logger.debug('browser', 'Closed Browser Context');
        } catch (e) {
            logger.warn('browser', `Failed to close context: ${e.message}`);
        }
    }

    // Level 2 & 3: Residual process (Mainly for login mode)
    if (globalBrowserProcess && !globalBrowserProcess.killed) {
        logger.info('browser', 'Aborting browser process...');
        try {
            // Level 2: Send SIGTERM (Softly kill.)
            globalBrowserProcess.kill('SIGTERM');

            // Waiting for process to exit
            const start = Date.now();
            while (Date.now() - start < 2000) {
                try {
                    process.kill(globalBrowserProcess.pid, 0);
                    await new Promise(r => setTimeout(r, 200));
                } catch (e) {
                    break;
                }
            }
        } catch (e) { }

        // Level 3: Forced murder. (SIGKILL)
        try {
            process.kill(globalBrowserProcess.pid, 0);
            logger.debug('browser', 'Browser process unresponsive. Execute mandatory termination (SIGKILL)...');
            process.kill(-globalBrowserProcess.pid, 'SIGKILL');
        } catch (e) { }

        globalBrowserProcess = null;
        logger.info('browser', 'Browser process terminated');
    }

    // Cleanup agent
    await cleanupProxy();
}

// Prevention of duplicate registration
let signalHandlersRegistered = false;

/**
 * Registration process exit signal processing
 * @private
 */
function registerCleanupHandlers() {
    if (signalHandlersRegistered) return;

    process.on('exit', () => {
        if (globalBrowserProcess) globalBrowserProcess.kill();
    });

    process.on('SIGINT', async () => {
        await cleanup();
        process.exit();
    });

    process.on('SIGTERM', async () => {
        await cleanup();
        process.exit();
    });

    signalHandlersRegistered = true;
}

/**
 * Fetch current operating system name
 * Yes, sir. Node.js  platform Convert to Camoufox/FingerprintGenerator Supported Format
 */
function getCurrentOS() {
    const platform = os.platform();
    if (platform === 'win32') return 'windows';
    if (platform === 'darwin') return 'macos';
    // Other information defaults to linux
    return 'linux';
}

/**
 * get WebGL Platform identification
 * Convert operating system name to sampleWebGL Supported Format
 */
function getWebGLPlatform(osName) {
    if (osName === 'windows') return 'win';
    if (osName === 'macos') return 'mac';
    return 'lin';
}

/**
 * Retrieving or generating persistent fingerprints (Ham WebGL Configure Verification)
 * @param {string} filePath - JSON File Save Path
 */
async function getPersistentFingerprint(filePath) {
    // Ensure data Directory Exists
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }

    let fingerprintData = null;
    let webglPair = null;
    let shouldSave = false;
    const currentOS = getCurrentOS();
    const targetWebGLOS = getWebGLPlatform(currentOS);

    // 1. Try reading existing fingerprints
    if (fs.existsSync(filePath)) {
        try {
            const fileContent = fs.readFileSync(filePath, 'utf8');
            fingerprintData = JSON.parse(fileContent);
        } catch (e) {
            logger.warn('browser', `Fingerprint file corrupted.: ${e.message}`);
        }
    }

    // 2. Verify WebGL Validity of Configuration (from videoCard Read)
    if (fingerprintData?.videoCard?.['webGl:vendor'] && fingerprintData?.videoCard?.['webGl:renderer']) {
        const savedVendor = fingerprintData.videoCard['webGl:vendor'];
        const savedRenderer = fingerprintData.videoCard['webGl:renderer'];
        try {
            // Take the saved configuration and go to the database."Test."I'll see if it's there.
            await sampleWebGL(targetWebGLOS, savedVendor, savedRenderer);

            // If there is no error, indicate that the configuration is valid and that it is retained.
            webglPair = [savedVendor, savedRenderer];
            logger.debug('browser', `load WebGL Configure successfully: ${savedRenderer}`);
        } catch (e) {
            // It's not in the database. -> Configure Invalid
            logger.warn('browser', `Saved WebGL Configure and Current System(${targetWebGLOS})If not matched, will recreate`);
            webglPair = null;
            shouldSave = true;
        }
    }

    // 3. If the fingerprints don't exist at all, create a new base print.
    if (!fingerprintData) {
        logger.info('browser', `I'm working on it. [${currentOS}] Generate new fingerprints...`);
        const generatorOptions = {
            browsers: ['firefox'],
            operatingSystems: [currentOS],
            devices: ['desktop'],
            locales: ['en-US'],
            screen: { minWidth: 1280, maxWidth: 1366, minHeight: 720, maxHeight: 768 }
        };
        const generator = new FingerprintGenerator(generatorOptions);
        fingerprintData = generator.getFingerprint().fingerprint;

        // Purge. UA Version
        if (fingerprintData.navigator) {
            let ua = fingerprintData.navigator.userAgent;
            const TARGET_VERSION = "135.0";
            ua = ua.replace(/rv:[\d\.]+/g, `rv:${TARGET_VERSION}`);
            ua = ua.replace(/Firefox\/[\d\.]+/g, `Firefox/${TARGET_VERSION}`);
            fingerprintData.navigator.userAgent = ua;
        }

        // Clean Plugin Data
        if (fingerprintData.pluginsData) {
            fingerprintData.pluginsData.plugins = [];
            fingerprintData.pluginsData.mimeTypes = [];
        }

        shouldSave = true;
    }

    // 4. If... WebGL Configure & Empty, Regenerated
    if (!webglPair) {
        try {
            logger.info('browser', `Generating new WebGL configuration (${targetWebGLOS})...`);
            const webglData = await sampleWebGL(targetWebGLOS);
            webglPair = [webglData['webGl:vendor'], webglData['webGl:renderer']];

            // Overwrite videoCard
            fingerprintData.videoCard = {
                'webGl:vendor': webglPair[0],
                'webGl:renderer': webglPair[1]
            };

            shouldSave = true;
        } catch (e) {
            logger.error('browser', `Fatal error: Unable to generate WebGL configuration: ${e.message}`);
        }
    }

    // 5. If... Canvas Noise does not exist. Generate new
    if (fingerprintData.canvasOffset === undefined) {
        const offset = Math.floor(Math.random() * 41) - 20;
        fingerprintData.canvasOffset = offset;
        logger.info('browser', `Generated Canvas Noise Offset: ${offset}`);
        shouldSave = true;
    }

    // 5. If you change, save the file back.
    if (shouldSave) {
        fs.writeFileSync(filePath, JSON.stringify(fingerprintData, null, 2));
        logger.info('browser', `Fingerprint updated and saved to: ${filePath}`);
    }

    return fingerprintData;
}

/**
 * Example to start browser (Only for start-up, not for navigation and preheat.)
 * 
 * Navigation to target page, registered navigation processor, preheat behaviour by working pool (pool.js) Responsible.
 * 
 * @param {object} config - Global Configuration Object
 * @param {object} options - Start Options
 * @param {string} options.userDataDir - User Data Directory Path
 * @param {string} [options.userDataMark] - User Data Catalogue Identification (Used for log display)
 * @param {object} [options.proxyConfig] - Worker Tier-Agent Configuration
 * @returns {Promise<{context: object, page: object}>} Browser context and initial page
 */
export async function initBrowserBase(config, options = {}) {
    const {
        userDataDir,
        instanceName = null,
        proxyConfig = null
    } = options;

    // Log ID (Prefer instance names)
    const markLabel = instanceName || 'default';

    // Test login mode and Xvfb Mode
    const isLoginMode = process.argv.some(arg => arg.startsWith('-login'));
    const isXvfbMode = process.env.XVFB_RUNNING === 'true';
    const headlessMode = config?.browser?.headless && !isLoginMode && !isXvfbMode;

    // If headless mode is configured but disabled, cause of output
    if (config?.browser?.headless && !headlessMode) {
        const reasons = [];
        if (isLoginMode) reasons.push('login mode');
        if (isXvfbMode) reasons.push('Xvfb Mode');
        logger.info('browser', `[${markLabel}] Headless mode has been disabled (${reasons.join(' + ')})`);
    }

    logger.info('browser', `[${markLabel}] Example to start browser...`);

    const browserConfig = config?.browser || {};

    // One-shot browser exits can leave Firefox's profile lock behind after
    // the owning process is already gone. Clean only locks whose PID is
    // definitively dead; never touch an active or unrecognized lock.
    try {
        const lockCleanup = cleanupStaleFirefoxProfileLock(userDataDir);
        if (lockCleanup.removed) {
            logger.warn('browser', `[${markLabel}] Cleared Residual Browser Profile Lock (PID ${lockCleanup.pid})`);
        }
    } catch (error) {
        logger.warn('browser', `[${markLabel}] Check Browser Profile Lock failed: ${error.message}`);
    }

    // Fingerprinting objects. userDataDir Internal)
    const fingerprintPath = path.join(userDataDir, 'fingerprint.json');
    const myFingerprint = await getPersistentFingerprint(fingerprintPath);

    // Construct Camoufox Start Options
    const currentOS = getCurrentOS();
    const camoufoxLaunchOptions = {
        executable_path: browserConfig.path || undefined,
        headless: headlessMode,
        user_data_dir: userDataDir,
        ff_version: 135,
        fingerprint: myFingerprint,
        os: currentOS,
        i_know_what_im_doing: true,
        webgl_config: myFingerprint.videoCard ? [myFingerprint.videoCard['webGl:vendor'], myFingerprint.videoCard['webGl:renderer']] : undefined,
        block_webrtc: true,
        exclude_addons: ['UBO'],
        geoip: true,
        humanize: browserConfig.humanizeCursor === 'camou',
        config: {
            forceScopeAccess: true,
            // Canvas Anti-fingerprints: injection of fixed noise offsets
            'canvas:aaOffset': myFingerprint.canvasOffset ?? 0,
            'canvas:aaCapOffset': true
        },
        // Close animation to reduce resource pressure
        firefox_user_prefs: {
            // Disable background blur filter (High CPU Consumption)
            'layout.css.backdrop-filter.enabled': false,
            // Tell web users that they tend to reduce animation (Trigger the web page 's own optimization)
            'ui.prefersReducedMotion': 1,
            // Site quarantine.
            ...(browserConfig.fission === false ? { 'fission.autostart': false } : {})
        }
    };

    // Proxy Configuration
    const proxyObj = await getBrowserProxy(proxyConfig);
    if (proxyObj) {
        camoufoxLaunchOptions.proxy = proxyObj;
    }

    // start Camoufox
    const context = await Camoufox(camoufoxLaunchOptions);
    globalContext = context;

    // Build Status Description
    const statusParts = [];
    statusParts.push(`Headless Mode: ${headlessMode? 'Yes.': 'Yes'}`);
    if (proxyObj) statusParts.push('proxy: Configured');
    logger.info('browser', `[${markLabel}] Browser started (${statusParts.join(', ')})`);

    // Register Cleaning Processor
    registerCleanupHandlers();

    // Register disconnection event (no longer automatically exit process, by Worker Decision on follow-up)
    context.on('close', async () => {
        logger.warn('browser', `[${markLabel}] Browser disconnected`);
        // Clear global state but do not quit process
        globalContext = null;
        globalBrowserProcess = null;
    });

    // Get or create Page
    let page;
    const existingPages = context.pages();
    if (existingPages.length > 0) {
        page = existingPages[0];
    } else {
        page = await context.newPage();
    }

    // Force refreshing view size (Use screen size in fingerprints)
    const screenWidth = myFingerprint.screen?.availWidth || 1366;
    const screenHeight = myFingerprint.screen?.availHeight || 768;
    await page.setViewportSize({ width: screenWidth, height: screenHeight });

    // CSS Optimised infusion of performance
    const cssInjectConfig = browserConfig.cssInject || {};
    const cssToInject = [];

    if (cssInjectConfig.animation) {
        cssToInject.push(`
            *, *::before, *::after {
                /* Transition and key frame animation */
                transition: none !important;
                animation: none !important;
                transition-property: none !important;
                
                /* Smooth Scrolling */
                scroll-behavior: auto !important;
            }
            
            /* transform Animation */
            *:not(dummy-selector) {
                transition-duration: 0s !important;
                animation-duration: 0s !important;
                transition-delay: 0s !important;
                animation-delay: 0s !important;
            }
        `);
    }

    if (cssInjectConfig.filter) {
        cssToInject.push(`
            *, *::before, *::after {
                filter: none !important;
                backdrop-filter: none !important;
                box-shadow: none !important;
                text-shadow: none !important;
                mix-blend-mode: normal !important;
            }
        `);
    }

    if (cssInjectConfig.font) {
        cssToInject.push(`
            html, body {
                text-rendering: optimizeSpeed !important;
            }
        `);
    }

    // Injection only when at least one switch is enabled to prevent influence on browser fingerprints
    if (cssToInject.length > 0) {
        const cssString = cssToInject.join('\n');
        await context.addInitScript(`
            (function() {
                const style = document.createElement('style');
                style.textContent = ${JSON.stringify(cssString)};
                if (document.head) {
                    document.head.appendChild(style);
                } else {
                    document.addEventListener('DOMContentLoaded', () => {
                        document.head.appendChild(style);
                    });
                }
            })();
        `);
        const enabledFeatures = [];
        if (cssInjectConfig.animation) enabledFeatures.push('Animation disabled');
        if (cssInjectConfig.filter) enabledFeatures.push('Filter disabled');
        if (cssInjectConfig.font) enabledFeatures.push('Font Optimization');
        logger.info('browser', `[${markLabel}] CSS Injection enabled: ${enabledFeatures.join(', ')}`);
    }

    // Back context and page(Navigation, preheat,cursor Initialization is done by the work pool.)
    return {
        context,
        page
    };
}

// Export Tool Functions for pool.js use
export { createCursor, getRealViewport, clamp, random, sleep };

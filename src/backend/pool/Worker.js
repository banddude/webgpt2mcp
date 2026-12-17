/**
 * @fileoverview Worker Category
 * @description Encapsulating individual browser examples to provide model matching and task execution capabilities
 */

import fs from 'fs';
import { logger } from '../../utils/logger.js';
import { initBrowserBase, createCursor } from '../engine/launcher.js';
import { registry } from '../registry.js';
import { tryGotoWithCheck } from '../utils/page.js';

/**
 * Worker Category - Encapsulating individual browser examples
 */
export class Worker {
    /**
     * @param {object} globalConfig - Global Configuration
     * @param {object} workerConfig - Worker configuration
     */
    constructor(globalConfig, workerConfig) {
        this.name = workerConfig.name;
        this.type = workerConfig.type;
        this.instanceName = workerConfig.instanceName || null;
        this.userDataDir = workerConfig.userDataDir;
        this.proxyConfig = workerConfig.resolvedProxy;
        this.globalConfig = globalConfig;
        this.workerConfig = workerConfig;

        // Merge Mode Exclusive
        this.mergeTypes = workerConfig.mergeTypes || [];
        this.mergeMonitor = workerConfig.mergeMonitor || null;

        // Run-time status
        this.browser = null;
        this.page = null;
        // ONESHOT: set by PoolManager.closeAll so the auto-heal handlers below do not relaunch a browser we are closing on purpose.
        this.closing = false;
        this.busyCount = 0;
        this.initialized = false;

        // Browser Ownership (for coordinated restart of shared browser scenes))
        this._isBrowserOwner = false;  // Whether or not to own the browser (restart))
        this._browserOwner = null;     // If it's a shared, it means all of us. Worker
        this._sharedWorkers = [];      // If it's the owner, save the share of the browser Worker List
    }

    /**
     * Example of Initializing Browser
     * @param {object} [sharedBrowser] - Optional, shared browser instance
     */
    async init(sharedBrowser = null) {
        if (this.initialized) return;

        // Ensure that user data directories exist
        if (!fs.existsSync(this.userDataDir)) {
            fs.mkdirSync(this.userDataDir, { recursive: true });
        }

        // Get Targets URL
        let targetUrl = 'about:blank';
        if (this.type === 'merge') {
            const firstType = this.mergeTypes[0];
            targetUrl = registry.getTargetUrl(firstType, this.globalConfig, this.workerConfig) || 'about:blank';
        } else {
            targetUrl = registry.getTargetUrl(this.type, this.globalConfig, this.workerConfig) || 'about:blank';
        }

        // No navigation processor registered under login mode to avoid automatic login intervention user operations
        const isLoginMode = process.argv.some(arg => arg.startsWith('-login'));
        let navigationHandler = null;

        if (!isLoginMode) {
            // Collect navigation processor
            const handlers = [];
            const typesToHandle = this.type === 'merge' ? this.mergeTypes : [this.type];
            for (const type of typesToHandle) {
                const typeHandlers = registry.getNavigationHandlers(type);
                handlers.push(...typeHandlers);
            }

            navigationHandler = handlers.length > 0
                ? async (page) => {
                    for (const handler of handlers) {
                        try {
                            await handler(page);
                        } catch (e) {
                            logger.debug('worker pool', `Navigation processor execution failed: ${e.message}`);
                        }
                    }
                }
                : null;
        }

        logger.info('worker pool', `[${this.name}] Initializing browser...`);
        if (this.proxyConfig) {
            logger.info('worker pool', `[${this.name}] Use proxy: ${this.proxyConfig.type}://${this.proxyConfig.host}:${this.proxyConfig.port}`);
        } else {
            logger.info('worker pool', `[${this.name}] Straight-link mode (no proxy))`);
        }

        if (sharedBrowser) {
            await this._initWithSharedBrowser(sharedBrowser, targetUrl, navigationHandler);
            this._isBrowserOwner = false;
        } else {
            await this._initNewBrowser(targetUrl, navigationHandler);
            this._isBrowserOwner = true;
        }

        this.initialized = true;
    }

    /**
     * Initialize using shared browser
     * @private
     */
    async _initWithSharedBrowser(sharedBrowser, targetUrl, navigationHandler) {
        logger.info('worker pool', `[${this.name}] Reuse an existing browser to create a new tab...`);
        this.browser = sharedBrowser;
        this.page = await sharedBrowser.newPage();
        this.page.authState = { isHandlingAuth: false };
        this.page._browserMutex = this._browserMutex;
        const humanizeCursorMode = this.globalConfig?.browser?.humanizeCursor;
        this.page._humanizeCursorMode = humanizeCursorMode;
        // true Indicates that the project is being maintained ghost-cursor
        if (humanizeCursorMode === true) {
            this.page.cursor = createCursor(this.page);
        }

        // Save Parameters for Reinitiation
        this._targetUrl = targetUrl;
        this._navigationHandler = navigationHandler;

        await this._navigateToTarget(targetUrl);

        if (navigationHandler) {
            this.page.on('framenavigated', async () => {
                try { await navigationHandler(this.page); } catch (e) { /* ignore */ }
            });
        }

        // Listen to tab closing, automatically recreate (only for sharers))
        this._registerPageCloseHandler();

        logger.info('worker pool', `[${this.name}] Initialization complete`);
    }

    /**
     * Register tab closed event processor
     * @private
     */
    _registerPageCloseHandler() {
        if (!this.page) return;

        this.page.on('close', async () => {
            if (this.closing) return; // ONESHOT: deliberate close, do not recreate
            // If the browser is still running, it means only that the tab is closed
            if (this.browser && !this.browser.isClosed?.()) {
                logger.warn('worker pool', `[${this.name}] Tab closed and recreated...`);
                this.initialized = false;
                this.page = null;
                try {
                    await this._recreatePage();
                } catch (e) {
                    logger.error('worker pool', `[${this.name}] Failed to recreate tab: ${e.message}`);
                }
            }
        });
    }

    /**
     * Recreate Tab (Close Tab to Restore))
     * @private
     */
    async _recreatePage() {
        this.page = await this.browser.newPage();
        this.page.authState = { isHandlingAuth: false };
        const humanizeCursorMode = this.globalConfig?.browser?.humanizeCursor;
        this.page._humanizeCursorMode = humanizeCursorMode;
        if (humanizeCursorMode === true) {
            this.page.cursor = createCursor(this.page);
        }
        await this._navigateToTarget(this._targetUrl || 'about:blank');

        if (this._navigationHandler) {
            this.page.on('framenavigated', async () => {
                try { await this._navigationHandler(this.page); } catch (e) { /* ignore */ }
            });
        }

        // Re-registration tab off processor
        this._registerPageCloseHandler();

        this.initialized = true;
        logger.info('worker pool', `[${this.name}] Tab recreated successfully`);
    }

    /**
     * Start New Browser Initialization
     * @private
     */
    async _initNewBrowser(targetUrl, navigationHandler) {
        const base = await initBrowserBase(this.globalConfig, {
            userDataDir: this.userDataDir,
            instanceName: this.instanceName,
            proxyConfig: this.proxyConfig
        });

        this.browser = base.context;
        this.page = base.page;
        this.page.authState = { isHandlingAuth: false };
        const humanizeCursorMode = this.globalConfig?.browser?.humanizeCursor;
        this.page._humanizeCursorMode = humanizeCursorMode;
        if (humanizeCursorMode === true) {
            this.page.cursor = createCursor(this.page);
        }

        if (navigationHandler) {
            this.page.on('framenavigated', async () => {
                try { await navigationHandler(this.page); } catch (e) { /* ignore */ }
            });
        }

        // Save navigationHandler For re-initiation
        this._navigationHandler = navigationHandler;
        this._targetUrl = targetUrl;

        logger.info('worker pool', `[${this.name}] Connecting to target page...`);
        await this._navigateToTarget(targetUrl);

        // Login mode: register browser closure events (without blocking, exit process after closing))
        const isLoginMode = process.argv.some(arg => arg.startsWith('-login'));
        if (isLoginMode) {
            logger.info('worker pool', `[${this.name}] Login mode is in place, please login in the browser`);
            this.browser.on('close', () => {
                logger.info('worker pool', `[${this.name}] Browser closed. Login mode over.`);
                process.exit(0);
            });
        } else {
            // Non-entry mode: registration disconnection event, owner restarts and syncs to sharer
            this.browser.on('close', async () => {
                if (this.closing) return; // ONESHOT: deliberate close, do not relaunch
                logger.warn('worker pool', `[${this.name}] Browser disconnected and automatically re-initiating...`);

                // Mark yourself and all sharers as uninitialized
                this.initialized = false;
                this.browser = null;
                this.page = null;
                for (const sharedWorker of this._sharedWorkers) {
                    sharedWorker.initialized = false;
                    sharedWorker.browser = null;
                    sharedWorker.page = null;
                }

                try {
                    // Restart Browser
                    await this._reinit();

                    // Create a new tab for all sharers
                    for (const sharedWorker of this._sharedWorkers) {
                        try {
                            logger.info('worker pool', `[${sharedWorker.name}] Restore shared browser connection...`);
                            sharedWorker.browser = this.browser;
                            sharedWorker.page = await this.browser.newPage();
                            sharedWorker.page.authState = { isHandlingAuth: false };
                            const sharedCursorMode = this.globalConfig?.browser?.humanizeCursor;
                            sharedWorker.page._humanizeCursorMode = sharedCursorMode;
                            if (sharedCursorMode === true) {
                                sharedWorker.page.cursor = createCursor(sharedWorker.page);
                            }
                            await sharedWorker._navigateToTarget(sharedWorker._targetUrl || 'about:blank');
                            sharedWorker._registerPageCloseHandler();  // Re-registration tab off processor
                            sharedWorker.initialized = true;
                            logger.info('worker pool', `[${sharedWorker.name}] Shared browser connection restored`);
                        } catch (e) {
                            logger.error('worker pool', `[${sharedWorker.name}] Failed to restore shared browser connection: ${e.message}`);
                        }
                    }
                } catch (e) {
                    logger.error('worker pool', `[${this.name}] Autore-initiation failed: ${e.message}`);
                }
            });

            // The owner also needs to monitor the closure of the tab.
            this._registerPageCloseHandler();
        }

        logger.info('worker pool', `[${this.name}] Initialization complete`);
    }

    /**
     * Navigator to Target URL
     * @private
     */
    async _navigateToTarget(targetUrl) {
        if (this.type === 'merge') {
            let gotoSuccess = false;
            for (const type of this.mergeTypes) {
                const url = registry.getTargetUrl(type, this.globalConfig, this.workerConfig);
                if (!url) continue;
                const gotoResult = await tryGotoWithCheck(this.page, url, { timeout: 30000 });
                if (!gotoResult.error) {
                    gotoSuccess = true;
                    logger.debug('worker pool', `[${this.name}] use ${type} Initiation of adapter successfully`);
                    break;
                }
                logger.warn('worker pool', `[${this.name}] ${type} Website not available. Try next....`, { error: gotoResult.error });
            }
            if (!gotoSuccess) {
                logger.warn('worker pool', `[${this.name}] All adapter websites are not currently available, but Worker Still initialized (possibly unsuccessful at request))`);
            }
        } else {
            const gotoResult = await tryGotoWithCheck(this.page, targetUrl, { timeout: 60000 });
            if (gotoResult.error) {
                logger.warn('worker pool', `[${this.name}] Target site is currently unavailable: ${gotoResult.error}, But... Worker Initialize still`);
            }
        }
    }

    /**
     * Re-initiation browser (crash recovery))
     * @private
     */
    async _reinit() {
        this.initialized = false;
        this.browser = null;
        this.page = null;

        // Re-initiate with saved parameters
        await this._initNewBrowser(this._targetUrl || 'about:blank', this._navigationHandler || null);
        this.initialized = true;
        logger.info('worker pool', `[${this.name}] Browser successfully re-initiated`);
    }

    /**
     * List of models to obtain support
     */
    getModels() {
        if (this.type === 'merge') {
            const allModels = [];
            const seenIds = new Set();

            for (const type of this.mergeTypes) {
                const result = registry.getModelsForAdapter(type);
                if (result?.data) {
                    for (const m of result.data) {
                        if (!seenIds.has(m.id)) {
                            seenIds.add(m.id);
                            allModels.push({ ...m, owned_by: 'internal_server' });
                        }
                    }
                }
            }

            for (const type of this.mergeTypes) {
                const result = registry.getModelsForAdapter(type);
                if (result?.data) {
                    for (const m of result.data) {
                        allModels.push({
                            ...m,
                            id: `${type}/${m.id}`,
                            owned_by: type
                        });
                    }
                }
            }

            return allModels;
        } else {
            const result = registry.getModelsForAdapter(this.type);
            const models = result?.data || [];
            const allModels = [];

            for (const m of models) {
                allModels.push({ ...m, owned_by: 'internal_server' });
            }

            for (const m of models) {
                allModels.push({
                    ...m,
                    id: `${this.type}/${m.id}`,
                    owned_by: this.type
                });
            }

            return allModels;
        }
    }

    /**
     * Get Photo Policy (Easy Policy: Just One Fitr Support) optional Just go back. optional)
     */
    getImagePolicy(modelKey) {
        const policies = new Set();

        if (this.type === 'merge') {
            if (modelKey.includes('/')) {
                const [specifiedType, actualModel] = modelKey.split('/', 2);
                if (this.mergeTypes.includes(specifiedType)) {
                    return registry.getImagePolicy(specifiedType, actualModel);
                }
            }
            // Collect all adapters that support the model. imagePolicy
            for (const type of this.mergeTypes) {
                if (registry.supportsModel(type, modelKey)) {
                    policies.add(registry.getImagePolicy(type, modelKey));
                }
            }
        } else {
            return registry.getImagePolicy(this.type, modelKey);
        }

        // Easier policy: Just one optional Just go back. optional
        if (policies.has('optional')) return 'optional';
        if (policies.has('required')) return 'required';
        if (policies.has('forbidden')) return 'forbidden';
        return 'optional';
    }

    /**
     * Get Model Type
     */
    getModelType(modelKey) {
        if (this.type === 'merge') {
            if (modelKey.includes('/')) {
                const [specifiedType, actualModel] = modelKey.split('/', 2);
                if (this.mergeTypes.includes(specifiedType)) {
                    return registry.getModelType(specifiedType, actualModel);
                }
            }
            for (const type of this.mergeTypes) {
                if (registry.supportsModel(type, modelKey)) {
                    return registry.getModelType(type, modelKey);
                }
            }
            return 'image';
        } else {
            return registry.getModelType(this.type, modelKey);
        }
    }

    /**
     * Navigator to Monitor Page (time available))
     */
    async navigateToMonitor() {
        if (this.type !== 'merge' || !this.mergeMonitor) return;
        if (!this.page || this.page.isClosed()) return;

        const targetUrl = registry.getTargetUrl(this.mergeMonitor, this.globalConfig, this.workerConfig);
        if (!targetUrl) return;

        const currentUrl = this.page.url();
        try {
            if (currentUrl.includes(new URL(targetUrl).hostname)) return;
        } catch (e) { return; }

        logger.info('worker pool', `[${this.name}] Free. Jumping surveillance.: ${this.mergeMonitor}`);
        try {
            await this.page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
        } catch (e) {
            logger.warn('worker pool', `[${this.name}] Monitor Jump Failed: ${e.message}`);
        }
    }

    /**
     * get Cookies
     */
    async getCookies(domain) {
        if (!this.page) throw new Error(`Worker [${this.name}] not initialized`);
        const context = this.page.context();
        if (domain) {
            return await context.cookies(domain.startsWith('http') ? domain : `https://${domain}`);
        }
        return await context.cookies();
    }
}

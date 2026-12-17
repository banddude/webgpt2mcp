/**
 * @fileoverview PoolManager Category
 * @description Manage Initial and Visible Controls for Browser Examples
 */

import { logger } from '../../utils/logger.js';
import { registry } from '../registry.js';
import { Worker } from './Worker.js';

/**
 * PoolManager Category - management Worker Ike.
 */
export class PoolManager {
    /**
     * @param {object} config - Global Configuration
     */
    constructor(config) {
        this.config = config;
        this.workers = [];
        this.initialized = false;
    }

    /**
     * Initialize All Worker
     */
    /**
     * One-shot mode (Mike, 2026-09-17): close every browser after a call so nothing
     * runs between calls. Safe to call when nothing is open.
     */
    async closeAll() {
        const workers = this.workers || [];
        for (const w of workers) { w.closing = true; for (const sw of (w._sharedWorkers || [])) sw.closing = true; }
        for (const w of workers) {
            try { if (w.page && !w.page.isClosed?.()) await w.page.close(); } catch (e) { /* ignore */ }
            try { if (w.browser?.close) await w.browser.close(); } catch (e) { /* ignore */ }
            try { w.page = null; w.browser = null; } catch (e) { /* ignore */ }
        }
        this.workers = [];
        this.initialized = false;
        try {
            const { cleanup } = await import('../engine/launcher.js');
            await cleanup();
        } catch (e) { /* ignore */ }
    }
    async initAll() {
        if (this.initialized) return;

        // Load all adapters first.
        await registry.loadAll();

        // Injecting adapter configuration (for model filtering))
        const adapterConfig = this.config.backend?.adapter || {};
        registry.setAdapterConfig(adapterConfig);

        // Parsing login mode parameters
        let loginWorkerName = null;
        const loginArg = process.argv.find(arg => arg.startsWith('-login'));
        const isLoginMode = !!loginArg;
        if (loginArg && loginArg.includes('=')) {
            loginWorkerName = loginArg.split('=')[1];
            logger.info('worker pool', `login mode: Initialize only Worker "${loginWorkerName}"`);
        } else if (isLoginMode) {
            loginWorkerName = this.config.backend.pool.workers[0]?.name || null;
            logger.info('worker pool', `login mode: Initialize only the first Worker "${loginWorkerName}"`);
        }

        const workerConfigs = this.config.backend.pool.workers;

        if (isLoginMode) {
            logger.info('worker pool', `login mode: from ${workerConfigs.length} individual Worker Filtering...`);
        } else {
            logger.info('worker pool', `Initializing ${workerConfigs.length} individual Worker...`);
        }

        // Filter and Create Worker instance
        const validWorkers = [];
        for (const workerConfig of workerConfigs) {
            if (isLoginMode && workerConfig.name !== loginWorkerName) {
                logger.debug('worker pool', `[${workerConfig.name}] Skip (Do not match login target)`);
                continue;
            }

            if (workerConfig.type !== 'merge' && !registry.hasAdapter(workerConfig.type)) {
                logger.error('worker pool', `Worker [${workerConfig.name}] Type "${workerConfig.type}" No matching adapter. Skip.`);
                continue;
            }

            if (workerConfig.type === 'merge') {
                const invalidTypes = (workerConfig.mergeTypes || []).filter(t => !registry.hasAdapter(t));
                if (invalidTypes.length > 0) {
                    logger.error('worker pool', `Worker [${workerConfig.name}]  mergeTypes Include invalid type: ${invalidTypes.join(', ')}`);
                    continue;
                }
            }

            validWorkers.push(new Worker(this.config, workerConfig));
        }

        if (isLoginMode && validWorkers.length === 0) {
            const availableNames = workerConfigs.map(w => w.name).join(', ');
            throw new Error(`Login mode not found Worker "${loginWorkerName}". Available Worker: ${availableNames}`);
        }

        // Press userDataDir Group
        const browserMap = new Map();

        for (const worker of validWorkers) {
            try {
                const existing = browserMap.get(worker.userDataDir);

                if (existing) {
                    const workerProxy = JSON.stringify(worker.proxyConfig || null);
                    const existingProxy = JSON.stringify(existing.proxyConfig || null);
                    if (workerProxy !== existingProxy) {
                        logger.warn('worker pool', `[${worker.name}] Proxy Configuration and [${existing.firstWorkerName}] Inconsistent, the latter configuration will be used`);
                    }

                    logger.debug('worker pool', `[${worker.name}] Will be with other Worker Shared Browser (${worker.userDataDir})`);
                    await worker.init(existing.browser);

                    // Create a shared relationship: set owner references and add to owner 's shared list
                    worker._browserOwner = existing.ownerWorker;
                    existing.ownerWorker._sharedWorkers.push(worker);
                } else {
                    await worker.init();
                    browserMap.set(worker.userDataDir, {
                        browser: worker.browser,
                        proxyConfig: worker.proxyConfig,
                        firstWorkerName: worker.name,
                        ownerWorker: worker  // Save Owner Worker References
                    });
                }

                this.workers.push(worker);
            } catch (e) {
                logger.error('worker pool', `[${worker.name}] Initialization failed, skipping the Worker`, { error: e.message });
            }
        }

        if (this.workers.length === 0) {
            throw new Error('All Worker The initialization failed to start the service.');
        }

        this.initialized = true;
        logger.info('worker pool', `Initialization of work pool completed, total ${this.workers.length} individual Worker Ready (${browserMap.size} instance of a browser)`);
    }

    /**
     * Get All Model Lists
     */
    getModels() {
        const allModels = [];
        const seenIds = new Set();

        for (const worker of this.workers) {
            const models = worker.getModels();
            for (const m of models) {
                if (!seenIds.has(m.id)) {
                    seenIds.add(m.id);
                    allModels.push(m);
                }
            }
        }

        return { object: 'list', data: allModels };
    }

    /**
     * Gets specified instance(s) Cookies
     */
    async getCookies(instanceName, domain) {
        let worker;
        if (instanceName) {
            worker = this.workers.find(w => w.instanceName === instanceName);
            if (!worker) {
                throw new Error(`The browser instance does not exist: ${instanceName}`);
            }
        } else {
            worker = this.workers[0];
            if (!worker) {
                throw new Error('No work pool available Worker');
            }
        }

        const cookies = await worker.getCookies(domain);
        return { instance: worker.instanceName, cookies };
    }

    /**
     * Trigger All merge Worker Monitored Navigation
     */
    async navigateToMonitor() {
        for (const worker of this.workers) {
            if (worker.type === 'merge' && worker.busyCount === 0) {
                await worker.navigateToMonitor();
            }
        }
    }

    /**
     * Get first Worker  page
     */
    getFirstPage() {
        return this.workers[0]?.page || null;
    }
}

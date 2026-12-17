/**
 * @fileoverview Backend adapter entrance
 * @description Based on Pool The architecture centrally manages multi-browser examples and provides a unified external interface.
 *
 * External harmonization capacity:
 * - `initBrowser(cfg)` → initialization Pool
 * - `getModels()` / `getImagePolicy(modelKey)` / `getModelType(modelKey)`
 * - `getCookies(workerName, domain)` - Get Assigned Worker  Cookies
 */

import fs from 'fs';
import path from 'path';
import { loadConfig } from '../config/index.js';
import { PoolManager } from './pool/index.js';
import { logger } from '../utils/logger.js';

// --- centrally managed path constant ---
const TEMP_DIR = path.join(process.cwd(), 'data', 'temp');

// Ensure a temporary directory exists
if (!fs.existsSync(TEMP_DIR)) {
    fs.mkdirSync(TEMP_DIR, { recursive: true });
}

// Global PoolManager instance
let poolManager = null;

/**
 * Fetch Backend Interface
 * @returns {object} Unified backend interface
 */
export function getBackend() {
    const config = loadConfig();

    // Injecting temporary directory path config Object
    config.paths = {
        tempDir: TEMP_DIR
    };

    return {
        name: 'pool',
        config,
        TEMP_DIR,

        /**
         * initialization Pool
         * @param {object} cfg - Configure Object
         * @returns {Promise<{poolManager: PoolManager, config: object}>}
         */
        initBrowser: async (cfg) => {
            if (poolManager && poolManager.initialized) {
                return { poolManager, config: cfg };
            }

            poolManager = new PoolManager(cfg);
            await poolManager.initAll();

            return { poolManager, config: cfg };
        },

        /**
         * Get Model List
         * @returns {object}
         */
        getModels: () => {
            if (!poolManager) {
                return { object: 'list', data: [] };
            }
            return poolManager.getModels();
        },

        /**
         * Get Picture Policy
         * @param {string} modelKey - model key
         * @returns {string}
         */
        getImagePolicy: (modelKey) => {
            if (!poolManager) {
                return 'optional';
            }
            return poolManager.getImagePolicy(modelKey);
        },

        /**
         * Get Model Type
         * @param {string} modelKey - model key
         * @returns {string} 'text' | 'image'
         */
        getModelType: (modelKey) => {
            if (!poolManager) {
                return 'image';
            }
            return poolManager.getModelType(modelKey);
        },

        /**
         * get Cookies
         * @param {string} [workerName] - Worker name
         * @param {string} [domain] - Domain Name
         * @returns {Promise<{worker: string, cookies: object[]}>}
         */
        getCookies: async (workerName, domain) => {
            if (!poolManager) {
                throw new Error('Pool not initialized');
            }
            return await poolManager.getCookies(workerName, domain);
        },

        /**
         * Trigger surveillance navigation (time free))
         */
        navigateToMonitor: async () => {
            if (poolManager) {
                await poolManager.navigateToMonitor();
            }
        },

        /**
         * get PoolManager instance
         * @returns {PoolManager|null}
         */
        getPoolManager: () => poolManager
    };
}

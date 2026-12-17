/**
 * @fileoverview Configure Load Modules
 * @description Read./parse `config.yaml`, And provide API Key Generating capacity (for scripts)).
 *
 * A promise.:
 * - The module is only responsible"Read + Verify + Default Completion", Not responsible for creating/Writing Profile.
 * - initialization/Copy configurations please use `config.example.yaml` + `scripts/config-init.js`. 
 */

import fs from 'fs';
import path from 'path';
import yaml from 'yaml';

import { logger } from '../utils/logger.js';

// --- Profile path constant ---
const DATA_DIR = path.join(process.cwd(), 'data');
const DATA_CONFIG_PATH = path.join(DATA_DIR, 'config.yaml');
const ROOT_CONFIG_PATH = path.join(process.cwd(), 'config.yaml');
const EXAMPLE_CONFIG_PATH = path.join(process.cwd(), 'config.example.yaml');

// Module level cache: ensure that configuration is read only once from disk
let cachedConfig = null;
// The profile path actually used
let activeConfigPath = null;

/**
 * Parsing Profile Path (Priority):data/config.yaml > config.yaml > from config.example.yaml Copy)
 * Automatic migration: if only root directories config.yaml, It moves automatically to data/config.yaml
 * @returns {string} Profile Path
 */
function resolveConfigPath() {
    // 1. Use Priority data/config.yaml
    if (fs.existsSync(DATA_CONFIG_PATH)) {
        return DATA_CONFIG_PATH;
    }

    // 2. Root directory has config.yaml, Automation To data/config.yaml
    if (fs.existsSync(ROOT_CONFIG_PATH)) {
        // Ensure data Directory Exists
        if (!fs.existsSync(DATA_DIR)) {
            fs.mkdirSync(DATA_DIR, { recursive: true });
        }
        // Move File To data Contents
        fs.renameSync(ROOT_CONFIG_PATH, DATA_CONFIG_PATH);
        logger.info('Configurer', `Already. ${ROOT_CONFIG_PATH} Move To ${DATA_CONFIG_PATH}`);
        return DATA_CONFIG_PATH;
    }

    // 3. No, neither of them. config.example.yaml Copy to data/config.yaml
    if (fs.existsSync(EXAMPLE_CONFIG_PATH)) {
        // Ensure data Directory Exists
        if (!fs.existsSync(DATA_DIR)) {
            fs.mkdirSync(DATA_DIR, { recursive: true });
        }
        fs.copyFileSync(EXAMPLE_CONFIG_PATH, DATA_CONFIG_PATH);
        logger.info('Configurer', `From ${EXAMPLE_CONFIG_PATH} Copy Configuration To ${DATA_CONFIG_PATH}`);
        return DATA_CONFIG_PATH;
    }

    // 4. Nothing. Come back. data/config.yaml Path (follow-up throws errors))
    return DATA_CONFIG_PATH;
}

/**
 * Path to the currently used profile
 * @returns {string} Profile Path
 */
export function getConfigPath() {
    if (!activeConfigPath) {
        activeConfigPath = resolveConfigPath();
    }
    return activeConfigPath;
}

/**
 * Parse User Data Directory Path
 * @param {string|undefined} userDataMark - User Data Tags
 * @returns {string} Full User Data Directory Path
 */
function resolveUserDataDir(userDataMark) {
    const baseDir = path.join(process.cwd(), 'data');
    if (!userDataMark) {
        return path.join(baseDir, 'camoufoxUserData');
    }
    return path.join(baseDir, `camoufoxUserData_${userDataMark}`);
}

/**
 * Parsing Proxy Configuration (Instance Level over Global)
 * @param {object|undefined} globalProxy - Global proxy configuration
 * @param {object|undefined} instanceProxy - Instance Tier-Agent Configuration
 * @returns {object|null} Final Proxy Configuration,null It means the straight company.
 */
function resolveProxyConfig(globalProxy, instanceProxy) {
    // Instance Disable Cascular Proxy -> Straight Company
    if (instanceProxy && instanceProxy.enable === false) {
        return null;
    }
    // Instance Levels configured and enabled -> use Instance configuration
    if (instanceProxy && instanceProxy.enable === true) {
        return instanceProxy;
    }
    // Back to Global Configuration
    if (globalProxy && globalProxy.enable === true) {
        return globalProxy;
    }
    return null;
}

/**
 * Verify Instance configuration
 * @param {object} instance - Instance configuration
 * @param {number} index - Instance Index
 */
function validateInstance(instance, index) {
    if (!instance.name) {
        throw new Error(`instances[${index}] Required Fields Missing: name`);
    }
    if (!instance.workers || !Array.isArray(instance.workers) || instance.workers.length === 0) {
        throw new Error(`instances[${index}] (${instance.name}) Lack of effectiveness workers array`);
    }
}

/**
 * Verify Worker configuration
 * @param {object} worker - Worker configuration
 * @param {string} instanceName - belong to Instance name
 * @param {number} index - Worker Index
 */
function validateWorker(worker, instanceName, index) {
    if (!worker.name) {
        throw new Error(`instances[${instanceName}].workers[${index}] Required Fields Missing: name`);
    }
    if (!worker.type) {
        throw new Error(`instances[${instanceName}].workers[${index}] (${worker.name}) Required Fields Missing: type`);
    }
    // Remove Right type Hard-coding check to allow dynamic loading of new adapters
    // if (!VALID_ADAPTER_TYPES.includes(worker.type)) { ... }

    if (worker.type === 'merge') {
        if (!worker.mergeTypes || !Array.isArray(worker.mergeTypes) || worker.mergeTypes.length === 0) {
            throw new Error(`Worker "${worker.name}" Type is merge, But it's not working. mergeTypes array`);
        }
    }
}

/**
 * Expand instances Configure to flatten workers array
 * @param {object[]} instances - instances Configure arrays
 * @param {object} globalProxy - Global proxy configuration
 * @returns {object[]} It's flatten. worker Configure arrays
 */
function flattenInstancesToWorkers(instances, globalProxy) {
    const workers = [];
    const workerNames = new Set();

    for (let i = 0; i < instances.length; i++) {
        const instance = instances[i];
        validateInstance(instance, i);

        // parse Instance Level Configuration
        const userDataDir = resolveUserDataDir(instance.userDataMark);
        const resolvedProxy = resolveProxyConfig(globalProxy, instance.proxy);

        for (let j = 0; j < instance.workers.length; j++) {
            const worker = instance.workers[j];
            validateWorker(worker, instance.name, j);

            // check Worker Name Global Unique
            if (workerNames.has(worker.name)) {
                throw new Error(`Worker name "${worker.name}" Repeat.Worker The name must be the only one in the world..`);
            }
            workerNames.add(worker.name);

            // Built flat. Worker configuration
            workers.push({
                // Worker Auto Properties
                name: worker.name,
                type: worker.type,
                mergeTypes: worker.mergeTypes || [],
                mergeMonitor: worker.mergeMonitor || null,

                // from Instance Properties of succession
                instanceName: instance.name,
                userDataMark: instance.userDataMark || null,
                userDataDir,
                resolvedProxy
            });
        }
    }

    return workers;
}

/**
 * Load and verify configuration (read-only))
 * @returns {object} Configure Object
 */
export function loadConfig() {
    // If you have a cache, go straight back.
    if (cachedConfig) return cachedConfig;

    // Parsing profile path (with priority and automatic copying logic))
    const configPath = getConfigPath();

    if (!fs.existsSync(configPath)) {
        throw new Error(`Profile not found: ${configPath}. Make sure. data/config.yaml, config.yaml or config.example.yaml Existence.`);
    }

    const configFile = fs.readFileSync(configPath, 'utf8');
    let config = yaml.parse(configFile);
    if (!config || typeof config !== 'object') {
        throw new Error(`Profile parsing failed: ${configPath}`);
    }

    // Docker Path Compatibility Process
    if ((!config.browser?.path || !fs.existsSync(config.browser.path)) &&
        fs.existsSync('/app/camoufox/camoufox')) {
        logger.info('Configurer', 'The container environment is detected, the browser path is automatically corrected to /app/camoufox/camoufox');
        if (!config.browser) config.browser = {};
        config.browser.path = '/app/camoufox/camoufox';
    }

    // Basic Configuration Validation
    if (!config.server || !config.server.port) {
        throw new Error('Profile missing required fields: server.port');
    }
    // Port Type and Scope Validation
    const port = config.server.port;
    if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error(`server.port It must be. 1-65535 Integer within range, current value: ${port}`);
    }
    // Auth Token Validation: Leave empty, but output security warning
    if (!config.server.auth) {
        logger.warn('Configurer', 'server.auth Unconfigured!API and WebUI Access will not require authentication!');
        logger.warn('Configurer', 'Don\'t leave space in the network environment. auth, Suggested use npm run genkey Generate Keys');
    } else if (config.server.auth === 'sk-change-me-to-your-secure-key') {
        logger.warn('Configurer', 'Default key detected. Do not use default key in the public network environment');
    } else if (typeof config.server.auth !== 'string' || config.server.auth.length < 10) {
        logger.warn('Configurer', 'server.auth Length less than 10 Characters, less secure, recommended npm run genkey Generate Keys');
    }

    // settings browser Configure Defaults
    if (!config.browser) config.browser = {};
    if (config.browser.humanizeCursor === undefined) {
        config.browser.humanizeCursor = true;
    }

    // settings Pool Configure Defaults
    if (!config.backend) config.backend = {};
    if (!config.backend.pool) config.backend.pool = {};

    // Verify instances configuration
    if (!config.backend.pool.instances || !Array.isArray(config.backend.pool.instances)) {
        throw new Error('Profile missing required fields: backend.pool.instances');
    }
    if (config.backend.pool.instances.length === 0) {
        throw new Error('backend.pool.instances Could not close temporary folder:%s');
    }

    // Expand instances It's flatten. workers array
    config.backend.pool.workers = flattenInstancesToWorkers(
        config.backend.pool.instances,
        config.browser?.proxy
    );

    // initialization adapter Configure Containers
    if (!config.backend.adapter) {
        config.backend.adapter = {};
    }

    // Verify gemini_biz Configure (if any) Worker use)
    const hasGeminiBizWorker = config.backend.pool.workers.some(
        w => w.type === 'gemini_biz' || (w.type === 'merge' && w.mergeTypes?.includes('gemini_biz'))
    );
    if (hasGeminiBizWorker && !config.backend.adapter.gemini_biz?.entryUrl) {
        throw new Error('Existence gemini_biz Type Worker, But... backend.adapter.gemini_biz.entryUrl Unconfigured');
    }

    // Set Log Level
    if (config.logLevel) {
        logger.setLevel(config.logLevel);
    }

    // Log Output
    logger.debug('Configurer', `Loaded profile: ${configPath}`);
    logger.debug('Configurer', `Instances: ${config.backend.pool.instances.length}, Workers: ${config.backend.pool.workers.length}`);

    // Cache Configuration
    cachedConfig = config;
    return config;
}

// Exporting support functions for other modules
export { resolveUserDataDir, resolveProxyConfig };

// Default Export to Function
export default loadConfig;

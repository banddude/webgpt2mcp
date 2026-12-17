/**
 * @fileoverview Appendant registration form
 * @description AutoScan adapter/ Directory, load all adapters manifest, Provide a uniform query interface.
 *
 * Design objectives:
 * - Add a new adapter just to be in adapter/ Add file to directory without changing frame code
 * - Provide integrated interfaces such as model queries, policy queries, navigational processor aggregations
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { logger } from '../utils/logger.js';

// Get the current directory
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ADAPTER_DIR = path.join(__dirname, 'adapter');

/**
 * Picture Input Policy Count
 */
export const IMAGE_POLICY = {
    OPTIONAL: 'optional',
    REQUIRED: 'required',
    FORBIDDEN: 'forbidden'
};

/**
 * Type of adapter registration form
 */
class AdapterRegistry {
    constructor() {
        /** @type {Map<string, object>} */
        this.adapters = new Map();
        /** @type {object} Adapter Configuration (from) config.yaml) */
        this.adapterConfig = {};
        this.loaded = false;
    }

    /**
     * Set adapter configuration
     * @param {object} config - Adapter Configuration Object
     */
    setAdapterConfig(config) {
        this.adapterConfig = config || {};
    }

    /**
     * Check if the model is enabled
     * @param {string} adapterId - adapter ID
     * @param {string} modelId - model ID
     * @returns {boolean}
     */
    isModelEnabled(adapterId, modelId) {
        const adapterCfg = this.adapterConfig[adapterId];
        if (!adapterCfg?.modelFilter) return true;

        const { mode, list } = adapterCfg.modelFilter;
        if (!list || !Array.isArray(list)) return true;

        const inList = list.includes(modelId);

        if (mode === 'whitelist') {
            // Whitelist mode: only enabled in the list
            return inList;
        } else {
            // Blacklist mode (default): disabled in list
            return !inList;
        }
    }

    /**
     * Scan and load all adapters
     */
    async loadAll() {
        if (this.loaded) return;

        //logger.info('Registration form', `Scanping adapter directory: ${ADAPTER_DIR}`);
        logger.info('Registration form', `Scanping adapter directory...`);

        const files = fs.readdirSync(ADAPTER_DIR).filter(f => f.endsWith('.js'));

        for (const file of files) {
            const filePath = path.join(ADAPTER_DIR, file);
            try {
                const module = await import(`file://${filePath}`);

                if (!module.manifest) {
                    logger.warn('Registration form', `Skip ${file}: Not Exported manifest`);
                    continue;
                }

                const manifest = module.manifest;

                // Validate Required Fields
                if (!this.validateManifest(manifest, file)) {
                    continue;
                }

                this.adapters.set(manifest.id, manifest);
                logger.debug('Registration form', `Loaded adapter: ${manifest.id} (${manifest.displayName || file})`);

            } catch (err) {
                logger.error('Registration form', `load ${file} failed: ${err.message}`);
            }
        }

        this.loaded = true;
        logger.info('Registration form', `Matchor load complete, all ${this.adapters.size} Available`);
    }

    /**
     * Verify manifest Required Fields
     * @param {object} manifest
     * @param {string} fileName
     * @returns {boolean}
     */
    validateManifest(manifest, fileName) {
        const errors = [];

        if (!manifest.id || typeof manifest.id !== 'string') {
            errors.push('missing id Or the type is incorrect.');
        }

        if (!manifest.controlsOnly && typeof manifest.generate !== 'function') {
            errors.push('missing generate Functions');
        }

        if (!manifest.models || !Array.isArray(manifest.models)) {
            errors.push('missing models array');
        } else {
            for (let i = 0; i < manifest.models.length; i++) {
                const m = manifest.models[i];
                if (!m.id) {
                    errors.push(`models[${i}] missing id`);
                }
                if (!m.imagePolicy || !Object.values(IMAGE_POLICY).includes(m.imagePolicy)) {
                    errors.push(`models[${i}] imagePolicy invalid`);
                }
            }
        }

        if (errors.length > 0) {
            logger.error('Registration form', `${fileName} manifest Validation failed: ${errors.join('; ')}`);
            return false;
        }

        return true;
    }

    /**
     * Get adapter
     * @param {string} id - adapter ID
     * @returns {object|null}
     */
    getAdapter(id) {
        return this.adapters.get(id) || null;
    }

    /**
     * Get all registered adapters ID
     * @returns {string[]}
     */
    getAdapterIds() {
        return Array.from(this.adapters.keys());
    }

    /**
     * Check if the adapter exists.
     * @param {string} id
     * @returns {boolean}
     */
    hasAdapter(id) {
        return this.adapters.has(id);
    }

    /**
     * Target to get adapter URL
     * @param {string} id - adapter ID
     * @param {object} config - Global Configuration
     * @param {object} workerConfig - Worker configuration
     * @returns {string}
     */
    getTargetUrl(id, config, workerConfig) {
        const adapter = this.getAdapter(id);
        if (!adapter) return 'about:blank';

        if (typeof adapter.getTargetUrl === 'function') {
            return adapter.getTargetUrl(config, workerConfig) || 'about:blank';
        }

        return adapter.targetUrl || 'about:blank';
    }

    /**
     * Navigation processor to get adapter
     * @param {string} id - adapter ID
     * @returns {Function[]}
     */
    getNavigationHandlers(id) {
        const adapter = this.getAdapter(id);
        if (!adapter) return [];
        return adapter.navigationHandlers || [];
    }

    /**
     * Retrieving input frames for adapters
     * @param {string} id - adapter ID
     * @returns {Function|null}
     */
    getWaitInput(id) {
        const adapter = this.getAdapter(id);
        if (!adapter) return null;
        return adapter.waitInput || null;
    }

    /**
     * Fetch the list of models for the specified adapter (OpenAI format)
     * @param {string} id - adapter ID
     * @returns {object}
     */
    getModelsForAdapter(id) {
        const adapter = this.getAdapter(id);
        if (!adapter || !adapter.models) {
            return { object: 'list', data: [] };
        }

        const data = adapter.models
            .filter(m => this.isModelEnabled(id, m.id))
            .map(m => ({
                id: m.id,
                object: 'model',
                created: Math.floor(Date.now() / 1000),
                owned_by: id,
                image_policy: m.imagePolicy,
                type: m.type || 'image'
            }));

        return { object: 'list', data };
    }

    /**
     * Check if adapter supports specified models
     * @param {string} adapterId - adapter ID
     * @param {string} modelId - model ID
     * @returns {boolean}
     */
    supportsModel(adapterId, modelId) {
        const adapter = this.getAdapter(adapterId);
        if (!adapter?.models) return false;
        // Check if the model exists and is not disabled
        const modelExists = adapter.models.some(m => m.id === modelId);
        return modelExists && this.isModelEnabled(adapterId, modelId);
    }

    /**
     * Parsing Model ID(Keep for backward compatibility)
     * @param {string} adapterId - adapter ID
     * @param {string} modelKey - model key
     * @returns {string|null} codeName, or null
     * @deprecated The adapter under the new architecture is self-diagnosed, and this method is used primarily for backward compatibility
     */
    resolveModelId(adapterId, modelKey) {
        const adapter = this.getAdapter(adapterId);
        if (!adapter) return null;

        // If the adapter is still available, resolveModelId Function, call it
        if (typeof adapter.resolveModelId === 'function') {
            return adapter.resolveModelId(modelKey);
        }

        // Default Behaviour: Find Models and Return codeName
        const model = adapter.models.find(m => m.id === modelKey);
        if (model) {
            return model.codeName || model.id;
        }

        return null;
    }

    /**
     * Get a photo policy for the model
     * @param {string} adapterId - adapter ID
     * @param {string} modelKey - model key
     * @returns {string}
     */
    getImagePolicy(adapterId, modelKey) {
        const adapter = this.getAdapter(adapterId);
        if (!adapter || !adapter.models) {
            return IMAGE_POLICY.OPTIONAL;
        }

        const model = adapter.models.find(m => m.id === modelKey);
        return model?.imagePolicy || IMAGE_POLICY.OPTIONAL;
    }

    /**
     * Type of acquisition model
     * @param {string} adapterId - adapter ID
     * @param {string} modelKey - model key
     * @returns {string} 'text' | 'image'
     */
    getModelType(adapterId, modelKey) {
        const adapter = this.getAdapter(adapterId);
        if (!adapter || !adapter.models) {
            return 'image';
        }

        const model = adapter.models.find(m => m.id === modelKey);
        return model?.type || 'image';
    }

    /**
     * List of models that aggregate all adapters
     * @returns {object}
     */
    getAllModels() {
        const allModels = [];

        for (const [id, adapter] of this.adapters) {
            if (adapter.models) {
                for (const m of adapter.models) {
                    allModels.push({
                        id: m.id,
                        object: 'model',
                        created: Math.floor(Date.now() / 1000),
                        owned_by: id,
                        image_policy: m.imagePolicy,
                        type: m.type || 'image'
                    });
                }
            }
        }

        return { object: 'list', data: allModels };
    }
}

// Export Single Cases
const registry = new AdapterRegistry();

export { AdapterRegistry, registry };

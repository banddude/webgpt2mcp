/**
 * @fileoverview Configure Validation Module
 * @description Strict verification of the configuration submitted at the front end
 */

import { registry } from '../backend/registry.js';

/**
 * Verify Server configuration
 * @param {object} data - Server Configuration
 * @returns {{valid: boolean, errors: string[]}}
 */
export function validateServerConfig(data) {
    const errors = [];

    // Port Verification
    if (data.port !== undefined) {
        if (typeof data.port !== 'number' || !Number.isInteger(data.port)) {
            errors.push('port Must be the integer.');
        } else if (data.port < 1 || data.port > 65535) {
            errors.push('port It has to be. 1-65535 Scope');
        }
    }

    // Auth Token Verification: Space is allowed, but at least when not available 10 Characters
    if (data.authToken !== undefined) {
        if (typeof data.authToken !== 'string') {
            errors.push('authToken must be a string');
        } else if (data.authToken.length > 0 && data.authToken.length < 10) {
            errors.push('authToken If setup must at least 10 character, or leave empty');
        }
    }

    // Log Level Verify
    if (data.logLevel !== undefined) {
        if (!['debug', 'info', 'warn', 'error'].includes(data.logLevel)) {
            errors.push('logLevel It must be. debug, info, warn or error');
        }
    }

    // Removed model settings must fail before any configuration write.
    for (const key of ['keepaliveMode', 'queueBuffer', 'imageLimit', 'imageMarkdown']) {
        if (Object.hasOwn(data, key)) errors.push(`Unsupported retired model setting: ${key}`);
    }

    return { valid: errors.length === 0, errors };
}

/**
 * Verify Browser configuration
 * @param {object} data - Browser Configuration
 * @returns {{valid: boolean, errors: string[]}}
 */
export function validateBrowserConfig(data) {
    const errors = [];

    // Path Verify (optional, string))
    if (data.path !== undefined && typeof data.path !== 'string') {
        errors.push('path must be a string');
    }

    // Headless Verify
    if (data.headless !== undefined && typeof data.headless !== 'boolean') {
        errors.push('headless It must be a boolean value.');
    }

    // Fission Verify
    if (data.fission !== undefined && typeof data.fission !== 'boolean') {
        errors.push('fission It must be a boolean value.');
    }

    // Proxy Verify
    if (data.proxy) {
        if (data.proxy.enable !== undefined && typeof data.proxy.enable !== 'boolean') {
            errors.push('proxy.enable It must be a boolean value.');
        }
        if (data.proxy.type !== undefined && !['http', 'socks5'].includes(data.proxy.type)) {
            errors.push('proxy.type It must be. http or socks5');
        }
        if (data.proxy.port !== undefined) {
            if (typeof data.proxy.port !== 'number' || !Number.isInteger(data.proxy.port)) {
                errors.push('proxy.port Must be the integer.');
            } else if (data.proxy.port < 1 || data.proxy.port > 65535) {
                errors.push('proxy.port It has to be. 1-65535 Scope');
            }
        }
    }

    return { valid: errors.length === 0, errors };
}

/**
 * Verify Instances configuration
 * @param {object[]} data - Example Configuration List
 * @returns {{valid: boolean, errors: string[]}}
 */
export function validateInstancesConfig(data) {
    const errors = [];

    if (!Array.isArray(data)) {
        return { valid: false, errors: ['instances It must be an array.'] };
    }

    if (data.length === 0) {
        return { valid: false, errors: ['instances Can\'t be empty.'] };
    }

    const instanceNames = new Set();
    const workerNames = new Set();

    // Get a list of valid adapters types
    const validAdapterTypes = new Set(registry.getAdapterIds());
    validAdapterTypes.add('merge'); // merge It's a special type.

    for (let i = 0; i < data.length; i++) {
        const inst = data[i];
        const prefix = `instances[${i}]`;

        // Instance Name Verification
        if (!inst.name || typeof inst.name !== 'string') {
            errors.push(`${prefix}: name is a mandatory field and must be a string`);
        } else if (inst.name.trim() === '') {
            errors.push(`${prefix}: name Can't be empty.`);
        } else if (instanceNames.has(inst.name)) {
            errors.push(`${prefix}: Instance name "${inst.name}" Repeat`);
        } else {
            instanceNames.add(inst.name);
        }

        // userDataMark Validation (optional, empty))
        if (inst.userDataMark !== undefined && inst.userDataMark !== null && inst.userDataMark !== '') {
            if (typeof inst.userDataMark !== 'string') {
                errors.push(`${prefix}: userDataMark must be a string`);
            } else if (!/^[a-zA-Z0-9_-]+$/.test(inst.userDataMark)) {
                errors.push(`${prefix}: userDataMark Only letters, numbers, underlineds and hyphens can be included`);
            }
        }

        // Proxy Validation (optional))
        if (inst.proxy) {
            if (inst.proxy.enable !== undefined && typeof inst.proxy.enable !== 'boolean') {
                errors.push(`${prefix}.proxy: enable It must be a boolean value.`);
            }
            if (inst.proxy.type !== undefined && !['http', 'socks5'].includes(inst.proxy.type)) {
                errors.push(`${prefix}.proxy: type It must be. http or socks5`);
            }
            if (inst.proxy.port !== undefined) {
                if (typeof inst.proxy.port !== 'number') {
                    errors.push(`${prefix}.proxy: port It has to be numbers.`);
                } else if (inst.proxy.port < 1 || inst.proxy.port > 65535) {
                    errors.push(`${prefix}.proxy: port It has to be. 1-65535 Scope`);
                }
            }
        }

        // Workers Verify
        if (!inst.workers || !Array.isArray(inst.workers)) {
            errors.push(`${prefix}: workers is a mandatory field and must be an array`);
        } else if (inst.workers.length === 0) {
            errors.push(`${prefix}: workers Can't be empty.`);
        } else {
            for (let j = 0; j < inst.workers.length; j++) {
                const w = inst.workers[j];
                const wPrefix = `${prefix}.workers[${j}]`;

                // Worker Name Verification
                if (!w.name || typeof w.name !== 'string') {
                    errors.push(`${wPrefix}: name _Other Organiser`);
                } else if (w.name.trim() === '') {
                    errors.push(`${wPrefix}: name Can't be empty.`);
                } else if (workerNames.has(w.name)) {
                    errors.push(`${wPrefix}: Worker name "${w.name}" Global Repeat (Worker The name must be the only one in the world.)`);
                } else {
                    workerNames.add(w.name);
                }

                // Worker type Verify
                if (!w.type || typeof w.type !== 'string') {
                    errors.push(`${wPrefix}: type _Other Organiser`);
                } else if (!validAdapterTypes.has(w.type)) {
                    errors.push(`${wPrefix}: type "${w.type}" Not a valid adapter type`);
                }

                // merge Type special verification
                if (w.type === 'merge') {
                    if (!w.mergeTypes || !Array.isArray(w.mergeTypes) || w.mergeTypes.length === 0) {
                        errors.push(`${wPrefix}: merge Type must be specified mergeTypes array`);
                    } else {
                        for (const mt of w.mergeTypes) {
                            if (!validAdapterTypes.has(mt) || mt === 'merge') {
                                errors.push(`${wPrefix}: mergeTypes Medium "${mt}" Not a valid adapter type`);
                            }
                        }
                    }
                    if (w.mergeMonitor && !w.mergeTypes?.includes(w.mergeMonitor)) {
                        errors.push(`${wPrefix}: mergeMonitor "${w.mergeMonitor}" It must be. mergeTypes One of them.`);
                    }
                }
            }
        }
    }

    return { valid: errors.length === 0, errors };
}

/**
 * Verify Adapters configuration
 * @param {object} data - Adapter Configuration
 * @returns {{valid: boolean, errors: string[]}}
 */
export function validateAdaptersConfig(data) {
    const errors = [];

    if (typeof data !== 'object' || data === null) {
        return { valid: false, errors: ['adapters Configure must be an object'] };
    }

    // gemini_biz Configure Verification
    if (data.gemini_biz) {
        if (data.gemini_biz.entryUrl !== undefined) {
            if (typeof data.gemini_biz.entryUrl !== 'string') {
                errors.push('gemini_biz.entryUrl must be a string');
            } else if (data.gemini_biz.entryUrl && !data.gemini_biz.entryUrl.startsWith('https://')) {
                errors.push('gemini_biz.entryUrl I have to. https:// Start');
            }
        }
    }

    return { valid: errors.length === 0, errors };
}

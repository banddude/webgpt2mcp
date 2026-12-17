/**
 * @fileoverview Configure Management Module
 * @description Provides configuration reading and writing capabilities to support segment updates
 */

import fs from 'fs';
import path from 'path';
import yaml from 'yaml';
import { logger } from '../utils/logger.js';
import { getConfigPath } from './index.js';

/**
 * Read original configuration (without cache, read directly from disk))
 * @returns {object} Original Configure Object
 */
function readRawConfig() {
    const configPath = getConfigPath();
    if (!fs.existsSync(configPath)) {
        throw new Error('Profile does not exist');
    }
    const content = fs.readFileSync(configPath, 'utf8');
    return yaml.parse(content);
}

/**
 * Write Configuration to File
 * @param {object} config - full configuration object
 */
function writeConfig(config) {
    const configPath = getConfigPath();
    // use yaml The default serialization of the library (will lose comments, but the structure is correct))
    const content = yaml.stringify(config, {
        indent: 2,
        lineWidth: 0 // Do not break lines automatically
    });
    fs.writeFileSync(configPath, content, 'utf8');
    logger.info('manager', `Configuration saved to ${configPath}`);
}

/**
 * Get Server Configuration
 * @returns {object}
 */
export function getServerConfig() {
    const config = readRawConfig();
    return {
        port: config.server?.port || 3000,
        authToken: config.server?.auth || '',
        logLevel: config.logLevel || 'info'
    };
}

/**
 * Save Server Configuration
 * @param {object} data - Server Configuration
 */
export function saveServerConfig(data) {
    const config = readRawConfig();

    if (!config.server) config.server = {};

    if (data.port !== undefined) config.server.port = data.port;
    if (data.authToken !== undefined) config.server.auth = data.authToken;
    if (data.logLevel !== undefined) config.logLevel = data.logLevel;

    writeConfig(config);
}

/**
 * Get Browser Configuration
 * @returns {object}
 */
export function getBrowserConfig() {
    const config = readRawConfig();
    const browser = config.browser || {};
    const proxy = browser.proxy || {};
    const cssInject = browser.cssInject || {};

    return {
        path: browser.path || '',
        headless: browser.headless || false,
        fission: browser.fission!== false, // default true
        humanizeCursor: browser.humanizeCursor ?? true, // false | true | 'camou'
        cssInject: {
            animation: cssInject.animation || false,
            filter: cssInject.filter || false,
            font: cssInject.font || false
        },
        proxy: {
            enable: proxy.enable || false,
            type: proxy.type || 'http',
            host: proxy.host || '',
            port: proxy.port || 0,
            auth: !!(proxy.user || proxy.passwd),
            username: proxy.user || '',
            password: proxy.passwd || ''
        }
    };
}

/**
 * Save Browser Configuration
 * @param {object} data - Browser Configuration
 */
export function saveBrowserConfig(data) {
    const config = readRawConfig();

    if (!config.browser) config.browser = {};

    if (data.path !== undefined) config.browser.path = data.path;
    if (data.headless !== undefined) config.browser.headless = data.headless;
    if (data.fission !== undefined) config.browser.fission = data.fission;
    if (data.humanizeCursor !== undefined) config.browser.humanizeCursor = data.humanizeCursor;

    // CSS Performance optimized configuration
    if (data.cssInject) {
        if (!config.browser.cssInject) config.browser.cssInject = {};
        const css = data.cssInject;
        if (css.animation !== undefined) config.browser.cssInject.animation = css.animation;
        if (css.filter !== undefined) config.browser.cssInject.filter = css.filter;
        if (css.font !== undefined) config.browser.cssInject.font = css.font;
    }

    if (data.proxy) {
        if (!config.browser.proxy) config.browser.proxy = {};
        const p = data.proxy;

        if (p.enable !== undefined) config.browser.proxy.enable = p.enable;
        if (p.type !== undefined) config.browser.proxy.type = p.type;
        if (p.host !== undefined) config.browser.proxy.host = p.host;
        if (p.port !== undefined) config.browser.proxy.port = p.port;
        if (p.username !== undefined) config.browser.proxy.user = p.username;
        if (p.password !== undefined) config.browser.proxy.passwd = p.password;
    }

    writeConfig(config);
}

/**
 * Fetch instance configuration
 * @returns {object[]}
 */
export function getInstancesConfig() {
    const config = readRawConfig();
    const instances = config.backend?.pool?.instances || [];

    return instances.map(inst => ({
        name: inst.name,
        userDataMark: inst.userDataMark || null,
        proxy: inst.proxy ? {
            enable: inst.proxy.enable || false,
            type: inst.proxy.type || 'http',
            host: inst.proxy.host || '',
            port: inst.proxy.port || 0
        } : null,
        workers: (inst.workers || []).map(w => ({
            name: w.name,
            type: w.type,
            mergeTypes: w.mergeTypes || [],
            mergeMonitor: w.mergeMonitor || null
        }))
    }));
}

/**
 * Save instance configuration
 * @param {object[]} data - Example Configuration List
 */
export function saveInstancesConfig(data) {
    const config = readRawConfig();

    if (!config.backend) config.backend = {};
    if (!config.backend.pool) config.backend.pool = {};

    // Convert to YAML format
    config.backend.pool.instances = data.map(inst => {
        const result = {
            name: inst.name
        };

        if (inst.userDataMark) {
            result.userDataMark = inst.userDataMark;
        }

        if (inst.proxy && inst.proxy.enable) {
            result.proxy = {
                enable: true,
                type: inst.proxy.type || 'http',
                host: inst.proxy.host,
                port: inst.proxy.port
            };
            if (inst.proxy.username) result.proxy.user = inst.proxy.username;
            if (inst.proxy.password) result.proxy.passwd = inst.proxy.password;
        }

        result.workers = (inst.workers || []).map(w => {
            const worker = {
                name: w.name,
                type: w.type
            };
            if (w.type === 'merge' && w.mergeTypes) {
                worker.mergeTypes = w.mergeTypes;
                if (w.mergeMonitor) worker.mergeMonitor = w.mergeMonitor;
            }
            return worker;
        });

        return result;
    });

    writeConfig(config);
}

/**
 * Get Adapter Configuration
 * @returns {object}
 */
export function getAdaptersConfig() {
    const config = readRawConfig();
    return config.backend?.adapter || {};
}

/**
 * Save adapter configuration
 * @param {object} data - Adapter Configuration (key pairs))
 */
export function saveAdaptersConfig(data) {
    const config = readRawConfig();

    if (!config.backend) config.backend = {};

    // Merge rather than overwrite, keep other adapters configurations
    config.backend.adapter = {
        ...(config.backend.adapter || {}),
        ...data
    };

    writeConfig(config);
}

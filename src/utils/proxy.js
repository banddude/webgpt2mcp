/**
 * @fileoverview Proxy Matching Module
 * @description To Configure HTTP/SOCKS5 Proxy Converts To Playwright Available proxy configuration, and adopted as required proxy-chain Build Local HTTP Agent Bridge..
 */

import { anonymizeProxy, closeAnonymizedProxy } from 'proxy-chain';
import { logger } from './logger.js';

// Global proxy status: for clean-up proxy-chain Created Local Agent Resource
const proxyState = {
    anonymizedProxyUrl: null,  // After Conversion HTTP Proxy Address
    originalProxyUrl: null      // Original proxy address
};

/**
 * Build Proxy URL
 * @param {object} proxyConfig - Proxy Configuration Object
 * @param {string} proxyConfig.type - Proxy Type ('http' or 'socks5')
 * @param {string} proxyConfig.host - Proxy Address
 * @param {number} proxyConfig.port - Proxy Port
 * @param {string} [proxyConfig.user] - Optional Username
 * @param {string} [proxyConfig.passwd] - Optional Password
 * @returns {string} - proxy URL
 */
export function buildProxyUrl(proxyConfig) {
    const { type, host, port, user, passwd } = proxyConfig;

    // Build a proxy with authentication URL
    if (user && passwd) {
        return `${type}://${user}:${passwd}@${host}:${port}`;
    }

    // Build proxy without authentication URL
    if (type === 'socks5') {
        return `socks5://${host}:${port}`;
    }

    return `http://${host}:${port}`;
}

/**
 * Convert Agent to HTTP proxy
 * - HTTP Agent: Go straight back
 * - SOCKS5 Agent: Use proxy-chain Convert to Local HTTP proxy
 * @param {object} proxyConfig - Proxy Configuration Object
 * @returns {Promise<string|null>} - After Conversion HTTP proxy URL, Return if no proxy is required null
 */
export async function getHttpProxy(proxyConfig) {
    if (!proxyConfig || !proxyConfig.enable) {
        return null;
    }

    const { type, host, port } = proxyConfig;
    const originalUrl = buildProxyUrl(proxyConfig);

    // If HTTP Agent, go straight back.
    if (type === 'http') {
        logger.debug('Agent', `use HTTP proxy: ${host}:${port}`);
        return originalUrl;
    }

    // If SOCKS5 Agent, need to be converted to HTTP proxy
    if (type === 'socks5') {
        try {
            logger.info('Agent', `Detected SOCKS5 Proxy, conversion to HTTP proxy: ${host}:${port}`);
            const httpProxyUrl = await anonymizeProxy(originalUrl);

            // Save status for subsequent cleanup
            proxyState.anonymizedProxyUrl = httpProxyUrl;
            proxyState.originalProxyUrl = originalUrl;

            logger.info('Agent', `SOCKS5 Proxy converted to HTTP proxy: ${httpProxyUrl}`);
            return httpProxyUrl;
        } catch (error) {
            logger.error('Agent', `SOCKS5 Proxy conversion failed: ${error.message}`);
            throw error;
        }
    }

    logger.warn('Agent', `Unsupported Proxy Type: ${type}`);
    return null;
}

/**
 * Fetching proxy configuration for browser
 * Back Playwright Available proxy objects
 * @param {object} proxyConfig - Proxy Configuration Object
 * @returns {Promise<object|null>} - Playwright Proxy Configuration Object
 */
export async function getBrowserProxy(proxyConfig) {
    if (!proxyConfig || !proxyConfig.enable) {
        return null;
    }

    const { type, host, port, user, passwd } = proxyConfig;

    // Build Proxy URL String
    // Note:Camoufox Yeah. socks5:// protocol use new URL().origin I'll be back. null
    // So we go straight back to complete. URL String, let Camoufox use new URL().href
    let proxyUrl;
    if (user && passwd) {
        // Proxy Format with Authentication: protocol://user:passwd@host:port
        const protocol = type === 'socks5' ? 'socks5' : 'http';
        proxyUrl = `${protocol}://${encodeURIComponent(user)}:${encodeURIComponent(passwd)}@${host}:${port}`;
    } else {
        // Do not authenticate proxy format: protocol://host:port
        if (type === 'socks5') {
            proxyUrl = `socks5://${host}:${port}`;
        } else {
            proxyUrl = `http://${host}:${port}`;
        }
    }

    logger.info('Agent', `Proxy Configuration: ${type}://${host}:${port}${user? ' (With authentication)': ''}`);

    // Directly returns string format,Camoufox It'll solve right.
    return proxyUrl;
}

/**
 * Clean-up of proxy resources
 * Close by proxy-chain Created Local Proxy
 */
export async function cleanupProxy() {
    if (proxyState.anonymizedProxyUrl) {
        try {
            logger.debug('Agent', 'We\'re closing the local proxy bridge....');
            await closeAnonymizedProxy(proxyState.anonymizedProxyUrl, true);
            logger.debug('Agent', 'Local proxy bridge is closed.');

            // Clear Status
            proxyState.anonymizedProxyUrl = null;
            proxyState.originalProxyUrl = null;
        } catch (error) {
            logger.error('Agent', `Failed to close local proxy bridge: ${error.message}`);
        }
    }
}

/**
 * Replacing configuration from configuration file
 * @param {object} config - Configure Object
 * @returns {object|null} - Proxy Configure Object or null
 */
export function getProxyConfig(config) {
    if (config?.browser?.proxy?.enable) {
        return config.browser.proxy;
    }
    return null;
}

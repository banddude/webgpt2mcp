/**
 * @fileoverview Resource Download Module
 * @description Picture Download & Base64 Convert
 */

import { logger } from '../../utils/logger.js';

/**
 * Whether or not to try again the error of judgment
 * @param {string} message - Error message
 * @returns {boolean}
 */
function isRetryableError(message) {
    return /timeout|network|econnreset|econnrefused|etimedout|disconnected|tls|socket/i.test(message);
}

/**
 * Download pictures using page context and convert them to Base64
 * Automatically inherits pages Cookie and Session, Addressing the issue of jurisdiction
 * @param {string} url - image URL
 * @param {import('playwright-core').Page} page - Playwright page object
 * @param {object} [options] - Optional Configuration
 * @param {number} [options.timeout=60000] - Timeout (ms))
 * @param {number} [options.retries=3] - Maximum number of retries
 * @param {number} [options.retryDelay=1000] - Retry delay base (ms))
 * @returns {Promise<{ image?: string, imageUrl?: string, error?: string }>} Download Results (includes original URL)
 */
export async function useContextDownload(url, page, options = {}) {
    const { timeout = 120000, retries = 3, retryDelay = 1000 } = options;
    // At least one attempt. (retries=0 Means you don't try again, but you still need to download it once.)
    const maxAttempts = Math.max(1, retries);

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
            const response = await page.request.get(url, { timeout });

            if (!response.ok()) {
                const status = response.status();
                // 5xx Errors to try again
                if (status >= 500 && attempt < maxAttempts) {
                    logger.warn('download', `HTTP ${status}, retry ${attempt}/${maxAttempts}...`);
                    await new Promise(r => setTimeout(r, retryDelay * attempt));
                    continue;
                }
                return { error: `Download failed: HTTP ${status}`, imageUrl: url };
            }

            const buffer = await response.body();
            const base64 = buffer.toString('base64');
            const contentType = response.headers()['content-type'] || 'image/png';
            const mimeType = contentType.split(';')[0].trim();

            return { image: `data:${mimeType};base64,${base64}`, imageUrl: url };
        } catch (e) {
            if (isRetryableError(e.message) && attempt < maxAttempts) {
                logger.warn('download', `${e.message}, retry ${attempt}/${maxAttempts}...`);
                await new Promise(r => setTimeout(r, retryDelay * attempt));
                continue;
            }
            return { error: `Results obtained, but errors were encountered while downloading pictures: ${e.message}`, imageUrl: url };
        }
    }

    return { error: 'Download failed: Maximum number of retries reached', imageUrl: url };
}

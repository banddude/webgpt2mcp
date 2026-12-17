/**
 * @fileoverview Request for historical records management module
 * @description use SQLite Storage request/Support local storage of media files in response to history
 */

import Database from 'better-sqlite3';
import fs from 'fs/promises';
import path from 'path';
import { logger } from './logger.js';

const DATA_DIR = path.join(process.cwd(), 'data', 'history');
const DB_PATH = path.join(DATA_DIR, 'history.db');
const MEDIA_DIR = path.join(DATA_DIR, 'media');

/** @type {Database.Database|null} */
let db = null;

/**
 * Initialization of the historical records database
 * @returns {Database.Database}
 */
export async function initHistoryDb() {
    if (db) return db;

    // Make sure the directory exists.
    await fs.mkdir(DATA_DIR, { recursive: true });
    await fs.mkdir(MEDIA_DIR, { recursive: true });

    db = new Database(DB_PATH);

    // Create Table
    db.exec(`
        CREATE TABLE IF NOT EXISTS requests (
            id TEXT PRIMARY KEY,
            created_at INTEGER NOT NULL,
            model_id TEXT,
            model_name TEXT,
            prompt TEXT,
            input_images TEXT,
            response_text TEXT,
            reasoning_content TEXT,
            response_media TEXT,
            status TEXT DEFAULT 'pending',
            error_message TEXT,
            duration_ms INTEGER,
            is_streaming INTEGER DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_created_at ON requests(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_status ON requests(status);
        CREATE INDEX IF NOT EXISTS idx_model_id ON requests(model_id);
    `);

    logger.info('History', 'Database initialization complete');
    return db;
}

/**
 * Access to database examples
 * @returns {Database.Database}
 */
function getDb() {
    if (!db) {
        throw new Error('History database not initialized, please call first initHistoryDb()');
    }
    return db;
}

/**
 * Create History
 * @param {object} data - Recording data
 * @returns {string} Records ID
 */
export function createRecord(data) {
    const db = getDb();
    const stmt = db.prepare(`
        INSERT INTO requests (id, created_at, model_id, model_name, prompt, input_images, status, is_streaming)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    stmt.run(
        data.id,
        Date.now(),
        data.modelId || null,
        data.modelName || null,
        data.prompt || null,
        data.inputImages ? JSON.stringify(data.inputImages) : null,
        data.status || 'pending',
        data.isStreaming ? 1 : 0
    );

    return data.id;
}

/**
 * Update historical records
 * @param {string} id - Records ID
 * @param {object} updates - Update Data
 */
export function updateRecord(id, updates) {
    const db = getDb();

    const fields = [];
    const values = [];

    if (updates.status !== undefined) {
        fields.push('status = ?');
        values.push(updates.status);
    }
    if (updates.responseText !== undefined) {
        fields.push('response_text = ?');
        values.push(updates.responseText);
    }
    if (updates.reasoningContent !== undefined) {
        fields.push('reasoning_content = ?');
        values.push(updates.reasoningContent);
    }
    if (updates.responseMedia !== undefined) {
        fields.push('response_media = ?');
        values.push(typeof updates.responseMedia === 'string' ? updates.responseMedia : JSON.stringify(updates.responseMedia));
    }
    if (updates.errorMessage !== undefined) {
        fields.push('error_message = ?');
        values.push(updates.errorMessage);
    }
    if (updates.durationMs !== undefined) {
        fields.push('duration_ms = ?');
        values.push(updates.durationMs);
    }

    if (fields.length === 0) return;

    values.push(id);
    const stmt = db.prepare(`UPDATE requests SET ${fields.join(', ')} WHERE id = ?`);
    stmt.run(...values);
}

/**
 * Get History List
 * @param {object} filters - Filter Conditions
 * @param {number} page - Page Number (from) 1 Here we go.)
 * @param {number} pageSize - Number of pages per page
 * @returns {{items: object[], total: number, page: number, pageSize: number}}
 */
export function getList(filters = {}, page = 1, pageSize = 20) {
    const db = getDb();

    const conditions = [];
    const params = [];

    if (filters.status && filters.status !== 'all') {
        conditions.push('status = ?');
        params.push(filters.status);
    }
    if (filters.modelId) {
        conditions.push('model_id LIKE ?');
        params.push(`%${filters.modelId}%`);
    }
    if (filters.search) {
        conditions.push('(prompt LIKE ? OR response_text LIKE ?)');
        params.push(`%${filters.search}%`, `%${filters.search}%`);
    }
    if (filters.startDate) {
        conditions.push('created_at >= ?');
        params.push(new Date(filters.startDate).setHours(0, 0, 0, 0));
    }
    if (filters.endDate) {
        conditions.push('created_at <= ?');
        params.push(new Date(filters.endDate).setHours(23, 59, 59, 999));
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    // Total acquisitions
    const countStmt = db.prepare(`SELECT COUNT(*) as count FROM requests ${whereClause}`);
    const { count: total } = countStmt.get(...params);

    // Get Page Break Data
    const offset = (page - 1) * pageSize;
    const dataStmt = db.prepare(`
        SELECT * FROM requests ${whereClause}
        ORDER BY created_at DESC
        LIMIT ? OFFSET ?
    `);
    const items = dataStmt.all(...params, pageSize, offset).map(row => ({
        ...row,
        inputImages: row.input_images ? JSON.parse(row.input_images) : [],
        responseMedia: row.response_media ? JSON.parse(row.response_media) : [],
        isStreaming: row.is_streaming === 1
    }));

    return { items, total, page, pageSize };
}

/**
 * Retrieving individual record details
 * @param {string} id - Records ID
 * @returns {object|null}
 */
export function getDetail(id) {
    const db = getDb();
    const stmt = db.prepare('SELECT * FROM requests WHERE id = ?');
    const row = stmt.get(id);

    if (!row) return null;

    return {
        ...row,
        inputImages: row.input_images ? JSON.parse(row.input_images) : [],
        responseMedia: row.response_media ? JSON.parse(row.response_media) : [],
        isStreaming: row.is_streaming === 1
    };
}

/**
 * Oracle deployment safety compatibility helpers. Upstream admin routes import
 * these symbols, but the public history schema has no conversation URL column.
 * Return no cloud-delete targets; local history deletion still works normally.
 */
export function getDeleteTargetsByIds(_ids) {
    return [];
}

export function getDeleteTargetsByDateRange(_startDate, _endDate) {
    return [];
}

/**
 * Delete Record
 * @param {string[]} ids - Record to be deleted ID array
 * @returns {number} Number of records removed
 */
export async function deleteRecords(ids) {
    if (!ids || ids.length === 0) return 0;

    const db = getDb();

    // Access media files to delete records first
    const placeholders = ids.map(() => '?').join(',');
    const selectStmt = db.prepare(`SELECT response_media FROM requests WHERE id IN (${placeholders})`);
    const rows = selectStmt.all(...ids);

    // Remove associated media files
    for (const row of rows) {
        if (row.response_media) {
            try {
                const media = JSON.parse(row.response_media);
                for (const item of media) {
                    if (item.localPath) {
                        try {
                            await fs.unlink(item.localPath);
                        } catch (e) {
                            // File may not exist, ignore
                        }
                    }
                }
            } catch (e) {
                // JSON Parsing failed, Ignored
            }
        }
    }

    // Delete database records
    const deleteStmt = db.prepare(`DELETE FROM requests WHERE id IN (${placeholders})`);
    const result = deleteStmt.run(...ids);

    return result.changes;
}

/**
 * Delete records by date range
 * @param {string} startDate - Start date (YYYY-MM-DD)
 * @param {string} endDate - End date (YYYY-MM-DD)
 * @returns {number} Number of records removed
 */
export async function deleteByDateRange(startDate, endDate) {
    const db = getDb();

    const start = new Date(startDate).setHours(0, 0, 0, 0);
    const end = new Date(endDate).setHours(23, 59, 59, 999);

    // Get the records to delete first. ID
    const selectStmt = db.prepare('SELECT id FROM requests WHERE created_at >= ? AND created_at <= ?');
    const rows = selectStmt.all(start, end);
    const ids = rows.map(r => r.id);

    return await deleteRecords(ids);
}

/**
 * Save Media Files to Local
 * @param {string} dataUri - data URI Formatted Media Data
 * @param {string} requestId - request ID
 * @param {string|null} originalUrl - Original Download URL(For retrying)
 * @returns {{type: string, originalUrl: string, localPath: string, status: string}}
 */
export async function saveMediaToFile(dataUri, requestId, originalUrl = null) {
    const result = {
        type: 'unknown',
        originalUrl: originalUrl,  // Save Original URL For retrying
        localPath: null,
        status: 'pending'
    };

    try {
        // parse data URI
        const match = dataUri.match(/^data:([^;]+);base64,(.+)$/);
        if (!match) {
            // If it wasn't, data URI, Maybe it's normal. URL
            result.originalUrl = dataUri;
            result.status = 'external';
            return result;
        }

        const [, mimeType, base64Data] = match;
        result.type = mimeType.startsWith('image/') ? 'image' : mimeType.startsWith('video/') ? 'video' : 'file';

        // Determine File Extension
        const extMap = {
            'image/png': 'png',
            'image/jpeg': 'jpg',
            'image/gif': 'gif',
            'image/webp': 'webp',
            'video/mp4': 'mp4',
            'video/webm': 'webm'
        };
        const ext = extMap[mimeType] || mimeType.split('/')[1] || 'bin';

        // Generate File Name
        const filename = `${requestId}_${Date.now()}.${ext}`;
        const filePath = path.join(MEDIA_DIR, filename);

        // Writing files
        const buffer = Buffer.from(base64Data, 'base64');
        await fs.writeFile(filePath, buffer);

        result.localPath = filePath;
        result.status = 'downloaded';

        logger.debug('History', `Media files saved: ${filename}`);
    } catch (error) {
        logger.error('History', `Failed to save media files: ${error.message}`);
        result.status = 'failed';
    }

    return result;
}

/**
 * Processing media content in response
 * @param {object} result - Generate Results {text, image, imageUrl, reasoning}
 * @param {string} requestId - request ID
 * @returns {object[]} Media Info Numerations
 */
export async function processResponseMedia(result, requestId) {
    const media = [];

    // Handle directly returned pictures/Video (with raw) URL)
    if (result.image) {
        const mediaInfo = await saveMediaToFile(result.image, requestId, result.imageUrl || null);
        media.push(mediaInfo);
    }

    // from markdown in which to extract pictures (these are not original) URL)
    if (result.text) {
        const mdImagePattern = /!\[([^\]]*)\]\((data:[^)]+)\)/g;
        let match;
        while ((match = mdImagePattern.exec(result.text)) !== null) {
            const dataUri = match[2];
            const mediaInfo = await saveMediaToFile(dataUri, requestId, null);
            media.push(mediaInfo);
        }
    }

    return media;
}

/**
 * Failed to retry download medium
 * @param {string} id - Records ID
 * @param {number} mediaIndex - Media Index
 * @param {Function} [downloadFn] - optional download function (down with context in browser))
 * @returns {{success: boolean, message: string}}
 */
export async function retryMediaDownload(id, mediaIndex, downloadFn = null) {
    const record = getDetail(id);
    if (!record) {
        return { success: false, message: 'record not found' };
    }

    const media = record.responseMedia;
    if (!media || mediaIndex >= media.length) {
        return { success: false, message: 'Media Index Invalid' };
    }

    const item = media[mediaIndex];
    if (item.status === 'downloaded' && item.localPath) {
        // Check if the file exists
        try {
            await fs.access(item.localPath);
            return { success: true, message: 'Media Downloaded' };
        } catch {
            // File does not exist. Try again.
        }
    }

    if (!item.originalUrl) {
        return { success: false, message: 'No original URL, Could not retry download' };
    }

    // Download (recommended) or simple using the context of the browser HTTP Download (backup))
    try {
        let dataUri = null;

        if (downloadFn) {
            // Download using the context of the browser
            logger.info('History', `Download with Browser: ${item.originalUrl}`);
            const result = await downloadFn(item.originalUrl);
            if (result.error) {
                return { success: false, message: result.error };
            }
            dataUri = result.image;
        } else {
            // Backup: Simple HTTP Download (for which authentication is required) URL It could fail.)
            logger.info('History', `use HTTP download: ${item.originalUrl}`);
            const response = await fetch(item.originalUrl, {
                timeout: 60000,
                headers: {
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
                }
            });

            if (!response.ok) {
                return { success: false, message: `Download failed: HTTP ${response.status}(Could require authentication)` };
            }

            const buffer = Buffer.from(await response.arrayBuffer());
            const contentType = response.headers.get('content-type') || 'application/octet-stream';
            const mimeType = contentType.split(';')[0].trim();
            dataUri = `data:${mimeType};base64,${buffer.toString('base64')}`;
        }

        // Save to File
        const saved = await saveMediaToFile(dataUri, id, item.originalUrl);

        if (saved.status === 'downloaded') {
            // Update records
            media[mediaIndex] = {
                ...item,
                ...saved
            };
            updateRecord(id, { responseMedia: media });

            logger.info('History', `Media download successfully retried: ${saved.localPath}`);
            return { success: true, message: 'Download succeeded' };
        } else {
            return { success: false, message: 'Failed to save file' };
        }

    } catch (error) {
        logger.error('History', `Failed to retry download in the media: ${error.message}`);
        return { success: false, message: `Download failed: ${error.message}` };
    }
}

/**
 * Access to statistical summaries
 * @param {object} filters - Filter Conditions
 * @returns {{total: number, success: number, failed: number, avgDuration: number}}
 */
export function getStats(filters = {}) {
    const db = getDb();

    const conditions = [];
    const params = [];

    if (filters.startDate) {
        conditions.push('created_at >= ?');
        params.push(new Date(filters.startDate).setHours(0, 0, 0, 0));
    }
    if (filters.endDate) {
        conditions.push('created_at <= ?');
        params.push(new Date(filters.endDate).setHours(23, 59, 59, 999));
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const stmt = db.prepare(`
        SELECT
            COUNT(*) as total,
            SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) as success,
            SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) as failed,
            AVG(CASE WHEN duration_ms IS NOT NULL THEN duration_ms ELSE NULL END) as avgDuration
        FROM requests ${whereClause}
    `);

    const result = stmt.get(...params);
    return {
        total: result.total || 0,
        success: result.success || 0,
        failed: result.failed || 0,
        avgDuration: Math.round(result.avgDuration || 0)
    };
}

/**
 * Get a list of available models (from historical records))
 * @returns {string[]}
 */
export function getModelList() {
    const db = getDb();
    const stmt = db.prepare('SELECT DISTINCT model_id FROM requests WHERE model_id IS NOT NULL ORDER BY model_id');
    return stmt.all().map(r => r.model_id);
}

/**
 * Get Media Directory Path
 * @returns {string}
 */
export function getMediaDir() {
    return MEDIA_DIR;
}

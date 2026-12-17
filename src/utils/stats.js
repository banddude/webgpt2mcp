/**
 * @fileoverview Request for statistical management module
 * @description Store successfully by date/Could not close temporary folder:%s
 */

import { promises as fs } from 'fs';
import path from 'path';

// Log Directory
const LOG_DIR = path.join(process.cwd(), 'data', 'logs');

/**
 * Path to the statistical file for the specified date
 * @param {string} date - YYYY-MM-DD _Other Organiser
 * @returns {string}
 */
function getStatsFilePath(date) {
    return path.join(LOG_DIR, `stats_${date}.json`);
}

/**
 * Get today's date string
 * @returns {string} YYYY-MM-DD format
 */
function getTodayDateStr() {
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

// Memory Cache: Statistics Today
let todayStats = { success: 0, failed: 0 };
let todayDate = getTodayDateStr();

/**
 * Ensure log directory exists
 */
async function ensureLogDir() {
    try {
        await fs.mkdir(LOG_DIR, { recursive: true });
    } catch { /* Ignore Existing Error */ }
}

/**
 * Check and switch date (auto reset caches over sky))
 */
async function checkDateRollover() {
    const currentDate = getTodayDateStr();
    if (currentDate !== todayDate) {
        // Can not open message
        await saveStats(todayDate, todayStats);
        // Reset to a new day
        todayDate = currentDate;
        todayStats = { success: 0, failed: 0 };
        // Try loading data available today
        await loadTodayStats();
    }
}

/**
 * Save Statistics to File
 * @param {string} date - date
 * @param {object} stats - Statistics
 */
async function saveStats(date, stats) {
    await ensureLogDir();
    const filePath = getStatsFilePath(date);
    await fs.writeFile(filePath, JSON.stringify(stats, null, 2));
}

/**
 * Load Statistics Today (call on service start-up))
 */
export async function loadTodayStats() {
    await ensureLogDir();
    todayDate = getTodayDateStr();
    const filePath = getStatsFilePath(todayDate);

    try {
        const data = await fs.readFile(filePath, 'utf-8');
        todayStats = JSON.parse(data);
    } catch {
        todayStats = { success: 0, failed: 0 };
    }

    return todayStats;
}

/**
 * Increase success count
 */
export async function incrementSuccess() {
    await checkDateRollover();
    todayStats.success++;
    await saveStats(todayDate, todayStats);
}

/**
 * Increase the number of failures
 */
export async function incrementFailed() {
    await checkDateRollover();
    todayStats.failed++;
    await saveStats(todayDate, todayStats);
}

/**
 * Get Statistics Today
 * @returns {{success: number, failed: number}}
 */
export function getTodayStats() {
    // Check whether the sky is crossed (sync version, only unsaved))
    const currentDate = getTodayDateStr();
    if (currentDate !== todayDate) {
        // Returns empty data, waiting for next writing to trigger processing across the sky
        return { success: 0, failed: 0 };
    }
    return { ...todayStats };
}

/**
 * Summary statistics within date of acquisition
 * @param {string} startDate - Start date YYYY-MM-DD
 * @param {string} endDate - End date YYYY-MM-DD
 * @returns {Promise<{success: number, failed: number, days: number}>}
 */
export async function getStatsRange(startDate, endDate) {
    const result = { success: 0, failed: 0, days: 0 };

    const start = new Date(startDate);
    const end = new Date(endDate);

    for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
        const dateStr = d.toISOString().split('T')[0];
        const filePath = getStatsFilePath(dateStr);

        try {
            const data = await fs.readFile(filePath, 'utf-8');
            const stats = JSON.parse(data);
            result.success += stats.success || 0;
            result.failed += stats.failed || 0;
            result.days++;
        } catch {
            // File does not exist, Skip
        }
    }

    return result;
}

/**
 * Delete statistical files within date range
 * @param {string} startDate - Start date YYYY-MM-DD
 * @param {string} endDate - End date YYYY-MM-DD
 * @returns {Promise<{deleted: number}>}
 */
export async function clearStatsRange(startDate, endDate) {
    let deleted = 0;

    const start = new Date(startDate);
    const end = new Date(endDate);

    for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
        const dateStr = d.toISOString().split('T')[0];
        const filePath = getStatsFilePath(dateStr);

        try {
            await fs.unlink(filePath);
            deleted++;

            // Reset memory cache if today's file is deleted
            if (dateStr === todayDate) {
                todayStats = { success: 0, failed: 0 };
            }
        } catch {
            // File does not exist, Skip
        }
    }

    return { deleted };
}

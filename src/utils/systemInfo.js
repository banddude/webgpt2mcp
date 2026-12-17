/**
 * @fileoverview System Information Tool Module
 * @description Provide system status, data folder management, etc.
 */

import os from 'os';
import fs from 'fs';
import path from 'path';
import { logger } from './logger.js';

// Service start time
const startTime = Date.now();

// Version Information (from package.json Read)
let version = '1.0.0';
try {
    const pkgPath = path.join(process.cwd(), 'package.json');
    if (fs.existsSync(pkgPath)) {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        version = pkg.version || '1.0.0';
    }
} catch (e) { /* ignore */ }

// CPU Usage sample data
let lastCpuInfo = null;

/**
 * get CPU Usage rate (cross-platform))
 * @returns {number} CPU Percentage of usage
 */
function getCpuUsage() {
    const cpus = os.cpus();
    if (cpus.length === 0) return 0;

    let totalIdle = 0;
    let totalTick = 0;

    for (const cpu of cpus) {
        for (const type in cpu.times) {
            totalTick += cpu.times[type];
        }
        totalIdle += cpu.times.idle;
    }

    const currentInfo = { idle: totalIdle, total: totalTick };

    if (!lastCpuInfo) {
        lastCpuInfo = currentInfo;
        return 0; // First call cannot be calculated
    }

    const idleDiff = currentInfo.idle - lastCpuInfo.idle;
    const totalDiff = currentInfo.total - lastCpuInfo.total;
    lastCpuInfo = currentInfo;

    if (totalDiff === 0) return 0;
    const usage = 100 - (idleDiff / totalDiff * 100);
    return Math.round(usage * 10) / 10;
}

/**
 * Get System Status
 * @returns {object} System status information
 */
export function getSystemStatus() {
    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const usedMem = totalMem - freeMem;

    // Test run mode
    const isXvfb = !!process.env.XVFB_RUNNING;
    const isHeadless = process.env.HEADLESS === 'true';

    return {
        status: isXvfb ? 'xvfb' : (isHeadless ? 'headless' : 'normal'),
        version,
        systemVersion: `${os.type()} ${os.release()}`,
        uptime: Math.floor((Date.now() - startTime) / 1000),
        cpuUsage: getCpuUsage(),
        memoryUsage: {
            total: Math.round(totalMem / 1024 / 1024),
            used: Math.round(usedMem / 1024 / 1024),
            free: Math.round(freeMem / 1024 / 1024)
        }
    };
}

/**
 * Retrieving the list of data folders
 * @param {object[]} workers - current Worker Configure List
 * @returns {object[]} Data Folder Information
 */
export function getDataFolders(workers = []) {
    const dataDir = path.join(process.cwd(), 'data');

    if (!fs.existsSync(dataDir)) {
        return [];
    }

    const folders = [];
    const entries = fs.readdirSync(dataDir, { withFileTypes: true });

    // Build userDataDir -> workerName Map
    const workerMap = new Map();
    for (const w of workers) {
        if (w.userDataDir) {
            workerMap.set(path.basename(w.userDataDir), w.name);
        }
    }

    for (const entry of entries) {
        if (entry.isDirectory() && entry.name.startsWith('camoufoxUserData')) {
            const folderPath = path.join(dataDir, entry.name);
            let size = 0;

            // Calculating Folder Size (regression, but limit depth to avoid performance problems))
            try {
                size = getFolderSize(folderPath, 3);
            } catch (e) { /* ignore */ }

            folders.push({
                name: entry.name,
                path: `data/${entry.name}`,
                size: formatSize(size),
                sizeBytes: size,
                instance: workerMap.get(entry.name) || null
            });
        }
    }

    return folders;
}

/**
 * Delete the specified data folder
 * @param {string[]} folderNames - List of folder names to delete
 * @param {object[]} workers - current Worker Configure list (to check if it is in use))
 * @returns {{success: boolean, deleted: string[], errors: string[]}}
 */
export function deleteDataFolders(folderNames, workers = []) {
    const dataDir = path.join(process.cwd(), 'data');
    const deleted = [];
    const errors = [];

    // Build an active folder collection
    const inUse = new Set();
    for (const w of workers) {
        if (w.userDataDir) {
            inUse.add(path.basename(w.userDataDir));
        }
    }

    for (const name of folderNames) {
        // Security check: delete only camoufoxUserData Synchronising folder
        if (!name.startsWith('camoufoxUserData')) {
            errors.push(`${name}: Could not close temporary folder:%s`);
            continue;
        }

        // Check if it's working
        if (inUse.has(name)) {
            errors.push(`${name}: Synchronising folder Worker use`);
            continue;
        }

        const folderPath = path.join(dataDir, name);

        // Check if there's any.
        if (!fs.existsSync(folderPath)) {
            errors.push(`${name}: Synchronising folder`);
            continue;
        }

        // Delete Folder
        try {
            fs.rmSync(folderPath, { recursive: true, force: true });
            deleted.push(name);
            logger.info('system', `Deleted Data Folder: ${name}`);
        } catch (e) {
            errors.push(`${name}: ${e.message}`);
        }
    }

    return {
        success: errors.length === 0,
        deleted,
        errors
    };
}

/**
 * Clear temporary files
 * @param {string} tempDir - Temporary Directory Path
 * @returns {{success: boolean, cleaned: number}}
 */
export function clearTempFiles(tempDir) {
    if (!tempDir || !fs.existsSync(tempDir)) {
        return { success: true, cleaned: 0 };
    }

    let cleaned = 0;
    try {
        const files = fs.readdirSync(tempDir);
        for (const file of files) {
            try {
                fs.unlinkSync(path.join(tempDir, file));
                cleaned++;
            } catch (e) { /* ignore */ }
        }
        logger.info('system', `Cleared ${cleaned} A temporary document`);
    } catch (e) {
        logger.warn('system', `Failed to clear temporary file: ${e.message}`);
    }

    return { success: true, cleaned };
}

// ==================== Auxiliary Functions ====================

/**
 * Calculating Folder Size
 * @param {string} dirPath - Directory Path
 * @param {number} maxDepth - Maximum depth
 * @returns {number} Bytes
 */
function getFolderSize(dirPath, maxDepth) {
    if (maxDepth <= 0) return 0;

    let size = 0;
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });

    for (const entry of entries) {
        const fullPath = path.join(dirPath, entry.name);
        if (entry.isFile()) {
            try {
                size += fs.statSync(fullPath).size;
            } catch (e) { /* ignore */ }
        } else if (entry.isDirectory()) {
            size += getFolderSize(fullPath, maxDepth - 1);
        }
    }

    return size;
}

/**
 * Format File Size
 * @param {number} bytes - Bytes
 * @returns {string} Formatted Strings
 */
function formatSize(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
    return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

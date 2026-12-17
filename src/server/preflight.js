/**
 * @fileoverview Self-check module before server startup
 * @description Check Patch,Camoufox Executable,version.json, GeoLite2 Databases and better-sqlite3 Ready or not.
 */

import fs from 'fs';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import { logger } from '../utils/logger.js';
import { CAMOUFOX_PATCHES } from '../../scripts/postinstall.js';

const PROJECT_ROOT = process.cwd();

/**
 * Calculating Files MD5 Hash value
 * @param {string} filePath - File Path
 * @returns {string|null} MD5 Hash value, file does not return null
 */
function getFileMD5(filePath) {
    if (!fs.existsSync(filePath)) return null;

    const content = fs.readFileSync(filePath);
    return crypto.createHash('md5').update(content).digest('hex');
}

/**
 * get Camoufox Path to Executable Document (based on Platform))
 * @returns {string}
 */
function getCamoufoxExecutablePath() {
    const camoufoxDir = path.join(PROJECT_ROOT, 'camoufox');
    const platform = os.platform();

    if (platform === 'win32') {
        return path.join(camoufoxDir, 'camoufox.exe');
    } else if (platform === 'darwin') {
        return path.join(camoufoxDir, 'Camoufox.app', 'Contents', 'MacOS', 'camoufox');
    } else {
        return path.join(camoufoxDir, 'camoufox');
    }
}

/**
 * Perform server self-check before startup
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function preflight() {
    const errors = [];

    // 1. check better-sqlite3 Pre-compiled documents
    const sqlitePath = path.join(PROJECT_ROOT, 'node_modules', 'better-sqlite3', 'build', 'Release', 'better_sqlite3.node');
    if (!fs.existsSync(sqlitePath)) {
        errors.push('better-sqlite3 Synchronising folder failed:%s:%s: npm run init');
    }

    // 2. check camoufox-js Patch (passed) MD5 Compare, use postinstall.js Export Patch List)
    const patchDir = path.join(PROJECT_ROOT, 'patches');
    const targetDir = path.join(PROJECT_ROOT, 'node_modules', 'camoufox-js', 'dist');

    for (const [patchName, targetName] of Object.entries(CAMOUFOX_PATCHES)) {
        const patchPath = path.join(patchDir, patchName);
        const targetPath = path.join(targetDir, targetName);

        const patchHash = getFileMD5(patchPath);
        const targetHash = getFileMD5(targetPath);

        if (!patchHash) {
            // Patch source file does not exist, skip check
            continue;
        }

        if (patchHash !== targetHash) {
            errors.push('camoufox-js Patch not applied, please run: pnpm install');
            break; // Just once.
        }
    }

    // 3. check Camoufox Executable
    const executablePath = getCamoufoxExecutablePath();
    if (!fs.existsSync(executablePath)) {
        errors.push(`Camoufox Executable file missing, please run: npm run init`);
    }

    // 4. check version.json
    const versionJsonPath = path.join(PROJECT_ROOT, 'camoufox', 'version.json');
    if (!fs.existsSync(versionJsonPath)) {
        errors.push('camoufox/version.json Missing, please run: npm run init');
    }

    // 5. check GeoLite2-City.mmdb
    const geoDbPath = path.join(PROJECT_ROOT, 'camoufox', 'GeoLite2-City.mmdb');
    if (!fs.existsSync(geoDbPath)) {
        errors.push('camoufox/GeoLite2-City.mmdb Missing, please run: npm run init');
    }

    return {
        ok: errors.length === 0,
        errors
    };
}

/**
 * Execute self-inspection and exit the application if it fails
 */
export function runPreflight() {
    logger.info('server', 'Self-inspection in progress...');

    const result = preflight();

    if (!result.ok) {
        logger.error('server', 'Self-check failed, following dependence missing:');
        for (const err of result.errors) {
            logger.error('server', `  - ${err}`);
        }
        logger.error('server', 'tip: You can use npm run init -- -custom From the initial step of definition');
        // Exit Code 78 _Other Organiser/It's wrong to rely on it. The guard dog shouldn't start automatically.
        process.exit(78);
    }

    logger.info('server', 'Self-censorship');
}

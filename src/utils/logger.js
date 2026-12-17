/**
 * @fileoverview Console log module
 * @description Provide timetamps/Level/Colour log output of module name and support for controlling log level through environment variables.
 *
 * - Environmental variables:LOG_LEVEL=debug|info|warn|error
 * - Output Format:YYYY-MM-DD HH:mm:ss.SSS [LEVEL] [Module] Message | k=v...
 * - Log File:data/logs/system.log(More than 5MB Automatic Rotation)
 */

import process from 'process';
import fs from 'fs';
import path from 'path';

const LEVELS = ['debug', 'info', 'warn', 'error'];

// ANSI Colour Code
const COLORS = {
    reset: '\x1b[0m',
    red: '\x1b[31m',
    yellow: '\x1b[33m',
    blue: '\x1b[34m',
    white: '\x1b[37m'
};

// Log File Configuration
const LOG_DIR = path.join(process.cwd(), 'data', 'logs');
const LOG_FILE = path.join(LOG_DIR, 'system.log');
const LOG_FILE_OLD = path.join(LOG_DIR, 'system.log.old');
const MAX_LOG_SIZE = 5 * 1024 * 1024; // 5MB

// Ensure log directory exists
function ensureLogDir() {
    if (!fs.existsSync(LOG_DIR)) {
        fs.mkdirSync(LOG_DIR, { recursive: true });
    }
}

// Log rotation: More than 5MB Rename as.old
function rotateLogIfNeeded() {
    try {
        if (fs.existsSync(LOG_FILE)) {
            const stats = fs.statSync(LOG_FILE);
            if (stats.size >= MAX_LOG_SIZE) {
                // Remove old.old file
                if (fs.existsSync(LOG_FILE_OLD)) {
                    fs.unlinkSync(LOG_FILE_OLD);
                }
                // Rename Current Log
                fs.renameSync(LOG_FILE, LOG_FILE_OLD);
            }
        }
    } catch (e) {
        // Ignore rotation error
    }
}

// Writing Log File
function writeToFile(line) {
    try {
        ensureLogDir();
        rotateLogIfNeeded();
        fs.appendFileSync(LOG_FILE, line + '\n', 'utf8');
    } catch (e) {
        // Ignore writing errors
    }
}

// Retrieving colours by log level
function getColor(level) {
    switch (level.toLowerCase()) {
        case 'error':
            return COLORS.red;
        case 'warn':
            return COLORS.yellow;
        case 'info':
            return COLORS.white;
        case 'debug':
            return COLORS.blue;
        default:
            return COLORS.reset;
    }
}

function formatTime(date = new Date()) {
    const pad = (n, len = 2) => n.toString().padStart(len, '0');
    const yyyy = date.getFullYear();
    const MM = pad(date.getMonth() + 1);
    const dd = pad(date.getDate());
    const HH = pad(date.getHours());
    const mm = pad(date.getMinutes());
    const ss = pad(date.getSeconds());
    const SSS = pad(date.getMilliseconds(), 3);
    return `${yyyy}-${MM}-${dd} ${HH}:${mm}:${ss}.${SSS}`;
}

let currentLogLevel = (process.env.LOG_LEVEL || 'info').toLowerCase();

export function setLogLevel(level) {
    if (level && LEVELS.includes(level.toLowerCase())) {
        currentLogLevel = level.toLowerCase();
    }
}

function shouldLog(level) {
    const targetLevel = level.toLowerCase();
    const envIndex = LEVELS.indexOf(currentLogLevel);
    const targetIndex = LEVELS.indexOf(targetLevel);

    // If env level is invalid, default to info (index 1)
    const effectiveEnvIndex = envIndex === -1 ? 1 : envIndex;

    return targetIndex >= effectiveEnvIndex;
}

// You have to extract to the square brackets in front. meta Fields
const FRONT_META_KEYS = ['id', 'adapter', 'model'];

export function log(level, mod, msg, meta = {}) {
    if (!shouldLog(level)) return;

    const ts = formatTime();
    const levelMap = { debug: 'DBUG', info: 'INFO', warn: 'WARN', error: 'ERRO' };
    const levelTag = levelMap[level.toLowerCase()] || level.toUpperCase().slice(0, 4);

    // Replace line breaks in messages with ↵ Symbol, keep log as single line
    const sanitizedMsg = msg.replace(/\r?\n/g, ' ↵ ');

    // Extract key fields in square brackets
    const frontParts = [];
    const remainingMeta = {};
    for (const [k, v] of Object.entries(meta)) {
        if (FRONT_META_KEYS.includes(k) && v !== undefined && v !== null) {
            frontParts.push(`[${v}]`);
        } else {
            remainingMeta[k] = v;
        }
    }
    const frontStr = frontParts.length ? ' ' + frontParts.join(' ') : '';

    const base = `${ts} [${levelTag}] [${mod}]${frontStr} ${sanitizedMsg}`;

    const metaStr = Object.keys(remainingMeta).length
        ? ' | ' + Object.entries(remainingMeta).map(([k, v]) => {
            if (v instanceof Error) {
                return `${k}=${v.message}`;
            }
            if (typeof v === 'object' && v !== null) {
                try {
                    return `${k}=${JSON.stringify(v)}`;
                } catch (e) {
                    return `${k}=[Circular]`;
                }
            }
            return `${k}=${v}`;
        }).join(' ')
        : '';

    const line = base + metaStr;
    const color = getColor(level);
    const coloredLine = `${color}${line}${COLORS.reset}`;

    // Output to Console
    if (level === 'error') {
        console.error(coloredLine);
    } else if (level === 'warn') {
        console.warn(coloredLine);
    } else {
        console.log(coloredLine);
    }

    // Writing log file (without colour))
    writeToFile(line);
}

/**
 * Path to getting log files
 */
export function getLogPath() {
    return LOG_FILE;
}

/**
 * Path to the old log file
 */
export function getOldLogPath() {
    return LOG_FILE_OLD;
}

/**
 * Clear Log File
 */
export function clearLogs() {
    try {
        if (fs.existsSync(LOG_FILE)) {
            fs.unlinkSync(LOG_FILE);
        }
        if (fs.existsSync(LOG_FILE_OLD)) {
            fs.unlinkSync(LOG_FILE_OLD);
        }
        return true;
    } catch (e) {
        return false;
    }
}

/**
 * Read Log File (Return Last) N Okay.)
 * @param {number} lines - Read Lines
 * @returns {{logs: string[], total: number, file: string}}
 */
export function readLogs(lines = 200) {
    const result = { logs: [], total: 0, file: LOG_FILE };

    try {
        if (!fs.existsSync(LOG_FILE)) {
            return result;
        }

        const content = fs.readFileSync(LOG_FILE, 'utf8');
        const allLines = content.split('\n').filter(line => line.trim());
        result.total = allLines.length;

        // Return Last N Okay.
        result.logs = allLines.slice(-lines);
    } catch (e) {
        // Ignore reading errors
    }

    return result;
}

export const logger = {
    debug: (mod, msg, meta) => log('debug', mod, msg, meta),
    info: (mod, msg, meta) => log('info', mod, msg, meta),
    warn: (mod, msg, meta) => log('warn', mod, msg, meta),
    error: (mod, msg, meta) => log('error', mod, msg, meta),
    setLevel: setLogLevel,
    getLogPath,
    getOldLogPath,
    clearLogs,
    readLogs
};


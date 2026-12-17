/**
 * @fileoverview Script for initializing the running environment (CLI)
 * @description For downloading/Dependence to prepare for operation (e.g. Camoufox, better-sqlite3 etc.).
 *
 * Usage:
 *   npm run init                     # AutoInitiation (no proxy))
 *   npm run init -- -proxy           # AutoInitiation (Interactive Input Agent))
 *   npm run init -- -proxy=http://127.0.0.1:7890
 *   npm run init -- -proxy=socks5://user:pass@127.0.0.1:1080
 *   npm run init -- -custom          # Custom Mode
 */

import fs from 'fs';
import path from 'path';
import os from 'os';
import https from 'https';
import http from 'http';
import { fileURLToPath } from 'url';
import compressing from 'compressing';
import { logger } from '../src/utils/logger.js';
import { select, input } from '@inquirer/prompts';
import { SocksProxyAgent } from 'socks-proxy-agent';
import { HttpsProxyAgent } from 'https-proxy-agent';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.join(__dirname, '..');
const TEMP_DIR = path.join(PROJECT_ROOT, 'data', 'temp');

/**
 * Parsing command line proxy parameters
 * @returns {Promise<string|null>} proxy URL
 */
async function parseProxyArg() {
    // Find -proxy or -proxy=xxx parameters
    const proxyArg = process.argv.find(arg => arg.startsWith('-proxy'));

    if (!proxyArg) {
        return null;
    }

    // -proxy=http://... format
    if (proxyArg.includes('=')) {
        const proxyUrl = proxyArg.split('=')[1];
        if (proxyUrl) {
            logger.info('initialization', `Use proxy: ${proxyUrl}`);
            return proxyUrl;
        }
    }

    // -proxy Without arguments, interactive input
    logger.info('initialization', 'Please enter the proxy configuration...');

    const proxyType = await select({
        message: 'Proxy Type',
        choices: [
            { name: 'HTTP', value: 'http' },
            { name: 'SOCKS5', value: 'socks5' }
        ]
    });

    const host = await input({
        message: 'Proxy Address',
        default: '127.0.0.1',
        validate: (val) => val.trim().length > 0 || 'Address cannot be empty'
    });

    const port = await input({
        message: 'Proxy Port',
        default: '7890',
        validate: (val) => {
            const num = parseInt(val, 10);
            return (num > 0 && num <= 65535) || 'The port must be 1-65535 Number';
        }
    });

    const username = await input({
        message: 'Username (Optional. Back to the car.)',
    });

    const password = await input({
        message: 'Password (Optional. Back to the car.)',
    });

    // Build Proxy URL
    let proxyUrl = `${proxyType}://`;
    if (username && password) {
        proxyUrl += `${encodeURIComponent(username)}:${encodeURIComponent(password)}@`;
    } else if (username) {
        proxyUrl += `${encodeURIComponent(username)}@`;
    }
    proxyUrl += `${host}:${port}`;

    logger.info('initialization', `Use proxy: ${proxyUrl}`);
    return proxyUrl;
}

// Ensure a temporary directory exists
if (!fs.existsSync(TEMP_DIR)) {
    fs.mkdirSync(TEMP_DIR, { recursive: true });
}

/**
 * get Node.js ABI Version
 */
function getNodeABI() {
    return process.versions.modules;
}

/**
 * Access to Platform Information
 */
function getPlatformInfo() {
    const platform = os.platform();
    const arch = os.arch();
    const nodeVersion = process.version;
    const abi = getNodeABI();

    return { platform, arch, nodeVersion, abi };
}

/**
 * Validation Platform Support
 */
function validatePlatform(platform, arch) {
    const supported = {
        'win32': ['x64'],
        'darwin': ['x64', 'arm64'],
        'linux': ['x64', 'arm64']
    };

    if (!supported[platform] || !supported[platform].includes(arch)) {
        return false;
    }

    return true;
}

/**
 * Authentication Node.js ABI Version support
 */
function validateABI(abi) {
    const supportedABIs = [115, 121, 123, 125, 127, 128, 130, 131, 132, 133, 135, 136, 137, 139, 140, 141];
    return supportedABIs.includes(parseInt(abi, 10));
}

/**
 * Download files (with progress, flow, support for retrying))
 * @param {string} url - Download Address
 * @param {string} destPath - Destination File Path
 * @param {string|null} proxyUrl - proxy URL(Support http:// and socks5://)
 * @param {number} maxRetries - Maximum number of retries
 */
async function downloadFile(url, destPath, proxyUrl = null, maxRetries = 3) {
    if (proxyUrl) {
        const proxyType = proxyUrl.startsWith('socks') ? 'SOCKS5' : 'HTTP';
        logger.info('initialization', `use ${proxyType} proxy: ${proxyUrl}`);
    }

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
        try {
            if (attempt > 1) {
                logger.info('initialization', `I don't think so. ${attempt}/${maxRetries} Try downloading again...`);
                // Delete failed file before
                try {
                    if (fs.existsSync(destPath)) {
                        fs.unlinkSync(destPath);
                    }
                } catch (e) { }
            } else {
                logger.info('initialization', `Start Downloading: ${url}`);
            }

            await downloadFileOnce(url, destPath, proxyUrl);
            return destPath;
        } catch (error) {
            logger.error('initialization', `Download failed (Try ${attempt}/${maxRetries}): ${error.message}`);

            if (attempt === maxRetries) {
                throw error;
            }

            // Retry after waiting (Incremental delay))
            const delay = attempt * 2000;
            logger.info('initialization', `${delay / 1000} Try again in seconds....`);
            await new Promise(resolve => setTimeout(resolve, delay));
        }
    }
}

/**
 * Single download attempt (internal function))
 * use Node.js Native http/https Modules, support SOCKS5 and HTTP proxy
 */
async function downloadFileOnce(url, destPath, proxyUrl = null) {
    const IDLE_TIMEOUT = 180000; // 3 No data transfer in minutes is timed out.

    return new Promise((resolve, reject) => {
        const urlObj = new URL(url);
        const isHttps = urlObj.protocol === 'https:';

        let requestOptions = {
            hostname: urlObj.hostname,
            port: urlObj.port || (isHttps ? 443 : 80),
            path: urlObj.pathname + urlObj.search,
            method: 'GET',
            headers: {
                'User-Agent': 'Wget/1.21.4 (linux-gnu)',
                'Accept': '*/*',
                'Accept-Encoding': 'identity',
                'Connection': 'keep-alive'
            }
        };

        // Create Proxy agent
        let httpModule = isHttps ? https : http;
        let agent = null;

        if (proxyUrl) {
            if (proxyUrl.startsWith('socks')) {
                // SOCKS5 Agent, use socks-proxy-agent
                logger.debug('initialization', `use SOCKS5 proxy: ${proxyUrl}`);
                agent = new SocksProxyAgent(proxyUrl);
            } else if (proxyUrl.startsWith('http')) {
                // HTTP Agent, use https-proxy-agent
                logger.debug('initialization', `use HTTP proxy: ${proxyUrl}`);
                agent = new HttpsProxyAgent(proxyUrl);
            }
        }

        // Add agent To Request Options
        if (agent) {
            requestOptions.agent = agent;
        }

        const fileStream = fs.createWriteStream(destPath);
        let downloadedSize = 0;
        let totalSize = 0;
        let lastLogTime = Date.now();
        let finished = false;
        let idleTimer = null;
        let req = null;

        const resetIdleTimer = () => {
            if (idleTimer) clearTimeout(idleTimer);
            idleTimer = setTimeout(() => {
                if (!finished) {
                    const error = new Error(`Download timeout: ${IDLE_TIMEOUT / 1000} No data received in seconds`);
                    cleanup();
                    reject(error);
                }
            }, IDLE_TIMEOUT);
        };

        const cleanup = () => {
            finished = true;
            if (idleTimer) clearTimeout(idleTimer);
            if (req) {
                try { req.destroy(); } catch (e) { }
            }
            fileStream.close();
        };

        const handleResponse = (res) => {
            resetIdleTimer();

            // Handle Redirection
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                cleanup();
                try { fs.unlinkSync(destPath); } catch (e) { }
                logger.info('initialization', `Redirect to: ${res.headers.location}`);
                // Recursive Call Processing Redirection
                downloadFileOnce(res.headers.location, destPath, proxyUrl)
                    .then(resolve)
                    .catch(reject);
                return;
            }

            if (res.statusCode !== 200) {
                cleanup();
                try { fs.unlinkSync(destPath); } catch (e) { }
                reject(new Error(`HTTP error: ${res.statusCode}`));
                return;
            }

            totalSize = parseInt(res.headers['content-length'] || '0', 10);
            if (totalSize > 0) {
                logger.info('initialization', `File Size: ${(totalSize / 1024 / 1024).toFixed(2)} MB`);
            }

            res.on('data', (chunk) => {
                resetIdleTimer();
                downloadedSize += chunk.length;

                const now = Date.now();
                if (totalSize > 0 && now - lastLogTime > 100) {  // 100ms I'll update it. It'll be smoother.
                    const percent = ((downloadedSize / totalSize) * 100).toFixed(1);
                    const downloadedMB = (downloadedSize / 1024 / 1024).toFixed(2);
                    const totalMB = (totalSize / 1024 / 1024).toFixed(2);
                    // use \r Go back to the beginning of the line and get a single line refreshed
                    process.stdout.write(`\r Download progress: ${percent}% (${downloadedMB}MB / ${totalMB}MB)    `);
                    lastLogTime = now;
                }
            });

            res.on('error', (error) => {
                if (finished) return;
                cleanup();
                try { fs.unlinkSync(destPath); } catch (e) { }
                reject(error);
            });

            res.pipe(fileStream);

            fileStream.on('error', (error) => {
                if (finished) return;
                cleanup();
                reject(error);
            });

            fileStream.on('finish', () => {
                if (finished) return;
                finished = true;
                if (idleTimer) clearTimeout(idleTimer);

                const finalSize = (downloadedSize / 1024 / 1024).toFixed(2);

                if (totalSize > 0 && downloadedSize !== totalSize) {
                    process.stdout.write('\n');  // Change lines, avoid mixing with progress bars.
                    const errorMsg = `Download incomplete: Projected ${(totalSize / 1024 / 1024).toFixed(2)} MB, Actual ${finalSize} MB`;
                    logger.error('initialization', errorMsg);
                    try { fs.unlinkSync(destPath); } catch (e) { }
                    reject(new Error(errorMsg));
                    return;
                }

                process.stdout.write('\n');  // Line break. End the progress bar.
                logger.info('initialization', `Download complete.: ${finalSize} MB`);
                resolve(destPath);
            });
        };

        resetIdleTimer();

        // Unique use httpModule.request Request initiated. (agent It automatically handles agents.)
        req = httpModule.request(requestOptions, handleResponse);
        req.on('error', (error) => {
            if (finished) return;
            cleanup();
            try { fs.unlinkSync(destPath); } catch (e) { }
            reject(error);
        });
        req.end();
    });
}

/**
 * Build better-sqlite3 download URL
 */
function getBetterSqlite3Url(platform, arch, abi) {
    const version = '12.5.0';
    const platformMap = {
        'win32': 'win32',
        'darwin': 'darwin',
        'linux': 'linux'
    };

    const platformName = platformMap[platform];
    const archName = arch; // x64 or arm64

    return `https://github.com/WiseLibs/better-sqlite3/releases/download/v${version}/better-sqlite3-v${version}-node-v${abi}-${platformName}-${archName}.tar.gz`;
}

/**
 * Download and Install better-sqlite3
 */
async function installBetterSqlite3(platform, arch, abi, proxyUrl) {
    logger.info('initialization', 'Start installation better-sqlite3...');

    const url = getBetterSqlite3Url(platform, arch, abi);
    const downloadPath = path.join(TEMP_DIR, 'better-sqlite3.tar.gz');

    // download
    await downloadFile(url, downloadPath, proxyUrl);

    // Unpressure..tar.gz file
    logger.info('initialization', 'Unpressureing. better-sqlite3...');
    await compressing.tgz.uncompress(downloadPath, TEMP_DIR);

    // Find better_sqlite3.node
    const files = fs.readdirSync(TEMP_DIR, { recursive: true });
    const nodeFile = files.find(f => f.endsWith('better_sqlite3.node'));
    if (!nodeFile) {
        throw new Error('not found better_sqlite3.node file');
    }

    // Copy to node_modules
    const buildDir = path.join(PROJECT_ROOT, 'node_modules', 'better-sqlite3', 'build', 'Release');
    if (!fs.existsSync(buildDir)) {
        fs.mkdirSync(buildDir, { recursive: true });
    }

    const sourcePath = path.join(TEMP_DIR, nodeFile);
    const destPath = path.join(buildDir, 'better_sqlite3.node');
    fs.copyFileSync(sourcePath, destPath);

    logger.info('initialization', `better-sqlite3 Installed successfully: ${destPath}`);

    // clear
    fs.unlinkSync(downloadPath);
    // Understand all the files after the pressure
    files.forEach(f => {
        const filePath = path.join(TEMP_DIR, f);
        try {
            if (fs.existsSync(filePath)) {
                const stat = fs.statSync(filePath);
                if (stat.isDirectory()) {
                    fs.rmSync(filePath, { recursive: true, force: true });
                } else {
                    fs.unlinkSync(filePath);
                }
            }
        } catch (e) { }
    });
}

/**
 * Build Camoufox download URL
 */
function getCamoufoxUrl(platform, arch) {
    const version = '135.0.1-beta.24';
    const platformMap = {
        'win32': 'win',
        'darwin': 'mac',
        'linux': 'lin'
    };

    const archMap = {
        'x64': 'x86_64',
        'arm64': 'arm64'
    };

    const platformName = platformMap[platform];
    const archName = archMap[arch];

    return `https://github.com/daijro/camoufox/releases/download/v${version}/camoufox-${version}-${platformName}.${archName}.zip`;
}

/**
 * Download and Install Camoufox
 */
async function installCamoufox(platform, arch, proxyUrl) {
    logger.info('initialization', 'Start installation Camoufox browser...');

    const url = getCamoufoxUrl(platform, arch);
    const downloadPath = path.join(TEMP_DIR, 'camoufox.zip');

    // download
    await downloadFile(url, downloadPath, proxyUrl);

    // Unpressure..zip File To camoufox Contents
    logger.info('initialization', 'Unpressureing. Camoufox...');
    const camoufoxDir = path.join(PROJECT_ROOT, 'camoufox');
    if (!fs.existsSync(camoufoxDir)) {
        fs.mkdirSync(camoufoxDir, { recursive: true });
    }

    await compressing.zip.uncompress(downloadPath, camoufoxDir);

    // macOS Dedicated: Copy properties.json Present. MacOS Contents
    if (platform === 'darwin') {
        const resourcesPath = path.join(camoufoxDir, 'Camoufox.app', 'Contents', 'Resources', 'properties.json');
        const macOSDir = path.join(camoufoxDir, 'Camoufox.app', 'Contents', 'MacOS');
        const macOSPath = path.join(macOSDir, 'properties.json');

        if (fs.existsSync(resourcesPath)) {
            // Ensure that the target directory exists
            if (!fs.existsSync(macOSDir)) {
                fs.mkdirSync(macOSDir, { recursive: true });
            }
            fs.copyFileSync(resourcesPath, macOSPath);
            logger.info('initialization', `Copyed properties.json Present. MacOS Contents`);
        } else {
            logger.warn('initialization', `not found properties.json: ${resourcesPath}`);
        }
    }

    logger.info('initialization', `Camoufox Installed successfully: ${camoufoxDir}`);

    // Create version.json
    const versionJsonPath = path.join(camoufoxDir, 'version.json');
    const versionData = {
        version: "135.0",
        release: "beta.24"
    };
    fs.writeFileSync(versionJsonPath, JSON.stringify(versionData, null, 2), 'utf8');
    logger.info('initialization', `Generated version.json: ${versionJsonPath}`);

    // clear
    fs.unlinkSync(downloadPath);
}

function ensureLinuxGlxTest(platform) {
    if (platform !== 'linux') {
        return;
    }

    const glxTestPath = path.join(PROJECT_ROOT, 'camoufox', 'glxtest');
    if (!fs.existsSync(glxTestPath)) {
        fs.writeFileSync(glxTestPath, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    }
    fs.chmodSync(glxTestPath, 0o755);
}


/**
 * Main Process
 */
(async () => {
    try {
        logger.info('initialization', '========================================');
        logger.info('initialization', 'Start with initialised script');
        logger.info('initialization', '========================================');

        // Proxy Usetips
        if (!process.argv.some(arg => arg.startsWith('-proxy'))) {
            logger.warn('initialization', 'This script needs to be connected GitHub Download resources. Use proxy if the network is restricted:');
            logger.warn('initialization', ' - Usage: npm run init -- -proxy Could interactively fill in proxy information');
            logger.warn('initialization', ' - Supporting direct entry parameters or the use of forensic agents (Support HTTP and SOCKS5)');
            logger.warn('initialization', ' - Example:: npm run init -- -proxy=http://username:passwd@127.0.0.1:7890');
        }

        // Show System Information
        const { platform, arch, nodeVersion, abi } = getPlatformInfo();
        logger.info('initialization', `Operating systems: ${platform}`);
        logger.info('initialization', `Chip Structure: ${arch}`);
        logger.info('initialization', `Node.js Version: ${nodeVersion}`);
        logger.info('initialization', `Node.js ABI Version: ${abi}`);

        // Validation Platform Support
        if (!validatePlatform(platform, arch)) {
            logger.error('initialization', 'Unsupported Platform!');
            logger.error('initialization', `As a result of the project Camoufox Browser, no pre-compiled version available for your device`);
            logger.error('initialization', `Platforms supported: Windows x64, macOS x64/arm64, Linux x64/arm64`);
            process.exit(1);
        }

        logger.info('initialization', 'Platform supports inspection pass');

        // Authentication ABI Version support
        if (!validateABI(abi)) {
            logger.error('initialization', 'Unsupported Node.js ABI Version!');
            logger.error('initialization', `current ABI Version: ${abi}`);
            logger.error('initialization', `Supported ABI Version: 115, 121, 123, 125, 127, 128, 130, 131, 132, 133, 135, 136, 137, 139, 140, 141`);
            logger.error('initialization', `Suggested use Node.js 20.10.0 Or higher version`);
            process.exit(1);
        }

        logger.info('initialization', 'ABI Version check passed.');

        // Parsing proxy parameters
        const proxyUrl = await parseProxyArg();

        // Check for custom mode
        const isCustomMode = process.argv.includes('-custom');

        if (isCustomMode) {
            // Custom mode: interactive selection of steps
            const action = await select({
                message: 'Please select the operation to be performed:',
                choices: [
                    { name: 'Install better-sqlite3 Pre-compiled documents', value: 'sqlite' },
                    { name: 'Install Camoufox browser', value: 'camoufox' },
                    { name: 'Install GeoLite2-City.mmdb Database', value: 'geolite' },
                    { name: 'Rehabilitation macOS Environment properties.json', value: 'macos_fix' },
                    { name: 'Rehabilitation version.json Missing', value: 'version_fix' },
                    { name: 'Exit', value: 'exit' }
                ]
            });

            switch (action) {
                case 'sqlite':
                    await installBetterSqlite3(platform, arch, abi, proxyUrl);
                    break;
                case 'camoufox':
                    await installCamoufox(platform, arch, proxyUrl);
                    ensureLinuxGlxTest(platform);
                    break;
                case 'geolite':
                    await downloadGeoLiteDb(proxyUrl, true); // Force Download
                    break;
                case 'macos_fix':
                    fixMacOSProperties();
                    break;
                case 'version_fix':
                    fixVersionJson();
                    break;
                case 'exit':
                    logger.info('initialization', 'Quit');
                    break;
            }
        } else {
            // Normal pattern: implementation of all steps
            await installBetterSqlite3(platform, arch, abi, proxyUrl);
            await installCamoufox(platform, arch, proxyUrl);
            ensureLinuxGlxTest(platform);
            await downloadGeoLiteDb(proxyUrl);
        }

        logger.info('initialization', '========================================');
        logger.info('initialization', 'Operation complete.!');
        logger.info('initialization', '========================================');
        process.exit(0);

    } catch (err) {
        logger.error('initialization', 'Initialization failed', { error: err.message });
        process.exit(1);
    }
})();

/**
 * download GeoLite2-City.mmdb Present. camoufox Contents
 * @param {string|null} proxyUrl - proxy URL
 * @param {boolean} [force=false] - Whether or not to force download (ignore check already exists))
 */
async function downloadGeoLiteDb(proxyUrl, force = false) {
    const camoufoxDir = path.join(PROJECT_ROOT, 'camoufox');
    const destPath = path.join(camoufoxDir, 'GeoLite2-City.mmdb');

    // Make sure the directory exists.
    if (!fs.existsSync(camoufoxDir)) {
        fs.mkdirSync(camoufoxDir, { recursive: true });
    }

    // Skip download if existing and non-compulsory mode
    if (!force && fs.existsSync(destPath)) {
        logger.info('initialization', 'GeoLite2-City.mmdb Existing, Skip Download');
        return;
    }

    logger.info('initialization', 'Start Downloading GeoLite2-City.mmdb...');
    const url = 'https://github.com/P3TERX/GeoLite.mmdb/releases/latest/download/GeoLite2-City.mmdb';
    await downloadFile(url, destPath, proxyUrl);
    logger.info('initialization', `GeoLite2-City.mmdb Download complete.: ${destPath}`);
}

/**
 * Rehabilitation macOS Environment properties.json
 */
function fixMacOSProperties() {
    const platform = os.platform();
    if (platform !== 'darwin') {
        logger.warn('initialization', 'This operation only applies macOS system');
        return;
    }

    const camoufoxDir = path.join(PROJECT_ROOT, 'camoufox');
    const resourcesPath = path.join(camoufoxDir, 'Camoufox.app', 'Contents', 'Resources', 'properties.json');
    const macOSDir = path.join(camoufoxDir, 'Camoufox.app', 'Contents', 'MacOS');
    const macOSPath = path.join(macOSDir, 'properties.json');

    if (!fs.existsSync(resourcesPath)) {
        logger.error('initialization', `Source file does not exist: ${resourcesPath}`);
        logger.error('initialization', 'Please install it first. Camoufox browser');
        return;
    }

    if (!fs.existsSync(macOSDir)) {
        fs.mkdirSync(macOSDir, { recursive: true });
    }

    fs.copyFileSync(resourcesPath, macOSPath);
    logger.info('initialization', `Copyed properties.json Present. MacOS Contents: ${macOSPath}`);
}

/**
 * Rehabilitation version.json Missing
 */
function fixVersionJson() {
    const camoufoxDir = path.join(PROJECT_ROOT, 'camoufox');
    const versionJsonPath = path.join(camoufoxDir, 'version.json');

    if (!fs.existsSync(camoufoxDir)) {
        logger.error('initialization', `camoufox Directory does not exist: ${camoufoxDir}`);
        logger.error('initialization', 'Please install it first. Camoufox browser');
        return;
    }

    const versionData = {
        version: "135.0",
        release: "beta.24"
    };

    fs.writeFileSync(versionJsonPath, JSON.stringify(versionData, null, 2), 'utf8');
    logger.info('initialization', `Generated version.json: ${versionJsonPath}`);
}

/**
 * @fileoverview npm postinstall A hook script.
 * @description Yes. `npm install` Auto-Application After camoufox-js Patch.
 *
 * Usage: in package.json scripts Medium Configuration "postinstall": "node scripts/postinstall.js"
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.join(__dirname, '..');

// Simple Log
const log = (msg) => console.log(`[postinstall] ${msg}`);
const warn = (msg) => console.warn(`[postinstall] ⚠️ ${msg}`);
const error = (msg) => console.error(`[postinstall] ❌ ${msg}`);

/**
 * Patch File Map: Source filename -> Destination File Name
 * For preflight.js Self-check system reuse
 */
export const CAMOUFOX_PATCHES = {
    'camoufox-js@0.8.3.locale.patched.js': 'locale.js',
    'camoufox-js@0.8.3.pkgman.patched.js': 'pkgman.js',
    'camoufox-js@0.8.3.utils.patched.js': 'utils.js'  // SOCKS5 Proxy fixes
};

/**
 * Copy camoufox-js Patch file to node_modules
 */
function patchCamoufoxJs() {
    log('Applying camoufox-js Patch...');

    const patchDir = path.join(PROJECT_ROOT, 'patches');
    const targetDir = path.join(PROJECT_ROOT, 'node_modules', 'camoufox-js', 'dist');

    // Check if the target directory exists.
    if (!fs.existsSync(targetDir)) {
        warn(`Destination directory does not exist: ${targetDir}`);
        warn('camoufox-js Probably not installed, skip patches.');
        return;
    }

    for (const [srcName, destName] of Object.entries(CAMOUFOX_PATCHES)) {
        const srcPath = path.join(patchDir, srcName);
        const destPath = path.join(targetDir, destName);

        if (!fs.existsSync(srcPath)) {
            warn(`Patch file does not exist: ${srcPath}`);
            continue;
        }

        try {
            fs.copyFileSync(srcPath, destPath);
            log(`Applyd Patches: ${srcName} -> ${destName}`);
        } catch (e) {
            error(`Application patch failed: ${e.message}`);
        }
    }

    log('Patch application complete.');
}

import { fileURLToPath as _fileURLToPath } from 'url';
const isMainModule = process.argv[1] === _fileURLToPath(import.meta.url);
if (isMainModule) {
    patchCamoufoxJs();
}

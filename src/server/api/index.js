/**
 * @fileoverview API The main routers.
 * @description Authenticated website controls under /admin; no model API
 */

import fs from 'fs';
import path from 'path';
import { createAdminRouter } from './admin/routes.js';
import { createAuthMiddleware } from '../middlewares/auth.js';

// MIME Type Map
const MIME_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf'
};

// WebUI Static File Directory
const WEBUI_DIR = path.join(process.cwd(), 'webui', 'dist');

/**
 * Create global route processor
 * @param {object} context - Route Context
 * @param {boolean} [context.loginMode] - Login mode
 * @returns {Function} Request processing function
 */
export function createGlobalRouter(context) {
    const { authToken, config, queueManager, tempDir, getSafeMode } = context;

    // Creates the intermediate of assurance
    const checkAuth = createAuthMiddleware(authToken);

    // Create subroutine processor
    const handleAdminRequest = createAdminRouter({ config, queueManager, tempDir, getSafeMode, chatGptSession: context.chatGptSession });

    /**
     * Main route processing function
     */
    return async function handleRequest(req, res) {
        const parsedUrl = new URL(req.url, `http://${req.headers.host}`);
        const pathname = parsedUrl.pathname;
        const reservedApi = ['/v1', '/responses', '/chat/completions', '/models'].some(prefix => pathname === prefix || pathname.startsWith(prefix + '/'));

        // ==================== Static Documentation Services ====================
        if (req.method === 'GET' && !reservedApi && !pathname.startsWith('/admin')) {
            let filePath = pathname === '/' ? '/index.html' : pathname;
            filePath = path.join(WEBUI_DIR, filePath);

            // Security checks
            if (!filePath.startsWith(WEBUI_DIR)) {
                res.writeHead(403);
                res.end('Forbidden');
                return;
            }

            // Check if the file exists
            if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
                const ext = path.extname(filePath).toLowerCase();
                const contentType = MIME_TYPES[ext] || 'application/octet-stream';
                const content = fs.readFileSync(filePath);
                res.writeHead(200, { 'Content-Type': contentType });
                res.end(content);
                return;
            }

            // SPA Mode fallback
            const indexPath = path.join(WEBUI_DIR, 'index.html');
            if (fs.existsSync(indexPath)) {
                const content = fs.readFileSync(indexPath);
                res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
                res.end(content);
                return;
            }
        }

        // ==================== Forensic inspection ====================
        if (!checkAuth(req, res)) {
            return; // Discharge failed, sent error response
        }

        // ==================== API Route distribution ====================

        // Admin API (/admin)
        if (pathname.startsWith('/admin')) {
            const adminPath = pathname.slice(6); // Remove /admin Prefix
            await handleAdminRequest(req, res, adminPath);
            return;
        }

        // 404
        res.writeHead(404);
        res.end();
    };
}

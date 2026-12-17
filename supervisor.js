/**
 * @fileoverview Supervisor Process Manager
 * @description Management Xvfb Life cycle of environment and sub-services
 *
 * Functions:
 * - Linux Start in Environment xvfb-run
 * - use child_process.spawn start server.js
 * - listen IPC Channel Receiving Restart Command
 * - Autostart when subprocess crashes
 */

import { spawn, spawnSync } from 'child_process';
import net from 'net';
import os from 'os';
import path from 'path';
import fs from 'fs';

// ==================== configuration ====================

const isWindows = os.platform() === 'win32';

// IPC Channel Path
const IPC_PATH = isWindows
    ? '\\\\.\\pipe\\webai2api-supervisor'
    : path.join(os.tmpdir(), 'webai2api-supervisor.sock');

// Restart delay (ms))
const RESTART_DELAY = 1000;

// Parameters to restart next time (by IPC settings)
let restartArgs = null;

// ==================== Tool Functions ====================

/**
 * Simple Log
 * @param {string} level 
 * @param {string} message 
 */
function log(level, message) {
    const now = new Date();
    const pad = (n, len = 2) => String(n).padStart(len, '0');
    const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const time = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}.${pad(now.getMilliseconds(), 3)}`;
    const levelTag = level === 'ERROR' ? 'ERRO' : level;
    console.log(`${date} ${time} [${levelTag}] [Watch the dog.] ${message}`);
}

/**
 * Check if there's an order. (Linux)
 * @param {string} cmd 
 * @returns {boolean}
 */
function checkCommand(cmd) {
    if (isWindows) return true;
    const result = spawnSync('which', [cmd], { encoding: 'utf8' });
    return result.status === 0;
}

/**
 * Check port availability
 * @param {number} port 
 * @returns {Promise<boolean>}
 */
function isPortAvailable(port) {
    return new Promise((resolve) => {
        const server = net.createServer();
        server.once('error', () => resolve(false));
        server.once('listening', () => {
            server.close();
            resolve(true);
        });
        server.listen(port, '127.0.0.1');
    });
}

/**
 * Find Available Ports
 * @param {number} startPort - Start Port
 * @param {number} maxTries - Maximum number of attempts
 * @returns {Promise<number|null>}
 */
async function findAvailablePort(startPort, maxTries = 10) {
    for (let i = 0; i < maxTries; i++) {
        const port = startPort + i;
        if (await isPortAvailable(port)) {
            return port;
        }
    }
    return null;
}

/**
 * check Xvfb Whether display marks are available
 * @param {number} displayNum 
 * @returns {boolean}
 */
function isDisplayAvailable(displayNum) {
    const lockFile = `/tmp/.X${displayNum}-lock`;
    const socketFile = `/tmp/.X11-unix/X${displayNum}`;
    return !fs.existsSync(lockFile) && !fs.existsSync(socketFile);
}

/**
 * Find available displays
 * @param {number} startNum - Start Display
 * @param {number} maxTries - Maximum number of attempts
 * @returns {number}
 */
function findAvailableDisplay(startNum = 50, maxTries = 50) {
    for (let i = 0; i < maxTries; i++) {
        const num = startNum + i;
        if (isDisplayAvailable(num)) {
            return num;
        }
    }
    // Back: use random display numbers
    return 50 + Math.floor(Math.random() * 50);
}

// ==================== IPC server ====================

let serverProcess = null;
let isRestarting = false;

// VNC Organisation
let vncInfo = {
    enabled: false,
    port: 5900,
    display: ':99',
    xvfbMode: false
};

/**
 * start IPC server
 */
function startIpcServer() {
    // Clean up the old ones. socket file (Linux)
    if (!isWindows && fs.existsSync(IPC_PATH)) {
        try {
            fs.unlinkSync(IPC_PATH);
        } catch { }
    }

    const ipcServer = net.createServer((socket) => {
        socket.on('data', (data) => {
            const command = data.toString().trim();

            if (command === 'RESTART' || command.startsWith('RESTART:')) {
                // Support RESTART:parameters format
                const extraArgs = command.includes(':') ? command.split(':')[1].split(' ').filter(Boolean) : [];
                log('INFO', `Copy that. IPC Command: RESTART${extraArgs.length? ' (parameters: ' + extraArgs.join(' ') + ')': ''}`);
                socket.write('OK\n');
                socket.end();
                restartServer(extraArgs);
            } else if (command === 'STOP') {
                log('INFO', 'Copy that. IPC Command: STOP');
                socket.write('OK\n');
                socket.end();
                stopAll();
            } else if (command === 'GET_VNC_INFO') {
                // Back VNC Status information and close connection
                socket.write(JSON.stringify(vncInfo) + '\n');
                socket.end();
            } else {
                socket.write('UNKNOWN_COMMAND\n');
                socket.end();
            }
        });
    });

    ipcServer.listen(IPC_PATH, () => {
        log('INFO', `IPC Server started: ${IPC_PATH}`);
    });

    ipcServer.on('error', (err) => {
        log('ERROR', `IPC Server error: ${err.message}`);
    });

    return ipcServer;
}

// ==================== Subprocess management ====================

// Unrecoverable exit code (not automatically restarted))
const FATAL_EXIT_CODES = [
    78,  // configuration/Reliance Error
];

/**
 * start server.js Subprocess
 * @param {string[]} [extraArgs] - Additional command line parameters
 */
function startServer(extraArgs = []) {
    const serverPath = path.join(process.cwd(), 'src', 'server', 'server.js');

    // check server.js Existence
    if (!fs.existsSync(serverPath)) {
        log('ERROR', `not found server.js: ${serverPath}`);
        process.exit(1);
    }

    const args = [serverPath, ...extraArgs];
    const env = {
        ...process.env,
        SUPERVISOR_IPC: IPC_PATH
    };

    log('INFO', 'Starting subservice (src/server/server.js)...');

    serverProcess = spawn(process.execPath, args, {
        cwd: process.cwd(),
        env,
        stdio: 'inherit'  // General subprocess stdio Direct output to main console
    });

    serverProcess.on('exit', (code, signal) => {
        if (isRestarting) {
            log('INFO', 'Subservice stopped. Prepare to restart....');
            isRestarting = false;
            // If new parameters exist, use new parameters; otherwise use original parameters
            const argsToUse = restartArgs !== null ? restartArgs : extraArgs;
            restartArgs = null; // Reset
            setTimeout(() => startServer(argsToUse), RESTART_DELAY);
        } else if (code !== 0 && code !== null) {
            // Check if it is an irrecoverable error
            if (FATAL_EXIT_CODES.includes(code)) {
                log('ERROR', `Sub-service factor configuration/Relying on error exit (code: ${code}), Do not automatically restart`);
                process.exit(code);
            }
            log('WARN', `Subservice abnormally quits. (code: ${code}), will automatically restart...`);
            setTimeout(() => startServer(extraArgs), RESTART_DELAY);
        } else {
            log('INFO', 'The subservice is out of service.');
            process.exit(0);
        }
    });

    serverProcess.on('error', (err) => {
        log('ERROR', `Subservice startup failed: ${err.message}`);
        process.exit(1);
    });
}

/**
 * Restart Subservice
 * @param {string[]} [newArgs] - New Start Parameters (will cover old Parameters))
 */
function restartServer(newArgs = null) {
    if (isRestarting) {
        log('WARN', 'Restarting is already in progress, ignoring duplicate requests');
        return;
    }

    isRestarting = true;
    log('INFO', 'Restarting subservices...');

    // Update start-up parameters if new parameters are provided
    if (newArgs !== null) {
        restartArgs = newArgs;
    }

    if (serverProcess) {
        serverProcess.kill('SIGTERM');
    }
}

/**
 * Stop all services
 */
function stopAll() {
    log('INFO', 'Stopping all services...');

    if (serverProcess) {
        serverProcess.kill('SIGTERM');
    }

    setTimeout(() => process.exit(0), 500);
}

// ==================== Xvfb Processing (Linux) ====================

/**
 * Yes. Xvfb Center Start
 * @param {string[]} originalArgs - Original command line parameters
 */
function startInXvfb(originalArgs) {
    if (!checkCommand('xvfb-run')) {
        log('ERROR', 'not found xvfb-run Command');
        log('ERROR', 'Please install it first. Xvfb:');
        log('ERROR', ' - Ubuntu/Debian: sudo apt install xvfb');
        log('ERROR', ' - CentOS/RHEL:   sudo dnf install xorg-x11-server-Xvfb');
        process.exit(1);
    }

    // Find available display marks (from 50 Start, avoid a common conflict.)
    const displayNum = findAvailableDisplay(50);
    log('INFO', `Starting Xvfb Virtual monitor (Display::${displayNum})...`);

    // Remove -xvfb parameters
    const newArgs = originalArgs.filter(arg => arg !== '-xvfb');

    const xvfbArgs = [
        `--server-num=${displayNum}`,
        '--server-args=-ac -screen 0 1366x768x24',
        'env',
        'XVFB_RUNNING=true',
        `DISPLAY=:${displayNum}`,
        process.argv[0],
        process.argv[1],
        ...newArgs
    ];

    const xvfbProcess = spawn('xvfb-run', xvfbArgs, {
        stdio: 'inherit'
    });

    xvfbProcess.on('error', (err) => {
        log('ERROR', `Xvfb Starting Failed: ${err.message}`);
        process.exit(1);
    });

    xvfbProcess.on('exit', (code) => {
        process.exit(code || 0);
    });

    // Process exit signals
    process.on('SIGINT', () => xvfbProcess.kill('SIGTERM'));
    process.on('SIGTERM', () => xvfbProcess.kill('SIGTERM'));
}

/**
 * start VNC server
 * @param {string} display - Monitor Number
 */
async function startVncServer(display) {
    if (!checkCommand('x11vnc')) {
        log('WARN', 'not found x11vnc Command, Skip VNC start');
        return;
    }

    // Find Available VNC Port (from) 5900 Here we go.)
    const vncPort = await findAvailablePort(5900, 100);
    if (!vncPort) {
        log('ERROR', 'Unable to find available VNC port (5900-5999)');
        return;
    }

    log('INFO', `Starting VNC server (port: ${vncPort})...`);

    const vncProcess = spawn('x11vnc', [
        '-display', display,
        '-rfbport', String(vncPort),
        '-localhost',
        '-nopw',
        '-shared',
        '-forever',
        '-noxdamage',
        '-norc',
        '-geometry', '1366x768'
    ], {
        stdio: 'ignore',
        detached: false
    });

    vncProcess.on('error', (err) => {
        log('WARN', `VNC Starting Failed: ${err.message}`);
        vncInfo.enabled = false;
    });

    vncProcess.on('exit', () => {
        vncInfo.enabled = false;
    });

    // Update VNC status
    vncInfo.enabled = true;
    vncInfo.port = vncPort;
    vncInfo.display = display;

    log('INFO', `VNC Server started, port: ${vncPort}`);

    // Process exit signals
    process.on('SIGINT', () => vncProcess.kill('SIGTERM'));
    process.on('SIGTERM', () => vncProcess.kill('SIGTERM'));
}

// ==================== Main entrance ====================

async function main() {
    const args = process.argv.slice(2);
    const hasXvfb = args.includes('-xvfb');
    const hasVnc = args.includes('-vnc');
    const isInXvfb = process.env.XVFB_RUNNING === 'true';
    const isLinux = os.platform() === 'linux';

    log('INFO', 'Main process initiated');

    // Processing Xvfb Parameters (only) Linux)
    if (hasXvfb && isLinux && !isInXvfb) {
        startInXvfb(args);
        return;
    }

    // settings xvfbMode Identification
    vncInfo.xvfbMode = isInXvfb;

    // If it was... Xvfb Running, starting. VNC
    if (isInXvfb && hasVnc) {
        const display = process.env.DISPLAY || ':99';
        await startVncServer(display);
    }

    // start IPC server
    startIpcServer();

    // Start subservice (filtered) -xvfb and -vnc parameters)
    const serverArgs = args.filter(arg => arg !== '-xvfb' && arg !== '-vnc');
    startServer(serverArgs);

    // Process exit signals
    process.on('SIGINT', stopAll);
    process.on('SIGTERM', stopAll);
}

main().catch((err) => {
    log('ERROR', `Starting Failed: ${err.message}`);
    process.exit(1);
});

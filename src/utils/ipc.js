/**
 * @fileoverview IPC Communications module
 * @description Provision and Supervisor Process communication capacity
 */

import net from 'net';

/**
 * Send a restart signal to Supervisor
 * @param {string[]} [extraArgs] - Additional command line parameters
 * @returns {Promise<boolean>} Successfully sent
 */
export async function sendRestartSignal(extraArgs = []) {
    const ipcPath = process.env.SUPERVISOR_IPC;

    if (!ipcPath) {
        console.warn('[IPC] Not running on Supervisor In mode, can\'t send a restart signal.');
        return false;
    }

    return new Promise((resolve) => {
        const client = net.createConnection(ipcPath, () => {
            // format: RESTART or RESTART:arg1 arg2
            const command = extraArgs.length > 0
                ? `RESTART:${extraArgs.join(' ')}`
                : 'RESTART';
            client.write(command);
            client.end();
            resolve(true);
        });

        client.on('error', (err) => {
            console.error('[IPC] connection Supervisor failed:', err.message);
            resolve(false);
        });
    });
}

/**
 * Send a stop signal to Supervisor
 * @returns {Promise<boolean>} Successfully sent
 */
export async function sendStopSignal() {
    const ipcPath = process.env.SUPERVISOR_IPC;

    if (!ipcPath) {
        console.warn('[IPC] Not running on Supervisor In mode, no stop signal can be sent');
        return false;
    }

    return new Promise((resolve) => {
        const client = net.createConnection(ipcPath, () => {
            client.write('STOP');
            client.end();
            resolve(true);
        });

        client.on('error', (err) => {
            console.error('[IPC] connection Supervisor failed:', err.message);
            resolve(false);
        });
    });
}

/**
 * Check if running in Supervisor Mode
 * @returns {boolean}
 */
export function isUnderSupervisor() {
    return !!process.env.SUPERVISOR_IPC;
}

/**
 * get VNC Status Information
 * @returns {Promise<{enabled: boolean, port: number, display: string, xvfbMode: boolean} | null>}
 */
export async function getVncInfo() {
    const ipcPath = process.env.SUPERVISOR_IPC;

    if (!ipcPath) {
        return null;
    }

    return new Promise((resolve) => {
        const client = net.createConnection(ipcPath, () => {
            client.write('GET_VNC_INFO');
        });

        let data = '';
        client.on('data', (chunk) => {
            data += chunk.toString();
        });

        client.on('end', () => {
            try {
                const info = JSON.parse(data.trim());
                resolve(info);
            } catch {
                resolve(null);
            }
        });

        client.on('error', () => {
            resolve(null);
        });

        // Timeout processing
        setTimeout(() => {
            client.destroy();
            resolve(null);
        }, 3000);
    });
}

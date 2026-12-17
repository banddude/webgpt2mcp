/**
 * @fileoverview generate API Key(CLI)
 * @description Output a new `server.auth` Key, For writing `config.yaml` use.
 *
 * Usage:`npm run genkey`
 */

import crypto from 'crypto';

/**
 * Generate Random API Key(For `config.yaml`  `server.auth`)
 * format:sk-{48 Bit hexadecimal character}
 * @returns {string} API Key
 */
function generateApiKey() {
    return 'sk-' + crypto.randomBytes(24).toString('hex');
}

console.log('>>> [GenAPIKey] Generate new API Key:');
console.log(generateApiKey());
console.log('\n>>> Please take this. Key Copy to config.yaml It\'s a file. server.auth Fields.');

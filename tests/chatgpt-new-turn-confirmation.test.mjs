import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { confirmNewUserTurnFromCloud, confirmNewUserTurnWithRetry } from '../src/server/chatgptNewTurnConfirmation.js';
import {
    conversationIdFromCanonicalChatGptUrl,
    isCanonicalChatGptNewChatUrl,
    submitTurnOnce,
    verifyChatGptConversationTarget,
    verifyChatGptNewChatTarget,
} from '../src/server/chatgptSubmit.js';

const id = '12345678-1234-1234-1234-1234567890ab';
const prompt = 'exact\nmessage';
const user = text => ({ message: { author: { role: 'user' }, content: { parts: [text] } } });

for (const [name, data, expected] of [
    ['matching exact turn', { id, mapping: { one: user(prompt) } }, 'confirmed'],
    ['real snapshot shape with conversation_id and no id', { conversation_id: id, mapping: { one: user(prompt) } }, 'confirmed'],
    ['wrong conversation_id without id', { conversation_id: 'wrong', mapping: { one: user(prompt) } }, 'schema_mismatch'],
    ['wrong id even with matching conversation_id', { id: 'wrong', conversation_id: id, mapping: { one: user(prompt) } }, 'schema_mismatch'],
    ['matching id with conflicting conversation_id', { id, conversation_id: 'wrong', mapping: { one: user(prompt) } }, 'schema_mismatch'],
    ['conversation_id with different user turn', { conversation_id: id, mapping: { one: user('different') } }, 'turn_not_found'],
    ['different conversation', { id: 'wrong', mapping: { one: user(prompt) } }, 'schema_mismatch'],
    ['different text', { id, mapping: { one: user('different') } }, 'turn_not_found'],
    ['no user turn', { id, mapping: {} }, 'turn_not_found'],
    ['duplicate user turns', { id, mapping: { one: user(prompt), two: user(prompt) } }, 'schema_mismatch'],
    ['missing mapping', { id }, 'schema_mismatch'],
]) {
    test(`classifies ${name}`, async () => {
        const calls = [];
        const page = { evaluate: (callback, input) => vm.runInNewContext(`(${callback})(input)`, {
            input, AbortSignal,
            fetch: async url => {
                calls.push(url);
                return { ok: true, json: async () => url === '/api/auth/session' ? {} : data };
            },
        }) };
        assert.deepEqual(await confirmNewUserTurnFromCloud(page, id, prompt), { reason: expected, status: null });
        assert.deepEqual(calls, ['/api/auth/session', `https://chatgpt.com/backend-api/conversation/${id}`]);
    });
}

test('classifies HTTP status and timeout without exposing errors or content', async () => {
    for (const [response, expected] of [
        [{ ok: false, status: 429 }, { reason: 'http_status', status: 429 }],
        [new DOMException('private details', 'TimeoutError'), { reason: 'timeout', status: null }],
        [new Error('private details'), { reason: 'read_error', status: null }],
    ]) {
        let calls = 0;
        const page = { evaluate: (callback, input) => vm.runInNewContext(`(${callback})(input)`, {
            input, AbortSignal, fetch: async () => { calls++; if (response instanceof Error) throw response; return response; },
        }) };
        assert.deepEqual(await confirmNewUserTurnFromCloud(page, id, prompt), expected);
        assert.equal(calls, 1);
    }
});

test('retries delayed read-only persistence and logs only the failure reason', async () => {
    const results = ['turn_not_found', 'http_status', 'confirmed'];
    const calls = [], delays = [], logs = [];
    const page = { evaluate: async () => {
        calls.push('read');
        const reason = results.shift();
        return JSON.stringify({ reason, status: reason === 'http_status' ? 404 : null });
    } };
    assert.equal(await confirmNewUserTurnWithRetry(page, id, prompt, {
        sleep: async delay => delays.push(delay), log: (reason, status) => logs.push([reason, status]),
    }), true);
    assert.equal(calls.length, 3);
    assert.deepEqual(delays, [2000, 4000]);
    assert.deepEqual(logs, [['turn_not_found', null], ['http_status', 404]]);
});

for (const reason of ['http_status', 'schema_mismatch', 'timeout', 'turn_not_found', 'read_error']) {
    test(`logs bounded ${reason} failures and remains unconfirmed`, async () => {
        const delays = [], logs = [];
        const page = { evaluate: async () => JSON.stringify({ reason, status: reason === 'http_status' ? 503 : null }) };
        assert.equal(await confirmNewUserTurnWithRetry(page, id, prompt, {
            sleep: async delay => delays.push(delay), log: (r, status) => logs.push([r, status]),
        }), false);
        assert.deepEqual(delays, [2000, 4000, 8000]);
        assert.equal(logs.length, 4);
        assert.ok(logs.every(([r, status]) => r === reason && status === (reason === 'http_status' ? 503 : null)));
    });
}

test('isCanonicalChatGptNewChatUrl allows only canonical HTTPS chatgpt.com root without auth, port, path, query, or hash', () => {
    for (const allowed of ['https://chatgpt.com', 'https://chatgpt.com/']) {
        assert.equal(isCanonicalChatGptNewChatUrl(allowed), true, allowed);
    }
    const rejected = [
        '',
        null,
        undefined,
        'http://chatgpt.com/',
        'https://CHATGPT.COM/',
        'https://www.chatgpt.com/',
        'https://chatgpt.com.evil.com/',
        'https://evil.com/',
        'https://user:pass@chatgpt.com/',
        'https://user@chatgpt.com/',
        'https://chatgpt.com:443/',
        'https://chatgpt.com:8443/',
        'https://chatgpt.com/c/11111111-1111-1111-1111-111111111111',
        'https://chatgpt.com/g/g-p-abc123-proj/project',
        'https://chatgpt.com/admin',
        'https://chatgpt.com/?model=auto',
        'https://chatgpt.com/?',
        'https://chatgpt.com/#frag',
        ' https://chatgpt.com/ ',
        'javascript:alert(1)',
    ];
    for (const url of rejected) {
        assert.equal(isCanonicalChatGptNewChatUrl(url), false, String(url));
    }
});

test('conversationIdFromCanonicalChatGptUrl rejects foreign hosts, non-HTTPS, auth, ports, queries, and hashes', () => {
    const idA = '11111111-1111-1111-1111-111111111111';
    assert.equal(conversationIdFromCanonicalChatGptUrl(`https://chatgpt.com/c/${idA}`), idA);
    assert.equal(conversationIdFromCanonicalChatGptUrl(`https://chatgpt.com/c/${idA.toUpperCase()}/`), idA);
    assert.equal(conversationIdFromCanonicalChatGptUrl(`https://chatgpt.com/g/g-p-abc123-proj/c/${idA}`), idA);
    for (const bad of [
        `http://chatgpt.com/c/${idA}`,
        `https://evil.com/c/${idA}`,
        `https://chatgpt.com.evil.com/c/${idA}`,
        `https://www.chatgpt.com/c/${idA}`,
        `https://user:pass@chatgpt.com/c/${idA}`,
        `https://chatgpt.com:443/c/${idA}`,
        `https://chatgpt.com:8443/c/${idA}`,
        `https://chatgpt.com/c/${idA}?redirect=https://evil.com`,
        `https://chatgpt.com/c/${idA}#frag`,
        `https://chatgpt.com/extra/c/${idA}`,
        `https://chatgpt.com/g/not-a-project/c/${idA}`,
        'https://chatgpt.com/',
    ]) {
        assert.equal(conversationIdFromCanonicalChatGptUrl(bad), null, bad);
    }
});

test('submitTurnOnce rejects fake origin and pre-click URL drift during async waits without clicking or retrying', async () => {
    const idA = '11111111-1111-1111-1111-111111111111';

    // 1. Initial foreign origin before findSendButton
    {
        let clicks = 0, finds = 0, attempts = 0;
        const page = { url: () => `https://evil.com/c/${idA}` };
        const result = await submitTurnOnce({
            page,
            verifyTarget: verifyChatGptNewChatTarget,
            findSendButton: async () => { finds++; return {}; },
            clickControl: async (_p, _b, { beforeActivate }) => { if (beforeActivate()) return { aborted: true }; clicks++; },
            clearModal: async () => ({ visible: false }),
            waitForComposer: async () => ({ focus: async () => {} }),
            onAttempt: () => { attempts++; },
        });
        assert.equal(result.ok, false);
        assert.equal(result.error, 'new_chat_navigation_mismatch');
        assert.equal(result.submitted, false);
        assert.equal(result.submission_attempted, false);
        assert.equal(result.retry_automatically, false);
        assert.equal(finds, 0);
        assert.equal(clicks, 0);
        assert.equal(attempts, 0);
    }

    // 2. Drift during await findSendButton
    {
        let currentUrl = 'https://chatgpt.com/';
        let clicks = 0, attempts = 0;
        const page = { url: () => currentUrl };
        const result = await submitTurnOnce({
            page,
            verifyTarget: verifyChatGptNewChatTarget,
            findSendButton: async () => { currentUrl = `https://chatgpt.com/c/${idA}`; return {}; },
            clickControl: async (_p, _b, { beforeActivate }) => {
                const abort = beforeActivate();
                if (abort) return { aborted: true, result: abort };
                clicks++;
            },
            clearModal: async () => ({ visible: false }),
            waitForComposer: async () => ({ focus: async () => {} }),
            onAttempt: () => { attempts++; },
        });
        assert.equal(result.ok, false);
        assert.equal(result.error, 'new_chat_navigation_mismatch');
        assert.equal(result.actual_url, `https://chatgpt.com/c/${idA}`);
        assert.equal(result.submitted, false);
        assert.equal(result.submission_attempted, false);
        assert.equal(result.retry_automatically, false);
        assert.equal(clicks, 0);
        assert.equal(attempts, 0);
    }

    // 3. Drift during await clickControl (e.g., modal dismissal wait) right before actual click
    {
        let currentUrl = 'https://chatgpt.com/';
        let clicks = 0, attempts = 0;
        const page = { url: () => currentUrl };
        const result = await submitTurnOnce({
            page,
            verifyTarget: verifyChatGptNewChatTarget,
            findSendButton: async () => ({}),
            clickControl: async (_p, _b, { beforeActivate }) => {
                await Promise.resolve();
                currentUrl = 'https://chatgpt.com:8443/';
                const abort = beforeActivate();
                if (abort) return { aborted: true, result: abort };
                clicks++;
            },
            clearModal: async () => ({ visible: false }),
            waitForComposer: async () => ({ focus: async () => {} }),
            onAttempt: () => { attempts++; },
        });
        assert.equal(result.ok, false);
        assert.equal(result.error, 'new_chat_navigation_mismatch');
        assert.equal(result.actual_url, 'https://chatgpt.com:8443/');
        assert.equal(result.submitted, false);
        assert.equal(result.submission_attempted, false);
        assert.equal(result.retry_automatically, false);
        assert.equal(clicks, 0);
        assert.equal(attempts, 0);
    }

    // 4. Drift during await composer.focus() on keyboard fallback path
    {
        let currentUrl = 'https://chatgpt.com/';
        let enters = 0, attempts = 0;
        const page = { url: () => currentUrl, keyboard: { press: async () => { enters++; } } };
        const result = await submitTurnOnce({
            page,
            verifyTarget: verifyChatGptNewChatTarget,
            findSendButton: async () => null,
            clickControl: async () => {},
            clearModal: async () => ({ visible: false }),
            waitForComposer: async () => ({ focus: async () => { currentUrl = 'https://chatgpt.com/?redirect=evil'; } }),
            onAttempt: () => { attempts++; },
        });
        assert.equal(result.ok, false);
        assert.equal(result.error, 'new_chat_navigation_mismatch');
        assert.equal(result.actual_url, 'https://chatgpt.com/?redirect=evil');
        assert.equal(result.submitted, false);
        assert.equal(result.submission_attempted, false);
        assert.equal(result.retry_automatically, false);
        assert.equal(enters, 0);
        assert.equal(attempts, 0);
    }

    // 5. Error thrown after activation marks outcome unknown with no automatic retry
    {
        let attempts = 0;
        const page = { url: () => 'https://chatgpt.com/' };
        const result = await submitTurnOnce({
            page,
            verifyTarget: verifyChatGptNewChatTarget,
            findSendButton: async () => ({}),
            clickControl: async (_p, _b, { beforeActivate }) => {
                const abort = beforeActivate();
                if (abort) return { aborted: true, result: abort };
                throw new Error('click timed out after dispatch');
            },
            clearModal: async () => ({ visible: false }),
            waitForComposer: async () => ({ focus: async () => {} }),
            onAttempt: () => { attempts++; },
        });
        assert.equal(result.ok, false);
        assert.equal(result.submitted, null);
        assert.equal(result.submission_attempted, true);
        assert.equal(result.error, 'send_outcome_unknown');
        assert.equal(result.retry_automatically, false);
        assert.equal(attempts, 1);
    }
});

test('verifyChatGptConversationTarget rejects A->B drift and fake-origin A using canonical helper', async () => {
    const idA = '11111111-1111-1111-1111-111111111111';
    const idB = '22222222-2222-2222-2222-222222222222';
    assert.deepEqual(verifyChatGptConversationTarget({ url: () => `https://chatgpt.com/c/${idA}` }, idA), { ok: true });
    assert.deepEqual(
        verifyChatGptConversationTarget({ url: () => `https://chatgpt.com/c/${idB}` }, idA),
        { ok: false, error: 'conversation_navigation_mismatch', actual_url: `https://chatgpt.com/c/${idB}` },
    );
    assert.deepEqual(
        verifyChatGptConversationTarget({ url: () => `https://evil.com/c/${idA}` }, idA),
        { ok: false, error: 'conversation_navigation_mismatch', actual_url: `https://evil.com/c/${idA}` },
    );

    // Pre-click drift inside submitTurnOnce on existing-conversation target
    let currentUrl = `https://chatgpt.com/c/${idA}`;
    let clicks = 0;
    const result = await submitTurnOnce({
        page: { url: () => currentUrl },
        verifyTarget: p => verifyChatGptConversationTarget(p, idA),
        findSendButton: async () => ({}),
        clickControl: async (_p, _b, { beforeActivate }) => {
            currentUrl = `https://chatgpt.com/c/${idB}`;
            const abort = beforeActivate();
            if (abort) return { aborted: true, result: abort };
            clicks++;
        },
        clearModal: async () => ({ visible: false }),
        waitForComposer: async () => ({ focus: async () => {} }),
    });
    assert.equal(result.ok, false);
    assert.equal(result.error, 'conversation_navigation_mismatch');
    assert.equal(result.submitted, false);
    assert.equal(result.submission_attempted, false);
    assert.equal(result.retry_automatically, false);
    assert.equal(clicks, 0);
});

test('routes.js wires canonical HTTPS guards and beforeActivate target verification into both submit paths', () => {
    const dir = path.dirname(fileURLToPath(import.meta.url));
    const routes = fs.readFileSync(path.join(dir, '../src/server/api/admin/routes.js'), 'utf8');

    // Canonical helper replaces loose /c/<UUID> regex
    assert.match(routes, /const conversationIdFromPageUrl = conversationIdFromCanonicalChatGptUrl;/);

    // navigateNewChat and sendNewTurn pre-submit require exact canonical new-chat URL
    assert.match(routes, /if \(!isCanonicalChatGptNewChatUrl\(preSubmitUrl\)\) \{\s*return \{ ok: false, error: 'new_chat_navigation_mismatch', submitted: false, submission_attempted: false, retry_automatically: false, actual_url: preSubmitUrl \};/);

    // clickVerifiedChatGptControl calls beforeActivate immediately before locator.click
    assert.match(routes, /const abort = beforeActivate\(\);\s*if \(abort\) return \{ aborted: true, result: abort \};/);

    // Both submit callers pass verifyTarget
    assert.match(routes, /submitVerifiedChatGptTurn\(page, \{\s*verifyTarget: p => verifyChatGptConversationTarget\(p, convId\),\s*\}\)/);
    assert.match(routes, /submitVerifiedChatGptTurn\(page, \{\s*verifyTarget: verifyChatGptNewChatTarget,\s*\}\)/);

    // First capturedConversationId is locked, never overwritten across loop iterations
    assert.doesNotMatch(routes, /capturedConversationId\s*=\s*conversationIdFromPageUrl\(page\.url\(\)\)\s*\|\|\s*capturedConversationId/);
    assert.match(routes, /if \(!capturedConversationId\) \{\s*capturedConversationId = conversationIdFromPageUrl\(page\.url\(\)\);\s*\}/);
    assert.match(routes, /const afterWaitDrift = urlDriftedFromCaptured\(\);\s*if \(afterWaitDrift\) return afterWaitDrift;/);
    assert.match(routes, /const beforeCloudDrift = urlDriftedFromCaptured\(\);\s*if \(beforeCloudDrift\) return beforeCloudDrift;/);
    assert.match(routes, /const afterCloudDrift = urlDriftedFromCaptured\(\);\s*if \(afterCloudDrift\) return afterCloudDrift;/);
});

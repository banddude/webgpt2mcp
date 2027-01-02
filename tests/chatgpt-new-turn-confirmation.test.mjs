import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { confirmNewUserTurnFromCloud, confirmNewUserTurnWithRetry } from '../src/server/chatgptNewTurnConfirmation.js';
import {
    conversationIdFromCanonicalChatGptUrl,
    fillExactPrompt,
    pinBoundTarget,
    isCanonicalChatGptNewChatUrl,
    prepareNewChatPrompt,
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
            clickControl: async (_p, _b, { beforeActivate }) => { if (await beforeActivate()) return { aborted: true }; clicks++; },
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
                const abort = await beforeActivate();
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
                const abort = await beforeActivate();
                if (abort) return { aborted: true, result: abort };
                clicks++;
            },
            clearModal: async () => ({ visible: false }),
            waitForComposer: async () => ({ focus: async () => {} }),
            onAttempt: () => { attempts++; },
        });
        assert.equal(result.ok, false);
        assert.equal(result.error, 'new_chat_navigation_mismatch');
        assert.equal(result.actual_url, null);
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
        assert.equal(result.error, 'send_control_unavailable');
        assert.equal(result.actual_url, 'https://chatgpt.com/');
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
        const handle = {
            page: () => page,
            evaluate: async () => ({ href: 'https://chatgpt.com/', sameDoc: true, isConnected: true }),
            click: async () => { throw new Error('click timed out after dispatch'); },
            dispose: async () => {},
        };
        const result = await submitTurnOnce({
            page,
            verifyTarget: verifyChatGptNewChatTarget,
            findSendButton: async () => ({ page: () => page, elementHandle: async () => handle }),
            clickControl: async (_p, _b, { beforeActivate, getTarget }) => {
                assert.equal(getTarget(), null);
                const abort = await beforeActivate();
                if (abort) return { aborted: true, result: abort };
                assert.equal(getTarget(), handle);
                await getTarget().click();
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
        { ok: false, error: 'conversation_navigation_mismatch', actual_url: null },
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
            const abort = await beforeActivate();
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

test('prepareNewChatPrompt and fillExactPrompt refuse prompt entry on post-await drift and document-bound composer mismatch', async () => {
    const secretPrompt = 'private-fixture-text';

    // 1. Drift before locateAndFocus (e.g. during model selection / count await)
    {
        let locates = 0, fills = 0;
        const page = { url: () => 'https://evil.com/' };
        const res = await prepareNewChatPrompt(
            async () => { locates++; return { fill: async () => { fills++; } }; },
            secretPrompt,
            async () => '',
            { page, verifyTarget: verifyChatGptNewChatTarget },
        );
        assert.equal(locates, 0);
        assert.equal(fills, 0);
        assert.equal(res.exact, false);
        assert.equal(res.aborted?.error, 'new_chat_navigation_mismatch');
        assert.equal(res.aborted?.submitted, false);
        assert.equal(res.aborted?.submission_attempted, false);
        assert.equal(res.aborted?.retry_automatically, false);
    }

    // 2. Drift during await locateAndFocus() (focus wait)
    {
        let currentUrl = 'https://chatgpt.com/';
        let fills = 0;
        const page = { url: () => currentUrl };
        const composer = {
            page: () => page,
            fill: async () => { fills++; },
        };
        const res = await prepareNewChatPrompt(
            async () => { currentUrl = 'https://chatgpt.com/c/11111111-1111-1111-1111-111111111111'; return composer; },
            secretPrompt,
            async () => '',
            { page, verifyTarget: verifyChatGptNewChatTarget },
        );
        assert.equal(fills, 0);
        assert.equal(res.exact, false);
        assert.equal(res.aborted?.error, 'new_chat_navigation_mismatch');
        assert.equal(res.aborted?.actual_url, 'https://chatgpt.com/c/11111111-1111-1111-1111-111111111111');
        assert.equal(res.aborted?.submitted, false);
        assert.equal(res.aborted?.submission_attempted, false);
    }

    // 3. Document-bound composer mismatch: foreign document href, detached node, or mismatched page
    for (const [label, makeComposer] of [
        ['foreign ownerDocument href', page => ({
            page: () => page,
            evaluate: async () => ({ href: 'https://evil.com/', sameDoc: true, isConnected: true }),
            fill: async () => { throw new Error('must not fill'); },
        })],
        ['different ownerDocument', page => ({
            page: () => page,
            evaluate: async () => ({ href: 'https://chatgpt.com/', sameDoc: false, isConnected: true }),
            fill: async () => { throw new Error('must not fill'); },
        })],
        ['disconnected composer node', page => ({
            page: () => page,
            evaluate: async () => ({ href: 'https://chatgpt.com/', sameDoc: true, isConnected: false }),
            fill: async () => { throw new Error('must not fill'); },
        })],
        ['mismatched locator.page()', () => ({
            page: () => ({ url: () => 'https://chatgpt.com/' }),
            fill: async () => { throw new Error('must not fill'); },
        })],
        ['evaluate throws (fail closed)', page => ({
            page: () => page,
            evaluate: async () => { throw new Error('execution context destroyed'); },
            fill: async () => { throw new Error('must not fill'); },
        })],
    ]) {
        const page = { url: () => 'https://chatgpt.com/' };
        const res = await prepareNewChatPrompt(
            async () => makeComposer(page),
            secretPrompt,
            async () => '',
            { page, verifyTarget: verifyChatGptNewChatTarget },
        );
        assert.equal(res.exact, false, label);
        assert.equal(res.aborted?.error, 'new_chat_navigation_mismatch', label);
        assert.equal(res.aborted?.submitted, false, label);
        assert.equal(res.aborted?.submission_attempted, false, label);
        assert.equal(res.aborted?.retry_automatically, false, label);
    }

    // 4. Drift before fill inside fillExactPrompt directly (e.g. sendExactTurn path)
    {
        const page = { url: () => 'https://chatgpt.com/c/11111111-1111-1111-1111-111111111111' };
        let fills = 0;
        const composer = {
            page: () => page,
            evaluate: async () => ({ href: 'https://chatgpt.com/c/22222222-2222-2222-2222-222222222222', sameDoc: true, isConnected: true }),
            fill: async () => { fills++; },
        };
        await assert.rejects(
            () => fillExactPrompt(composer, secretPrompt, async () => '', {
                page,
                verifyTarget: p => verifyChatGptConversationTarget(p, '11111111-1111-1111-1111-111111111111'),
            }),
            err => err?.name === 'TargetNavigationMismatchError'
                && err?.mismatch?.error === 'conversation_navigation_mismatch'
                && err?.mismatch?.submitted === false
                && err?.mismatch?.submission_attempted === false,
        );
        assert.equal(fills, 0);
    }
});

test('submitTurnOnce rejects document-bound control/composer drift before click and before Enter', async () => {
    const page = { url: () => 'https://chatgpt.com/' };

    // Button path: button bound to foreign document
    {
        let clicks = 0, attempts = 0;
        const button = {
            page: () => page,
            evaluate: async () => ({ href: 'https://evil.com/', sameDoc: true, isConnected: true }),
        };
        const res = await submitTurnOnce({
            page,
            verifyTarget: verifyChatGptNewChatTarget,
            findSendButton: async () => button,
            clickControl: async (_p, _b, { beforeActivate }) => {
                const abort = await beforeActivate();
                if (abort) return { aborted: true, result: abort };
                clicks++;
            },
            clearModal: async () => ({ visible: false }),
            waitForComposer: async () => ({ focus: async () => {} }),
            onAttempt: () => { attempts++; },
        });
        assert.equal(res.ok, false);
        assert.equal(res.error, 'new_chat_navigation_mismatch');
        assert.equal(res.submitted, false);
        assert.equal(res.submission_attempted, false);
        assert.equal(res.retry_automatically, false);
        assert.equal(clicks, 0);
        assert.equal(attempts, 0);
    }

    // Keyboard path: composer bound to foreign document before Enter
    {
        let enters = 0, attempts = 0;
        const res = await submitTurnOnce({
            page: { ...page, keyboard: { press: async () => { enters++; } } },
            verifyTarget: verifyChatGptNewChatTarget,
            findSendButton: async () => null,
            clickControl: async () => {},
            clearModal: async () => ({ visible: false }),
            waitForComposer: async () => ({
                page: () => page,
                focus: async () => {},
                evaluate: async () => ({ href: 'https://chatgpt.com/c/11111111-1111-1111-1111-111111111111', sameDoc: true, isConnected: true }),
            }),
            onAttempt: () => { attempts++; },
        });
        assert.equal(res.ok, false);
        assert.equal(res.error, 'send_control_unavailable');
        assert.equal(res.submitted, false);
        assert.equal(res.submission_attempted, false);
        assert.equal(res.retry_automatically, false);
        assert.equal(enters, 0);
        assert.equal(attempts, 0);
    }
});

test('routes.js wires canonical HTTPS guards and beforeActivate target verification into both submit paths', () => {
    const dir = path.dirname(fileURLToPath(import.meta.url));
    const routes = fs.readFileSync(path.join(dir, '../src/server/api/admin/routes.js'), 'utf8');

    // Canonical helper replaces loose /c/<UUID> regex
    assert.match(routes, /const conversationIdFromPageUrl = conversationIdFromCanonicalChatGptUrl;/);

    // navigateNewChat and sendNewTurn pre-submit require exact canonical new-chat URL
    assert.match(routes, /if \(!isCanonicalChatGptNewChatUrl\(preSubmitUrl\)\) \{\s*return \{ ok: false, error: 'new_chat_navigation_mismatch', submitted: false, submission_attempted: false, retry_automatically: false, actual_url: sanitizeDiagnosticUrl\(preSubmitUrl\) \};/);

    // clickVerifiedChatGptControl calls beforeActivate and clicks the pinned handle from getTarget
    assert.match(routes, /const abort = await beforeActivate\(\{ deferAttempt: typeof activateTarget === 'function' \}\);\s*if \(abort\) return \{ aborted: true, result: abort \};/);
    assert.match(routes, /const target = typeof getTarget === 'function' \? getTarget\(\) : locator;/);
    assert.doesNotMatch(routes, /force\s*:\s*true/);
    assert.match(routes, /if \(overlay\?\.visible\) \{/);
    assert.match(routes, /await target\.click\(\{ timeout: 10000 \}\);/);
    assert.match(routes, /const afterModelTarget = verifyChatGptNewChatTarget\(page\);/);
    assert.match(routes, /const afterCountTarget = verifyChatGptNewChatTarget\(page\);/);
    assert.match(routes, /prepareNewChatPrompt\(\s*\(\) => focusChatGptInput\(page, \{ timeout: 15000 \}\),\s*prompt,\s*readChatInputText,\s*\{ page, verifyTarget: verifyChatGptNewChatTarget \},\s*\);\s*if \(aborted\) return aborted;/);
    assert.match(routes, /fillExactPrompt\(composer, prompt, readChatInputText, \{\s*page,\s*verifyTarget: p => verifyChatGptConversationTarget\(p, convId\),\s*\}\)/);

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

test('pinBoundTarget fails closed on missing or invalid locator/document proof and preserves conversation_navigation_mismatch', async () => {
    const idA = '11111111-1111-1111-1111-111111111111';
    const page = { url: () => `https://chatgpt.com/c/${idA}` };
    const verifyConv = p => verifyChatGptConversationTarget(p, idA);

    for (const [label, locator] of [
        ['null locator', null],
        ['no evaluate or elementHandle', { page: () => page }],
        ['elementHandle returns null', { page: () => page, elementHandle: async () => null }],
        ['elementHandle throws', { page: () => page, elementHandle: async () => { throw new Error('Execution context was destroyed'); } }],
        ['sameDoc missing', { page: () => page, evaluate: async () => ({ href: `https://chatgpt.com/c/${idA}`, isConnected: true }) }],
        ['sameDoc false', { page: () => page, evaluate: async () => ({ href: `https://chatgpt.com/c/${idA}`, sameDoc: false, isConnected: true }) }],
        ['isConnected missing', { page: () => page, evaluate: async () => ({ href: `https://chatgpt.com/c/${idA}`, sameDoc: true }) }],
        ['isConnected false', { page: () => page, evaluate: async () => ({ href: `https://chatgpt.com/c/${idA}`, sameDoc: true, isConnected: false }) }],
        ['href null', { page: () => page, evaluate: async () => ({ href: null, sameDoc: true, isConnected: true }) }],
    ]) {
        const pin = await pinBoundTarget(locator, page, verifyConv);
        assert.equal(pin.target, null, label);
        assert.equal(pin.mismatch?.error, 'conversation_navigation_mismatch', label);
        assert.equal(pin.mismatch?.submitted, false, label);
        assert.equal(pin.mismatch?.submission_attempted, false, label);
        assert.equal(pin.mismatch?.retry_automatically, false, label);
    }
});

test('fillExactPrompt pins ElementHandle so post-verification navigation or reload cannot fill a foreign/wrong chat', async () => {
    const idA = '11111111-1111-1111-1111-111111111111';
    const idB = '22222222-2222-2222-2222-222222222222';
    const secretPrompt = 'private-fixture-text';

    for (const [label, newUrl, handleErrMsg] of [
        ['cross-document navigation before fill', `https://chatgpt.com/c/${idB}`, 'Execution context was destroyed, most likely because of a navigation'],
        ['same-URL reload/remount before fill', `https://chatgpt.com/c/${idA}`, 'Execution context was destroyed, most likely because of a navigation'],
        ['detached element before fill', `https://chatgpt.com/c/${idA}`, 'Element is not attached to the DOM'],
    ]) {
        let currentUrl = `https://chatgpt.com/c/${idA}`;
        let locatorFills = 0;
        let handleFills = 0;
        let foreignFills = 0;
        let disposed = 0;
        const page = { url: () => currentUrl };
        const pinnedHandle = {
            page: () => page,
            evaluate: async () => ({ href: currentUrl, sameDoc: true, isConnected: true }),
            fill: async () => {
                handleFills++;
                throw new Error(handleErrMsg);
            },
            dispose: async () => { disposed++; },
        };
        const locator = {
            page: () => page,
            elementHandle: async () => {
                // Simulate navigation/remount right after pinning docA handle
                queueMicrotask(() => { currentUrl = newUrl; });
                return pinnedHandle;
            },
            fill: async () => {
                // A re-resolving Locator would land on the foreign/reloaded document.
                locatorFills++;
                foreignFills++;
            },
        };

        await assert.rejects(
            () => fillExactPrompt(locator, secretPrompt, async () => '', {
                page,
                verifyTarget: p => verifyChatGptConversationTarget(p, idA),
            }),
            err => err?.name === 'TargetNavigationMismatchError'
                && err?.mismatch?.error === 'conversation_navigation_mismatch'
                && err?.mismatch?.submitted === false
                && err?.mismatch?.submission_attempted === false
                && err?.mismatch?.retry_automatically === false,
            label,
        );
        assert.equal(locatorFills, 0, `${label}: must never call fill on re-resolving Locator`);
        assert.equal(foreignFills, 0, `${label}: must never fill foreign/wrong chat`);
        assert.equal(handleFills <= 1, true, label);
        assert.equal(disposed, 1, `${label}: pinned handle must be disposed`);
    }
});

test('submitTurnOnce clicks pinned ElementHandle and uses pinned press instead of page.keyboard.press', async () => {
    const idA = '11111111-1111-1111-1111-111111111111';
    const page = { url: () => `https://chatgpt.com/c/${idA}` };
    const verifyConv = p => verifyChatGptConversationTarget(p, idA);

    // 1. Button path: pinned handle is handed to clickControl.getTarget(); Locator.click is never called
    {
        let locatorClicks = 0;
        let pinnedClicks = 0;
        let disposed = 0;
        const pinnedButton = {
            page: () => page,
            evaluate: async () => ({ href: `https://chatgpt.com/c/${idA}`, sameDoc: true, isConnected: true }),
            click: async () => { pinnedClicks++; },
            dispose: async () => { disposed++; },
        };
        const buttonLocator = {
            page: () => page,
            elementHandle: async () => pinnedButton,
            click: async () => { locatorClicks++; },
        };
        const res = await submitTurnOnce({
            page,
            verifyTarget: verifyConv,
            findSendButton: async () => buttonLocator,
            clickControl: async (_p, _loc, { beforeActivate, getTarget }) => {
                const abort = await beforeActivate();
                if (abort) return { aborted: true, result: abort };
                const target = getTarget();
                assert.equal(target, pinnedButton);
                await target.click();
            },
            clearModal: async () => ({ visible: false }),
            waitForComposer: async () => ({ focus: async () => {} }),
        });
        assert.equal(res.ok, true);
        assert.equal(res.submitted, true);
        assert.equal(res.method, 'button');
        assert.equal(pinnedClicks, 1);
        assert.equal(locatorClicks, 0);
        assert.equal(disposed, 1);
    }

    // 2. Keyboard path: uses pinned handle.press('Enter'), never page.keyboard.press
    {
        let pageEnters = 0;
        let pinnedEnters = 0;
        let disposed = 0;
        const kbPage = { ...page, keyboard: { press: async () => { pageEnters++; } } };
        const pinnedComposer = {
            page: () => kbPage,
            evaluate: async () => ({ href: `https://chatgpt.com/c/${idA}`, sameDoc: true, isConnected: true }),
            press: async key => { if (key === 'Enter') pinnedEnters++; },
            dispose: async () => { disposed++; },
        };
        const res = await submitTurnOnce({
            page: kbPage,
            verifyTarget: verifyConv,
            findSendButton: async () => null,
            clickControl: async () => {},
            clearModal: async () => ({ visible: false }),
            waitForComposer: async () => ({
                page: () => kbPage,
                focus: async () => {},
                elementHandle: async () => pinnedComposer,
            }),
        });
        assert.equal(res.ok, false);
        assert.equal(res.submitted, false);
        assert.equal(res.submission_attempted, false);
        assert.equal(res.retry_automatically, false);
        assert.equal(res.error, 'send_control_unavailable');
        assert.equal(pinnedEnters, 0);
        assert.equal(pageEnters, 0);
        assert.equal(disposed, 0);
    }

    // 3. Keyboard path fails closed when pinned handle has no press() method (no unbound page.keyboard fallback)
    {
        let pageEnters = 0;
        let attempts = 0;
        const kbPage = { ...page, keyboard: { press: async () => { pageEnters++; } } };
        const pinnedNoPress = {
            page: () => kbPage,
            evaluate: async () => ({ href: `https://chatgpt.com/c/${idA}`, sameDoc: true, isConnected: true }),
            dispose: async () => {},
        };
        const res = await submitTurnOnce({
            page: kbPage,
            verifyTarget: verifyConv,
            findSendButton: async () => null,
            clickControl: async () => {},
            clearModal: async () => ({ visible: false }),
            waitForComposer: async () => ({
                page: () => kbPage,
                focus: async () => {},
                elementHandle: async () => pinnedNoPress,
            }),
            onAttempt: () => { attempts++; },
        });
        assert.equal(res.ok, false);
        assert.equal(res.error, 'send_control_unavailable');
        assert.equal(res.submitted, false);
        assert.equal(res.submission_attempted, false);
        assert.equal(res.retry_automatically, false);
        assert.equal(pageEnters, 0);
        assert.equal(attempts, 0);
    }
});

test('same-document SPA route drift at action boundary fails closed on fill, click, and Enter while handle stays connected', async () => {
    const idA = '11111111-1111-1111-1111-111111111111';
    const idB = '22222222-2222-2222-2222-222222222222';
    const urlA = `https://chatgpt.com/c/${idA}`;
    const urlB = `https://chatgpt.com/c/${idB}`;
    const verifyConvA = p => verifyChatGptConversationTarget(p, idA);

    const makeInertDocFixture = ({ tagName = 'DIV', isContentEditable = true, driftOnEvalCall = 2 } = {}) => {
        const doc = {
            location: { href: urlA },
            defaultView: {
                Event: class FakeEvent { constructor(type, opts) { this.type = type; this.opts = opts; } },
                KeyboardEvent: class FakeKeyboardEvent { constructor(type, opts) { this.type = type; this.opts = opts; } },
            },
        };
        const events = [];
        let evalCount = 0;
        let domClicks = 0;
        let domValue = '';
        let disposed = 0;
        const el = {
            ownerDocument: doc,
            isConnected: true,
            tagName,
            isContentEditable,
            get value() { return domValue; },
            set value(v) { domValue = v; },
            get textContent() { return domValue; },
            set textContent(v) { domValue = v; },
            focus() { events.push('focus'); },
            click() { domClicks++; events.push('dom_click'); },
            dispatchEvent(ev) { events.push(`event:${ev.type}${ev.opts?.key ? ':' + ev.opts.key : ''}`); return true; },
        };
        const page = { url: () => doc.location.href };
        const handle = {
            page: () => page,
            fill: async () => { throw new Error('must not call separate async ElementHandle.fill'); },
            click: async () => { events.push('native:click'); },
            press: async (key) => { events.push(`native:press:${key}`); },
            dispose: async () => { disposed++; },
            evaluate: async (fn, args) => {
                evalCount++;
                // Simulate same-document SPA pushState right before action runs
                // while keeping the exact same DOM element connected in the same document.
                if (driftOnEvalCall !== null && evalCount === driftOnEvalCall) {
                    doc.location.href = urlB;
                }
                const prevDoc = globalThis.document;
                globalThis.document = doc;
                try {
                    return fn(el, args);
                } finally {
                    if (prevDoc === undefined) delete globalThis.document;
                    else globalThis.document = prevDoc;
                }
            },
        };
        const locator = {
            page: () => page,
            elementHandle: async () => handle,
            fill: async () => { throw new Error('must not call Locator.fill'); },
            click: async () => { throw new Error('must not call Locator.click'); },
        };
        return {
            doc, el, page, handle, locator,
            stats: () => ({ evalCount, domClicks, domValue, disposed, events: [...events] }),
        };
    };

    // 1. fillExactPrompt fails closed when SPA route drifts after pin while handle stays connected
    {
        const fx = makeInertDocFixture({ tagName: 'TEXTAREA', isContentEditable: false, driftOnEvalCall: 2 });
        await assert.rejects(
            () => fillExactPrompt(fx.locator, 'secret prompt', async () => fx.el.value, {
                page: fx.page,
                verifyTarget: verifyConvA,
            }),
            err => err?.name === 'TargetNavigationMismatchError'
                && err?.mismatch?.ok === false
                && err?.mismatch?.error === 'conversation_navigation_mismatch'
                && err?.mismatch?.actual_url === urlB
                && err?.mismatch?.submitted === false
                && err?.mismatch?.submission_attempted === false
                && err?.mismatch?.retry_automatically === false,
        );
        const s = fx.stats();
        assert.equal(s.domValue, '', 'drifted conversation must never be filled');
        assert.equal(s.disposed, 1);
    }

    // 2. submitTurnOnce button path fails closed when SPA route drifts before atomic click
    {
        const fx = makeInertDocFixture({ tagName: 'BUTTON', isContentEditable: false, driftOnEvalCall: 2 });
        const res = await submitTurnOnce({
            page: fx.page,
            verifyTarget: verifyConvA,
            findSendButton: async () => fx.locator,
            clickControl: async (_p, _loc, { beforeActivate, activateTarget }) => {
                const abort = await beforeActivate();
                if (abort) return { aborted: true, result: abort };
                return activateTarget();
            },
            clearModal: async () => ({ visible: false }),
            waitForComposer: async () => { throw new Error('should not fall back to composer'); },
        });
        assert.equal(res.ok, false);
        assert.equal(res.error, 'conversation_navigation_mismatch');
        assert.equal(res.actual_url, urlB);
        assert.equal(res.submitted, false);
        assert.equal(res.submission_attempted, false);
        assert.equal(res.retry_automatically, false);
        const s = fx.stats();
        assert.equal(s.domClicks, 0, 'drifted conversation must never be clicked');
        assert.equal(s.disposed, 1);
    }

    // 3. submitTurnOnce keyboard path fails closed when SPA route drifts before atomic Enter
    {
        const fx = makeInertDocFixture({ tagName: 'DIV', isContentEditable: true, driftOnEvalCall: 2 });
        let attempts = 0;
        const res = await submitTurnOnce({
            page: fx.page,
            verifyTarget: verifyConvA,
            findSendButton: async () => null,
            clickControl: async () => {},
            clearModal: async () => ({ visible: false }),
            waitForComposer: async () => ({
                ...fx.locator,
                focus: async () => {},
            }),
            onAttempt: () => { attempts++; },
        });
        assert.equal(res.ok, false);
        assert.equal(res.error, 'send_control_unavailable');
        assert.equal(res.submitted, false);
        assert.equal(res.submission_attempted, false);
        assert.equal(res.retry_automatically, false);
        assert.equal(attempts, 0);
        const s = fx.stats();
        assert.equal(s.events.some(e => e.includes('keydown:Enter')), false, 'drifted conversation must never receive Enter');
        assert.equal(s.disposed, 0);
    }

    // 4. Positive atomic path: route unchanged => executes in-document without separate async click/fill/press
    {
        const fillFx = makeInertDocFixture({ tagName: 'TEXTAREA', isContentEditable: false, driftOnEvalCall: null });
        const exact = await fillExactPrompt(fillFx.locator, 'hello world', async () => fillFx.el.value, {
            page: fillFx.page,
            verifyTarget: verifyConvA,
        });
        assert.equal(exact, true);
        assert.equal(fillFx.stats().domValue, 'hello world');
        assert.equal(fillFx.stats().disposed, 1);

        const btnFx = makeInertDocFixture({ tagName: 'BUTTON', isContentEditable: false, driftOnEvalCall: null });
        const btnRes = await submitTurnOnce({
            page: btnFx.page,
            verifyTarget: verifyConvA,
            findSendButton: async () => btnFx.locator,
            clickControl: async (_p, _loc, { beforeActivate, activateTarget, getTarget, onBeforeClick }) => {
                const abort = await beforeActivate({ deferAttempt: true });
                if (abort) return { aborted: true, result: abort };
                const activation = await activateTarget();
                if (activation?.aborted) return { aborted: true, result: activation.result };
                if (onBeforeClick) onBeforeClick();
                await getTarget().click({ timeout: 10000 });
                return { forced: false, overlay: null };
            },
            clearModal: async () => ({ visible: false }),
            waitForComposer: async () => { throw new Error('unused'); },
        });
        assert.equal(btnRes.ok, true);
        assert.equal(btnRes.submitted, true);
        assert.equal(btnFx.stats().domClicks, 0);
        assert.equal(btnFx.stats().events.includes('native:click'), true);
        assert.equal(btnFx.stats().disposed, 1);

        const kbFx = makeInertDocFixture({ tagName: 'DIV', isContentEditable: true, driftOnEvalCall: null });
        const kbRes = await submitTurnOnce({
            page: kbFx.page,
            verifyTarget: verifyConvA,
            findSendButton: async () => null,
            clickControl: async () => {},
            clearModal: async () => ({ visible: false }),
            waitForComposer: async () => ({ ...kbFx.locator, focus: async () => {} }),
        });
        assert.equal(kbRes.ok, false);
        assert.equal(kbRes.submitted, false);
        assert.equal(kbRes.submission_attempted, false);
        assert.equal(kbRes.retry_automatically, false);
        assert.equal(kbRes.error, 'send_control_unavailable');
        assert.equal(kbFx.stats().events.includes('event:keydown:Enter'), false);
        assert.equal(kbFx.stats().events.includes('native:press:Enter'), false);
        assert.equal(kbFx.stats().disposed, 0);
    }
});

test('submitTurnOnce button path with cancelled: () => sendAttempted does not self-cancel and keeps sendAttempted false on drift abort', async () => {
    const idA = '11111111-1111-1111-1111-111111111111';
    const idB = '22222222-2222-2222-2222-222222222222';
    const urlA = `https://chatgpt.com/c/${idA}`;
    const urlB = `https://chatgpt.com/c/${idB}`;
    const verifyConvA = p => verifyChatGptConversationTarget(p, idA);

    const makeRouteFixture = ({ driftOnEvalCall = null } = {}) => {
        const doc = { location: { href: urlA } };
        let evalCount = 0;
        let domClicks = 0;
        let nativeClicks = 0;
        let disposed = 0;
        const el = {
            ownerDocument: doc,
            isConnected: true,
            tagName: 'BUTTON',
            click() { domClicks++; },
        };
        const page = { url: () => doc.location.href };
        const handle = {
            page: () => page,
            click: async () => { nativeClicks++; },
            dispose: async () => { disposed++; },
            evaluate: async (fn, args) => {
                evalCount++;
                if (driftOnEvalCall !== null && evalCount === driftOnEvalCall) {
                    doc.location.href = urlB;
                }
                const prevDoc = globalThis.document;
                globalThis.document = doc;
                try {
                    return fn(el, args);
                } finally {
                    if (prevDoc === undefined) delete globalThis.document;
                    else globalThis.document = prevDoc;
                }
            },
        };
        const locator = { page: () => page, elementHandle: async () => handle };
        return { page, locator, stats: () => ({ domClicks, nativeClicks, disposed }) };
    };

    const routesClickControl = async (p, loc, { beforeActivate, activateTarget, getTarget }) => {
        if (beforeActivate) {
            const abort = await beforeActivate({ deferAttempt: typeof activateTarget === 'function' });
            if (abort) return { aborted: true, result: abort };
        }
        if (typeof activateTarget === 'function') {
            const activation = await activateTarget();
            if (activation?.aborted) return { aborted: true, result: activation.result };
            if (activation?.acted) return { forced: false, overlay: null };
        }
        const target = typeof getTarget === 'function' ? getTarget() : loc;
        await target.click({ timeout: 10000 });
        return { forced: false, overlay: null };
    };

    // 1. Atomic success path: cancelled reads sendAttempted (matching routes.js:839)
    {
        let sendAttempted = false;
        let attemptCount = 0;
        const fx = makeRouteFixture();
        const res = await submitTurnOnce({
            page: fx.page,
            verifyTarget: verifyConvA,
            findSendButton: async () => fx.locator,
            clickControl: routesClickControl,
            clearModal: async () => ({ visible: false }),
            waitForComposer: async () => { throw new Error('unused'); },
            cancelled: () => sendAttempted,
            onAttempt: () => { sendAttempted = true; attemptCount++; },
        });
        assert.equal(res.ok, true);
        assert.equal(res.submitted, true);
        assert.equal(res.method, 'button');
        assert.equal(sendAttempted, true);
        assert.equal(attemptCount, 1);
        assert.equal(fx.stats().domClicks, 0);
        assert.equal(fx.stats().nativeClicks, 1);
        assert.equal(fx.stats().disposed, 1);
    }

    // 2. Drift abort path: sendAttempted remains false and zero clicks occur
    {
        let sendAttempted = false;
        let attemptCount = 0;
        const fx = makeRouteFixture({ driftOnEvalCall: 2 });
        const res = await submitTurnOnce({
            page: fx.page,
            verifyTarget: verifyConvA,
            findSendButton: async () => fx.locator,
            clickControl: routesClickControl,
            clearModal: async () => ({ visible: false }),
            waitForComposer: async () => { throw new Error('unused'); },
            cancelled: () => sendAttempted,
            onAttempt: () => { sendAttempted = true; attemptCount++; },
        });
        assert.equal(res.ok, false);
        assert.equal(res.error, 'conversation_navigation_mismatch');
        assert.equal(res.actual_url, urlB);
        assert.equal(res.submitted, false);
        assert.equal(res.submission_attempted, false);
        assert.equal(res.retry_automatically, false);
        assert.equal(sendAttempted, false);
        assert.equal(attemptCount, 0);
        assert.equal(fx.stats().domClicks, 0);
        assert.equal(fx.stats().disposed, 1);
    }

    // 3. Proof-only mock handle (mirrors tests/one-shot-http.test.mjs): no self-cancel
    {
        let sendAttempted = false;
        let attemptCount = 0;
        let mockClicks = 0;
        const page = { url: () => urlA };
        const mockButton = {
            page: () => page,
            elementHandle: async function () { return this; },
            evaluate: async () => ({ href: urlA, sameDoc: true, isConnected: true }),
            click: async () => { mockClicks++; },
            dispose: async () => {},
        };
        const res = await submitTurnOnce({
            page,
            verifyTarget: verifyConvA,
            findSendButton: async () => mockButton,
            clickControl: routesClickControl,
            clearModal: async () => ({ visible: false }),
            waitForComposer: async () => { throw new Error('unused'); },
            cancelled: () => sendAttempted,
            onAttempt: () => { sendAttempted = true; attemptCount++; },
        });
        assert.equal(res.ok, true);
        assert.equal(res.submitted, true);
        assert.equal(mockClicks, 1);
        assert.equal(sendAttempted, true);
        assert.equal(attemptCount, 1);
    }

    // 4. Verify routes.js passes deferAttempt when activateTarget is present
    const routesSrc = fs.readFileSync(new URL('../src/server/api/admin/routes.js', import.meta.url), 'utf8');
    assert.match(routesSrc, /beforeActivate\(\{\s*deferAttempt:\s*typeof activateTarget === 'function'\s*\}\)/);
});

test('in-document press/fill recheck ownerDocument/URL/connection after focus and between events (HOLD 8294919468)', async () => {
    const base = 'https:' + '//' + 'chatgpt.com/c/';
    const urlA = base + '11111111-1111-4111-8111-111111111111';
    const urlB = base + '22222222-2222-4222-8222-222222222222';
    const verifyConvA = (p) => verifyChatGptConversationTarget(p, '11111111-1111-4111-8111-111111111111');

    const withDoc = async (doc, fn) => {
        const prevDoc = globalThis.document;
        globalThis.document = doc;
        try {
            return await fn();
        } finally {
            if (prevDoc === undefined) delete globalThis.document;
            else globalThis.document = prevDoc;
        }
    };

    // 1. press: focus() synchronously navigates -> zero keydown/keyup dispatched, safe abort
    {
        const events = [];
        const doc = {
            location: { href: urlA },
            defaultView: {
                KeyboardEvent: class { constructor(type) { this.type = type; } },
                Event: class { constructor(type) { this.type = type; } },
            },
        };
        const el = {
            ownerDocument: doc,
            isConnected: true,
            focus() { doc.location.href = urlB; },
            dispatchEvent(ev) { events.push(ev.type); },
        };
        const page = { url: () => doc.location.href };
        const handle = {
            page: () => page,
            press: async () => { throw new Error('fallback press must not run'); },
            dispose: async () => {},
            evaluate: async (fn, args) => withDoc(doc, () => fn(el, args)),
        };
        const composer = {
            page: () => page,
            focus: async () => {},
            elementHandle: async () => handle,
        };
        let attempted = 0;
        const res = await submitTurnOnce({
            page,
            verifyTarget: verifyConvA,
            findSendButton: async () => null,
            clickControl: async () => { throw new Error('unused'); },
            clearModal: async () => ({ visible: false }),
            waitForComposer: async () => composer,
            onAttempt: () => { attempted++; },
        });
        assert.deepEqual(events, []);
        assert.equal(res.ok, false);
        assert.equal(res.submitted, false);
        assert.equal(res.submission_attempted, false);
        assert.equal(res.retry_automatically, false);
        assert.equal(res.error, 'send_control_unavailable');
        assert.equal(attempted, 0);
    }

    // 2. press: keydown handler synchronously navigates -> no keyup, unknown attempted delivery
    {
        const events = [];
        const doc = {
            location: { href: urlA },
            defaultView: {
                KeyboardEvent: class { constructor(type) { this.type = type; } },
                Event: class { constructor(type) { this.type = type; } },
            },
        };
        const el = {
            ownerDocument: doc,
            isConnected: true,
            focus() {},
            dispatchEvent(ev) {
                events.push(ev.type);
                if (ev.type === 'keydown') doc.location.href = urlB;
            },
        };
        const page = { url: () => doc.location.href };
        const handle = {
            page: () => page,
            press: async () => { throw new Error('fallback press must not run'); },
            dispose: async () => {},
            evaluate: async (fn, args) => withDoc(doc, () => fn(el, args)),
        };
        const composer = {
            page: () => page,
            focus: async () => {},
            elementHandle: async () => handle,
        };
        let nativePresses = 0;
        handle.press = async () => { nativePresses++; };
        let attempted = 0;
        const res = await submitTurnOnce({
            page,
            verifyTarget: verifyConvA,
            findSendButton: async () => null,
            clickControl: async () => { throw new Error('unused'); },
            clearModal: async () => ({ visible: false }),
            waitForComposer: async () => composer,
            onAttempt: () => { attempted++; },
        });
        assert.deepEqual(events, []);
        assert.equal(nativePresses, 0);
        assert.equal(res.ok, false);
        assert.equal(res.submitted, false);
        assert.equal(res.submission_attempted, false);
        assert.equal(res.retry_automatically, false);
        assert.equal(res.error, 'send_control_unavailable');
        assert.equal(attempted, 0);
    }

    // 3. fill (contenteditable): focus() synchronously navigates -> no execCommand/textContent/input
    {
        let execCalls = 0;
        let textWrites = 0;
        const events = [];
        const doc = {
            location: { href: urlA },
            defaultView: {
                Event: class { constructor(type) { this.type = type; } },
                getSelection: () => null,
            },
            execCommand: () => { execCalls++; return true; },
        };
        const el = {
            ownerDocument: doc,
            isConnected: true,
            isContentEditable: true,
            tagName: 'DIV',
            focus() { doc.location.href = urlB; },
            dispatchEvent(ev) { events.push(ev.type); },
            set textContent(_v) { textWrites++; },
            get textContent() { return ''; },
        };
        const page = { url: () => doc.location.href };
        const handle = {
            page: () => page,
            fill: async () => { throw new Error('fallback fill must not run'); },
            dispose: async () => {},
            evaluate: async (fn, args) => withDoc(doc, () => fn(el, args)),
        };
        const composer = {
            page: () => page,
            elementHandle: async () => handle,
        };
        const prepared = await prepareNewChatPrompt(
            async () => composer,
            'hello',
            async () => '',
            { page, verifyTarget: verifyConvA },
        );
        assert.equal(execCalls, 0);
        assert.equal(textWrites, 0);
        assert.deepEqual(events, []);
        assert.equal(prepared.composer, null);
        assert.equal(prepared.exact, false);
        assert.equal(prepared.aborted?.error, 'conversation_navigation_mismatch');
        assert.equal(prepared.aborted?.actual_url, urlB);
    }

    // 4. fill (TEXTAREA): input handler synchronously navigates -> no change event dispatched
    {
        const events = [];
        let storedValue = '';
        const doc = {
            location: { href: urlA },
            defaultView: {
                Event: class { constructor(type) { this.type = type; } },
            },
        };
        const el = {
            ownerDocument: doc,
            isConnected: true,
            tagName: 'TEXTAREA',
            get value() { return storedValue; },
            set value(v) { storedValue = v; },
            dispatchEvent(ev) {
                events.push(ev.type);
                if (ev.type === 'input') doc.location.href = urlB;
            },
        };
        const page = { url: () => doc.location.href };
        const handle = {
            page: () => page,
            fill: async () => { throw new Error('fallback fill must not run'); },
            dispose: async () => {},
            evaluate: async (fn, args) => withDoc(doc, () => fn(el, args)),
        };
        const composer = {
            page: () => page,
            elementHandle: async () => handle,
        };
        const prepared = await prepareNewChatPrompt(
            async () => composer,
            'hello',
            async () => storedValue,
            { page, verifyTarget: verifyConvA },
        );
        assert.deepEqual(events, ['input']);
        assert.equal(prepared.composer, null);
        assert.equal(prepared.exact, false);
        assert.equal(prepared.aborted?.error, 'conversation_navigation_mismatch');
        assert.equal(prepared.aborted?.actual_url, urlB);
    }
});

test('rejected evaluate after dispatch reports unknown attempted delivery, never safe retry (HOLD 8294919468)', async () => {
    const base = 'https:' + '//' + 'chatgpt.com/c/';
    const urlA = base + '11111111-1111-4111-8111-111111111111';
    const verifyConvA = (p) => verifyChatGptConversationTarget(p, '11111111-1111-4111-8111-111111111111');

    const routesClickControl = async (p, loc, { beforeActivate, activateTarget }) => {
        const abort = await beforeActivate({ deferAttempt: typeof activateTarget === 'function' });
        if (abort) return { aborted: true, result: abort };
        const activation = await activateTarget();
        if (activation?.aborted) return { aborted: true, result: activation.result };
        return { forced: false, overlay: null };
    };

    // 1. Button click path: evaluate rejects on 2nd call (dispatch)
    {
        let evalCalls = 0;
        let sendAttempted = false;
        let attemptCount = 0;
        const page = { url: () => urlA };
        const handle = {
            page: () => page,
            click: async () => { throw new Error('fallback click must not run'); },
            dispose: async () => {},
            evaluate: async () => {
                evalCalls++;
                if (evalCalls === 1) return { href: urlA, sameDoc: true, isConnected: true };
                throw new Error('Execution context was destroyed, most likely because of a navigation');
            },
        };
        const locator = { page: () => page, elementHandle: async () => handle };
        const res = await submitTurnOnce({
            page,
            verifyTarget: verifyConvA,
            findSendButton: async () => locator,
            clickControl: routesClickControl,
            clearModal: async () => ({ visible: false }),
            waitForComposer: async () => { throw new Error('unused'); },
            cancelled: () => sendAttempted,
            onAttempt: () => { sendAttempted = true; attemptCount++; },
        });
        assert.equal(res.ok, false);
        assert.equal(res.submitted, null);
        assert.equal(res.submission_attempted, true);
        assert.equal(res.retry_automatically, false);
        assert.equal(res.error, 'send_outcome_unknown');
        assert.equal(sendAttempted, true);
        assert.equal(attemptCount, 1);
    }

    // 2. Keyboard press path: evaluate rejects on 2nd call (dispatch)
    {
        let evalCalls = 0;
        let sendAttempted = false;
        let attemptCount = 0;
        const page = { url: () => urlA };
        const handle = {
            page: () => page,
            press: async () => { throw new Error('fallback press must not run'); },
            dispose: async () => {},
            evaluate: async () => {
                evalCalls++;
                if (evalCalls === 1) return { href: urlA, sameDoc: true, isConnected: true };
                throw new Error('Execution context was destroyed, most likely because of a navigation');
            },
        };
        const composer = { page: () => page, focus: async () => {}, elementHandle: async () => handle };
        const res = await submitTurnOnce({
            page,
            verifyTarget: verifyConvA,
            findSendButton: async () => null,
            clickControl: async () => { throw new Error('unused'); },
            clearModal: async () => ({ visible: false }),
            waitForComposer: async () => composer,
            cancelled: () => sendAttempted,
            onAttempt: () => { sendAttempted = true; attemptCount++; },
        });
        assert.equal(res.ok, false);
        assert.equal(res.submitted, false);
        assert.equal(res.submission_attempted, false);
        assert.equal(res.retry_automatically, false);
        assert.equal(res.error, 'send_control_unavailable');
        assert.equal(sendAttempted, false);
        assert.equal(attemptCount, 0);
    }
});

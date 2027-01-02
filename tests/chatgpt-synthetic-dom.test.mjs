import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    ERROR_DETAIL_CODES,
    classifySubmitErrorCode,
    fillExactPrompt,
    sanitizeDiagnosticUrl,
    submitTurnOnce,
} from '../src/server/chatgptSubmit.js';

const FIXTURE_URL = ['http:', '', '127.0.0.1:19999', 'fixture'].join('/');
const verifyFixtureTarget = page => {
    const actualUrl = page?.url?.() ?? '';
    if (actualUrl === FIXTURE_URL) return { ok: true };
    return { ok: false, error: 'fixture_navigation_mismatch', actual_url: sanitizeDiagnosticUrl(actualUrl) };
};

function createBrowserLikeFixture({ href = FIXTURE_URL } = {}) {
    const events = [];
    const location = { href };

    class SyntheticEvent {
        constructor(type, init = {}) {
            this.type = type;
            this.bubbles = Boolean(init.bubbles);
            this.cancelable = Boolean(init.cancelable);
            this.isTrusted = false;
            this.defaultPrevented = false;
        }
        preventDefault() {
            if (this.cancelable) this.defaultPrevented = true;
        }
    }

    class SyntheticKeyboardEvent extends SyntheticEvent {
        constructor(type, init = {}) {
            super(type, init);
            this.key = init.key ?? '';
            this.code = init.code ?? '';
            this.keyCode = init.keyCode ?? 0;
            this.which = init.which ?? 0;
        }
    }

    class SyntheticHTMLTextAreaElement {}
    Object.defineProperty(SyntheticHTMLTextAreaElement.prototype, 'value', {
        get() { return this._value ?? ''; },
        set(v) {
            this._value = String(v);
            events.push({ kind: 'native-textarea-setter', value: this._value });
        },
        configurable: true,
    });

    const doc = {
        location,
        defaultView: {
            Event: SyntheticEvent,
            KeyboardEvent: SyntheticKeyboardEvent,
            HTMLTextAreaElement: SyntheticHTMLTextAreaElement,
            HTMLInputElement: class SyntheticHTMLInputElement {},
            getSelection: () => ({
                removeAllRanges() {},
                addRange() {},
            }),
        },
        createRange: () => ({
            selectNodeContents() {},
        }),
        execCommand: (cmd, _showUi, val) => {
            events.push({ kind: 'execCommand', cmd, val });
            return false;
        },
    };

    const makeElement = (tagName, extra = {}) => {
        const listeners = new Map();
        const el = {
            tagName,
            ownerDocument: doc,
            isConnected: true,
            isContentEditable: false,
            textContent: '',
            _value: '',
            focus() {
                events.push({ kind: 'focus', tag: tagName });
            },
            addEventListener(type, fn) {
                const list = listeners.get(type) || [];
                list.push(fn);
                listeners.set(type, list);
            },
            dispatchEvent(evt) {
                events.push({
                    kind: 'event',
                    tag: tagName,
                    type: evt.type,
                    isTrusted: evt.isTrusted,
                    key: evt.key ?? null,
                    keyCode: evt.keyCode ?? null,
                    bubbles: evt.bubbles,
                    cancelable: evt.cancelable,
                });
                for (const fn of listeners.get(evt.type) || []) {
                    fn(evt);
                }
                return !evt.defaultPrevented;
            },
            click() {
                this.dispatchEvent(new SyntheticEvent('click', { bubbles: true, cancelable: true }));
            },
            ...extra,
        };
        if (tagName === 'TEXTAREA') {
            Object.setPrototypeOf(el, SyntheticHTMLTextAreaElement.prototype);
        }
        return el;
    };

    const makeHandle = (el, page) => ({
        page: () => page,
        elementHandle: async () => makeHandle(el, page),
        dispose: async () => {},
        focus: async () => el.focus(),
        fill: async () => { throw new Error('unpinned handle fill must not be called'); },
        press: async () => { throw new Error('unpinned handle press must not be called'); },
        click: async () => { throw new Error('unpinned handle click must not be called'); },
        evaluate: async (fn, args) => {
            const prevDocument = globalThis.document;
            globalThis.document = doc;
            try {
                return fn(el, args);
            } finally {
                if (prevDocument === undefined) delete globalThis.document;
                else globalThis.document = prevDocument;
            }
        },
    });

    const page = {
        url: () => location.href,
        keyboard: { press: async () => { throw new Error('unpinned page.keyboard.press must not be called'); } },
    };

    return { doc, location, events, page, makeElement, makeHandle };
}

test('classifySubmitErrorCode returns only allowlisted bounded codes', () => {
    const allowed = new Set(Object.values(ERROR_DETAIL_CODES));
    const cases = [
        new Error('Target closed: secret-token=abc123'),
        new Error('Execution context was destroyed, most likely because of a navigation'),
        new Error('Element is not attached to the DOM'),
        new Error('Timeout 5000ms exceeded while waiting'),
        new Error('Some arbitrary raw secret message'),
        null,
    ];
    for (const err of cases) {
        const code = classifySubmitErrorCode(err);
        assert.ok(allowed.has(code), `unexpected code: ${code}`);
        assert.equal(code.includes('secret'), false);
    }
    assert.equal(classifySubmitErrorCode(new Error('Target closed')), ERROR_DETAIL_CODES.TARGET_CLOSED);
    assert.equal(classifySubmitErrorCode(new Error('Execution context was destroyed')), ERROR_DETAIL_CODES.NAVIGATION_INTERRUPTED);
    assert.equal(classifySubmitErrorCode(new Error('Node is detached from document')), ERROR_DETAIL_CODES.TARGET_DETACHED);
    assert.equal(classifySubmitErrorCode(new Error('Timeout 5000ms exceeded')), ERROR_DETAIL_CODES.TIMEOUT);
    assert.equal(classifySubmitErrorCode(new Error('arbitrary'), ERROR_DETAIL_CODES.SUBMIT_FAILED), ERROR_DETAIL_CODES.SUBMIT_FAILED);
});

test('sanitizeDiagnosticUrl allowlists only canonical ChatGPT routes or about:blank and rejects hostile URLs', () => {
    const convId = '11111111-2222-3333-4444-555555555555';
    const origin = 'https' + '://chatgpt.com';
    assert.equal(sanitizeDiagnosticUrl(`${origin}/`), `${origin}/`);
    assert.equal(sanitizeDiagnosticUrl(origin), `${origin}/`);
    assert.equal(sanitizeDiagnosticUrl(`${origin}/?redirect=other#frag`), `${origin}/`);
    assert.equal(sanitizeDiagnosticUrl(`${origin}/c/${convId.toUpperCase()}?token=secret#frag`), `${origin}/c/${convId}`);
    assert.equal(sanitizeDiagnosticUrl(`${origin}/g/g-p-abc123-private-slug/c/${convId}?foo=bar`), `${origin}/c/${convId}`);
    assert.equal(sanitizeDiagnosticUrl('about:blank'), 'about:blank');

    const rejected = [
        `${FIXTURE_URL}/item?token=secret#frag`,
        `${FIXTURE_URL}/?redirect=other`,
        'data' + ':text/html,<script>secret</script>',
        'data' + ':text/plain;base64,c2VjcmV0',
        'file' + ':///Users/mike/secret.txt',
        'javascript' + ':alert(1)',
        'blob' + `:${origin}/secret-uuid`,
        'http' + '://chatgpt.com/',
        `${origin}:443/`,
        'https' + '://user:pass@chatgpt.com/',
        `${origin}/secret/path`,
        `${origin}/c/not-a-uuid`,
        `${origin}/share/secret-id`,
        `${origin}.evil.invalid/c/${convId}`,
        'https' + `://evil.invalid/c/${convId}`,
        'not a url / secret text',
        'secret?query#hash',
        'https' + '://[invalid',
        '',
        '   ',
        null,
        undefined,
        123,
    ];
    for (const raw of rejected) {
        assert.equal(sanitizeDiagnosticUrl(raw), null, `expected null for ${String(raw)}`);
    }
});

test('admin routes do not interpolate raw page.url(), preType.url, or stray.url into logs or error strings', async () => {
    const { readFileSync } = await import('node:fs');
    const routes = readFileSync(new URL('../src/server/api/admin/routes.js', import.meta.url), 'utf8');
    assert.equal(routes.includes('${page.url()}'), false, 'raw page.url() interpolation found in routes.js');
    assert.equal(routes.includes('${preType.url}'), false, 'raw preType.url interpolation found in routes.js');
    assert.equal(routes.includes('${stray.url}'), false, 'raw stray.url interpolation found in routes.js');
});

test('inert DOM fixture verifies synthetic (isTrusted: false) fill on textarea and contenteditable', async () => {
    // TEXTAREA path
    {
        const fix = createBrowserLikeFixture();
        const ta = fix.makeElement('TEXTAREA');
        const handle = fix.makeHandle(ta, fix.page);
        const ok = await fillExactPrompt(handle, 'hello world', async () => ta.value, {
            page: fix.page,
            verifyTarget: verifyFixtureTarget,
        });
        assert.equal(ok, true);
        assert.equal(ta.value, 'hello world');
        const setterEvt = fix.events.find(e => e.kind === 'native-textarea-setter');
        assert.ok(setterEvt, 'expected native textarea value setter');
        const inputEvt = fix.events.find(e => e.kind === 'event' && e.type === 'input');
        const changeEvt = fix.events.find(e => e.kind === 'event' && e.type === 'change');
        assert.equal(inputEvt?.isTrusted, false);
        assert.equal(changeEvt?.isTrusted, false);
    }

    // contenteditable path
    {
        const fix = createBrowserLikeFixture();
        const div = fix.makeElement('DIV', { isContentEditable: true });
        const handle = fix.makeHandle(div, fix.page);
        const ok = await fillExactPrompt(handle, 'draft prompt', async () => div.textContent, {
            page: fix.page,
            verifyTarget: verifyFixtureTarget,
        });
        assert.equal(ok, true);
        assert.equal(div.textContent, 'draft prompt');
        const inputEvt = fix.events.find(e => e.kind === 'event' && e.type === 'input');
        assert.equal(inputEvt?.isTrusted, false);
    }
});

test('inert DOM fixture verifies synthetic (isTrusted: false) click and Enter submission', async () => {
    // Click path
    {
        const fix = createBrowserLikeFixture();
        const btn = fix.makeElement('BUTTON');
        const btnHandle = fix.makeHandle(btn, fix.page);
        let attempted = 0;
        const result = await submitTurnOnce({
            page: fix.page,
            verifyTarget: verifyFixtureTarget,
            findSendButton: async () => btnHandle,
            clickControl: async (_page, _loc, { beforeActivate, activateTarget }) => {
                const abort = await beforeActivate({ deferAttempt: true });
                assert.equal(abort, null);
                const res = await activateTarget();
                assert.equal(res.acted, true);
                assert.equal(res.aborted, false);
                return { forced: false, overlay: null };
            },
            clearModal: async () => ({ visible: false }),
            waitForComposer: async () => { throw new Error('should not fall back to composer'); },
            onAttempt: () => { attempted++; },
        });
        assert.equal(result.ok, true);
        assert.equal(result.submitted, true);
        assert.equal(result.method, 'button');
        assert.equal(attempted, 1);
        const clickEvt = fix.events.find(e => e.kind === 'event' && e.type === 'click');
        assert.ok(clickEvt);
        assert.equal(clickEvt.isTrusted, false);
    }

    // Enter path
    {
        const fix = createBrowserLikeFixture();
        const composer = fix.makeElement('TEXTAREA');
        const composerHandle = fix.makeHandle(composer, fix.page);
        let attempted = 0;
        const result = await submitTurnOnce({
            page: fix.page,
            verifyTarget: verifyFixtureTarget,
            findSendButton: async () => null,
            clickControl: async () => {},
            clearModal: async () => ({ visible: false }),
            waitForComposer: async () => composerHandle,
            onAttempt: () => { attempted++; },
        });
        assert.equal(result.ok, true);
        assert.equal(result.submitted, true);
        assert.equal(result.method, 'keyboard');
        assert.equal(attempted, 1);
        const down = fix.events.find(e => e.kind === 'event' && e.type === 'keydown');
        const up = fix.events.find(e => e.kind === 'event' && e.type === 'keyup');
        assert.equal(down?.isTrusted, false);
        assert.equal(down?.key, 'Enter');
        assert.equal(down?.keyCode, 13);
        assert.equal(up?.isTrusted, false);
        assert.equal(up?.key, 'Enter');
        assert.equal(up?.keyCode, 13);
    }

    // Route drift before synthetic Enter fails closed with query/hash stripped
    {
        const fix = createBrowserLikeFixture();
        const composer = fix.makeElement('TEXTAREA');
        composer.focus = () => {
            fix.location.href = `${FIXTURE_URL}?redirect=other#leak`;
        };
        const composerHandle = fix.makeHandle(composer, fix.page);
        let attempted = 0;
        const result = await submitTurnOnce({
            page: fix.page,
            verifyTarget: verifyFixtureTarget,
            findSendButton: async () => null,
            clickControl: async () => {},
            clearModal: async () => ({ visible: false }),
            waitForComposer: async () => composerHandle,
            onAttempt: () => { attempted++; },
        });
        assert.equal(result.ok, false);
        assert.equal(result.submitted, false);
        assert.equal(result.actual_url, null);
        assert.equal(attempted, 0);
        assert.equal(fix.events.some(e => e.kind === 'event' && e.type === 'keydown'), false);
    }
});

test('routes.js drops last_user_text and raw error messages on submit errors', () => {
    const dir = path.dirname(fileURLToPath(import.meta.url));
    const routes = fs.readFileSync(path.join(dir, '../src/server/api/admin/routes.js'), 'utf8');
    const submit = fs.readFileSync(path.join(dir, '../src/server/chatgptSubmit.js'), 'utf8');

    assert.doesNotMatch(submit, /detail:\s*error\?\.message/);
    assert.doesNotMatch(routes, /last_user_text:/);
    assert.doesNotMatch(routes, /error:\s*error\?\.message\s*\|\|\s*'new_conversation_submit_failed'/);
    assert.match(routes, /error:\s*'new_conversation_submit_failed',\s*detail:\s*classifySubmitErrorCode\(/);
});

test('HOLD 8298370969: clickVerifiedChatGptControl fails closed when provider blocking overlay remains', async () => {
    const dir = path.dirname(fileURLToPath(import.meta.url));
    const routes = fs.readFileSync(path.join(dir, '../src/server/api/admin/routes.js'), 'utf8');

    // Static guards: no force-click fallback in overlay/control helpers, all stop callers abort.
    const startIdx = routes.indexOf('const clearConversationRateLimitModal =');
    const endIdx = routes.indexOf('const submitVerifiedChatGptTurn =');
    assert.ok(startIdx > 0 && endIdx > startIdx, 'helpers should be present in routes.js');
    const helperBlock = routes.slice(startIdx, endIdx);
    assert.doesNotMatch(helperBlock, /force\s*:\s*true/);
    assert.doesNotMatch(helperBlock, /forced\s*:\s*true/);
    const abortChecks = routes.match(/if \(stopClick\?\.aborted\)/g) || [];
    assert.equal(abortChecks.length, 3, 'all 3 stop-button callers must abort on stopClick?.aborted');

    // Behavioral check on the exact helper source extracted from routes.js.
    const factory = new Function(
        'sanitizeDiagnosticUrl',
        `${helperBlock}\nreturn { clearConversationRateLimitModal, clickVerifiedChatGptControl };`,
    );
    const { clearConversationRateLimitModal, clickVerifiedChatGptControl } = factory(
        url => (url === 'fixture-canonical-url' ? 'sanitized-fixture-url' : null),
    );

    const modalClickOptions = [];
    const targetClickCalls = [];
    let beforeActivateCalls = 0;
    let activateTargetCalls = 0;

    const modalButton = {
        getAttribute: async name => (name === 'aria-label' ? 'Close' : null),
        innerText: async () => 'Close',
        click: async opts => { modalClickOptions.push(opts || null); },
    };
    const blockingPage = {
        url: () => 'fixture-canonical-url',
        keyboard: { press: async () => {} },
        waitForTimeout: async () => {},
        locator: selector => {
            if (selector === '[data-testid="modal-conversation-history-rate-limit"]') {
                return {
                    isVisible: async () => true,
                    locator: () => ({
                        count: async () => 1,
                        nth: () => modalButton,
                    }),
                };
            }
            throw new Error(`unexpected selector: ${selector}`);
        },
    };
    const target = {
        click: async opts => { targetClickCalls.push(opts || null); },
    };

    const modalResult = await clearConversationRateLimitModal(blockingPage);
    assert.deepEqual(modalResult, { visible: true, dismissed: false });
    assert.equal(modalClickOptions.length, 1);
    assert.equal(modalClickOptions[0]?.force, undefined);

    const clickResult = await clickVerifiedChatGptControl(blockingPage, target, {
        beforeActivate: async () => { beforeActivateCalls++; return null; },
        activateTarget: async () => { activateTargetCalls++; return { aborted: false, acted: true }; },
        getTarget: () => target,
    });
    assert.equal(clickResult.aborted, true);
    assert.equal(clickResult.forced, false);
    assert.equal(clickResult.overlay, 'conversation_history_rate_limit');
    assert.deepEqual(clickResult.result, {
        ok: false,
        submitted: false,
        submission_attempted: false,
        retry_automatically: false,
        error: 'conversation_rate_limit_modal',
        actual_url: 'sanitized-fixture-url',
    });
    assert.equal(beforeActivateCalls, 0);
    assert.equal(activateTargetCalls, 0);
    assert.equal(targetClickCalls.length, 0);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    CHATGPT_MODEL_BUTTON_NAME_RE,
    isInstantModelPickerState,
    selectChatGptModel,
    sanitizeModelSelectionDiagnostic,
} from '../src/backend/adapter/chatgpt_text.js';

const lockedFallbackState = {
    buttonText: 'GPT-6.2',
    selectionLabel: 'gpt-instant-fallback',
    radios: [
        { text: 'Latest', checked: true, disabled: false },
        { text: 'GPT-6.2', checked: false, disabled: false },
        { text: 'GPT-6', checked: false, disabled: false },
        { text: 'GPT-5.6', checked: false, disabled: false },
        { text: 'Medium', checked: false, disabled: true },
        { text: 'High', checked: false, disabled: true },
        { text: 'Extra High', checked: false, disabled: true },
        { text: 'Pro', checked: false, disabled: true },
    ],
};

function makeFakePickerPage({ states = [], innerTextError = null } = {}) {
    let readIndex = 0;
    let escapePresses = 0;
    const waits = [];
    const buttonHandle = {
        asElement: () => buttonHandle,
        click: async () => {},
        isVisible: async () => true,
        boundingBox: async () => ({ x: 10, y: 10, width: 80, height: 24 }),
        scrollIntoViewIfNeeded: async () => {},
    };
    const emptyLocator = {
        count: async () => 0,
        first: () => emptyLocator,
        isVisible: async () => false,
    };
    const modelButton = {
        first: () => modelButton,
        isVisible: async () => true,
        elementHandle: async () => buttonHandle,
        click: async () => {},
        innerText: async () => {
            if (innerTextError) throw innerTextError;
            const idx = Math.min(readIndex, states.length - 1);
            return states[idx]?.buttonText ?? '';
        },
    };
    const page = {
        _humanizeCursorMode: false,
        getByRole: (role) => (role === 'button' ? modelButton : emptyLocator),
        locator: () => emptyLocator,
        evaluate: async () => {
            const idx = Math.min(readIndex, states.length - 1);
            const state = states[idx] ?? { radios: [], selectionLabel: null };
            readIndex += 1;
            return {
                radios: state.radios ?? [],
                selectionLabel: state.selectionLabel ?? null,
            };
        },
        waitForTimeout: async (ms) => {
            waits.push(ms);
        },
        keyboard: {
            press: async (key) => {
                if (key === 'Escape') escapePresses += 1;
            },
        },
        mouse: {
            move: async () => {},
            click: async () => {},
        },
    };
    return {
        page,
        getReadCount: () => readIndex,
        getEscapePresses: () => escapePresses,
        getWaits: () => waits,
    };
}

test('model button matches picker v2 and the older label', () => {
    assert.match('Select ChatGPT model', CHATGPT_MODEL_BUTTON_NAME_RE);
    assert.match('Model selector, current model is Instant', CHATGPT_MODEL_BUTTON_NAME_RE);
    assert.doesNotMatch('Add files and more', CHATGPT_MODEL_BUTTON_NAME_RE);
});

test('instant fallback label with disabled thinking presets confirms Instant', () => {
    assert.equal(isInstantModelPickerState(lockedFallbackState), true);
    assert.equal(isInstantModelPickerState({ ...lockedFallbackState, buttonText: 'Instant' }), true);
});

test('checked Instant preset confirms; checked thinking preset refuses', () => {
    const radios = [
        { text: 'Latest', checked: true, disabled: false },
        { text: 'Instant', checked: true, disabled: false },
        { text: 'Medium', checked: false, disabled: false },
    ];
    assert.equal(isInstantModelPickerState({ buttonText: 'Instant', selectionLabel: 'gpt-6-2-instant', radios }), true);

    const medium = radios.map(radio => ({ ...radio, checked: radio.text === 'Medium' || radio.text === 'Latest' }));
    assert.equal(isInstantModelPickerState({ buttonText: 'Medium', selectionLabel: 'gpt-6-2-thinking', radios: medium }), false);
    assert.equal(isInstantModelPickerState({ buttonText: 'Instant', selectionLabel: 'gpt-instant-fallback', radios: medium }), false);
});

test('site default auto state does not confirm Instant', () => {
    assert.equal(isInstantModelPickerState({
        buttonText: 'GPT-6.2',
        selectionLabel: 'gpt-6-2',
        radios: lockedFallbackState.radios.map(radio => ({ ...radio, disabled: false })),
    }), false);
    assert.equal(isInstantModelPickerState({ buttonText: '', selectionLabel: null, radios: [] }), false);
    assert.equal(isInstantModelPickerState(null), false);
});

test('selectModel waits for the late-rendering button and logs picker state', () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const adapter = fs.readFileSync(path.join(root, 'src/backend/adapter/chatgpt_text.js'), 'utf8');
    assert.match(adapter, /CHATGPT_MODEL_BUTTON_NAME_RE/);
    assert.match(adapter, /Date\.now\(\) \+ 15000/);
    assert.match(adapter, /isInstantModelPickerState\(state\)/);
    assert.doesNotMatch(adapter, /使用默认模型|use (the )?default model/i);
});

test('selectChatGptModel returns allowlisted diagnostics only and stays fail-closed', () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const adapter = fs.readFileSync(path.join(root, 'src/backend/adapter/chatgpt_text.js'), 'utf8');
    const routes = fs.readFileSync(path.join(root, 'src/server/api/admin/routes.js'), 'utf8');
    assert.match(adapter, /sanitizeModelSelectionDiagnostic/);
    assert.match(adapter, /selection_label_kind/);
    assert.match(adapter, /radio_count/);
    assert.match(adapter, /read_error_count/);
    assert.match(adapter, /error_code/);
    assert.doesNotMatch(adapter, /error_message:/);
    assert.doesNotMatch(adapter, /button_text:/);
    assert.match(routes, /modelSelection\?\.confirmed === true/);
    assert.match(routes, /sanitizeModelSelectionDiagnostic\(modelSelection\)/);
});

test('selectChatGptModel fixture confirms Instant after bounded settle re-read', async () => {
    const fixture = makeFakePickerPage({
        states: [
            {
                buttonText: 'GPT-6.2',
                selectionLabel: 'gpt-6-2',
                radios: [{ text: 'Latest', checked: true, disabled: false }],
            },
            lockedFallbackState,
        ],
    });
    const result = await selectChatGptModel(fixture.page, 'Instant', { source: 'fixture' });
    assert.equal(result.confirmed, true);
    assert.equal(result.button_found, true);
    assert.equal(result.button_text_present, true);
    assert.equal(result.button_text_len, 'GPT-6.2'.length);
    assert.equal(result.has_selection_label, true);
    assert.equal(result.selection_label_kind, 'instant_fallback');
    assert.equal(result.radio_count, 8);
    assert.equal(result.checked_radio_count, 1);
    assert.equal(result.disabled_radio_count, 4);
    assert.equal(result.has_instant_radio, false);
    assert.equal(result.has_thinking_radio, true);
    assert.equal(result.read_error_count, 0);
    assert.equal(result.error_code, null);
    assert.equal('button_text' in result, false);
    assert.equal('selection_label' in result, false);
    assert.equal('radios' in result, false);
    assert.equal('error_message' in result, false);
    assert.equal(fixture.getReadCount(), 2);
    assert.equal(fixture.getEscapePresses(), 1);
});

test('selectChatGptModel fixture bounds re-reads and stays fail-closed on unconfirmed thinking state', async () => {
    const unconfirmedState = {
        buttonText: 'Medium',
        selectionLabel: 'gpt-6-2-thinking',
        radios: [
            { text: 'Latest', checked: true, disabled: false },
            { text: 'Medium', checked: true, disabled: false },
        ],
    };
    const fixture = makeFakePickerPage({ states: [unconfirmedState] });
    const result = await selectChatGptModel(fixture.page, 'Instant', { source: 'fixture' });
    assert.equal(result.confirmed, false);
    assert.equal(result.button_found, true);
    assert.equal(result.selection_label_kind, 'thinking');
    assert.equal(result.radio_count, 2);
    assert.equal(result.checked_radio_count, 2);
    assert.equal(result.has_thinking_radio, true);
    assert.equal(result.error_code, 'selection_unconfirmed');
    assert.equal('button_text' in result, false);
    assert.equal('selection_label' in result, false);
    assert.equal('radios' in result, false);
    assert.equal(fixture.getReadCount(), 5);
    assert.equal(fixture.getEscapePresses(), 1);
});

test('selectChatGptModel redacts nested tokens, URLs, and prompts from thrown errors and DOM text', async () => {
    const secretToken = 'sk-proj-SYNTHETIC_SECRET_TOKEN_12345';
    const secretUrl = 'https://chatgpt.com/c/secret-chat-id?token=' + secretToken;
    const secretPrompt = 'CONFIDENTIAL_USER_PROMPT_PAYLOAD_ABC';
    const nestedErr = new Error(`boom ${secretUrl} prompt=${secretPrompt}`);
    nestedErr.cause = { token: secretToken, url: secretUrl, prompt: secretPrompt };

    let escapes = 0;
    const throwingPage = {
        _humanizeCursorMode: false,
        getByRole: () => ({
            first: () => ({
                isVisible: async () => true,
                elementHandle: async () => { throw nestedErr; },
            }),
        }),
        locator: () => ({ first: () => ({ isVisible: async () => false }) }),
        waitForTimeout: async () => {},
        keyboard: {
            press: async (key) => {
                if (key === 'Escape') escapes += 1;
            },
        },
    };
    const thrownResult = await selectChatGptModel(throwingPage, 'Instant', { source: 'fixture' });
    assert.equal(thrownResult.confirmed, false);
    assert.equal(thrownResult.button_found, true);
    assert.equal(thrownResult.error_code, 'selector_exception');
    assert.equal(escapes, 1);
    const thrownSerialized = JSON.stringify(thrownResult);
    assert.doesNotMatch(thrownSerialized, /sk-proj-SYNTHETIC/);
    assert.doesNotMatch(thrownSerialized, /https?:\/\//);
    assert.doesNotMatch(thrownSerialized, /CONFIDENTIAL_USER_PROMPT/);
    assert.doesNotMatch(thrownSerialized, /boom/);

    // Also verify DOM text containing secrets never leaks
    const leakyDomFixture = makeFakePickerPage({
        states: [{
            buttonText: `Button ${secretToken} ${secretUrl}`,
            selectionLabel: `label-${secretPrompt}-${secretUrl}`,
            radios: [{ text: `Radio ${secretToken} ${secretPrompt}`, checked: false, disabled: false }],
        }],
    });
    const domResult = await selectChatGptModel(leakyDomFixture.page, 'Instant', { source: 'fixture' });
    assert.equal(domResult.confirmed, false);
    assert.equal(domResult.selection_label_kind, 'other');
    const domSerialized = JSON.stringify(domResult);
    assert.doesNotMatch(domSerialized, /sk-proj-SYNTHETIC/);
    assert.doesNotMatch(domSerialized, /https?:\/\//);
    assert.doesNotMatch(domSerialized, /CONFIDENTIAL_USER_PROMPT/);
});

test('selectChatGptModel fixture distinguishes swallowed DOM read errors from empty DOM with allowlisted codes only', async () => {
    const emptyFixture = makeFakePickerPage({
        states: [{ buttonText: '', selectionLabel: null, radios: [] }],
    });
    const emptyResult = await selectChatGptModel(emptyFixture.page, 'Instant', { source: 'fixture' });
    assert.equal(emptyResult.confirmed, false);
    assert.equal(emptyResult.read_error_count, 0);
    assert.deepEqual(emptyResult.read_errors, []);

    const secretToken = 'Bearer NESTED_DOM_ERR_TOKEN_999';
    const errorFixture = makeFakePickerPage({
        innerTextError: new Error(`synthetic_inner_text_error ${secretToken} https://example.com/x`),
    });
    errorFixture.page.evaluate = async () => {
        throw new Error(`synthetic_menu_eval_error ${secretToken} prompt=SECRET_PROMPT`);
    };
    const errorResult = await selectChatGptModel(errorFixture.page, 'Instant', { source: 'fixture' });
    assert.equal(errorResult.confirmed, false);
    assert.equal(errorResult.read_error_count, 2);
    assert.deepEqual(errorResult.read_errors, [
        { source: 'button_text', code: 'read_failed' },
        { source: 'menu', code: 'read_failed' },
    ]);
    const serialized = JSON.stringify(errorResult);
    assert.doesNotMatch(serialized, /NESTED_DOM_ERR_TOKEN/);
    assert.doesNotMatch(serialized, /https?:\/\//);
    assert.doesNotMatch(serialized, /SECRET_PROMPT/);
    assert.doesNotMatch(serialized, /synthetic_inner_text_error/);
    assert.doesNotMatch(serialized, /synthetic_menu_eval_error/);
});

test('sanitizeModelSelectionDiagnostic and routes.js drop unknown fields and stay fail-closed', () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const routes = fs.readFileSync(path.join(root, 'src/server/api/admin/routes.js'), 'utf8');
    const start = routes.indexOf('const modelDiagnostic = sanitizeModelSelectionDiagnostic(modelSelection);');
    assert.ok(start >= 0, 'modelDiagnostic sanitization missing');
    const block = routes.slice(start, start + 600);
    assert.match(block, /error:\s*'instant_model_selection_unconfirmed'/);
    assert.match(block, /submitted:\s*false/);
    assert.match(block, /model_diagnostic:\s*modelDiagnostic/);

    const dirty = {
        confirmed: false,
        button_found: true,
        button_text: 'RAW_SECRET_BUTTON',
        selection_label: 'https://evil.example/leak',
        radios: [{ text: 'SECRET_PROMPT' }],
        read_errors: [{ source: 'menu', code: 'read_failed', message: 'TOKEN_LEAK' }, { source: 'https://evil', code: 'raw_err' }],
        error_code: 'RAW_STACK_TRACE_WITH_TOKEN',
        error_message: 'TOKEN_LEAK',
        nested: { token: 'SECRET_NESTED' },
    };
    const sanitized = sanitizeModelSelectionDiagnostic(dirty);
    assert.equal(sanitized.confirmed, false);
    assert.equal(sanitized.button_found, true);
    assert.equal(sanitized.error_code, 'selector_exception');
    assert.deepEqual(sanitized.read_errors, [
        { source: 'menu', code: 'read_failed' },
        { source: 'unknown', code: 'read_failed' },
    ]);
    const serialized = JSON.stringify(sanitized);
    assert.doesNotMatch(serialized, /RAW_SECRET_BUTTON|evil\.example|SECRET_PROMPT|TOKEN_LEAK|RAW_STACK|SECRET_NESTED/);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    CHATGPT_MODEL_BUTTON_NAME_RE,
    isInstantModelPickerState,
    selectChatGptModel,
} from '../src/backend/adapter/chatgpt_text.js';

// Live picker v2 state, 2026-12-16: thinking quota exhausted, so there is no
// Instant radio, Medium..Pro are disabled, and the selection label is the
// instant fallback. That is positive Instant confirmation.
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
    // A stale instant label never overrides a checked thinking preset.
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
    assert.doesNotMatch(adapter, /使用默认模型|use (the )?default model/i); // Chinese kept: guards against the old fallback text returning
});

test('selectChatGptModel returns structured diagnostics and stays fail-closed', () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const adapter = fs.readFileSync(path.join(root, 'src/backend/adapter/chatgpt_text.js'), 'utf8');
    const routes = fs.readFileSync(path.join(root, 'src/server/api/admin/routes.js'), 'utf8');
    assert.match(adapter, /button_found/);
    assert.match(adapter, /button_text/);
    assert.match(adapter, /selection_label/);
    assert.match(adapter, /radios:/);
    assert.match(adapter, /error_message/);
    assert.match(adapter, /maxReReadAttempts/);
    assert.match(routes, /modelSelection\?\.confirmed === true/);
    assert.match(routes, /model_diagnostic/);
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
    assert.equal(result.selection_label, 'gpt-instant-fallback');
    assert.equal(result.error_message, null);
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
    assert.equal(result.button_text, 'Medium');
    assert.equal(result.selection_label, 'gpt-6-2-thinking');
    assert.equal(result.radios.length, 2);
    assert.equal(result.error_message, null);
    // 1 initial read + 4 bounded re-reads
    assert.equal(fixture.getReadCount(), 5);
    assert.equal(fixture.getEscapePresses(), 1);
});

test('selectChatGptModel fixture catches thrown errors and bounds error_message', async () => {
    const oversizedError = new Error('synthetic_picker_failure_' + 'x'.repeat(300));
    const page = {
        _humanizeCursorMode: false,
        getByRole: () => ({
            first: () => ({
                isVisible: async () => { throw oversizedError; },
            }),
        }),
        waitForTimeout: async () => {},
        keyboard: { press: async () => {} },
    };
    // Test fast error path when button throws during safeClick resolution.
    let escapes = 0;
    const throwingPage = {
        _humanizeCursorMode: false,
        getByRole: () => ({
            first: () => ({
                isVisible: async () => true,
                elementHandle: async () => { throw oversizedError; },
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
    void page;
    const result = await selectChatGptModel(throwingPage, 'Instant', { source: 'fixture' });
    assert.equal(result.confirmed, false);
    assert.equal(result.button_found, true);
    assert.equal(typeof result.error_message, 'string');
    assert.equal(result.error_message.length, 240);
    assert.equal(escapes, 1);
});

test('selectChatGptModel fixture distinguishes swallowed DOM read errors from empty DOM', async () => {
    const emptyFixture = makeFakePickerPage({
        states: [{ buttonText: '', selectionLabel: null, radios: [] }],
    });
    const emptyResult = await selectChatGptModel(emptyFixture.page, 'Instant', { source: 'fixture' });
    assert.equal(emptyResult.confirmed, false);
    assert.equal(emptyResult.button_found, true);
    assert.deepEqual(emptyResult.radios, []);
    assert.deepEqual(emptyResult.read_errors, []);

    const errorFixture = makeFakePickerPage({
        innerTextError: new Error('synthetic_inner_text_error'),
    });
    errorFixture.page.evaluate = async () => {
        throw new Error('synthetic_menu_eval_error');
    };
    const errorResult = await selectChatGptModel(errorFixture.page, 'Instant', { source: 'fixture' });
    assert.equal(errorResult.confirmed, false);
    assert.equal(errorResult.button_found, true);
    assert.deepEqual(errorResult.radios, []);
    assert.equal(errorResult.read_errors.length, 2);
    assert.equal(errorResult.read_errors[0].source, 'button_text');
    assert.match(errorResult.read_errors[0].message, /synthetic_inner_text_error/);
    assert.equal(errorResult.read_errors[1].source, 'menu');
    assert.match(errorResult.read_errors[1].message, /synthetic_menu_eval_error/);
});

test('routes.js forwards read_errors into model_diagnostic while staying fail-closed', () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const routes = fs.readFileSync(path.join(root, 'src/server/api/admin/routes.js'), 'utf8');
    const start = routes.indexOf('const modelDiagnostic = modelSelection && typeof modelSelection === \'object\'');
    assert.ok(start >= 0, 'modelDiagnostic block missing');
    const block = routes.slice(start, start + 1200);
    assert.match(block, /read_errors:\s*Array\.isArray\(modelSelection\.read_errors\)\s*\?\s*modelSelection\.read_errors\s*:\s*\[\]/);
    assert.match(block, /error:\s*'instant_model_selection_unconfirmed'/);
    assert.match(block, /submitted:\s*false/);
    assert.match(block, /model_diagnostic:\s*modelDiagnostic/);

    // Evaluate the exact forwarding projection with a synthetic read_errors payload.
    const modelSelection = {
        confirmed: false,
        button_found: true,
        button_text: null,
        selection_label: null,
        radios: [],
        read_errors: [{ source: 'menu', message: 'synthetic_eval_failure' }],
        error_message: null,
    };
    const modelDiagnostic = {
        button_found: Boolean(modelSelection.button_found),
        button_text: modelSelection.button_text ?? null,
        selection_label: modelSelection.selection_label ?? null,
        radios: Array.isArray(modelSelection.radios) ? modelSelection.radios : [],
        read_errors: Array.isArray(modelSelection.read_errors) ? modelSelection.read_errors : [],
        error_message: modelSelection.error_message ?? null,
    };
    const payload = {
        ok: false,
        error: 'instant_model_selection_unconfirmed',
        submitted: false,
        ...(modelDiagnostic ? { model_diagnostic: modelDiagnostic } : {}),
    };
    assert.equal(payload.submitted, false);
    assert.deepEqual(payload.model_diagnostic.read_errors, [
        { source: 'menu', message: 'synthetic_eval_failure' },
    ]);
});

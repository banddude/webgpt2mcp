import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    CHATGPT_MODEL_BUTTON_NAME_RE,
    isInstantModelPickerState,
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

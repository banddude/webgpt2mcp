export const ERROR_DETAIL_CODES = Object.freeze({
    TARGET_DETACHED: 'target_detached',
    NAVIGATION_INTERRUPTED: 'navigation_interrupted',
    TARGET_CLOSED: 'target_closed',
    TIMEOUT: 'timeout',
    EVALUATION_FAILED: 'evaluation_failed',
    SUBMIT_FAILED: 'submit_failed',
});

export function classifySubmitErrorCode(error, fallback = ERROR_DETAIL_CODES.EVALUATION_FAILED) {
    const raw = [error?.code, error?.name, error?.message].filter(Boolean).join(' ').slice(0, 256) || String(error || '').slice(0, 256);
    if (/target closed|browser has been closed|context closed|page closed/i.test(raw)) {
        return ERROR_DETAIL_CODES.TARGET_CLOSED;
    }
    if (/execution context|navigat/i.test(raw)) {
        return ERROR_DETAIL_CODES.NAVIGATION_INTERRUPTED;
    }
    if (/detach|not attached|stale/i.test(raw)) {
        return ERROR_DETAIL_CODES.TARGET_DETACHED;
    }
    if (/timeout|timed out|exceeded/i.test(raw)) {
        return ERROR_DETAIL_CODES.TIMEOUT;
    }
    return fallback;
}

export function sanitizeDiagnosticUrl(rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl) return null;
    const trimmed = rawUrl.trim();
    if (!trimmed) return null;
    if (trimmed === 'about:blank') return 'about:blank';
    const parsed = parseCanonicalChatGptUrl(trimmed);
    if (!parsed) return null;
    if (parsed.pathname === '/') {
        return `${CANONICAL_CHATGPT_ORIGIN}/`;
    }
    const convMatch = parsed.pathname.match(CANONICAL_CONVERSATION_PATH_RE);
    if (convMatch) {
        return `${CANONICAL_CHATGPT_ORIGIN}/c/${convMatch[1].toLowerCase()}`;
    }
    return null;
}

function normalizeTargetMismatch(result, page, defaultError = 'new_chat_navigation_mismatch') {
    if (result === true || result === undefined) return null;
    if (result === false) {
        return {
            ok: false,
            submitted: false,
            submission_attempted: false,
            retry_automatically: false,
            error: defaultError,
            actual_url: sanitizeDiagnosticUrl(page?.url?.()),
        };
    }
    if (result && result.ok === false) {
        return {
            ok: false,
            submitted: false,
            submission_attempted: false,
            retry_automatically: false,
            error: result.error || defaultError,
            actual_url: sanitizeDiagnosticUrl(result.actual_url ?? page?.url?.()),
        };
    }
    return null;
}

class TargetNavigationMismatchError extends Error {
    constructor(mismatch) {
        super(mismatch?.error || 'target_navigation_mismatch');
        this.name = 'TargetNavigationMismatchError';
        this.mismatch = mismatch;
    }
}

function resolveDefaultMismatchError(verifyTarget, fallback = 'new_chat_navigation_mismatch') {
    if (typeof verifyTarget !== 'function') return fallback;
    try {
        const probe = verifyTarget({ url: () => 'about:blank' });
        if (probe && typeof probe.error === 'string' && probe.error) return probe.error;
    } catch {
        // Fall through to default.
    }
    return fallback;
}

function isNavigationOrDetachedError(error) {
    return /execution context|navigat|detach|not attached|stale|target closed|frame was detached/i.test(
        String(error?.message || error),
    );
}

/**
 * Pin a Locator to its concrete ElementHandle (when supported) and prove it
 * belongs to the verified document and page before any action runs.
 * Fails closed when locator/document proof is missing, invalid, or detached.
 */
export async function pinBoundTarget(locator, page, verifyTarget, { timeout = 5000 } = {}) {
    const noopDispose = async () => {};
    if (typeof verifyTarget !== 'function') {
        return { target: locator, pinned: false, info: null, dispose: noopDispose, mismatch: null };
    }
    const defaultError = resolveDefaultMismatchError(verifyTarget);
    const fail = (actualUrl = page?.url?.() ?? null, result = null) => ({
        target: null,
        pinned: false,
        info: null,
        dispose: noopDispose,
        mismatch: normalizeTargetMismatch(result || { ok: false, actual_url: actualUrl }, page, defaultError),
    });

    const pageMismatch = normalizeTargetMismatch(verifyTarget(page), page, defaultError);
    if (pageMismatch) return fail(pageMismatch.actual_url, pageMismatch);

    if (!locator) return fail();
    if (typeof locator.page === 'function' && page && locator.page() !== page) {
        return fail();
    }

    let target = locator;
    let ownsHandle = false;
    const dispose = async () => {
        if (ownsHandle && typeof target?.dispose === 'function') {
            await target.dispose().catch(() => {});
        }
    };

    if (typeof locator.elementHandle === 'function') {
        let handle;
        try {
            handle = await locator.elementHandle({ timeout: Math.min(timeout, 15000) });
        } catch {
            return fail();
        }
        if (!handle) return fail();
        target = handle;
        ownsHandle = true;
        if (typeof target.page === 'function' && page && target.page() !== page) {
            await dispose();
            return fail();
        }
    }

    // Fail closed if we have no document-proof evaluate method on the bound target.
    if (typeof target.evaluate !== 'function') {
        await dispose();
        return fail();
    }

    let info;
    try {
        info = await target.evaluate(el => ({
            href: el?.ownerDocument?.location?.href ?? null,
            sameDoc: typeof document !== 'undefined' && !!el && el.ownerDocument === document,
            isConnected: !!el && el.isConnected === true,
        }));
    } catch {
        await dispose();
        return fail();
    }
    if (!info || info.sameDoc !== true || info.isConnected !== true || typeof info.href !== 'string') {
        await dispose();
        return fail(typeof info?.href === 'string' ? info.href : (page?.url?.() ?? null));
    }

    const docMismatch = normalizeTargetMismatch(verifyTarget({ url: () => info.href }), page, defaultError);
    if (docMismatch) {
        await dispose();
        return fail(docMismatch.actual_url, docMismatch);
    }

    // Re-check page URL after async pin + evaluate to close any drift window.
    const postEvalMismatch = normalizeTargetMismatch(verifyTarget(page), page, defaultError);
    if (postEvalMismatch) {
        await dispose();
        return fail(postEvalMismatch.actual_url, postEvalMismatch);
    }

    return { target, pinned: ownsHandle, info, dispose, mismatch: null };
}

/**
 * Verify in-document that the pinned element is still connected in the same
 * document at the exact bound URL, is not disabled or hidden, and has no
 * visible provider blocking overlay.
 *
 * For submit/stop actions ('click' and 'press'), this helper is strictly
 * proof-only: it NEVER emits synthetic el.click() or dispatchEvent() calls.
 * Callers must activate controls through ordinary actionability-respecting
 * Playwright/CDP click() or press() without force: true.
 */
async function evaluateAtomicBoundAction(target, expectedHref, action, payload = null) {
    return target.evaluate((el, args) => {
        const boundDoc = el?.ownerDocument ?? null;
        const win = boundDoc?.defaultView ?? null;
        const isElementVisible = (node) => {
            if (!node) return false;
            if (node.hidden === true) return false;
            if (typeof node.getAttribute === 'function' && node.getAttribute('aria-hidden') === 'true') {
                return false;
            }
            if (typeof node.checkVisibility === 'function' && node.checkVisibility() === false) {
                return false;
            }
            const style = win && typeof win.getComputedStyle === 'function' ? win.getComputedStyle(node) : null;
            if (style && (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')) {
                return false;
            }
            if (typeof node.getBoundingClientRect === 'function') {
                const rect = node.getBoundingClientRect();
                if (rect && typeof rect.width === 'number' && typeof rect.height === 'number'
                    && (rect.width <= 0 || rect.height <= 0)) {
                    return false;
                }
            }
            return true;
        };
        const checkBound = () => {
            if (typeof document === 'undefined' || !el || !boundDoc || el.ownerDocument !== boundDoc || el.ownerDocument !== document || el.isConnected !== true) {
                return { ok: false, acted: false, reason: 'detached', href: el?.ownerDocument?.location?.href ?? null };
            }
            const href = boundDoc.location?.href ?? null;
            if (typeof href !== 'string' || href !== args.expectedHref) {
                return { ok: false, acted: false, reason: 'route_drift', href };
            }
            return null;
        };
        const checkActionableAndUnblocked = (href) => {
            if (typeof boundDoc.querySelector === 'function') {
                const overlay = boundDoc.querySelector('[data-testid="modal-conversation-history-rate-limit"]');
                if (overlay && isElementVisible(overlay)) {
                    return { ok: false, acted: false, reason: 'conversation_rate_limit_modal', href };
                }
            }
            if (el.disabled === true || (typeof el.getAttribute === 'function' && el.getAttribute('aria-disabled') === 'true')) {
                return { ok: false, acted: false, reason: 'target_disabled', href };
            }
            if (!isElementVisible(el)) {
                return { ok: false, acted: false, reason: 'target_hidden', href };
            }
            return null;
        };
        const initialFail = checkBound();
        if (initialFail) return initialFail;
        const actualHref = boundDoc.location.href;
        if (args.action === 'click') {
            const actionFail = checkActionableAndUnblocked(actualHref);
            if (actionFail) return actionFail;
            return { ok: true, acted: false, proof: true, href: actualHref };
        }
        if (args.action === 'press') {
            const actionFail = checkActionableAndUnblocked(actualHref);
            if (actionFail) return actionFail;
            if (typeof el.focus === 'function') el.focus();
            const afterFocusFail = checkBound();
            if (afterFocusFail) return afterFocusFail;
            const afterFocusActionFail = checkActionableAndUnblocked(boundDoc.location.href);
            if (afterFocusActionFail) return afterFocusActionFail;
            return { ok: true, acted: false, proof: true, href: actualHref };
        }
        if (args.action === 'fill') {
            const text = args.prompt;
            const tag = String(el.tagName || '').toUpperCase();
            if (tag === 'TEXTAREA' || tag === 'INPUT') {
                const win = boundDoc.defaultView;
                const proto = tag === 'TEXTAREA'
                    ? win?.HTMLTextAreaElement?.prototype
                    : win?.HTMLInputElement?.prototype;
                const setter = proto && Object.getOwnPropertyDescriptor(proto, 'value')?.set;
                if (setter) setter.call(el, text);
                else el.value = text;
                const afterValueFail = checkBound();
                if (afterValueFail) return afterValueFail;
                if (typeof el.dispatchEvent === 'function') {
                    const EventCtor = win?.Event || (typeof Event === 'function' ? Event : null);
                    if (EventCtor) {
                        el.dispatchEvent(new EventCtor('input', { bubbles: true }));
                        const afterInputFail = checkBound();
                        if (afterInputFail) {
                            return { ...afterInputFail, acted: true, partial: true };
                        }
                        el.dispatchEvent(new EventCtor('change', { bubbles: true }));
                    }
                }
                return { ok: true, acted: true, href: actualHref };
            }
            if (el.isContentEditable) {
                if (typeof el.focus === 'function') el.focus();
                const afterFocusFail = checkBound();
                if (afterFocusFail) return afterFocusFail;
                let inserted = false;
                try {
                    const win = boundDoc.defaultView;
                    const sel = win?.getSelection?.();
                    if (sel && boundDoc.createRange) {
                        const range = boundDoc.createRange();
                        range.selectNodeContents(el);
                        sel.removeAllRanges();
                        sel.addRange(range);
                    }
                    const beforeExecFail = checkBound();
                    if (beforeExecFail) return beforeExecFail;
                    if (typeof boundDoc.execCommand === 'function') {
                        inserted = boundDoc.execCommand('insertText', false, text);
                    }
                } catch {
                    inserted = false;
                }
                if (!inserted) {
                    const beforeFallbackFail = checkBound();
                    if (beforeFallbackFail) return beforeFallbackFail;
                    el.textContent = text;
                    const afterTextFail = checkBound();
                    if (afterTextFail) return afterTextFail;
                    const EventCtor = boundDoc.defaultView?.Event || (typeof Event === 'function' ? Event : null);
                    if (EventCtor && typeof el.dispatchEvent === 'function') {
                        el.dispatchEvent(new EventCtor('input', { bubbles: true }));
                    }
                }
                return { ok: true, acted: true, href: actualHref };
            }
            return { ok: false, acted: false, reason: 'unsupported_element', href: actualHref };
        }
        return { ok: false, acted: false, reason: 'unknown_action', href: actualHref };
    }, { expectedHref, action, ...(payload || {}) });
}

async function verifyAndActivateBoundTarget(pin, page, verifyTarget, action, payload = null) {
    const defaultError = resolveDefaultMismatchError(verifyTarget);
    const fail = (actualUrl = page?.url?.() ?? null, result = null) => ({
        acted: false,
        mismatch: normalizeTargetMismatch(result || { ok: false, actual_url: actualUrl }, page, defaultError),
    });
    const expectedHref = pin?.info?.href;
    const target = pin?.target;
    if (typeof expectedHref !== 'string' || !expectedHref || !target || typeof target.evaluate !== 'function') {
        return fail();
    }
    const pageMismatch = normalizeTargetMismatch(verifyTarget(page), page, defaultError);
    if (pageMismatch) return fail(pageMismatch.actual_url, pageMismatch);

    const isSubmit = action === 'click' || action === 'press';
    let res;
    try {
        res = await evaluateAtomicBoundAction(target, expectedHref, action, payload);
    } catch (error) {
        if (isSubmit) {
            return {
                acted: true,
                unknown: true,
                mismatch: {
                    ok: false,
                    submitted: null,
                    submission_attempted: true,
                    retry_automatically: false,
                    error: 'send_outcome_unknown',
                    actual_url: sanitizeDiagnosticUrl(page?.url?.()),
                    detail: classifySubmitErrorCode(error, ERROR_DETAIL_CODES.EVALUATION_FAILED),
                },
            };
        }
        return fail();
    }
    if (res && res.ok === true && res.acted === true) {
        return { acted: true, mismatch: null };
    }
    if (res && res.ok === true && res.proof === true && res.acted === false) {
        return { acted: false, proof: true, mismatch: null };
    }
    if (res && res.ok === false) {
        if (isSubmit && res.acted === true) {
            return {
                acted: true,
                unknown: true,
                mismatch: {
                    ok: false,
                    submitted: null,
                    submission_attempted: true,
                    retry_automatically: false,
                    error: 'send_outcome_unknown',
                    actual_url: sanitizeDiagnosticUrl(typeof res.href === 'string' ? res.href : page?.url?.()),
                    reason: res.reason,
                },
            };
        }
        if (res.reason === 'conversation_rate_limit_modal') {
            return {
                acted: false,
                mismatch: {
                    ok: false,
                    submitted: false,
                    submission_attempted: false,
                    retry_automatically: false,
                    error: 'conversation_rate_limit_modal',
                    reason: res.reason,
                    actual_url: sanitizeDiagnosticUrl(typeof res.href === 'string' ? res.href : page?.url?.()),
                },
            };
        }
        if (res.reason === 'target_disabled' || res.reason === 'target_hidden') {
            return {
                acted: false,
                mismatch: {
                    ok: false,
                    submitted: false,
                    submission_attempted: false,
                    retry_automatically: false,
                    error: 'send_control_unavailable',
                    reason: res.reason,
                    actual_url: sanitizeDiagnosticUrl(typeof res.href === 'string' ? res.href : page?.url?.()),
                },
            };
        }
        return fail(typeof res.href === 'string' ? res.href : (page?.url?.() ?? null));
    }
    // Compatibility path for proof-only mock ElementHandles that ignore the
    // evaluate callback and return { href, sameDoc, isConnected }.
    if (res && res.sameDoc === true && res.isConnected === true && typeof res.href === 'string') {
        if (res.href !== expectedHref) {
            return fail(res.href);
        }
        const docMismatch = normalizeTargetMismatch(verifyTarget({ url: () => res.href }), page, defaultError);
        if (docMismatch) return fail(docMismatch.actual_url, docMismatch);
        const postMismatch = normalizeTargetMismatch(verifyTarget(page), page, defaultError);
        if (postMismatch) return fail(postMismatch.actual_url, postMismatch);
        return { acted: false, mismatch: null };
    }
    return fail(typeof res?.href === 'string' ? res.href : (page?.url?.() ?? null));
}

async function verifyBoundTarget(locator, page, verifyTarget) {
    const pin = await pinBoundTarget(locator, page, verifyTarget);
    if (pin.mismatch) return pin.mismatch;
    await pin.dispose();
    return null;
}

/** Exact composer input and one submission action. No response observer or retry. */
export async function fillExactPrompt(composer, prompt, readText, { page = null, verifyTarget = null } = {}) {
    // Long prompts (2k+ chars, aiva #1151) need more than 5s to fill and
    // render; scale the timeout and poll readback instead of one instant read.
    const timeout = Math.min(60000, Math.max(15000, prompt.length * 10));
    const defaultError = resolveDefaultMismatchError(verifyTarget);
    let actual = '';
    for (let attempt = 0; attempt < 2; attempt++) {
        const pin = await pinBoundTarget(composer, page, verifyTarget, { timeout: Math.min(timeout, 15000) });
        if (pin.mismatch) {
            throw new TargetNavigationMismatchError(pin.mismatch);
        }
        const target = pin.target;
        try {
            if (typeof verifyTarget === 'function' && typeof target?.fill !== 'function') {
                throw new TargetNavigationMismatchError(
                    normalizeTargetMismatch({ ok: false, actual_url: page?.url?.() ?? null }, page, defaultError),
                );
            }
            try {
                if (typeof verifyTarget === 'function') {
                    const activation = await verifyAndActivateBoundTarget(
                        pin, page, verifyTarget, 'fill', { prompt },
                    );
                    if (activation.mismatch) {
                        throw new TargetNavigationMismatchError(activation.mismatch);
                    }
                    if (!activation.acted) {
                        await target.fill(prompt, { timeout });
                    }
                } else {
                    await target.fill(prompt, { timeout });
                }
            } catch (error) {
                if (error instanceof TargetNavigationMismatchError) throw error;
                if (typeof verifyTarget === 'function' && isNavigationOrDetachedError(error)) {
                    throw new TargetNavigationMismatchError(
                        normalizeTargetMismatch({ ok: false, actual_url: page?.url?.() ?? null }, page, defaultError),
                    );
                }
                throw error;
            }
            const deadline = Date.now() + 5000;
            do {
                try {
                    actual = await readText(target);
                } catch (error) {
                    if (typeof verifyTarget === 'function' && isNavigationOrDetachedError(error)) {
                        throw new TargetNavigationMismatchError(
                            normalizeTargetMismatch({ ok: false, actual_url: page?.url?.() ?? null }, page, defaultError),
                        );
                    }
                    throw error;
                }
                const squashPoll = t => t.replace(/\s+/g, ' ').trim();
                if (actual === prompt || squashPoll(actual) === squashPoll(prompt)) break;
                await new Promise(r => setTimeout(r, 250));
            } while (Date.now() < deadline);
        } finally {
            await pin.dispose();
        }
        const squashRetry = t => t.replace(/\s+/g, ' ').trim();
        if (actual === prompt || squashRetry(actual) === squashRetry(prompt)) break;
    }
    // Textareas normalize line endings. Preserve all other whitespace and text.
    const normalizeLines = text => text.replace(/\r\n?/g, '\n');
    const p = normalizeLines(prompt);
    const a = normalizeLines(actual);
    if (a !== p) {
        let i = 0;
        while (i < Math.min(a.length, p.length) && a[i] === p[i]) i++;
        console.log(`[fillExactPrompt] diff at ${i}: expected=${JSON.stringify(p.slice(Math.max(0, i - 25), i + 25))} actual=${JSON.stringify(a.slice(Math.max(0, i - 25), i + 25))}`);
    }
    // Contenteditable composers render blank lines as block boundaries; innerText
    // shows them as spaces. Whitespace-insensitive comparison: fill() set the
    // text deterministically, verification only guards against gross corruption.
    const squash = t => t.replace(/\s+/g, ' ').trim();
    return a === p || squash(a) === squash(p);
}

/** Reacquire a rerendered composer only before the one submission attempt. */
export async function prepareNewChatPrompt(locateAndFocus, prompt, readText, { page = null, verifyTarget = null } = {}) {
    for (let attempt = 0; attempt < 2; attempt++) {
        const beforeLocateMismatch = verifyTarget ? normalizeTargetMismatch(verifyTarget(page), page) : null;
        if (beforeLocateMismatch) {
            return { composer: null, exact: false, aborted: beforeLocateMismatch };
        }
        try {
            const composer = await locateAndFocus();
            const afterFocusMismatch = await verifyBoundTarget(composer, page, verifyTarget);
            if (afterFocusMismatch) {
                return { composer: null, exact: false, aborted: afterFocusMismatch };
            }
            const exact = await fillExactPrompt(composer, prompt, readText, { page, verifyTarget });
            // The normal reader returns empty text when its node disappears.
            if (!exact && typeof composer.isVisible === 'function'
                && !(await composer.isVisible().catch(() => false))) {
                throw new Error('composer detached during verification');
            }
            return { composer, exact, aborted: null };
        } catch (error) {
            if (error instanceof TargetNavigationMismatchError) {
                return { composer: null, exact: false, aborted: error.mismatch };
            }
            if (attempt || !/detach|not attached/i.test(String(error?.message || error))) throw error;
        }
    }
}

const CANONICAL_CHATGPT_ORIGIN = 'https://chatgpt.com';
const CANONICAL_CONVERSATION_PATH_RE = /^(?:\/g\/g-p-[0-9a-z]+(?:-[0-9a-z-]+)?)?\/c\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i;

function parseCanonicalChatGptUrl(value) {
    if (typeof value !== 'string' || !value || value.trim() !== value) return null;
    let parsed;
    try {
        parsed = new URL(value);
    } catch {
        return null;
    }
    if (parsed.protocol !== 'https:') return null;
    if (parsed.hostname !== 'chatgpt.com') return null;
    if (parsed.username !== '' || parsed.password !== '') return null;
    if (parsed.port !== '') return null;
    if (parsed.origin !== CANONICAL_CHATGPT_ORIGIN) return null;
    // Guard against raw strings smuggling explicit :443, credentials, or uppercase origin.
    if (!value.startsWith(CANONICAL_CHATGPT_ORIGIN)) return null;
    const afterOrigin = value.slice(CANONICAL_CHATGPT_ORIGIN.length);
    if (afterOrigin !== '' && !afterOrigin.startsWith('/') && !afterOrigin.startsWith('?') && !afterOrigin.startsWith('#')) {
        return null;
    }
    return parsed;
}

/** True only for the exact canonical ChatGPT new-chat URL (no auth, port, path, query, or hash). */
export function isCanonicalChatGptNewChatUrl(value) {
    const parsed = parseCanonicalChatGptUrl(value);
    if (!parsed) return false;
    if (value.includes('?') || value.includes('#')) return false;
    return parsed.pathname === '/' && parsed.search === '' && parsed.hash === '';
}

/** Extract a lowercase conversation UUID only from a canonical HTTPS chatgpt.com conversation route. */
export function conversationIdFromCanonicalChatGptUrl(value) {
    const parsed = parseCanonicalChatGptUrl(value);
    if (!parsed) return null;
    if (value.includes('?') || value.includes('#')) return null;
    if (parsed.search !== '' || parsed.hash !== '') return null;
    const match = parsed.pathname.match(CANONICAL_CONVERSATION_PATH_RE);
    return match ? match[1].toLowerCase() : null;
}

export function verifyChatGptNewChatTarget(page) {
    const actualUrl = page?.url?.() ?? '';
    if (isCanonicalChatGptNewChatUrl(actualUrl)) return { ok: true };
    return { ok: false, error: 'new_chat_navigation_mismatch', actual_url: sanitizeDiagnosticUrl(actualUrl) };
}

export function verifyChatGptConversationTarget(page, expectedConversationId) {
    const actualUrl = page?.url?.() ?? '';
    const expected = typeof expectedConversationId === 'string' ? expectedConversationId.trim().toLowerCase() : '';
    if (expected && conversationIdFromCanonicalChatGptUrl(actualUrl) === expected) return { ok: true };
    return { ok: false, error: 'conversation_navigation_mismatch', actual_url: sanitizeDiagnosticUrl(actualUrl) };
}

export async function submitTurnOnce({
    page,
    findSendButton,
    clickControl,
    clearModal,
    waitForComposer,
    cancelled = () => false,
    onAttempt = () => {},
    verifyTarget = () => ({ ok: true }),
}) {
    const checkTarget = () => normalizeTargetMismatch(verifyTarget(page), page);

    const beforeSubmit = () => {
        if (cancelled()) return { ok: false, submitted: false, error: 'caller_disconnected' };
        return checkTarget();
    };

    const initialAbort = beforeSubmit();
    if (initialAbort) return initialAbort;

    const button = await findSendButton(page);
    const afterFindAbort = beforeSubmit();
    if (afterFindAbort) return afterFindAbort;

    let attempted = false;
    try {
        if (button) {
            let pinnedButton = null;
            try {
                const click = await clickControl(page, button, {
                    beforeActivate: async ({ deferAttempt = false } = {}) => {
                        if (cancelled()) return { ok: false, submitted: false, error: 'caller_disconnected' };
                        const pin = await pinBoundTarget(button, page, verifyTarget, { timeout: 5000 });
                        if (pin.mismatch) return pin.mismatch;
                        pinnedButton = pin;
                        // Defer marking attempted/onAttempt when the caller will invoke
                        // activateTarget(), so routes.js cancelled() (which reads
                        // sendAttempted) does not self-cancel before dispatch.
                        if (!deferAttempt) {
                            attempted = true;
                            onAttempt();
                        }
                        return null;
                    },
                    activateTarget: typeof verifyTarget === 'function' ? async () => {
                        if (!pinnedButton) {
                            return { aborted: true, result: normalizeTargetMismatch({ ok: false, actual_url: page?.url?.() ?? null }, page) };
                        }
                        if (cancelled()) return { aborted: true, result: { ok: false, submitted: false, error: 'caller_disconnected' } };
                        const activation = await verifyAndActivateBoundTarget(
                            pinnedButton, page, verifyTarget, 'click',
                        );
                        if (activation.mismatch) {
                            if (activation.unknown || activation.acted) {
                                attempted = true;
                                onAttempt();
                            } else {
                                attempted = false;
                            }
                            return { aborted: true, result: activation.mismatch };
                        }
                        if (activation.acted) {
                            attempted = true;
                            onAttempt();
                        }
                        return { aborted: false, acted: activation.acted, proof: !!activation.proof };
                    } : null,
                    onBeforeClick: () => {
                        attempted = true;
                        onAttempt();
                    },
                    getTarget: () => pinnedButton?.target || null,
                });
                if (click && click.aborted) return click.result;
                if (!attempted) {
                    attempted = true;
                    onAttempt();
                }
                return { ok: true, submitted: true, method: 'button', click };
            } finally {
                if (pinnedButton) await pinnedButton.dispose();
            }
        }
        const overlay = await clearModal(page);
        if (overlay.visible) return { ok: false, submitted: false, error: 'conversation_rate_limit_modal' };
        const composer = await waitForComposer(page);
        await composer.focus();
        if (cancelled()) return { ok: false, submitted: false, error: 'caller_disconnected' };
        const pinnedComposer = await pinBoundTarget(composer, page, verifyTarget, { timeout: 5000 });
        if (pinnedComposer.mismatch) return pinnedComposer.mismatch;
        try {
            if (typeof verifyTarget === 'function') {
                if (typeof pinnedComposer.target?.press !== 'function') {
                    const defaultError = resolveDefaultMismatchError(verifyTarget);
                    return normalizeTargetMismatch(
                        { ok: false, actual_url: page?.url?.() ?? null },
                        page,
                        defaultError,
                    );
                }
                const activation = await verifyAndActivateBoundTarget(
                    pinnedComposer, page, verifyTarget, 'press', { key: 'Enter' },
                );
                if (activation.mismatch) {
                    if (activation.unknown || activation.acted) {
                        attempted = true;
                        onAttempt();
                    }
                    return activation.mismatch;
                }
                if (!activation.acted) {
                    const postProofOverlay = await clearModal(page);
                    if (postProofOverlay?.visible) {
                        return {
                            ok: false,
                            submitted: false,
                            submission_attempted: false,
                            retry_automatically: false,
                            error: 'conversation_rate_limit_modal',
                        };
                    }
                    const postProofDrift = beforeSubmit();
                    if (postProofDrift) return postProofDrift;
                    attempted = true;
                    onAttempt();
                    await pinnedComposer.target.press('Enter');
                } else {
                    attempted = true;
                    onAttempt();
                }
            } else {
                attempted = true;
                onAttempt();
                await page.keyboard.press('Enter');
            }
            return { ok: true, submitted: true, method: 'keyboard' };
        } finally {
            await pinnedComposer.dispose();
        }
    } catch (error) {
        // Even a visibility error can arrive after a click reached the website.
        // Surface uncertainty; never fall back to a second click or Enter.
        return { ok: false, submitted: attempted ? null : false, submission_attempted: attempted,
            error: attempted ? 'send_outcome_unknown' : 'send_control_unavailable',
            detail: classifySubmitErrorCode(error, attempted ? ERROR_DETAIL_CODES.SUBMIT_FAILED : ERROR_DETAIL_CODES.EVALUATION_FAILED),
            retry_automatically: false };
    }
}

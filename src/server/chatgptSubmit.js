function normalizeTargetMismatch(result, page, defaultError = 'new_chat_navigation_mismatch') {
    if (result === true || result === undefined) return null;
    if (result === false) {
        return {
            ok: false,
            submitted: false,
            submission_attempted: false,
            retry_automatically: false,
            error: defaultError,
            actual_url: page?.url?.() ?? null,
        };
    }
    if (result && result.ok === false) {
        return {
            ok: false,
            submitted: false,
            submission_attempted: false,
            retry_automatically: false,
            error: result.error || defaultError,
            actual_url: result.actual_url ?? page?.url?.() ?? null,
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

async function verifyBoundTarget(locator, page, verifyTarget) {
    if (typeof verifyTarget !== 'function') return null;
    const pageMismatch = normalizeTargetMismatch(verifyTarget(page), page);
    if (pageMismatch) return pageMismatch;
    if (!locator) return null;
    if (typeof locator.page === 'function' && page && locator.page() !== page) {
        return normalizeTargetMismatch({ ok: false, actual_url: page?.url?.() ?? null }, page);
    }
    if (typeof locator.evaluate === 'function') {
        let info;
        try {
            info = await locator.evaluate(el => ({
                href: el?.ownerDocument?.location?.href ?? null,
                sameDoc: typeof document !== 'undefined' ? el?.ownerDocument === document : true,
                isConnected: el?.isConnected !== false,
            }));
        } catch {
            return normalizeTargetMismatch({ ok: false, actual_url: page?.url?.() ?? null }, page);
        }
        if (info && (info.sameDoc === false || info.isConnected === false)) {
            return normalizeTargetMismatch({ ok: false, actual_url: info.href ?? page?.url?.() ?? null }, page);
        }
        if (typeof info?.href === 'string') {
            const docMismatch = normalizeTargetMismatch(verifyTarget({ url: () => info.href }), page);
            if (docMismatch) return docMismatch;
        }
        // Re-check page URL after async evaluate to close any drift window.
        const postEvalMismatch = normalizeTargetMismatch(verifyTarget(page), page);
        if (postEvalMismatch) return postEvalMismatch;
    }
    return null;
}

/** Exact composer input and one submission action. No response observer or retry. */
export async function fillExactPrompt(composer, prompt, readText, { page = null, verifyTarget = null } = {}) {
    // Long prompts (2k+ chars, aiva #1151) need more than 5s to fill and
    // render; scale the timeout and poll readback instead of one instant read.
    const timeout = Math.min(60000, Math.max(15000, prompt.length * 10));
    let actual = '';
    for (let attempt = 0; attempt < 2; attempt++) {
        const preFillMismatch = await verifyBoundTarget(composer, page, verifyTarget);
        if (preFillMismatch) {
            throw new TargetNavigationMismatchError(preFillMismatch);
        }
        await composer.fill(prompt, { timeout });
        const deadline = Date.now() + 5000;
        do {
            actual = await readText(composer);
            const squashPoll = t => t.replace(/\s+/g, ' ').trim();
            if (actual === prompt || squashPoll(actual) === squashPoll(prompt)) break;
            await new Promise(r => setTimeout(r, 250));
        } while (Date.now() < deadline);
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
    return { ok: false, error: 'new_chat_navigation_mismatch', actual_url: actualUrl };
}

export function verifyChatGptConversationTarget(page, expectedConversationId) {
    const actualUrl = page?.url?.() ?? '';
    const expected = typeof expectedConversationId === 'string' ? expectedConversationId.trim().toLowerCase() : '';
    if (expected && conversationIdFromCanonicalChatGptUrl(actualUrl) === expected) return { ok: true };
    return { ok: false, error: 'conversation_navigation_mismatch', actual_url: actualUrl };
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
            const click = await clickControl(page, button, {
                beforeActivate: async () => {
                    if (cancelled()) return { ok: false, submitted: false, error: 'caller_disconnected' };
                    const abort = await verifyBoundTarget(button, page, verifyTarget);
                    if (abort) return abort;
                    attempted = true;
                    onAttempt();
                    return null;
                },
            });
            if (click && click.aborted) return click.result;
            return { ok: true, submitted: true, method: 'button', click };
        }
        const overlay = await clearModal(page);
        if (overlay.visible) return { ok: false, submitted: false, error: 'conversation_rate_limit_modal' };
        const composer = await waitForComposer(page);
        await composer.focus();
        if (cancelled()) return { ok: false, submitted: false, error: 'caller_disconnected' };
        const beforeEnterAbort = await verifyBoundTarget(composer, page, verifyTarget);
        if (beforeEnterAbort) return beforeEnterAbort;
        attempted = true;
        onAttempt();
        await page.keyboard.press('Enter');
        return { ok: true, submitted: true, method: 'keyboard' };
    } catch (error) {
        // Even a visibility error can arrive after a click reached the website.
        // Surface uncertainty; never fall back to a second click or Enter.
        return { ok: false, submitted: attempted ? null : false, submission_attempted: attempted,
            error: attempted ? 'send_outcome_unknown' : 'send_control_unavailable',
            detail: error?.message || String(error), retry_automatically: false };
    }
}

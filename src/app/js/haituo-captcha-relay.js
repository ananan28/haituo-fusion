'use strict';
// One application instance serves many Signal accounts, but the browser or the QR link hands
// the solved captcha back to whichever process owns the notification route. 1.6.9 delivered the
// token only to the single account still waiting for it; anything less ambiguous than "exactly
// one live waiter" must never be guessed, because posting a token to the wrong account burns a
// registration challenge.
const MAIN = 'signal-main';

function createCaptchaRelay(options) {
    const { backend, isAlive, sendToChild, announce, showAmbiguity } = options;
    const pending = new Map();
    let waiter;
    return {
        pending,
        // Called by the challenge handler in whatever process serves the waiting renderer.
        local(seq, resolver) {
            if (backend) { waiter = resolver; announce({ type: 'haituo-captcha-pending', seq }); return; }
            pending.set(MAIN, seq);
        },
        finished(seq) {
            if (backend) { waiter = undefined; announce({ type: 'haituo-captcha-resolved', seq }); return; }
            pending.delete(MAIN);
        },
        claimed(id, seq) { pending.set(id, Number.isSafeInteger(seq) ? seq : 0); },
        released(id) { pending.delete(id); waiter = undefined; },
        // Parent -> child delivery of the token the deep link carried.
        receive(message) {
            if (message?.type !== 'haituo-captcha-response') return false;
            const token = message.token;
            if (typeof token === 'string' && token.length > 0 && token.length < 32768) waiter?.(token);
            return true;
        },
        route(token, fallback) {
            if (backend) { waiter?.(token); return null; }
            const ids = [...pending.keys()].filter(id => id === MAIN || isAlive(id));
            if (ids.length !== 1) { showAmbiguity?.(ids); return null; }
            const id = ids[0];
            pending.delete(id);
            if (id === MAIN) fallback(token); else sendToChild(id, token);
            return id;
        }
    };
}

module.exports = { createCaptchaRelay, MAIN };

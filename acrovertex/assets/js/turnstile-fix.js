(function () {
    if (window.__turnstileFixInitialized) return;
    window.__turnstileFixInitialized = true;

    var widgetId = null;
    var isRendering = false;
    var isSubmitting = false;
    var submitUnlockTimer = null;
    var lastKnownForm = null;
    var kickedByApiOnload = false;
    var kickedByDomReady = false;
    var kickedByWindowLoad = false;
    var ajaxSubmitBound = false;
    var attemptedRender = false;
    var rendered = false;
    /** Lazy focus + submit-without-token when `window.turnstile` is not ready yet; flushed from API onload. */
    var pendingCaptchaRenderWhenApiReady = false;

    // Global singleton across any scripts/components.
    if (!window.__contactsTurnstileSingleton) {
        window.__contactsTurnstileSingleton = {
            rendered: false,
            widgetId: null,
            attempted: false,
            initOnce: false
        };
    }

    var DEBUG = true;

    function log() {
        if (!DEBUG || !window.console || typeof window.console.log !== 'function') return;
        try {
            window.console.log.apply(window.console, arguments);
        } catch (e) {}
    }

    function warn() {
        if (!DEBUG || !window.console || typeof window.console.warn !== 'function') return;
        try {
            window.console.warn.apply(window.console, arguments);
        } catch (e) {}
    }

    function getForm() {
        return document.getElementById('contact-form');
    }

    // Disable file upload until verification + permit are ready.
    // This prevents "queued forever" uploads and stuck loader animations by design.
    try {
        var f0 = getForm();
        if (f0) {
            var loaders0 = f0.querySelectorAll('form-file-loader');
            for (var i0 = 0; i0 < loaders0.length; i0++) {
                var in0 = loaders0[i0].querySelector('input[type=\"file\"]');
                if (in0) in0.setAttribute('disabled', 'disabled');
                loaders0[i0].classList.add('is-disabled');
            }
        }
    } catch (e) {}

    function getCaptchaWrap() {
        var form = getForm();
        return form ? form.querySelector('.form-captcha-wrap') : null;
    }

    function getCaptchaContainer() {
        var form = getForm();
        return form ? form.querySelector('#captcha') : null;
    }

    function getCaptchaTokenInput() {
        return document.getElementById('captcha-token');
    }

    function getVacancyCfTokenInput() {
        return document.getElementById('vacancy-cf-token');
    }

    function getVacancyForm() {
        var outer = document.getElementById('vacancy-form-outer');
        return outer ? outer.querySelector('form.v-form') : null;
    }

    function getVacancyCaptchaContainer() {
        return document.getElementById('vacancy-captcha');
    }

    function vacancyTurnstilePresent() {
        return !!(getVacancyForm() && getVacancyCaptchaContainer() && getVacancyCfTokenInput());
    }

    var vacancyWidgetId = null;
    var vacancyTurnstileBound = false;

    function installUploadPermitTransport() {
        if (window.__advUploadXHRPatchInstalled) {
            return;
        }
        window.__advUploadXHRPatchInstalled = true;
        window.__contactsUploadPermitReady = false;
        window.__contactsUploadMintInflight = false;
        if (!window.__contactsUploadQueue) {
            window.__contactsUploadQueue = [];
        }

        var UPLOAD_SNIP = '/mail/fileupload/upload.php';
        var PERMIT_URL = '/mail/fileupload/upload-permit.php';
        var lastSuccessfulMintToken = null;
        var lastPermitOkAt = 0;

        var origOpen = XMLHttpRequest.prototype.open;
        var origSend = XMLHttpRequest.prototype.send;

        function getMintToken() {
            var a = getCaptchaTokenInput();
            if (a && String(a.value || '').trim() !== '') {
                return String(a.value).trim();
            }
            var b = getVacancyCfTokenInput();
            if (b && String(b.value || '').trim() !== '') {
                return String(b.value).trim();
            }
            return '';
        }

        function abortUploadQueue() {
            var q = window.__contactsUploadQueue;
            if (!q || !q.length) {
                return;
            }
            while (q.length) {
                var item = q.shift();
                try {
                    if (item && item.xhr && typeof item.xhr.abort === 'function') {
                        item.xhr.abort();
                    }
                } catch (e) {}
            }
        }

        function flushUploadQueue() {
            var q = window.__contactsUploadQueue;
            if (!window.__contactsUploadPermitReady || !q || !q.length) {
                return;
            }
            var pending = q.splice(0, q.length);
            for (var i = 0; i < pending.length; i++) {
                try {
                    origSend.call(pending[i].xhr, pending[i].body);
                } catch (e) {}
            }
        }

        function forceResetFileLoaderUi() {
            try {
                var loaders = document.querySelectorAll('form-file-loader');
                for (var i = 0; i < loaders.length; i++) {
                    var el = loaders[i];
                    // remove "loading"/"expanded" states if a queued upload never went out
                    el.classList.remove('loading');
                    el.classList.remove('expanded');
                    var hidden = el.querySelector('input[type=\"hidden\"][name=\"loaded-file\"]');
                    if (hidden) hidden.value = '';
                    var sync = document.getElementById('contact-loaded-file-sync');
                    if (sync) sync.value = '';
                }
            } catch (e) {}
        }

        function ensurePermitEventually() {
            // If user selects a file before solving Turnstile, the XHR gets queued and
            // would otherwise never be sent (leaving the loader animation stuck).
            var start = Date.now();
            var maxWaitMs = 20000;
            var intervalMs = 400;

            (function tick() {
                if (window.__contactsUploadPermitReady) {
                    flushUploadQueue();
                    return;
                }
                var tok = getMintToken();
                if (tok) {
                    requestMint();
                    // requestMint() will flush on success
                    return;
                }
                if (Date.now() - start > maxWaitMs) {
                    abortUploadQueue();
                    forceResetFileLoaderUi();
                    try {
                        alert('Please complete the verification (CAPTCHA) before uploading a file.');
                    } catch (e) {}
                    return;
                }
                setTimeout(tick, intervalMs);
            })();
        }

        function requestMint() {
            var tok = getMintToken();
            if (!tok) {
                return;
            }

            if (window.__contactsUploadPermitReady && tok === lastSuccessfulMintToken) {
                flushUploadQueue();
                return;
            }

            if (window.__contactsUploadMintInflight) {
                return;
            }

            window.__contactsUploadMintInflight = true;
            var params = new URLSearchParams();
            params.set('cf-turnstile-response', tok);
            params.set('company_website', '');
            params.set('vacancy_website', '');

            fetch(PERMIT_URL, {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: params.toString()
            })
                .then(function (r) {
                    return r.json();
                })
                .then(function (data) {
                    window.__contactsUploadMintInflight = false;
                    if (data && data.ok) {
                        window.__contactsUploadPermitReady = true;
                        lastSuccessfulMintToken = tok;
                        lastPermitOkAt = Date.now();
                        try {
                            document.dispatchEvent(new CustomEvent('adv:uploadPermit', { detail: { ok: true } }));
                        } catch (e) {}
                        flushUploadQueue();
                    } else {
                        lastSuccessfulMintToken = null;
                        window.__contactsUploadPermitReady = false;
                        try {
                            document.dispatchEvent(new CustomEvent('adv:uploadPermit', { detail: { ok: false } }));
                        } catch (e) {}
                        abortUploadQueue();
                    }
                })
                .catch(function () {
                    window.__contactsUploadMintInflight = false;
                    lastSuccessfulMintToken = null;
                    window.__contactsUploadPermitReady = false;
                    try {
                        document.dispatchEvent(new CustomEvent('adv:uploadPermit', { detail: { ok: false } }));
                    } catch (e) {}
                    abortUploadQueue();
                });
        }

        window.__contactsUploadSchedulePermitMint = function () {
            lastSuccessfulMintToken = null;
            window.__contactsUploadPermitReady = false;
            requestMint();
        };

        window.__contactsUploadAbortQueued = abortUploadQueue;

        XMLHttpRequest.prototype.open = function (method, url) {
            this.__advUploadUrl = url;
            this.__advIsUpload = String(url || '').indexOf(UPLOAD_SNIP) !== -1;
            return origOpen.apply(this, arguments);
        };

        XMLHttpRequest.prototype.send = function (body) {
            var url = String(this.__advUploadUrl || '');
            if (url.indexOf(UPLOAD_SNIP) === -1) {
                return origSend.apply(this, arguments);
            }

            // Frontend/backend contract fix:
            // upload.php returns JSON; legacy file-loader stores xhr.response directly.
            // We intercept the upload XHR load event and replace response/responseText with attachmentId.
            try {
                var xhr = this;
                if (!xhr.__advUploadHooked) {
                    xhr.__advUploadHooked = true;
                    xhr.addEventListener('load', function () {
                        try {
                            var raw = '';
                            try {
                                raw = String(xhr.responseText || xhr.response || '');
                            } catch (e1) {
                                raw = '';
                            }
                            raw = String(raw || '').trim();
                            if (!raw) return;

                            // Only parse JSON-like responses.
                            if (raw[0] !== '{' && raw[0] !== '[') return;
                            var parsed = JSON.parse(raw);
                            if (!parsed || parsed.success !== true || !parsed.attachmentId) return;
                            var id = String(parsed.attachmentId || '').trim();
                            if (!id) return;

                            try {
                                Object.defineProperty(xhr, 'response', { value: id });
                            } catch (e2) {}
                            try {
                                Object.defineProperty(xhr, 'responseText', { value: id });
                            } catch (e3) {}
                        } catch (e0) {}
                    }, { once: true });
                }
            } catch (e) {}

            if (window.__contactsUploadPermitReady) {
                var live = getMintToken();
                if (live && live === lastSuccessfulMintToken) {
                    return origSend.call(this, body);
                }
                window.__contactsUploadPermitReady = false;
            }
            window.__contactsUploadQueue.push({ xhr: this, body: body });
            requestMint();
            ensurePermitEventually();
        };
    }

    function invalidateUploadPermitAndQueue() {
        window.__contactsUploadPermitReady = false;
        window.__contactsUploadMintInflight = false;
        if (typeof window.__contactsUploadAbortQueued === 'function') {
            window.__contactsUploadAbortQueued();
        }
    }

    function getFormTimeInput() {
        return document.getElementById('form_time');
    }

    function getSubmitButton() {
        return document.getElementById('contact-submit-button');
    }

    function isContactsFormPresent() {
        return !!(getForm() && getCaptchaWrap() && getCaptchaTokenInput());
    }

    function setFormTime(force) {
        var formTimeInput = getFormTimeInput();
        if (!formTimeInput) return;

        // IMPORTANT: `form_time` must represent when the user *started* interacting,
        // not the final submit moment. Only set it when empty, unless explicitly
        // resetting for a brand new form session.
        if (force || !formTimeInput.value) {
            formTimeInput.value = String(Math.floor(Date.now() / 1000));
        }
    }

    function resetToken() {
        var tokenInput = getCaptchaTokenInput();
        if (tokenInput) {
            tokenInput.value = '';
        }
        invalidateUploadPermitAndQueue();
    }

    function resetVacancyTurnstileToken() {
        var v = getVacancyCfTokenInput();
        if (v) {
            v.value = '';
        }
        var container = getVacancyCaptchaContainer();
        if (container && container.dataset) {
            container.dataset.vacancyTsRendered = '';
        }
        if (vacancyWidgetId !== null && window.turnstile && typeof window.turnstile.remove === 'function') {
            try {
                window.turnstile.remove(vacancyWidgetId);
            } catch (e) {}
            vacancyWidgetId = null;
        }
        invalidateUploadPermitAndQueue();
    }

    function clearUnlockTimer() {
        if (submitUnlockTimer) {
            clearTimeout(submitUnlockTimer);
            submitUnlockTimer = null;
        }
    }

    function lockSubmit() {
        var form = getForm();
        var button = getSubmitButton();

        isSubmitting = true;

        if (form) {
            form.dataset.submitting = '1';
            form.classList.add('is-submitting');
        }

        if (button) {
            button.setAttribute('disabled', 'disabled');
            button.setAttribute('aria-disabled', 'true');
            button.classList.add('is-disabled');
        }

        clearUnlockTimer();
        submitUnlockTimer = setTimeout(function () {
            unlockSubmit();
        }, 15000);
    }

    function unlockSubmit() {
        var form = getForm();
        var button = getSubmitButton();

        isSubmitting = false;

        if (form) {
            form.dataset.submitting = '0';
            form.classList.remove('is-submitting');
        }

        if (button) {
            button.removeAttribute('disabled');
            button.removeAttribute('aria-disabled');
            button.classList.remove('is-disabled');
        }

        clearUnlockTimer();
    }

    function getOrCreateInlineErrorEl() {
        var form = getForm();
        if (!form) return null;

        var el = form.querySelector('[data-turnstile-inline-error]');
        if (el) return el;

        el = document.createElement('div');
        el.setAttribute('data-turnstile-inline-error', '1');
        el.setAttribute('role', 'alert');
        el.style.cssText = 'margin-top:10px;color:#b00020;font-size:14px;line-height:1.4;display:none;';

        // Prefer placing near captcha.
        var wrap = getCaptchaWrap();
        if (wrap && wrap.parentNode) {
            wrap.parentNode.insertBefore(el, wrap.nextSibling);
        } else {
            form.appendChild(el);
        }

        return el;
    }

    function showInlineError(message) {
        var el = getOrCreateInlineErrorEl();
        if (!el) return;
        el.textContent = message || 'Something went wrong. Please try again.';
        el.style.display = 'block';
    }

    function clearInlineError() {
        var form = getForm();
        if (!form) return;
        var el = form.querySelector('[data-turnstile-inline-error]');
        if (el) {
            el.textContent = '';
            el.style.display = 'none';
        }
    }

    function hasRenderedWidget() {
        var container = getCaptchaContainer();
        if (!container) return false;

        // Accurate render detection per requirements:
        // - only treat as rendered if iframe exists inside the *container*,
        // - or a valid widgetId is bound to that container (dataset flag).
        if (container.querySelector('iframe')) return true;
        if (container.dataset && container.dataset.turnstileRendered === '1') return true;
        if (container.dataset && container.dataset.turnstileWidgetId) return true;
        return false;
    }

    function updateRenderedState() {
        var g = window.__contactsTurnstileSingleton;
        if (g && (g.rendered || g.widgetId !== null)) {
            rendered = true;
            if (widgetId === null && g.widgetId !== null) widgetId = g.widgetId;
        }

        rendered = rendered || widgetId !== null || hasRenderedWidget();
        if (g) {
            g.rendered = g.rendered || rendered;
            if (widgetId !== null) g.widgetId = widgetId;
        }
        return rendered;
    }

    function ensureCaptchaContainer(force) {
        var container;

        container = getCaptchaContainer();

        return container;
    }

    function removeExistingWidget() {
        try {
            if (window.turnstile && widgetId !== null && typeof window.turnstile.remove === 'function') {
                window.turnstile.remove(widgetId);
            }
        } catch (e) {
            console.warn('Turnstile remove error:', e);
        }

        widgetId = null;
        rendered = false;
        // Explicit reset path: allow re-render only after real removal.
        try {
            var container = getCaptchaContainer();
            if (container && container.dataset) {
                container.dataset[DS_ACTIVATED_ONCE] = '';
            }
        } catch (e2) {}
    }

    function getDomCounts() {
        var wraps = 0;
        var containers = 0;
        try {
            wraps = document.querySelectorAll('.form-captcha-wrap').length;
        } catch (e) {}
        try {
            containers = document.querySelectorAll('#captcha').length;
        } catch (e) {}
        return { wraps: wraps, containers: containers };
    }

    function getSingleCaptchaContainerOrNull() {
        var counts = getDomCounts();
        log('[Turnstile] container scan', counts);

        // Requirement: if more than one container exists, abort (do not modify DOM).
        if (counts.wraps > 1 || counts.containers > 1) {
            warn('[Turnstile] Duplicate captcha DOM detected; aborting render.', counts);
            return null;
        }

        if (counts.wraps === 0 || counts.containers === 0) {
            return null;
        }

        // Must be the container strictly inside #contact-form.
        return getCaptchaContainer();
    }

    /** Single source of truth key: lazy activation has been committed for this #captcha (see resolveCaptchaState). */
    var DS_ACTIVATED_ONCE = 'turnstileActivatedOnce';

    function getDatasetWidgetId(container) {
        if (!container || !container.dataset) return null;
        var id = container.dataset.turnstileWidgetId;
        if (id == null || String(id).trim() === '') return null;
        return String(id);
    }

    /**
     * Turnstile iframe is present and still attached — primary ground truth for “widget exists”.
     */
    function isTurnstileWidgetMountedInContainer(container) {
        if (!container || !container.isConnected) return false;
        var iframe = container.querySelector('iframe');
        return !!(iframe && iframe.isConnected);
    }

    /** @deprecated use isTurnstileWidgetMountedInContainer */
    function hasLiveCaptchaWidget(container) {
        return isTurnstileWidgetMountedInContainer(container);
    }

    function clearStaleCaptchaFlags(container) {
        if (!container || isTurnstileWidgetMountedInContainer(container)) return;
        var sid = container.dataset && container.dataset.turnstileWidgetId;
        if (window.turnstile && sid && typeof window.turnstile.remove === 'function') {
            try {
                window.turnstile.remove(sid);
            } catch (e) {}
        }
        widgetId = null;
        rendered = false;
        isRendering = false;
        if (container.dataset) {
            container.dataset.turnstileRendered = '';
            container.dataset.turnstileRenderAttempted = '';
            container.dataset.turnstileRenderStarted = '';
            container.dataset.turnstileWidgetId = '';
            // Do NOT clear DS_ACTIVATED_ONCE here. Once rendered once, re-render must be blocked
            // during normal flow. Only explicit removal/reset may clear it.
        }
    }

    function captchaNeedsStaleDatasetClear(container) {
        if (!container || isTurnstileWidgetMountedInContainer(container)) return false;
        if (container.dataset && container.dataset.turnstileRendered === '1') return true;
        if (container.dataset && container.dataset.turnstileRenderAttempted === '1') return true;
        return getDatasetWidgetId(container) !== null;
    }

    function isCaptchaRenderBusy(container) {
        return !!(container && container.dataset && container.dataset.turnstileRenderStarted === '1') || isRendering;
    }

    function isCaptchaApiRenderPending() {
        return !!pendingCaptchaRenderWhenApiReady;
    }

    function hasNonEmptyCaptchaToken() {
        var input = getCaptchaTokenInput();
        return !!(input && input.value && String(input.value).trim() !== '');
    }

    /**
     * Combined state for one contacts captcha container. Uses DOM first, then in-flight markers, then dataset.
     */
    function resolveCaptchaState(container) {
        var mounted = isTurnstileWidgetMountedInContainer(container);
        var wid = getDatasetWidgetId(container);
        var modWid = widgetId !== null && widgetId !== undefined ? String(widgetId) : null;
        var idsAgree = wid && modWid && wid === modWid;
        var activated = !!(container && container.dataset && container.dataset[DS_ACTIVATED_ONCE] === '1');
        var token = hasNonEmptyCaptchaToken();
        return {
            mounted: mounted,
            datasetWidgetId: wid,
            moduleWidgetId: modWid,
            idsAgree: idsAgree,
            activatedOnce: activated,
            hasToken: token,
            busy: isCaptchaRenderBusy(container),
            apiPending: isCaptchaApiRenderPending(),
            stale: captchaNeedsStaleDatasetClear(container)
        };
    }

    function sealCaptchaActivated(container) {
        if (container && container.dataset) {
            container.dataset[DS_ACTIVATED_ONCE] = '1';
        }
    }

    /**
     * Don’t start another lazy activation when the widget is live, busy, or already sealed for this session.
     */
    function shouldIgnoreLazyFocusTrigger(container) {
        var st = resolveCaptchaState(container);
        if (st.mounted) {
            log('[Turnstile] lazy focus skip: widget mounted (DOM)', st);
            sealCaptchaActivated(container);
            return true;
        }
        if (st.hasToken && (st.datasetWidgetId || st.moduleWidgetId)) {
            log('[Turnstile] lazy focus skip: non-empty captcha token with widget id', st);
            return true;
        }
        if (st.stale) {
            return false;
        }
        if (!st.activatedOnce) {
            return false;
        }
        if (st.busy || st.apiPending) {
            log('[Turnstile] lazy focus skip: activation already in progress', st);
            return true;
        }
        log('[Turnstile] lazy focus: orphan activation (no widget); clearing seal', st);
        try {
            if (container.dataset) container.dataset[DS_ACTIVATED_ONCE] = '';
        } catch (e) {}
        return false;
    }

    function renderCaptcha(force, reason) {
        var container;

        if (!isContactsFormPresent()) {
            return;
        }

        if (!window.turnstile || typeof window.turnstile.render !== 'function') {
            return;
        }

        container = getSingleCaptchaContainerOrNull();
        if (!container) return;

        // Hard lock: once captcha has been rendered once, never re-render on focus/submit triggers.
        // Must run before any stale detection, cleanup, iframe checks, or render calls.
        if (container.dataset && container.dataset[DS_ACTIVATED_ONCE] === '1') {
            log('[Turnstile] BLOCKED by activatedOnce', reason || '');
            return;
        }

        if (isTurnstileWidgetMountedInContainer(container)) {
            sealCaptchaActivated(container);
            log('[Turnstile] skip render: widget mounted (DOM)', reason || '');
            return;
        }

        // Success markers without an iframe block all fallbacks (common on mobile / SPA).
        if (container.dataset.turnstileRendered === '1') {
            log('[Turnstile] render: stale turnstileRendered without iframe; clearing', reason || '');
            clearStaleCaptchaFlags(container);
        }

        if (container.dataset.turnstileRenderAttempted === '1' && !force) {
            log('[Turnstile] skip render: render already attempted', reason || '');
            return;
        }

        if (isRendering) {
            log('[Turnstile] skip render: isRendering in progress', reason || '');
            return;
        }

        // Hard synchronous guard BEFORE turnstile.render (mobile: touchstart+focusin in quick sequence).
        if (container.dataset.turnstileRenderStarted === '1') {
            log('[Turnstile] skip render: render already started (sync guard)', reason || '');
            return;
        }

        container.dataset.turnstileRenderStarted = '1';
        isRendering = true;
        attemptedRender = true;
        if (window.__contactsTurnstileSingleton) {
            window.__contactsTurnstileSingleton.attempted = true;
        }

        // Strict prevention: if container already has an iframe, do not render.
        if (isTurnstileWidgetMountedInContainer(container)) {
            container.dataset.turnstileRenderStarted = '';
            isRendering = false;
            sealCaptchaActivated(container);
            return;
        }

        try {
            log('[Turnstile] RENDER CALLED', reason || '');
            log('[Turnstile] turnstile.render() attempting', { force: force, reason: reason || '' });
            widgetId = window.turnstile.render(container, {
                sitekey: '0x4AAAAAACw0BBhQsFVwRiPU',
                action: 'contact_form',
                theme: 'light',
                size: window.innerWidth <= 767 ? 'flexible' : 'normal',
                callback: function (token) {
                    var input = getCaptchaTokenInput();
                    if (input) {
                        input.value = token || '';
                    }
                    if (window.__contactsUploadSchedulePermitMint) {
                        window.__contactsUploadSchedulePermitMint();
                    }
                },
                'expired-callback': function () {
                    resetToken();
                    unlockSubmit();
                },
                'error-callback': function () {
                    resetToken();
                    unlockSubmit();
                },
                'response-field': false
            });

            // Mark rendered immediately; DOM iframe may appear async.
            rendered = true;
            if (window.__contactsTurnstileSingleton) {
                window.__contactsTurnstileSingleton.rendered = true;
                window.__contactsTurnstileSingleton.widgetId = widgetId;
            }
            if (container.dataset) {
                container.dataset.turnstileRendered = '1';
                container.dataset.turnstileWidgetId = String(widgetId);
                container.dataset.turnstileRenderAttempted = '1';
            }
            // Ensure hard-lock flag is set after first successful render call.
            if (container.dataset) {
                container.dataset[DS_ACTIVATED_ONCE] = '1';
            }
            sealCaptchaActivated(container);
        } catch (e) {
            console.error('Turnstile render error:', e);
            unlockSubmit();
            // Allow later explicit retry: only clear "started" flag on failure.
            try {
                container.dataset.turnstileRenderStarted = '';
                if (container.dataset) container.dataset[DS_ACTIVATED_ONCE] = '';
            } catch (e2) {}
        } finally {
            setTimeout(function () {
                isRendering = false;
            }, 0);
        }
    }

    function setFileUploadEnabled(enabled, reason) {
        try {
            var form = getForm();
            if (!form) return;
            var loaders = form.querySelectorAll('form-file-loader');
            for (var i = 0; i < loaders.length; i++) {
                var el = loaders[i];
                var input = el.querySelector('input[type="file"]');
                if (!input) continue;
                if (enabled) {
                    input.removeAttribute('disabled');
                    el.classList.remove('is-disabled');
                    el.removeAttribute('data-disabled-reason');
                } else {
                    input.setAttribute('disabled', 'disabled');
                    el.classList.add('is-disabled');
                    if (reason) el.setAttribute('data-disabled-reason', String(reason));
                }
            }
        } catch (e) {}
    }

    // Attachment flow state (minimal, debuggable in console)
    if (!window.__advAttachmentFlow) {
        window.__advAttachmentFlow = { state: 'idle' };
    }

    document.addEventListener('adv:uploadPermit', function (ev) {
        var ok = !!(ev && ev.detail && ev.detail.ok);
        if (ok) {
            window.__advAttachmentFlow.state = 'verified';
            setFileUploadEnabled(true);
        } else {
            window.__advAttachmentFlow.state = 'verifying';
            setFileUploadEnabled(false, 'Verification required');
        }
    });

    function renderVacancyTurnstile() {
        var form = getVacancyForm();
        var container = getVacancyCaptchaContainer();
        var tokenEl = getVacancyCfTokenInput();

        if (!form || !container || !tokenEl || !vacancyTurnstilePresent()) {
            return;
        }

        if (!window.turnstile || typeof window.turnstile.render !== 'function') {
            return;
        }

        if (container.querySelector('iframe') || container.dataset.vacancyTsRendered === '1') {
            return;
        }

        try {
            vacancyWidgetId = window.turnstile.render(container, {
                sitekey: '0x4AAAAAACw0BBhQsFVwRiPU',
                action: 'vacancy_form',
                theme: 'light',
                size: 'invisible',
                callback: function (token) {
                    tokenEl.value = token || '';
                    if (window.__contactsUploadSchedulePermitMint) {
                        window.__contactsUploadSchedulePermitMint();
                    }
                },
                'expired-callback': function () {
                    resetVacancyTurnstileToken();
                    unlockSubmit();
                },
                'error-callback': function () {
                    resetVacancyTurnstileToken();
                    unlockSubmit();
                },
                'response-field': false
            });
            container.dataset.vacancyTsRendered = '1';
        } catch (e) {
            warn('[Turnstile] vacancy render error', e);
        }
    }

    function onVacancyFormLazyFocus(e) {
        var form = getVacancyForm();
        if (!form) {
            return;
        }
        var t = e.target;
        if (!t || !form.contains(t)) {
            return;
        }
        if (!isContactFormTextLikeInput(t)) {
            return;
        }
        var ft = document.getElementById('vacancy_form_time');
        if (ft && !ft.value) {
            ft.value = String(Math.floor(Date.now() / 1000));
        }
        renderVacancyTurnstile();
    }

    function bindVacancyTurnstileLazyOnce() {
        if (vacancyTurnstileBound) {
            return;
        }
        if (!vacancyTurnstilePresent()) {
            return;
        }
        vacancyTurnstileBound = true;
        document.addEventListener('focusin', onVacancyFormLazyFocus, true);
    }

    function stopObserver() {
        // Intentionally no-op: we no longer use MutationObserver for Turnstile.
    }

    // Lazy render: never on page load. Only `focusin` on text-like fields in #contact-form, or
    // submit-without-token. (No `input` — avoids a render attempt on every keystroke.)
    function isContactFormTextLikeInput(el) {
        if (!el || !el.tagName) return false;
        var tag = el.tagName.toLowerCase();
        if (tag === 'textarea') return true;
        if (tag !== 'input') return false;
        var type = (el.getAttribute('type') || 'text').toLowerCase();
        if (
            type === 'hidden' ||
            type === 'checkbox' ||
            type === 'radio' ||
            type === 'file' ||
            type === 'button' ||
            type === 'submit' ||
            type === 'reset' ||
            type === 'image'
        ) {
            return false;
        }
        return true;
    }

    function onContactFormLazyFocus(e) {
        var form = getForm();
        if (!form) return;
        var t = e.target;
        if (!t || !form.contains(t)) return;
        if (!isContactFormTextLikeInput(t)) return;

        log('[Turnstile] focusin lazy trigger', t.name || t.id || t.tagName);
        triggerCaptchaRenderOnce('first-focus');
    }

    function bindContactFormInteractionOnce() {
        if (document.body.dataset.turnstileContactInteractionBound === '1') return;
        document.body.dataset.turnstileContactInteractionBound = '1';

        document.addEventListener('focusin', onContactFormLazyFocus, true);
    }

    function triggerCaptchaRenderOnce(reason) {
        log('[Turnstile] triggerCaptchaRenderOnce', reason || '');

        if (!isContactsFormPresent()) {
            log('[Turnstile] skip trigger: form not present', reason || '');
            return;
        }

        var container = getSingleCaptchaContainerOrNull();
        if (!container) {
            log('[Turnstile] skip trigger: container missing or duplicate DOM', reason || '');
            return;
        }

        // Hard lock: once captcha has been rendered once, never re-render on focus/submit triggers.
        // Must run before any stale detection, cleanup, iframe checks, or render calls.
        if (container.dataset && container.dataset[DS_ACTIVATED_ONCE] === '1') {
            log('[Turnstile] BLOCKED by activatedOnce', reason || '');
            return;
        }

        var form = getForm();
        if (!form || !form.contains(container)) {
            log('[Turnstile] skip trigger: container not inside #contact-form', reason || '');
            return;
        }

        log('[Turnstile] captcha state (single source)', resolveCaptchaState(container));

        // 1) Ground truth: iframe mounted in #captcha — never call Turnstile again.
        if (isTurnstileWidgetMountedInContainer(container)) {
            sealCaptchaActivated(container);
            log('[Turnstile] skip trigger: Turnstile iframe mounted and connected', reason || '');
            return;
        }

        // 2) Lazy focus: sealed activation, busy pipeline, or token+id — no second activation.
        if (reason === 'first-focus' && shouldIgnoreLazyFocusTrigger(container)) {
            return;
        }

        // 3) Stale dataset vs DOM — recover, then continue (submit / focus / API flush).
        if (captchaNeedsStaleDatasetClear(container)) {
            log('[Turnstile] trigger: clearing stale captcha markers (no iframe)', reason || '');
            clearStaleCaptchaFlags(container);
        } else if (reason === 'submit-missing-token' && container.dataset.turnstileRenderStarted === '1') {
            log('[Turnstile] submit fallback: clearing stuck renderStarted (no iframe)', reason || '');
            try {
                container.dataset.turnstileRenderStarted = '';
            } catch (e) {}
            isRendering = false;
        }

        if (isTurnstileWidgetMountedInContainer(container)) {
            sealCaptchaActivated(container);
            log('[Turnstile] skip trigger: iframe present after stale recovery', reason || '');
            return;
        }

        // 4) Render already in progress for this container.
        if (container.dataset.turnstileRenderStarted === '1') {
            log('[Turnstile] skip trigger: render already started (in progress)', reason || '');
            return;
        }

        if (!window.turnstile || typeof window.turnstile.render !== 'function') {
            if (reason === 'submit-missing-token' || reason === 'first-focus') {
                pendingCaptchaRenderWhenApiReady = true;
                sealCaptchaActivated(container);
                log('[Turnstile] API not ready; queued render until Turnstile loads', reason || '');
            } else {
                log('[Turnstile] skip trigger: API not ready (will retry on focus or submit)', reason || '');
            }
            return;
        }

        clearInlineError();
        setFormTime(false);
        pendingCaptchaRenderWhenApiReady = false;
        renderCaptcha(false, reason);
    }

    function ensureFormPrepared(forceFormTime) {
        var form = getForm();

        if (!form) {
            lastKnownForm = null;
            return;
        }

        if (form !== lastKnownForm) {
            lastKnownForm = form;
            unlockSubmit();
            resetToken();
            setFormTime(false);
        } else {
            setFormTime(!!forceFormTime);
        }

        clearInlineError();
        // Do NOT auto-render here; captcha is lazy-rendered on focusin / submit-without-token.
    }

    function setVisible(selector, visible) {
        if (!selector) return;
        var el = document.querySelector(selector);
        if (!el) return;
        el.style.display = visible ? '' : 'none';
    }

    function scrollToTop() {
        try {
            window.scrollTo({ top: 0, behavior: 'smooth' });
        } catch (e) {
            try {
                window.scrollTo(0, 0);
            } catch (e2) {}
        }
    }
    
    function maybeScrollToTopOnSuccess(ajaxRoot) {
        // Align with existing `ajax-form` behavior: only scroll if attribute enabled.
        if (!ajaxRoot) return;
        var shouldScroll = ajaxRoot.getAttribute('scroll-to-top-on-success');
        if (shouldScroll !== 'true') return;
        scrollToTop();
    }

    function bindAjaxSubmit() {
        // Do not take over submit handling.
        // The project’s `<ajax-form>` component is responsible for:
        // - showing success state (hide/show)
        // - optional scroll-to-top (`scroll-to-top-on-success`)
        // - recalculating custom scroll container size after DOM updates
        //
        // Taking over submit here bypasses that pipeline and can cause:
        // - success block not being visible immediately
        // - scroll area/height not being recalculated (can't scroll back down)
        if (ajaxSubmitBound) return;
        ajaxSubmitBound = true;
    }

    function bindSendAgainButton() {
        var sendAgainButton = document.querySelector('[data-back]');

        if (!sendAgainButton || sendAgainButton.dataset.turnstileBound === '1') {
            return;
        }

        sendAgainButton.dataset.turnstileBound = '1';

        sendAgainButton.addEventListener('click', function () {
            setTimeout(function () {
                unlockSubmit();
                resetToken();
                setFormTime(false);
                window.initContactsTurnstile();
            }, 50);
        });
    }

    function bindFormSubmitGuard() {
        if (document.body.dataset.turnstileSubmitBound === '1') {
            return;
        }

        document.body.dataset.turnstileSubmitBound = '1';

        document.addEventListener('submit', function (e) {
            var form = e.target;
            var tokenInput;

            if (!form || form.id !== 'contact-form') {
                return;
            }

            // Do not lock or block submit when the token is present.
            // The built-in Form/ajax-form stack (see app bundle module 160) owns in-flight
            // state via `_loading`, calls preventDefault, and sends the XHR.
            // Capture-phase lockSubmit + dataset.submitting here prevented that pipeline
            // from running (no network request).

            tokenInput = getCaptchaTokenInput();

            if (!tokenInput || !tokenInput.value) {
                e.preventDefault();
                e.stopPropagation();
                e.stopImmediatePropagation();

                showInlineError('Please complete the verification before submitting.');
                triggerCaptchaRenderOnce('submit-missing-token');

                return false;
            }
        }, true);
    }

    function initialInit() {
        installUploadPermitTransport();
        // On load: bind only. Do not render.
        bindFormSubmitGuard();
        bindSendAgainButton();
        bindContactFormInteractionOnce();
        bindVacancyTurnstileLazyOnce();
        if (isContactsFormPresent()) {
            // Set once if empty at page load/navigation.
            setFormTime(false);
        }
    }

    function kickFromDomReady() {
        if (kickedByDomReady) return;
        kickedByDomReady = true;
        initialInit();
    }

    function kickFromWindowLoad() {
        if (kickedByWindowLoad) return;
        kickedByWindowLoad = true;
        setTimeout(function () {
            initialInit();
        }, 50);
    }

    // If this script executes after DOMContentLoaded/load, those events won't fire.
    // So we kick immediately when possible, and still listen for events.
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', kickFromDomReady);
    } else {
        kickFromDomReady();
    }

    window.addEventListener('load', kickFromWindowLoad);

    window.addEventListener('pageshow', function () {
        unlockSubmit();
        if (isContactsFormPresent()) {
            setFormTime(false);
        }
        initialInit();
    });

    window.onTurnstileSuccess = function (token) {
        var input = getCaptchaTokenInput();
        if (input) {
            input.value = token || '';
        }
        if (window.__contactsUploadSchedulePermitMint) {
            window.__contactsUploadSchedulePermitMint();
        }
    };

    window.onTurnstileExpired = function () {
        resetToken();
        unlockSubmit();
    };

    window.onTurnstileError = function () {
        resetToken();
        unlockSubmit();
    };

    window.initContactsTurnstile = function () {
        unlockSubmit();
        resetToken();
        // Manual init/reset must not reset form_time right before submit.
        setFormTime(false);

        var container = getSingleCaptchaContainerOrNull();
        if (!container) return;

        try {
            if (container.dataset) container.dataset[DS_ACTIVATED_ONCE] = '';
        } catch (e) {}

        var hasIframe = isTurnstileWidgetMountedInContainer(container);

        var existingWidgetId = null;
        if (container.dataset && container.dataset.turnstileWidgetId) {
            existingWidgetId = container.dataset.turnstileWidgetId;
        } else if (widgetId !== null) {
            existingWidgetId = widgetId;
        }

        // Never call reset with a stale id (dataset/closure) when there is no live iframe —
        // that path returned early and left users with no widget (common on mobile).
        if (
            hasIframe &&
            window.turnstile &&
            existingWidgetId !== null &&
            existingWidgetId !== '' &&
            typeof window.turnstile.reset === 'function'
        ) {
            try {
                window.turnstile.reset(existingWidgetId);
            } catch (e) {}
            rendered = true;
            if (window.__contactsTurnstileSingleton) {
                window.__contactsTurnstileSingleton.rendered = true;
                window.__contactsTurnstileSingleton.widgetId = existingWidgetId;
            }
            stopObserver();
            return;
        }

        if (hasIframe) return;
        triggerCaptchaRenderOnce('manual-init');
    };

    // Called by the inline onload hook in `end.chunk.tpl`.
    window.__turnstileContactsKick = function () {
        if (kickedByApiOnload) return;
        kickedByApiOnload = true;
        // Do not auto-render on API load; just ensure bindings exist.
        initialInit();
        if (pendingCaptchaRenderWhenApiReady && window.turnstile && typeof window.turnstile.render === 'function') {
            pendingCaptchaRenderWhenApiReady = false;
            log('[Turnstile] flushing queued lazy render (API ready)');
            triggerCaptchaRenderOnce('api-ready-pending');
        }
    };

    // Bind immediately; no render on load.
    initialInit();
})();
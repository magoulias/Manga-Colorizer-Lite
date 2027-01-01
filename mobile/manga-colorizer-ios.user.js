// ==UserScript==
// @name         Manga Colorizer Lite (iOS / Mobile)
// @namespace    https://github.com/magoulias/Manga-Colorizer-Lite
// @version      0.5.7
// @description  AI manga colorization & 4x upscaling optimized for iOS Safari (Userscripts app) and mobile browsers.
// @author       Marcus Magoulias
// @match        *://*/*
// @connect      *
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @grant        GM.xmlHttpRequest
// @run-at       document-idle
// ==/UserScript==

(function () {
    'use strict';
    if (window.__mcMobileActive) return;
    window.__mcMobileActive = true;

    // ---- Cross-engine persistent storage (GM_* with localStorage fallback) ----
    const STORE_KEY = 'mc_mobile_settings_v1';
    const DEFAULT_SETTINGS = {
        apiURL: '',
        sites: [],
        quality: 'mobile_sharp', // 'fast' | 'mobile_sharp' | 'full_4x'
        showOriginal: false,
        maxActiveFetches: 2,
        denoiseSigma: 25,
        colorTolerance: 30,
    };

    const QUALITY_PRESETS = {
        fast:         { label: 'Fast',         denoise: false, upscale: false, maxWidth: 0,    hint: 'Color only · fastest on cellular' },
        mobile_sharp: { label: 'Mobile Sharp', denoise: true,  upscale: true,  maxWidth: 1600, hint: '4× AI upscale + Retina fit · low iOS RAM' },
        full_4x:      { label: 'Full 4×',      denoise: true,  upscale: true,  maxWidth: 0,    hint: 'Full 3312px output · max zoom detail' },
    };

    function loadSettings() {
        try {
            let raw = null;
            if (typeof GM_getValue === 'function') raw = GM_getValue(STORE_KEY, null);
            if (!raw) raw = localStorage.getItem(STORE_KEY);
            const parsed = raw ? (typeof raw === 'string' ? JSON.parse(raw) : raw) : {};
            return { ...DEFAULT_SETTINGS, ...parsed, sites: Array.isArray(parsed?.sites) ? parsed.sites : [] };
        } catch {
            return { ...DEFAULT_SETTINGS };
        }
    }

    function saveSettings(next) {
        S = { ...S, ...next };
        const serialized = JSON.stringify(S);
        try { if (typeof GM_setValue === 'function') GM_setValue(STORE_KEY, serialized); } catch {}
        try { localStorage.setItem(STORE_KEY, serialized); } catch {}
    }

    let S = loadSettings();
    const host = location.hostname;
    const isSiteEnabled = () => S.sites.some(h => host === h || host.endsWith('.' + h));
    const isWebKit = /AppleWebKit/.test(navigator.userAgent) && !/Chrome|CriOS|Firefox|FxiOS/.test(navigator.userAgent);

    let activeFetches = 0;
    let scanTimer = null;
    let hudHideTimer = null;
    let lastScrollScan = 0;
    let binarySupport = new Map();
    let decodedImgs = new WeakSet();
    let lastStats = { processing: 0, colored: 0, awaited: 0, failed: 0, retrying: false };
    let sheetOpen = false;

    // ---- Styles (Ink Signal mobile theme, 44px touch targets, 16px inputs to prevent iOS zoom) ----
    const style = document.createElement('style');
    style.id = 'mc-mobile-style';
    style.textContent = `
        img.mc-loading {
            outline: 2px solid rgba(255, 90, 60, 0.55) !important;
            outline-offset: -2px !important;
            animation: mc-pulse 1.4s ease-in-out infinite !important;
        }
        @keyframes mc-pulse { 0%,100% { outline-color: rgba(255,90,60,0.22); } 50% { outline-color: rgba(255,90,60,0.85); } }
        @keyframes mc-spin { to { transform: rotate(360deg); } }

        #mc-pill {
            position: fixed;
            right: 14px;
            bottom: calc(16px + env(safe-area-inset-bottom, 0px));
            z-index: 2147483646;
            display: flex;
            align-items: center;
            gap: 8px;
            min-height: 38px;
            padding: 7px 13px 9px;
            border-radius: 999px;
            background: rgba(14, 15, 18, 0.88);
            backdrop-filter: blur(12px);
            -webkit-backdrop-filter: blur(12px);
            border: 1px solid rgba(255, 255, 255, 0.14);
            box-shadow: 0 8px 24px rgba(0, 0, 0, 0.38);
            color: #f1f2f4;
            font: 600 12px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
            cursor: pointer;
            user-select: none;
            -webkit-user-select: none;
            -webkit-tap-highlight-color: transparent;
            overflow: hidden;
            transition: opacity .25s ease, transform .2s ease;
        }
        #mc-pill.mc-idle { opacity: 0.42; padding: 7px 11px; }
        #mc-pill.mc-idle:active, #mc-pill.mc-active { opacity: 1; }
        #mc-pill .mc-dot {
            width: 8px; height: 8px; border-radius: 50%; background: #8b909b; flex: none;
        }
        #mc-pill[data-state="busy"] .mc-dot {
            width: 13px; height: 13px; background: none;
            border: 2px solid rgba(255,255,255,0.2); border-top-color: #ff5a3c;
            animation: mc-spin .75s linear infinite;
        }
        #mc-pill[data-state="done"] .mc-dot { background: #3de0d0; box-shadow: 0 0 8px rgba(61,224,208,.7); }
        #mc-pill[data-state="warn"] .mc-dot { background: #ff6b6b; }
        #mc-pill .mc-cnt { font: 500 11px ui-monospace, "SF Mono", monospace; color: #8b909b; }
        #mc-pill .mc-bar { position: absolute; left: 0; right: 0; bottom: 0; height: 2px; background: rgba(255,255,255,.08); }
        #mc-pill .mc-fill { height: 100%; width: 0%; background: linear-gradient(90deg, #ff5a3c, #3de0d0); transition: width .25s ease; }

        #mc-backdrop {
            position: fixed; inset: 0; z-index: 2147483646;
            background: rgba(0, 0, 0, 0.52);
            opacity: 0; pointer-events: none; transition: opacity .2s ease;
        }
        #mc-backdrop.open { opacity: 1; pointer-events: auto; }

        #mc-sheet {
            position: fixed; left: 0; right: 0; bottom: 0; z-index: 2147483647;
            background: #0e0f12; color: #f1f2f4;
            border-top: 1px solid #262a32;
            border-radius: 20px 20px 0 0;
            padding: 14px 18px calc(22px + env(safe-area-inset-bottom, 0px));
            font: 14px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
            box-shadow: 0 -12px 40px rgba(0, 0, 0, 0.55);
            transform: translateY(105%);
            transition: transform .26s cubic-bezier(.2,.8,.2,1);
            max-width: 520px; margin: 0 auto;
        }
        #mc-sheet.open { transform: translateY(0); }
        #mc-sheet * { box-sizing: border-box; }
        #mc-sheet .mc-handle { width: 38px; height: 4px; border-radius: 99px; background: #2e333d; margin: 0 auto 14px; }
        #mc-sheet .mc-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 14px; }
        #mc-sheet h3 { margin: 0; font-size: 16px; font-weight: 700; letter-spacing: -.01em; }
        #mc-sheet .mc-close { border: 0; background: #1c1f26; color: #f1f2f4; width: 32px; height: 32px; border-radius: 99px; font-size: 18px; cursor: pointer; }
        #mc-sheet .mc-card { background: #16181d; border: 1px solid #262a32; border-radius: 14px; padding: 12px 14px; margin-bottom: 12px; }
        #mc-sheet .mc-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
        #mc-sheet .mc-lbl { font: 500 11px ui-monospace, "SF Mono", monospace; text-transform: uppercase; letter-spacing: .08em; color: #8b909b; margin-bottom: 7px; }
        #mc-sheet .mc-hint { font-size: 12px; color: #8b909b; margin-top: 6px; }
        #mc-sheet input[type="url"] {
            flex: 1; width: 100%; min-height: 44px; padding: 10px 12px;
            border-radius: 10px; border: 1px solid #262a32; background: #0e0f12; color: #f1f2f4;
            font: 16px/1.2 ui-monospace, "SF Mono", monospace; /* 16px prevents iOS Safari focus zoom */
            -webkit-appearance: none;
        }
        #mc-sheet input[type="url"]:focus { outline: none; border-color: #ff5a3c; }
        #mc-sheet .mc-btn {
            min-height: 44px; padding: 0 14px; border-radius: 10px; border: 1px solid #262a32;
            background: #1c1f26; color: #f1f2f4; font: 600 14px -apple-system, sans-serif; cursor: pointer;
        }
        #mc-sheet .mc-btn.primary { width: 100%; background: #ff5a3c; border-color: #ff5a3c; color: #fff; }
        #mc-sheet .mc-seg { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; }
        #mc-sheet .mc-seg button {
            min-height: 40px; border-radius: 10px; border: 1px solid #262a32; background: #0e0f12;
            color: #8b909b; font: 600 12px -apple-system, sans-serif; cursor: pointer;
        }
        #mc-sheet .mc-seg button.on { background: #262a32; border-color: #ff5a3c; color: #f1f2f4; }
        #mc-sheet .mc-toggle {
            width: 48px; height: 28px; border-radius: 99px; border: 0; background: #262a32;
            position: relative; cursor: pointer; flex: none; transition: background .2s;
        }
        #mc-sheet .mc-toggle::after {
            content: ""; position: absolute; top: 3px; left: 3px; width: 22px; height: 22px;
            border-radius: 50%; background: #fff; transition: transform .2s;
        }
        #mc-sheet .mc-toggle.on { background: #ff5a3c; }
        #mc-sheet .mc-toggle.on::after { transform: translateX(20px); }
    `;
    (document.head || document.documentElement).appendChild(style);

    // ---- Floating Pill & Bottom Sheet UI ----
    const pill = document.createElement('button');
    pill.id = 'mc-pill';
    pill.type = 'button';
    pill.className = 'mc-idle';
    pill.innerHTML = `<span class="mc-dot"></span><span class="mc-txt">MC</span><span class="mc-cnt"></span><div class="mc-bar"><div class="mc-fill"></div></div>`;

    const backdrop = document.createElement('div');
    backdrop.id = 'mc-backdrop';

    const sheet = document.createElement('div');
    sheet.id = 'mc-sheet';
    sheet.innerHTML = `
        <div class="mc-handle"></div>
        <div class="mc-head"><h3>Manga Colorizer Lite</h3><button class="mc-close" type="button" aria-label="Close">×</button></div>
        <div class="mc-card">
            <div class="mc-row">
                <div><div class="mc-lbl" style="margin:0">Colorize on</div><b id="mc-host"></b></div>
                <button id="mc-site-toggle" class="mc-toggle" type="button" aria-label="Toggle site"></button>
            </div>
        </div>
        <div class="mc-card">
            <div class="mc-lbl">Server URL (Tailscale HTTPS or ngrok)</div>
            <div class="mc-row">
                <input id="mc-url" type="url" placeholder="https://your-mac.ts.net" spellcheck="false" autocomplete="off">
                <button id="mc-clear" class="mc-btn" type="button" aria-label="Clear">×</button>
                <button id="mc-test" class="mc-btn" type="button">Test</button>
            </div>
            <div id="mc-ping" class="mc-hint"></div>
        </div>
        <div class="mc-card">
            <div class="mc-lbl">Mobile Quality</div>
            <div class="mc-seg" id="mc-qual"></div>
            <div id="mc-qhint" class="mc-hint"></div>
        </div>
        <div class="mc-row" style="gap:8px">
            <button id="mc-compare" class="mc-btn" type="button" style="flex:1">Show Original</button>
            <button id="mc-run" class="mc-btn primary" type="button" style="flex:1.4">Colorize Now</button>
        </div>
    `;

    (document.body || document.documentElement).append(pill, backdrop, sheet);

    const $s = (id) => sheet.querySelector('#' + id);
    $s('mc-host').textContent = host;

    function syncSheet() {
        const enabled = isSiteEnabled();
        $s('mc-site-toggle').classList.toggle('on', enabled);
        if (document.activeElement !== $s('mc-url')) $s('mc-url').value = S.apiURL || '';
        $s('mc-compare').textContent = S.showOriginal ? 'Show Colorized' : 'Show Original';
        const qBox = $s('mc-qual');
        qBox.innerHTML = '';
        for (const [k, q] of Object.entries(QUALITY_PRESETS)) {
            const b = document.createElement('button');
            b.type = 'button';
            b.textContent = q.label;
            b.className = S.quality === k ? 'on' : '';
            b.onclick = () => { saveSettings({ quality: k }); syncSheet(); };
            qBox.appendChild(b);
        }
        $s('mc-qhint').textContent = (QUALITY_PRESETS[S.quality] || QUALITY_PRESETS.mobile_sharp).hint;
    }

    function setSheetOpen(open) {
        sheetOpen = open;
        backdrop.classList.toggle('open', open);
        sheet.classList.toggle('open', open);
        if (open) syncSheet();
    }

    pill.onclick = () => setSheetOpen(!sheetOpen);
    backdrop.onclick = () => setSheetOpen(false);
    sheet.querySelector('.mc-close').onclick = () => setSheetOpen(false);

    $s('mc-site-toggle').onclick = () => {
        const nextSites = isSiteEnabled()
            ? S.sites.filter(h => !(host === h || host.endsWith('.' + h)))
            : [...S.sites, host];
        saveSettings({ sites: nextSites });
        syncSheet();
        if (isSiteEnabled()) scheduleScan(50);
    };

    $s('mc-url').addEventListener('input', () => {
        saveSettings({ apiURL: $s('mc-url').value.trim() });
    });
    $s('mc-clear').onclick = () => {
        $s('mc-url').value = '';
        saveSettings({ apiURL: '' });
        $s('mc-ping').textContent = '';
        $s('mc-url').focus();
    };
    const gmXhr = typeof GM_xmlhttpRequest === 'function'
        ? GM_xmlhttpRequest
        : (typeof GM !== 'undefined' && typeof GM.xmlHttpRequest === 'function' ? GM.xmlHttpRequest.bind(GM) : null);

    function gmRequest({ method = 'GET', url, headers = {}, data = undefined, timeout = 30000 }) {
        return new Promise((resolve, reject) => {
            if (!gmXhr) return reject(new Error('GM_xmlhttpRequest unavailable'));
            gmXhr({
                method,
                url,
                headers,
                data,
                timeout,
                onload: (res) => resolve({ status: res.status, text: res.responseText || '' }),
                onerror: () => reject(new Error('Network error')),
                ontimeout: () => reject(new Error('Timed out')),
            });
        });
    }

    $s('mc-test').onclick = async () => {
        const url = $s('mc-url').value.trim();
        const pingEl = $s('mc-ping');
        if (!/^https?:\/\//.test(url)) { pingEl.textContent = 'Enter a full http:// or https:// URL'; return; }
        saveSettings({ apiURL: url });
        pingEl.style.color = '#8b909b';
        pingEl.textContent = 'Testing…';
        const target = new URL('/', url).toString();
        const t0 = performance.now();
        try {
            const r = await fetch(target, { headers: { 'ngrok-skip-browser-warning': '1' }, cache: 'no-store' });
            const txt = await r.text();
            if (r.ok && txt.includes('Up and Running')) {
                pingEl.textContent = `Connected · ${Math.round(performance.now() - t0)} ms`;
                pingEl.style.color = '#3de0d0';
                return;
            }
            pingEl.textContent = `Unexpected response (${r.status})`;
            pingEl.style.color = '#ff6b6b';
        } catch {
            // Fallback to GM_xmlhttpRequest in case the manga site's CSP blocks fetch()
            if (gmXhr) {
                try {
                    const gr = await gmRequest({ url: target, headers: { 'ngrok-skip-browser-warning': '1' }, timeout: 8000 });
                    if (gr.status >= 200 && gr.status < 300 && gr.text.includes('Up and Running')) {
                        binarySupport.set(url, false); // Use GM JSON path on CSP-restricted sites
                        pingEl.textContent = `Connected (CSP bypass) · ${Math.round(performance.now() - t0)} ms`;
                        pingEl.style.color = '#3de0d0';
                        return;
                    }
                    pingEl.textContent = `Server returned HTTP ${gr.status}`;
                    pingEl.style.color = '#ff6b6b';
                    return;
                } catch {}
            }
            pingEl.textContent = 'Offline — open this URL in a new Safari tab to check Tailscale';
            pingEl.style.color = '#ff6b6b';
        }
    };

    $s('mc-compare').onclick = () => {
        saveSettings({ showOriginal: !S.showOriginal });
        applyVisibilityToggle();
        syncSheet();
    };

    $s('mc-run').onclick = () => {
        if (!isSiteEnabled()) {
            saveSettings({ sites: [...S.sites, host] });
        }
        setSheetOpen(false);
        scheduleScan(20);
    };

    function updatePill() {
        const { processing, colored, awaited, failed, retrying } = lastStats;
        const workTotal = colored + processing + awaited + failed;
        const txt = pill.querySelector('.mc-txt');
        const cnt = pill.querySelector('.mc-cnt');
        const fill = pill.querySelector('.mc-fill');
        clearTimeout(hudHideTimer);

        if (processing > 0 || awaited > 0) {
            pill.classList.remove('mc-idle');
            pill.classList.add('mc-active');
            pill.dataset.state = retrying ? 'warn' : 'busy';
            txt.textContent = retrying ? 'Retrying' : 'Colorizing';
            cnt.textContent = `${colored}/${workTotal}`;
            fill.style.width = `${Math.min(100, Math.round((colored / Math.max(1, workTotal)) * 100))}%`;
        } else if (failed > 0 && colored === 0) {
            pill.classList.remove('mc-idle');
            pill.dataset.state = 'warn';
            txt.textContent = 'Server offline';
            cnt.textContent = '';
            fill.style.width = '0%';
        } else if (colored > 0) {
            pill.classList.remove('mc-idle');
            pill.dataset.state = 'done';
            txt.textContent = 'Colorized';
            cnt.textContent = `${colored}`;
            fill.style.width = '100%';
            hudHideTimer = setTimeout(() => {
                pill.classList.add('mc-idle');
                pill.classList.remove('mc-active');
                txt.textContent = 'MC';
                cnt.textContent = '';
                fill.style.width = '0%';
            }, 2500);
        } else {
            pill.classList.add('mc-idle');
            pill.dataset.state = '';
            txt.textContent = 'MC';
            cnt.textContent = '';
            fill.style.width = '0%';
        }
    }

    function applyVisibilityToggle() {
        document.querySelectorAll('img[data-mc-colored-src]').forEach((img) => {
            img.src = S.showOriginal ? img.dataset.mcOrigSrc : img.dataset.mcColoredSrc;
        });
    }

    // ---- iOS Memory-Safe Image Pipeline ----
    function releaseCanvas(c) {
        if (!c) return;
        c.width = 0;
        c.height = 0;
    }

    function analyzeAndEncode(img) {
        return new Promise((resolve) => {
            let w = img.naturalWidth || img.width;
            let h = img.naturalHeight || img.height;
            const maxDim = Math.max(w, h);
            if (maxDim > 1200) {
                const sc = 1200 / maxDim;
                w = Math.round(w * sc);
                h = Math.round(h * sc);
            }

            const c = document.createElement('canvas');
            c.width = w;
            c.height = h;
            const ctx = c.getContext('2d', { willReadFrequently: false });
            try {
                ctx.drawImage(img, 0, 0, w, h);
            } catch {
                releaseCanvas(c);
                return resolve({ canSendData: false, alreadyColored: false, blob: null, w, h });
            }

            // Single-pass 200px thumbnail grayscale check
            const tScale = Math.min(1, 200 / Math.max(w, h));
            const tw = Math.max(1, Math.floor(w * tScale));
            const th = Math.max(1, Math.floor(h * tScale));
            const tc = document.createElement('canvas');
            tc.width = tw;
            tc.height = th;
            const tctx = tc.getContext('2d', { willReadFrequently: true });
            let alreadyColored = false;
            try {
                tctx.drawImage(c, 0, 0, tw, th);
                const data = tctx.getImageData(0, 0, tw, th).data;
                const n = tw * th;
                let sr = 0, sg = 0, sb = 0, maxDist = 0;
                for (let i = 0; i < data.length; i += 4) {
                    const r = data[i], g = data[i + 1], b = data[i + 2];
                    sr += r; sg += g; sb += b;
                    const d = Math.max(Math.abs(r - b), Math.abs(r - g), Math.abs(b - g));
                    if (d > maxDist) maxDist = d;
                }
                const mr = sr / n, mg = sg / n, mb = sb / n, om = (mr + mg + mb) / 3;
                const br = mr - om, bg = mg - om, bb = mb - om;
                let sse = 0;
                for (let i = 0; i < data.length; i += 4) {
                    const r = data[i], g = data[i + 1], b = data[i + 2], mu = (r + g + b) / 3;
                    const dr = r - mu - br, dg = g - mu - bg, db = b - mu - bb;
                    sse += dr * dr + dg * dg + db * db;
                }
                const mse = sse / n;
                const ct = S.colorTolerance;
                if (mse >= ct * 10 || (mse >= ct && maxDist !== 0)) alreadyColored = true;
            } catch {
                releaseCanvas(tc);
                releaseCanvas(c);
                return resolve({ canSendData: false, alreadyColored: false, blob: null, w, h });
            } finally {
                releaseCanvas(tc);
            }

            if (alreadyColored) {
                releaseCanvas(c);
                return resolve({ canSendData: true, alreadyColored: true, blob: null, w, h });
            }

            // Hardware-accelerated JPEG on iOS WebKit (avoids Safari PNG fallback); WebP elsewhere
            const mime = isWebKit ? 'image/jpeg' : 'image/webp';
            c.toBlob((blob) => {
                releaseCanvas(c);
                resolve({ canSendData: true, alreadyColored: false, blob, w, h });
            }, mime, 0.92);
        });
    }

    const blobToDataURL = (blob) => new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(blob);
    });

    async function processImg(img) {
        const preset = QUALITY_PRESETS[S.quality] || QUALITY_PRESETS.mobile_sharp;
        const origSrc = img.src;
        const imgName = (origSrc.split('/').pop() || 'page.webp').split('?')[0];

        activeFetches += 1;
        img.dataset.mcProcessed = '1';
        img.classList.add('mc-loading');

        try {
            const { canSendData, alreadyColored, blob, w, h } = await analyzeAndEncode(img);
            if (alreadyColored) {
                img.dataset.mcColored = '1';
                return;
            }

            const useBinary = binarySupport.get(S.apiURL) !== false;
            if (useBinary) {
                try {
                    const headers = {
                        'ngrok-skip-browser-warning': '1',
                        'X-MC-Name': encodeURIComponent(imgName),
                        'X-MC-URL': encodeURI(origSrc),
                        'X-MC-Width': String(w),
                        'X-MC-Height': String(h),
                        'X-MC-Denoise': String(preset.denoise),
                        'X-MC-Colorize': 'true',
                        'X-MC-Upscale': String(preset.upscale),
                        'X-MC-Denoise-Sigma': String(S.denoiseSigma),
                        'X-MC-Upscale-Factor': '4',
                        'X-MC-Max-Width': String(preset.maxWidth || 0),
                    };
                    if (blob) headers['Content-Type'] = blob.type || 'image/jpeg';

                    const resp = await fetch(new URL('colorize-binary', S.apiURL).toString(), {
                        method: 'POST', headers, body: blob || undefined,
                    });

                    if (resp.status === 404 || resp.status === 405) {
                        binarySupport.set(S.apiURL, false);
                    } else if (resp.status === 204) {
                        img.dataset.mcColored = '1';
                        return;
                    } else if (!resp.ok) {
                        throw new Error(`HTTP ${resp.status}`);
                    } else {
                        binarySupport.set(S.apiURL, true);
                        lastStats.retrying = false;
                        const outBlob = await resp.blob();
                        const dataUrl = await blobToDataURL(outBlob);
                        if (img.src === origSrc) {
                            img.dataset.mcOrigSrc = origSrc;
                            img.dataset.mcColoredSrc = dataUrl;
                            img.dataset.mcColored = '1';
                            if (img.srcset) img.srcset = '';
                            if (!S.showOriginal) img.src = dataUrl;
                        }
                        return;
                    }
                } catch (binErr) {
                    if (!gmXhr) throw binErr;
                    binarySupport.set(S.apiURL, false);
                }
            }

            // JSON fallback (uses GM_xmlhttpRequest when available to bypass strict site CSPs)
            const postData = {
                imgName, imgURL: origSrc, imgWidth: w, imgHeight: h,
                denoise: preset.denoise, colorize: true, upscale: preset.upscale,
                denoiseSigma: S.denoiseSigma, upscaleFactor: 4, maxWidth: preset.maxWidth || 0,
            };
            if (canSendData && blob) postData.imgData = await blobToDataURL(blob);
            const jsonUrl = new URL('colorize-image-data', S.apiURL).toString();
            const jsonHeaders = { 'Content-Type': 'application/json', 'ngrok-skip-browser-warning': '1' };
            let json;
            if (gmXhr) {
                const gr = await gmRequest({ method: 'POST', url: jsonUrl, headers: jsonHeaders, data: JSON.stringify(postData), timeout: 60000 });
                if (gr.status < 200 || gr.status >= 300) throw new Error(`HTTP ${gr.status}`);
                json = JSON.parse(gr.text);
            } else {
                const resp = await fetch(jsonUrl, { method: 'POST', headers: jsonHeaders, body: JSON.stringify(postData) });
                if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
                json = await resp.json();
            }
            if (json.colorImgData && img.src === origSrc) {
                lastStats.retrying = false;
                img.dataset.mcOrigSrc = origSrc;
                img.dataset.mcColoredSrc = json.colorImgData;
                img.dataset.mcColored = '1';
                if (img.srcset) img.srcset = '';
                if (!S.showOriginal) img.src = json.colorImgData;
            }
        } catch (err) {
            const tries = (Number(img.dataset.mcTries) || 0) + 1;
            img.dataset.mcTries = String(tries);
            delete img.dataset.mcProcessed;
            lastStats.retrying = true;
            if (tries < 4) {
                img.dataset.mcRetryAt = String(Date.now() + 3000 * tries);
                setTimeout(() => scheduleScan(20), 3000 * tries + 50);
            }
        } finally {
            activeFetches -= 1;
            img.classList.remove('mc-loading');
            scheduleScan(20);
        }
    }

    function scheduleScan(delayMs = 120) {
        if (scanTimer !== null) return;
        scanTimer = setTimeout(() => {
            scanTimer = null;
            scanPage();
        }, delayMs);
    }

    function scanPage() {
        if (!isSiteEnabled() || !S.apiURL) return;
        const minW = Math.min(280, window.innerWidth * 0.45);
        const minH = Math.min(200, window.innerHeight * 0.25);

        const imgs = [...document.querySelectorAll('img')];
        const order = (img) => {
            const r = img.getBoundingClientRect();
            return r.bottom > 0 ? r.top : 1e9 - r.top;
        };
        imgs.sort((a, b) => order(a) - order(b));

        // Eager-load & pre-decode next 3 lookahead pages
        let pre = 0;
        for (const img of imgs) {
            if (img.dataset.mcProcessed) continue;
            if (img.loading === 'lazy') img.loading = 'eager';
            if (img.decoding !== 'async') img.decoding = 'async';
            if (pre < 3 && img.src && !decodedImgs.has(img)) {
                decodedImgs.add(img);
                if (img.complete && typeof img.decode === 'function') img.decode().catch(() => {});
                pre++;
            }
        }

        let processing = 0, colored = 0, awaited = 0, failed = 0;
        for (const img of imgs) {
            if (img.dataset.mcProcessed && img.dataset.mcColored) {
                colored++;
            } else if (img.dataset.mcProcessed) {
                processing++;
            } else if (!img.complete || !img.src || img.naturalWidth === 0) {
                if (!img.dataset.mcLoadBound) {
                    img.dataset.mcLoadBound = '1';
                    img.addEventListener('load', () => scheduleScan(40), { passive: true, once: true });
                }
            } else if (img.width < minW || img.height < minH) {
                continue;
            } else if (Number(img.dataset.mcTries) >= 4) {
                failed++;
            } else if (Date.now() < Number(img.dataset.mcRetryAt || 0) || activeFetches >= S.maxActiveFetches) {
                awaited++;
            } else {
                processing++;
                processImg(img);
            }
        }

        lastStats = { ...lastStats, processing, colored, awaited, failed };
        updatePill();
    }

    window.addEventListener('scroll', () => {
        const now = Date.now();
        if (now - lastScrollScan >= 180) {
            lastScrollScan = now;
            scheduleScan(60);
        }
    }, { passive: true });

    const observer = new MutationObserver((muts) => {
        const relevant = muts.some(m => [...m.addedNodes].some(n => n.nodeType === 1 && n.id !== 'mc-pill' && n.id !== 'mc-sheet' && n.id !== 'mc-backdrop'));
        if (relevant) scheduleScan(150);
    });
    if (document.body) observer.observe(document.body, { subtree: true, childList: true });

    if (isSiteEnabled()) scheduleScan(100);
})();

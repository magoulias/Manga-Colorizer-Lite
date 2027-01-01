'use strict';
(() => {
    const MC_INSTANCE_ID = `${browser.runtime.id}@${browser.runtime.getManifest().version}`;
    if (window.__mcActiveInstance === MC_INSTANCE_ID) {
        return;
    }
    if (typeof window.__mcCleanup === 'function') {
        try { window.__mcCleanup(); } catch {}
    }
    window.__mcActiveInstance = MC_INSTANCE_ID;
    window.injectedMC = 1;
    console.log(`[MC] Starting content script (${MC_INSTANCE_ID})`);

    // Dynamic private variables
    var activeFetches = 0;
    var isSelecting = false;
    var scanTimer = null;
    var hudHideTimer = null;
    var lastScrollScan = 0;
    var cachedSettings = null;
    var binarySupport = new Map(); // apiURL -> boolean (auto-fallback for older servers)
    var decodedImgs = new WeakSet();
    var lastStats = { processing: 0, colored: 0, awaited: 0, failed: 0, total: 0, retrying: false };

    // Configuration variables
    var apiURL = '';
    var maxActiveFetches = 3;  // Pipeline: 1 on GPU + 1 queued ready + 1 uploading/encoding
    var colorTolerance = 30;   // MSE Cutoff check for an already-colored image
    var colorStride = 4;       // Retained for config compatibility

    var cache = false;
    var denoise = true;
    var colorize = true;
    var upscale = true;
    var upscaleFactor = 4;
    var denoiseSigma = 25;

    var showOriginal = false;
    var showColorized = true;

    var siteConfigFile = 'siteConfig.json';
    let siteConfigurations = null;

    const STORAGE_KEYS = [
        "websites", "profiles", "autoServer", "apiURL", "maxActiveFetches",
        "showOriginal", "showColorized", "cache", "denoise", "colorize",
        "upscale", "denoiseSigma", "upscaleFactor", "colorTolerance",
        "colorStride", "minImgHeight", "minImgWidth"
    ];

    // ---- Initialization functions ----
    function fetchSiteConfigurations() {
        return fetch(browser.runtime.getURL(siteConfigFile))
            .then(response => response.json());
    }
    fetchSiteConfigurations().then(config => {
        siteConfigurations = config;
        console.log('[MC] Sites configuration loaded');
        scheduleScan(10);
    });

    function injectCSS() {
        const oldStyle = document.getElementById('mc-injected-style');
        if (oldStyle) oldStyle.remove();
        const css = `
            .isHidden {
                display: none !important;
            }
            .highlight {
                border: 2px solid #ff5a3c !important;
                cursor: crosshair !important;
            }
            img.mc-loading {
                outline: 2px solid rgba(255, 90, 60, 0.55) !important;
                outline-offset: -2px !important;
                animation: mc-pulse-outline 1.4s ease-in-out infinite !important;
            }
            @keyframes mc-pulse-outline {
                0%, 100% { outline-color: rgba(255, 90, 60, 0.25); }
                50% { outline-color: rgba(255, 90, 60, 0.85); }
            }
            @keyframes mc-spin {
                to { transform: rotate(360deg); }
            }
            #mc-hud {
                position: fixed;
                right: 16px;
                bottom: calc(16px + env(safe-area-inset-bottom, 0px));
                z-index: 2147483647;
                pointer-events: none;
                display: flex;
                align-items: center;
                gap: 9px;
                padding: 8px 13px 10px;
                border-radius: 999px;
                background: rgba(14, 15, 18, 0.88);
                backdrop-filter: blur(10px);
                -webkit-backdrop-filter: blur(10px);
                border: 1px solid rgba(255, 255, 255, 0.12);
                box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
                color: #f1f2f4;
                font: 500 12px/1 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
                letter-spacing: -0.01em;
                opacity: 0;
                transform: translateY(8px);
                transition: opacity 0.22s cubic-bezier(.2,.8,.2,1), transform 0.22s cubic-bezier(.2,.8,.2,1);
                overflow: hidden;
            }
            #mc-hud.mc-visible {
                opacity: 1;
                transform: translateY(0);
            }
            #mc-hud .mc-spinner {
                width: 13px;
                height: 13px;
                border-radius: 50%;
                border: 2px solid rgba(255, 255, 255, 0.18);
                border-top-color: #ff5a3c;
                animation: mc-spin 0.75s linear infinite;
                flex: none;
            }
            #mc-hud[data-state="done"] .mc-spinner {
                border: 0;
                animation: none;
                background: #3de0d0;
                width: 8px;
                height: 8px;
                box-shadow: 0 0 8px rgba(61, 224, 208, 0.7);
            }
            #mc-hud[data-state="warn"] .mc-spinner {
                border: 0;
                animation: none;
                background: #ff6b6b;
                width: 8px;
                height: 8px;
            }
            #mc-hud .mc-count {
                font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
                font-size: 11px;
                color: #8b909b;
            }
            #mc-hud .mc-bar {
                position: absolute;
                left: 0;
                right: 0;
                bottom: 0;
                height: 2px;
                background: rgba(255, 255, 255, 0.08);
            }
            #mc-hud .mc-bar-fill {
                height: 100%;
                width: 0%;
                background: linear-gradient(90deg, #ff5a3c, #3de0d0);
                transition: width 0.3s cubic-bezier(.2,.8,.2,1);
            }
        `;
        const style = document.createElement('style');
        style.id = 'mc-injected-style';
        style.type = 'text/css';
        style.textContent = css;
        (document.head || document.documentElement).appendChild(style);
    }
    injectCSS();

    // ---- Floating Progress HUD ----
    let hudEl = null;
    function ensureHud() {
        if (hudEl && hudEl.isConnected) return hudEl;
        const existing = document.getElementById('mc-hud');
        if (existing) existing.remove();
        hudEl = document.createElement('div');
        hudEl.id = 'mc-hud';
        hudEl.setAttribute('role', 'status');
        hudEl.setAttribute('aria-live', 'polite');
        hudEl.innerHTML = `<span class="mc-spinner"></span><span class="mc-text"></span><span class="mc-count"></span><div class="mc-bar"><div class="mc-bar-fill"></div></div>`;
        (document.body || document.documentElement).appendChild(hudEl);
        return hudEl;
    }

    function updateHud({ processing, colored, awaited, failed, retrying }) {
        const workTotal = colored + processing + awaited + failed;
        if (workTotal === 0) return;

        const el = ensureHud();
        const textEl = el.querySelector('.mc-text');
        const countEl = el.querySelector('.mc-count');
        const fillEl = el.querySelector('.mc-bar-fill');
        clearTimeout(hudHideTimer);

        const pct = Math.min(100, Math.round((colored / Math.max(1, workTotal)) * 100));
        fillEl.style.width = `${pct}%`;

        if (processing > 0 || awaited > 0) {
            el.dataset.state = retrying ? 'warn' : 'busy';
            textEl.textContent = retrying ? 'Server unreachable — retrying' : 'Colorizing';
            countEl.textContent = `${colored}/${workTotal}`;
            el.classList.add('mc-visible');
        } else if (failed > 0 && colored === 0) {
            el.dataset.state = 'warn';
            textEl.textContent = 'Server offline';
            countEl.textContent = '';
            el.classList.add('mc-visible');
            hudHideTimer = setTimeout(() => el.classList.remove('mc-visible'), 4000);
        } else if (colored > 0) {
            el.dataset.state = 'done';
            textEl.textContent = 'Colorized';
            countEl.textContent = `${colored} ${colored === 1 ? 'page' : 'pages'}`;
            fillEl.style.width = '100%';
            el.classList.add('mc-visible');
            hudHideTimer = setTimeout(() => el.classList.remove('mc-visible'), 2500);
        }
    }

    // Keep settings cached in memory instead of hitting browser.storage.local on every DOM mutation
    const onStorageChanged = (changes, area) => {
        if (area !== 'local' || !cachedSettings) return;
        for (const [k, { newValue }] of Object.entries(changes)) {
            cachedSettings[k] = newValue;
        }
        if (changes.apiURL || changes.profiles || changes.autoServer) {
            apiCache = { at: 0, url: '' };
        }
        scheduleScan(50);
    };
    browser.storage.onChanged.addListener(onStorageChanged);

    async function getSettings() {
        if (cachedSettings) return cachedSettings;
        cachedSettings = await browser.storage.local.get(STORAGE_KEYS);
        return cachedSettings;
    }

    // ---- Utility functions ----
    if (!String.prototype.rsplit) {
        String.prototype.rsplit = function(sep, maxSplit) {
            const split = this.split(sep);
            return maxSplit ? [ split.slice(0, -maxSplit).join(sep) ].concat(split.slice(-maxSplit)) : split;
        };
    }

    function parseQuery(queryString, doc = document) {
        queryString = queryString.trim();

        const querySelectorRegex = /^document\.querySelector(All)?\(['"](.+?)['"]\)/;
        const indexRegex = /\[(\d+)\]/;
        const propertyRegex = /\.(innerText|innerHTML|textContent)$/;

        let queryResult = null;

        try {
            const selectorMatch = queryString.match(querySelectorRegex);
            if (!selectorMatch) throw new Error('Invalid selector format');
            const isAll = Boolean(selectorMatch[1]);
            const selector = selectorMatch[2];

            queryResult = isAll ? doc.querySelectorAll(selector) : doc.querySelector(selector);

            if (isAll) {
                const indexMatch = queryString.match(indexRegex);
                const index = indexMatch[1] !== undefined ? parseInt(indexMatch[1], 10) : 0;
                queryResult = queryResult[index];
            }

            if (!queryResult) return '';

            const propertyMatch = queryString.match(propertyRegex);
            if (propertyMatch && propertyMatch[1]) {
                return queryResult[propertyMatch[1]] || '';
            } else {
                return '';
            }
        } catch (error) {
            console.error(`[MC] Error parsing query: ${queryString}`, error);
            return '';
        }
    }

    // Draw image into a canvas capped at 1200px when denoise/colorize is on (matches FFDNet's internal 1200px cap)
    const canvasFromImg = (img) => {
        let w = img.naturalWidth || img.width;
        let h = img.naturalHeight || img.height;
        if (denoise || colorize) {
            const maxDim = Math.max(w, h);
            if (maxDim > 1200) {
                const scale = 1200 / maxDim;
                w = Math.round(w * scale);
                h = Math.round(h * scale);
            }
        }
        const imgCanvas = document.createElement('canvas');
        imgCanvas.width = w;
        imgCanvas.height = h;
        const imgContext = imgCanvas.getContext('2d', { willReadFrequently: false });
        imgContext.drawImage(img, 0, 0, w, h);
        return imgCanvas;
    };

    // Single-pass thumbnail grayscale check (<1ms, avoids full-res 4MB getImageData main-thread stall)
    const analyzeGrayscale = (index, srcCanvas) => {
        const maxThumb = 220;
        const scale = Math.min(1, maxThumb / Math.max(srcCanvas.width, srcCanvas.height));
        const thumbWidth = Math.max(1, Math.floor(srcCanvas.width * scale));
        const thumbHeight = Math.max(1, Math.floor(srcCanvas.height * scale));

        const thumbCanvas = document.createElement('canvas');
        thumbCanvas.width = thumbWidth;
        thumbCanvas.height = thumbHeight;
        const thumbCtx = thumbCanvas.getContext('2d', { willReadFrequently: true });
        thumbCtx.drawImage(srcCanvas, 0, 0, thumbWidth, thumbHeight);

        const data = thumbCtx.getImageData(0, 0, thumbWidth, thumbHeight).data;
        const pixelCount = thumbWidth * thumbHeight;
        let sumR = 0, sumG = 0, sumB = 0;
        let maxDist = 0;

        for (let i = 0; i < data.length; i += 4) {
            const r = data[i], g = data[i + 1], b = data[i + 2];
            sumR += r; sumG += g; sumB += b;
            const d = Math.max(Math.abs(r - b), Math.abs(r - g), Math.abs(b - g));
            if (d > maxDist) maxDist = d;
        }

        const meanR = sumR / pixelCount;
        const meanG = sumG / pixelCount;
        const meanB = sumB / pixelCount;
        const overallMean = (meanR + meanG + meanB) / 3;
        const biasR = meanR - overallMean;
        const biasG = meanG - overallMean;
        const biasB = meanB - overallMean;

        let sse = 0;
        for (let i = 0; i < data.length; i += 4) {
            const r = data[i], g = data[i + 1], b = data[i + 2];
            const mu = (r + g + b) / 3;
            const dr = r - mu - biasR;
            const dg = g - mu - biasG;
            const db = b - mu - biasB;
            sse += dr * dr + dg * dg + db * db;
        }

        thumbCanvas.width = 0;
        thumbCanvas.height = 0;
        const mse = sse / pixelCount;
        console.log(`[MC] [${index}] Grayscale check: MSE=${mse.toFixed(2)}, maxDist=${maxDist}`);
        return { mse, maxDist };
    };

    // Off-main-thread WebP Blob encoding (5-10x smaller & much faster than synchronous PNG toDataURL)
    const canvasToUploadBlob = (canvas) => new Promise((resolve) => {
        canvas.toBlob((blob) => {
            if (blob && blob.type === 'image/webp') {
                resolve(blob);
            } else {
                canvas.toBlob((jpgBlob) => resolve(jpgBlob || blob), 'image/jpeg', 0.95);
            }
        }, 'image/webp', 0.95);
    });

    const blobToDataURL = (blob) => new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(blob);
    });

    function applyColorizedSource(index, img, savedSrc, newSrc, imgName, isObjectUrl) {
        img.classList.remove('mc-loading');
        if (img.src !== savedSrc) {
            console.log(`[MC] [${index}] Image src changed while request was in progress, invalidating...`);
            if (isObjectUrl) URL.revokeObjectURL(newSrc);
            img.removeAttribute('data-is-processed');
            return;
        }
        const imgClone = img.cloneNode(true);
        img.dataset.isColored = true;
        img.dataset.isProcessed = true;
        imgClone.dataset.isCloned = true;

        if (img._mcObjectUrl) {
            URL.revokeObjectURL(img._mcObjectUrl);
        }
        if (isObjectUrl) {
            img._mcObjectUrl = newSrc;
        }

        img.src = newSrc;
        if (img.dataset?.src) img.dataset.src = '';
        if (img.srcset) img.srcset = '';

        img.parentNode.insertBefore(imgClone, img.nextSibling);

        img.dataset.inView = img.style.display !== 'none';
        imgClone.dataset.inView = imgClone.style.display !== 'none';

        observeImageChanges(img, imgClone);

        console.log(`[MC] [${index}] Processed: ${imgName}`);
        toggleImageVisibility(showOriginal, showColorized);
    }

    function scheduleRetry(index, img, error) {
        img.classList.remove('mc-loading');
        console.log(`[MC] [${index}] Fetch error: ${error}`);
        const tries = (Number(img.dataset.mcTries) || 0) + 1;
        img.dataset.mcTries = tries;
        img.removeAttribute('data-is-processed');
        lastStats.retrying = true;
        if (tries < 4) {
            img.dataset.mcRetryAt = Date.now() + 3000 * tries;
            setTimeout(() => scheduleScan(10), 3000 * tries + 50);
        }
    }

    // ---- API functions and helpers ----
    const isIOS = /iPad|iPhone|iPod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

    async function sendColorizeRequest(index, img, imgName, apiURL, canSendData, srcCanvas, postMeta) {
        const savedSrc = img.src;
        const useBinary = binarySupport.get(apiURL) !== false;
        let uploadBlob = null;

        if (canSendData && srcCanvas) {
            uploadBlob = await canvasToUploadBlob(srcCanvas);
            srcCanvas.width = 0;
            srcCanvas.height = 0;
        }

        const displayPx = Math.round((img.clientWidth || window.innerWidth || 1000) * Math.min(window.devicePixelRatio || 1, 2));
        const maxWidth = postMeta.upscale ? (isIOS ? 1600 : Math.min(2048, Math.max(1600, displayPx))) : 0;

        if (useBinary) {
            try {
                const headers = {
                    'ngrok-skip-browser-warning': '1',
                    'X-MC-Name': encodeURIComponent(imgName),
                    'X-MC-URL': encodeURI(postMeta.imgURL || ''),
                    'X-MC-Width': String(postMeta.imgWidth),
                    'X-MC-Height': String(postMeta.imgHeight),
                    'X-MC-Cache': String(postMeta.cache),
                    'X-MC-Denoise': String(postMeta.denoise),
                    'X-MC-Colorize': String(postMeta.colorize),
                    'X-MC-Upscale': String(postMeta.upscale),
                    'X-MC-Denoise-Sigma': String(postMeta.denoiseSigma),
                    'X-MC-Upscale-Factor': String(postMeta.upscaleFactor),
                    'X-MC-Max-Width': String(maxWidth),
                    'X-MC-Title': encodeURIComponent(postMeta.mangaTitle || ''),
                    'X-MC-Chapter': encodeURIComponent(postMeta.mangaChapter || ''),
                };
                if (uploadBlob) {
                    headers['Content-Type'] = uploadBlob.type || 'application/octet-stream';
                }

                console.log(`[MC] [${index}] Fetching (binary): ${imgName}`);
                const response = await fetch(new URL('colorize-binary', apiURL).toString(), {
                    method: 'POST',
                    headers,
                    body: uploadBlob || undefined,
                });

                if (response.status === 404 || response.status === 405) {
                    // Older remote/Kaggle backend without /colorize-binary: fall back seamlessly
                    binarySupport.set(apiURL, false);
                } else if (response.status === 204) {
                    img.classList.remove('mc-loading');
                    img.dataset.isColored = true;
                    img.dataset.isProcessed = true;
                    console.log(`[MC] [${index}] Skipped by server (already colored): ${imgName}`);
                    return;
                } else if (!response.ok) {
                    throw new Error(await response.text());
                } else {
                    binarySupport.set(apiURL, true);
                    lastStats.retrying = false;
                    const outBlob = await response.blob();
                    // Convert binary WebP blob to data URL locally so strict site CSPs (img-src data:) never block blob: URLs
                    const dataUrl = await blobToDataURL(outBlob);
                    applyColorizedSource(index, img, savedSrc, dataUrl, imgName, false);
                    return;
                }
            } catch (error) {
                if (binarySupport.get(apiURL) !== false) {
                    scheduleRetry(index, img, error);
                    return;
                }
            }
        }

        // Legacy JSON/base64 fallback for older servers
        try {
            const postData = { ...postMeta, maxWidth };
            if (uploadBlob) {
                postData.imgData = await blobToDataURL(uploadBlob);
            } else if (canSendData && srcCanvas) {
                postData.imgData = srcCanvas.toDataURL('image/png');
            }

            console.log(`[MC] [${index}] Fetching (json): ${imgName}`);
            const response = await fetch(new URL('colorize-image-data', apiURL).toString(), {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'ngrok-skip-browser-warning': '1'
                },
                body: JSON.stringify(postData)
            });

            if (!response.ok) {
                throw new Error(await response.text());
            }
            lastStats.retrying = false;
            const json = await response.json();
            if (json.msg) console.log(`[MC] [${index}] Message: ${json.msg}`);
            if (json.colorImgData) {
                applyColorizedSource(index, img, savedSrc, json.colorImgData, imgName, false);
            } else {
                img.classList.remove('mc-loading');
            }
        } catch (error) {
            scheduleRetry(index, img, error);
        }
    }

    const setColoredOrFetch = (index, img, imgName, apiURL, force, srcCanvas, mangaProps) => {
        var canSendData = true;
        try {
            const { mse: grayMse, maxDist: grayDist } = analyzeGrayscale(index, srcCanvas);
            const ct = colorTolerance;
            if (!force && (grayMse >= ct * 10 || (grayMse >= ct && grayDist !== 0))) {
                srcCanvas.width = 0;
                srcCanvas.height = 0;
                img.dataset.isColored = true;
                img.dataset.isProcessed = true;
                console.log(`[MC] [${index}] Already colored: ${imgName}`);
                return 1;
            }
        } catch (eIsColor) {
            canSendData = false;
            if (eIsColor?.name !== 'SecurityError' && !eIsColor.message.startsWith("Failed to execute 'getImageData'") && !eIsColor.message.includes('tainted') && !eIsColor.message.includes('insecure')) {
                console.log(`[MC] [${index}] Colorized context error: ${eIsColor}`);
                return 0;
            }
        }

        const isAnimated = img.src.includes('animation');
        if (force || activeFetches < maxActiveFetches) {
            activeFetches += 1;
            img.dataset.isProcessed = true;
            img.classList.add('mc-loading');
            const postMeta = {
                imgName: imgName,
                imgURL: img.src,
                imgWidth: srcCanvas.width,
                imgHeight: srcCanvas.height,
                cache: cache && !isAnimated,
                denoise: denoise,
                colorize: colorize,
                upscale: upscale && !isAnimated,
                denoiseSigma: Number(denoiseSigma),
                upscaleFactor: Number(upscaleFactor),
                mangaTitle: mangaProps.title,
                mangaChapter: mangaProps.chapter,
            };

            sendColorizeRequest(index, img, imgName, apiURL, canSendData, srcCanvas, postMeta)
                .finally(() => {
                    activeFetches -= 1;
                    img.classList.remove('mc-loading');
                    if (!force) scheduleScan(0);
                });
            return 3;
        } else {
            return 2;
        }
    };

    const colorizeImg = (index, img, apiURL, force, mangaProps) => {
        if (apiURL) try {
            const imageName = mangaProps.altText ? img.alt : '';
            const imgName = imageName || (img.src || img.dataset?.src || '').rsplit('/', 1)[1];
            if (imgName) {
                const srcCanvas = canvasFromImg(img);
                return setColoredOrFetch(index, img, imgName, apiURL, force, srcCanvas, mangaProps);
            }
            return 0;
        } catch (e) {
            console.log(`[MC] [${index}] Colorize image error: ${e}`);
            return 0;
        }
    };

    // ---- Select mode functions ----
    function enterSelectMode() {
        isSelecting = true;

        document.addEventListener('mouseover', highlightImage);
        document.addEventListener('mouseout', removeHighlight);
        document.addEventListener('click', selectImage);
    }

    function isValidImageElement(element) {
        return element.tagName.toLowerCase() === 'img' && !element.dataset.isCloned;
    }

    function highlightImage(event) {
        if (!isSelecting) return;
        const element = event.target;
        if (isValidImageElement(element)) {
            element.classList.add('highlight');
        }
    }

    function removeHighlight(event) {
        if (!isSelecting) return;
        const element = event.target;
        if (isValidImageElement(element)) {
            element.classList.remove('highlight');
        }
    }

    function selectImage(event) {
        if (!isSelecting) return;

        event.preventDefault();
        event.stopPropagation();
        const element = event.target;

        if (isValidImageElement(element)) {
            colorizeSingleImage(element);
            exitSelectMode();
        } else {
            exitSelectMode();
        }
    }

    function exitSelectMode() {
        isSelecting = false;
        removeAllHighlights();
        document.removeEventListener('mouseover', highlightImage);
        document.removeEventListener('mouseout', removeHighlight);
        document.removeEventListener('click', selectImage);

        browser.runtime.sendMessage({ action: "exitSelectMode" });
        console.log('[MC] Exited select mode');
    }

    function removeAllHighlights() {
        const highlightedElements = document.getElementsByClassName('highlight');
        while (highlightedElements.length > 0) {
            highlightedElements[0].classList.remove('highlight');
        }
    }

    function colorizeSingleImage(img) {
        console.log('[MC] Force colorize: ', img.src);

        const imgSrc = img.src;
        const imgs = document.querySelectorAll(`img[src="${imgSrc}"]`);
        imgs.forEach((imgElement) => {
            if (imgElement.dataset.isCloned) {
                imgElement.remove();
            }
            if (imgElement.dataset.isProcessed) {
                imgElement.removeAttribute('data-is-colored');
                console.log('[MC] A colorized image is being re-colorized');
                imgElement.removeAttribute('data-is-processed');
            }
        });

        const site = Object.keys(siteConfigurations).find(site => window.location.hostname.includes(site));
        const config = siteConfigurations[site];
        const title = site ? parseQuery(config.titleQuery) : '';
        const chapter = site ? parseQuery(config.chapterQuery) : '';
        const pageNameFromAltText = site ? config.useAltTextAsImageName : false;

        const mangaProps = { title: title, chapter: chapter, altText: pageNameFromAltText };
        let status = colorizeImg(0, img, apiURL, true, mangaProps);
        console.log('[MC] Force colorization status: ', status);
    }

    // ---- Extension interface functions ----
    let apiCache = { at: 0, url: '' };
    const probe = (url) => fetch(new URL('/', url), { headers: { 'ngrok-skip-browser-warning': '1' }, cache: 'no-store', signal: AbortSignal.timeout(4000) })
        .then(r => r.ok ? r.text() : '').then(t => t.includes('Up and Running')).catch(() => false);
    async function resolveApi(result) {
        const list = (result.profiles || []).map(p => p.url).filter(Boolean);
        if (result.autoServer === false || list.length < 2) return result.apiURL;
        if (Date.now() - apiCache.at < 60000 && apiCache.url) return apiCache.url;
        const start = Math.max(0, list.indexOf(result.apiURL));
        for (const url of [...list.slice(start), ...list.slice(0, start)]) {
            if (await probe(url)) { apiCache = { at: Date.now(), url }; return url; }
        }
        return result.apiURL;
    }
    const siteMatches = (entry) => {
        const [h, ...p] = entry.trim().split('/');
        return !!h && (location.hostname === h || location.hostname.endsWith('.' + h)) && location.pathname.startsWith('/' + p.join('/'));
    };

    function scheduleScan(delayMs = 100) {
        if (scanTimer !== null) return;
        scanTimer = setTimeout(() => {
            scanTimer = null;
            colorizeMangaEventHandler();
        }, delayMs);
    }

    const colorizeMangaEventHandler = async () => {
        try {
            const result = await getSettings();
            if (!(result.websites || '').split(/[\n,\s]+/).some(e => siteMatches(e))) return;
            apiURL = await resolveApi(result);
            if (!apiURL || !siteConfigurations) return;

            maxActiveFetches = Number(result.maxActiveFetches || "3");
            showOriginal = result.showOriginal ?? false;
            showColorized = result.showColorized ?? true;

            cache = result.cache ?? false;
            denoise = result.denoise ?? true;
            colorize = result.colorize ?? true;
            upscale = result.upscale ?? true;
            denoiseSigma = result.denoiseSigma || "25";
            upscaleFactor = "4";

            const storedColorTolerance = result.colorTolerance;
            const storedColorStride = result.colorStride;
            const minImgHeight = Math.min(result.minImgHeight || 200, window.innerHeight / 2);
            const minImgWidth = Math.min(result.minImgWidth || 400, window.innerWidth / 2);

            if (storedColorTolerance > -1) colorTolerance = storedColorTolerance;
            if (storedColorStride > -1) colorStride = storedColorStride;

            const site = Object.keys(siteConfigurations).find(site => window.location.hostname.includes(site));
            const config = siteConfigurations[site];
            const title = site ? parseQuery(config.titleQuery) : '';
            const chapter = site ? parseQuery(config.chapterQuery) : '';
            const pageNameFromAltText = site ? config.useAltTextAsImageName : false;

            toggleImageVisibility(showOriginal, showColorized);

            let total = 0;
            let skipped = 0;
            let colored = 0;
            let failed = 0;
            let awaited = 0;
            let processing = 0;

            const images = document.querySelectorAll('img');
            total = images.length;

            // Closest-ahead first: the page being read, then lookahead pages below it, then any scrolled past
            const order = (img) => {
                const rect = img.getBoundingClientRect();
                return rect.bottom > 0 ? rect.top : 1e9 - rect.top;
            };
            const ordered = [...images].map((img, index) => ({ img, index })).sort((a, b) => order(a.img) - order(b.img));

            // Proactively eager-load chapter images and pre-decode the next 6 lookahead pages
            let predecoded = 0;
            for (const { img } of ordered) {
                if (img.dataset.isCloned || img.dataset.isProcessed) continue;
                if (img.loading === 'lazy') img.loading = 'eager';
                if (img.decoding !== 'async') img.decoding = 'async';
                if (predecoded < 6 && img.src && !decodedImgs.has(img)) {
                    decodedImgs.add(img);
                    if (img.complete && typeof img.decode === 'function') {
                        img.decode().catch(() => {});
                    }
                    predecoded++;
                }
            }

            ordered.forEach(({ img, index }) => {
                if (img.dataset.isCloned) {
                    return;
                } else if (img.dataset.isProcessed && img.dataset.isColored) {
                    colored++;
                } else if (img.dataset.isProcessed && !img.dataset.isColored) {
                    processing++;
                } else if (!img.complete || !img.src || img.naturalWidth === 0) {
                    if (!img.dataset.mcLoadBound) {
                        img.dataset.mcLoadBound = '1';
                        img.addEventListener('load', () => scheduleScan(20), { passive: true, once: true });
                    }
                    total--;
                } else if ((img.width > 0 && img.width < minImgWidth) || (img.height > 0 && img.height < minImgHeight)) {
                    skipped++;
                } else if (Number(img.dataset.mcTries) >= 4) {
                    failed++;
                } else if (Date.now() < Number(img.dataset.mcRetryAt || 0) || activeFetches >= maxActiveFetches) {
                    awaited++;
                } else {
                    const mangaProps = { title: title, chapter: chapter, altText: pageNameFromAltText };
                    let status = colorizeImg(index, img, apiURL, false, mangaProps);
                    switch (status) {
                        case 0: failed++; break;
                        case 1: colored++; break;
                        case 2: awaited++; break;
                        case 3: processing++; break;
                    }
                }
            });

            lastStats = { ...lastStats, processing, colored, awaited, failed, total };
            updateHud(lastStats);
            console.log(`[MC] Report: Processing=${processing} Success=${colored} Skipped=${skipped} Failed=${failed} Awaited=${awaited} Total=${total}`);
        } catch (err) {
            if (err.toString().includes('Extension context invalidated')) {
                console.log('[MC] Extension reloaded, cleaning up old version');
                cleanup();
            } else {
                console.error('[MC] Error: ', err);
            }
        }
    };

    function toggleImageVisibility(showOriginal, showColorized) {
        const coloredImages = document.querySelectorAll('img[data-is-colored="true"][data-in-view="true"]');
        const clonedImages = document.querySelectorAll('img[data-is-cloned="true"][data-in-view="true"]');

        coloredImages.forEach(img => {
            showColorized ? img.classList.remove('isHidden') : img.classList.add('isHidden');
        });

        clonedImages.forEach(img => {
            showOriginal ? img.classList.remove('isHidden') : img.classList.add('isHidden');
        });
    }

    const onMessage = (request, sender, sendResponse) => {
        if (request.action === 'toggleVisibility') {
            console.log('[MC] Image visibility toggled');
            toggleImageVisibility(request.showOriginal, request.showColorized);
        }
        if (request.action === 'runColorizer') {
            console.log('[MC] Running colorizer');
            scheduleScan(0);
        }
        if (request.action === 'startSelectMode') {
            console.log('[MC] Entered select mode');
            enterSelectMode();
        }
        sendResponse({ status: 'done' });
    };
    browser.runtime.onMessage.addListener(onMessage);

    // ---- Observer functions ----
    function observeImageChanges(originalImg, clonedImg) {
        const handleMutation = (mutationsList) => {
            mutationsList.forEach((mutation) => {
                if (mutation.type === 'attributes' && mutation.attributeName === 'style') {
                    clonedImg.style.cssText = originalImg.style.cssText;

                    if (originalImg.style.display !== 'none') {
                        originalImg.dataset.inView = true;
                        clonedImg.dataset.inView = true;
                    } else if (originalImg.style.display === 'none') {
                        originalImg.dataset.inView = false;
                        clonedImg.dataset.inView = false;
                    }
                }

                if (mutation.type === 'attributes' && mutation.attributeName === 'src') {
                    clonedImg.remove();
                    if (originalImg._mcObjectUrl && originalImg.src !== originalImg._mcObjectUrl) {
                        URL.revokeObjectURL(originalImg._mcObjectUrl);
                        originalImg._mcObjectUrl = null;
                    }
                    originalImg.removeAttribute('data-is-processed');
                    originalImg.removeAttribute('data-is-colored');
                    scheduleScan(20);
                }

                if (mutation.type === 'childList') {
                    mutation.removedNodes.forEach((node) => {
                        if (node === originalImg) {
                            clonedImg.remove();
                            if (originalImg._mcObjectUrl) {
                                URL.revokeObjectURL(originalImg._mcObjectUrl);
                                originalImg._mcObjectUrl = null;
                            }
                            imgObserver.disconnect();
                        }
                    });
                }
            });
        };

        const imgObserver = new MutationObserver(handleMutation);
        imgObserver.observe(originalImg, { attributes: true, attributeFilter: ['style', 'src'] });
        imgObserver.observe(originalImg.parentNode, { childList: true });
        originalImg._observer = imgObserver;
    }

    // Throttled passive scroll listener so jumping down a chapter immediately prioritizes the visible page
    const onScroll = () => {
        const now = Date.now();
        if (now - lastScrollScan >= 150) {
            lastScrollScan = now;
            scheduleScan(50);
        }
    };
    window.addEventListener('scroll', onScroll, { passive: true });

    // Debounced MutationObserver that ignores our own cloned image and HUD insertions
    const observer = new MutationObserver((mutations) => {
        const relevant = mutations.some(m =>
            [...m.addedNodes].some(n => n.nodeType === 1 && n.id !== 'mc-hud' && !(n.tagName === 'IMG' && n.dataset?.isCloned))
        );
        if (relevant) scheduleScan(100);
    });
    if (document.body) {
        observer.observe(document.body, { subtree: true, childList: true });
    }

    function cleanup() {
        clearTimeout(scanTimer);
        clearTimeout(hudHideTimer);
        observer.disconnect();
        window.removeEventListener('scroll', onScroll);
        try { browser.storage.onChanged.removeListener(onStorageChanged); } catch {}
        try { browser.runtime.onMessage.removeListener(onMessage); } catch {}
        if (hudEl) hudEl.remove();
        window.__mcActiveInstance = undefined;
        window.injectedMC = undefined;
    }
    window.__mcCleanup = cleanup;

    scheduleScan(0);
})();

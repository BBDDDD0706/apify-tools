// Website Screenshot Pro — Apify Actor.
// Captures user-supplied URLs only (no crawling, no data extraction). Charges one
// "screenshot" event per successful capture (pay-per-event); failures are free.
import { Actor, log } from 'apify';
import { chromium, devices } from 'playwright';

const COOKIE_SELECTORS = [
    '#onetrust-banner-sdk', '#onetrust-consent-sdk', '#CybotCookiebotDialog', '#cookie-banner',
    '#cookieConsent', '#cookie-consent', '.cookie-banner', '.cookie-consent', '.cc-window',
    '.cky-consent-container', '#usercentrics-root', '.qc-cmp2-container', '#didomi-host',
    '[aria-label*="cookie" i][role="dialog"]', '[id*="cookie-notice" i]', '[class*="CookieBanner" i]',
];

const DEVICES = {
    mobile: devices['iPhone 13'],
    tablet: devices['iPad (gen 7)'],
};

function normalizeUrl(raw) {
    const s = String(raw || '').trim();
    if (!s) return null;
    const withProto = /^https?:\/\//i.test(s) ? s : `https://${s}`;
    try {
        const u = new URL(withProto);
        if (!['http:', 'https:'].includes(u.protocol)) return null;
        return u.href;
    } catch {
        return null;
    }
}

function keyFor(url, index, ext) {
    const slug = url.replace(/^https?:\/\//, '').replace(/[^a-zA-Z0-9]+/g, '-').slice(0, 80).replace(/-+$/, '');
    return `${String(index + 1).padStart(4, '0')}-${slug || 'page'}.${ext}`;
}

async function autoScroll(page, timeoutMs) {
    await page.evaluate(async (limit) => {
        const start = Date.now();
        await new Promise((resolve) => {
            let last = -1;
            const timer = setInterval(() => {
                window.scrollBy(0, Math.max(400, window.innerHeight * 0.8));
                const y = window.scrollY + window.innerHeight;
                const h = document.documentElement.scrollHeight;
                if (y >= h - 2 || y === last || Date.now() - start > limit) {
                    clearInterval(timer);
                    resolve();
                }
                last = y;
            }, 150);
        });
        window.scrollTo(0, 0);
    }, timeoutMs);
}

await Actor.init();

const input = (await Actor.getInput()) ?? {};
const {
    urls = [],
    device = 'desktop',
    width = 1440,
    height = 900,
    fullPage = true,
    format = 'png',
    quality = 80,
    selector = '',
    hideSelectors = [],
    hideCookieBanners = true,
    scrollToLoad = true,
    delaySecs = 1,
    darkMode = false,
    timeoutSecs = 45,
    maxConcurrency = 4,
    proxyConfiguration,
} = input;

const targets = [...new Set(urls.map((u) => (typeof u === 'string' ? u : u?.url)).map(normalizeUrl).filter(Boolean))];
if (!targets.length) {
    await Actor.fail('No valid URLs in input. Add at least one http(s) URL to "urls".');
}

const proxy = proxyConfiguration ? await Actor.createProxyConfiguration(proxyConfiguration) : undefined;
const proxyUrl = proxy ? await proxy.newUrl() : undefined;

const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
    ...(proxyUrl ? { proxy: { server: proxyUrl } } : {}),
});

const store = await Actor.openKeyValueStore();
const storeId = store.id;
const ext = format === 'jpeg' ? 'jpg' : format;
const contentType = { png: 'image/png', jpg: 'image/jpeg', pdf: 'application/pdf' }[ext];
const hideList = [...(hideCookieBanners ? COOKIE_SELECTORS : []), ...hideSelectors].filter(Boolean);

let ok = 0;
let failed = 0;
let stopped = false;

async function capture(url, index) {
    const contextOptions = device === 'desktop'
        ? { viewport: { width, height } }
        : { ...DEVICES[device] };
    const context = await browser.newContext({
        ...contextOptions,
        colorScheme: darkMode ? 'dark' : 'light',
        ignoreHTTPSErrors: true,
    });
    const page = await context.newPage();
    const result = { url, format, status: null, screenshotUrl: null, key: null, width: null, height: null, error: null };
    try {
        const resp = await page.goto(url, { waitUntil: 'load', timeout: timeoutSecs * 1000 });
        result.status = resp?.status() ?? null;
        await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
        if (hideList.length) {
            await page.addStyleTag({ content: `${hideList.join(',')}{display:none !important;visibility:hidden !important;}` }).catch(() => {});
        }
        if (scrollToLoad && format !== 'pdf') await autoScroll(page, 15000).catch(() => {});
        if (delaySecs > 0) await page.waitForTimeout(delaySecs * 1000);

        let buffer;
        if (format === 'pdf') {
            await page.emulateMedia({ media: 'screen' });
            buffer = await page.pdf({ format: 'A4', printBackground: true });
        } else {
            const opts = { type: format, ...(format === 'jpeg' ? { quality } : {}) };
            if (selector) {
                const el = page.locator(selector).first();
                await el.waitFor({ state: 'visible', timeout: 10000 });
                buffer = await el.screenshot(opts);
                const box = await el.boundingBox();
                if (box) { result.width = Math.round(box.width); result.height = Math.round(box.height); }
            } else {
                buffer = await page.screenshot({ ...opts, fullPage });
            }
        }
        if (!selector || format === 'pdf') {
            const dims = await page.evaluate(() => ({ w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight }));
            result.width = dims.w;
            result.height = fullPage || format === 'pdf' ? dims.h : page.viewportSize()?.height ?? null;
        }

        const key = keyFor(url, index, ext);
        await store.setValue(key, buffer, { contentType });
        result.key = key;
        result.screenshotUrl = `https://api.apify.com/v2/key-value-stores/${storeId}/records/${encodeURIComponent(key)}`;

        const charge = await Actor.charge({ eventName: 'screenshot' });
        if (charge?.eventChargeLimitReached) stopped = true;
        ok += 1;
    } catch (err) {
        failed += 1;
        result.error = String(err?.message || err).split('\n')[0].slice(0, 300);
        log.warning(`Failed ${url}: ${result.error}`);
    } finally {
        await context.close().catch(() => {});
    }
    await Actor.pushData(result);
}

let next = 0;
async function worker() {
    while (!stopped) {
        const i = next++;
        if (i >= targets.length) return;
        await capture(targets[i], i);
    }
}
await Promise.all(Array.from({ length: Math.min(maxConcurrency, targets.length) }, worker));
await browser.close();

if (stopped) log.info('Stopped early: the spending limit you set for this run was reached.');
log.info(`Done. ${ok} captured, ${failed} failed.`);
await Actor.exit(`${ok} screenshots, ${failed} failed`);

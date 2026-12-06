// Bulk Lighthouse Audit — Apify Actor.
// Runs Google Lighthouse (Apache-2.0) on user-supplied URLs only: one page load per
// audit, no crawling, no data extraction. Charges one "audit" event per successful
// audit (pay-per-event); failed audits are free.
import { Actor, log } from 'apify';
import { chromium } from 'playwright';
import lighthouse from 'lighthouse';
import desktopConfig from 'lighthouse/core/config/desktop-config.js';

const ALL_CATEGORIES = ['performance', 'seo', 'accessibility', 'best-practices'];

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

function keyFor(url, index, device, ext) {
    const slug = url.replace(/^https?:\/\//, '').replace(/[^a-zA-Z0-9]+/g, '-').slice(0, 70).replace(/-+$/, '');
    return `${String(index + 1).padStart(4, '0')}-${device}-${slug || 'page'}.${ext}`;
}

const score = (c) => (c && typeof c.score === 'number' ? Math.round(c.score * 100) : null);
const num = (a) => (a && typeof a.numericValue === 'number' ? Math.round(a.numericValue) : null);

function withTimeout(promise, ms) {
    let t;
    return Promise.race([
        promise,
        new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`Audit timed out after ${ms / 1000}s`)), ms); }),
    ]).finally(() => clearTimeout(t));
}

await Actor.init();

const input = (await Actor.getInput()) ?? {};
const {
    urls = [],
    device = 'mobile',
    categories = ALL_CATEGORIES,
    maxIssues = 10,
    saveHtmlReport = true,
    saveJsonReport = false,
    timeoutSecs = 180,
} = input;

const list = (Array.isArray(urls) ? urls : [urls])
    .map((u) => (typeof u === 'object' && u ? u.url : u))
    .map(normalizeUrl);
const bad = list.filter((u) => !u).length;
const targets = [...new Set(list.filter(Boolean))];
if (bad) log.warning(`Skipped ${bad} invalid URL(s).`);
if (!targets.length) {
    await Actor.fail('No valid URLs. Add at least one http(s) URL to "urls".');
}
const cats = (Array.isArray(categories) && categories.length ? categories : ALL_CATEGORIES)
    .filter((c) => ALL_CATEGORIES.includes(c));
const devicesToRun = device === 'both' ? ['mobile', 'desktop'] : [device === 'desktop' ? 'desktop' : 'mobile'];

const store = await Actor.openKeyValueStore();
const storeId = store.id;
let port = 9222 + Math.floor(Math.random() * 500);
async function launch() {
    port += 1;
    return chromium.launch({
        headless: true,
        args: [`--remote-debugging-port=${port}`, '--no-sandbox', '--disable-dev-shm-usage'],
    });
}

log.info(`Auditing ${targets.length} URL(s) on ${devicesToRun.join(' + ')} — categories: ${cats.join(', ')}`);

let stopped = false;
let ok = 0;
let failed = 0;
let index = 0;

for (const url of targets) {
    for (const dev of devicesToRun) {
        if (stopped) break;
        const i = index++;
        const row = { url, device: dev, status: 'failed' };
        // Fresh browser per audit: a timed-out audit is killed with its browser and cannot overlap the next one.
        let browser = null;
        try {
            browser = await launch();
            const flags = { port, output: ['json', 'html'], logLevel: 'error', onlyCategories: cats, maxWaitForLoad: 45000 };
            const config = dev === 'desktop' ? desktopConfig : undefined;
            const result = await withTimeout(lighthouse(url, flags, config), timeoutSecs * 1000);
            const lhr = result?.lhr;
            if (!lhr) throw new Error('Lighthouse returned no result');
            if (lhr.runtimeError) throw new Error(`${lhr.runtimeError.code}: ${lhr.runtimeError.message}`);
            const c = lhr.categories;
            const a = lhr.audits;
            const used = new Set(Object.values(c).flatMap((cat) => cat.auditRefs.map((r) => r.id)));
            const issues = Object.values(a)
                .filter((x) => used.has(x.id) && typeof x.score === 'number' && x.score < 0.9
                    && !['informative', 'notApplicable', 'manual'].includes(x.scoreDisplayMode))
                .sort((x, y) => x.score - y.score || (y.metricSavings?.LCP ?? 0) - (x.metricSavings?.LCP ?? 0))
                .slice(0, maxIssues);
            Object.assign(row, {
                finalUrl: lhr.finalDisplayedUrl || lhr.mainDocumentUrl || url,
                performance: score(c.performance),
                seo: score(c.seo),
                accessibility: score(c.accessibility),
                bestPractices: score(c['best-practices']),
                lcpMs: num(a['largest-contentful-paint']),
                cls: a['cumulative-layout-shift']?.numericValue != null ? Number(a['cumulative-layout-shift'].numericValue.toFixed(3)) : null,
                tbtMs: num(a['total-blocking-time']),
                fcpMs: num(a['first-contentful-paint']),
                speedIndexMs: num(a['speed-index']),
                ttiMs: num(a.interactive),
                topIssues: issues.map((x) => `${x.title}${x.displayValue ? ` (${x.displayValue})` : ''}`),
                issues: issues.map((x) => ({ id: x.id, title: x.title, score: x.score, displayValue: x.displayValue ?? null })),
                lighthouseVersion: lhr.lighthouseVersion,
                fetchTime: lhr.fetchTime,
                status: 'ok',
            });
            const [json, html] = Array.isArray(result.report) ? result.report : [result.report, null];
            if (saveHtmlReport && html) {
                const key = keyFor(url, i, dev, 'html');
                await store.setValue(key, html, { contentType: 'text/html; charset=utf-8' });
                row.reportUrl = `https://api.apify.com/v2/key-value-stores/${storeId}/records/${key}`;
            }
            if (saveJsonReport && json) {
                const key = keyFor(url, i, dev, 'json');
                await store.setValue(key, json, { contentType: 'application/json; charset=utf-8' });
                row.jsonReportUrl = `https://api.apify.com/v2/key-value-stores/${storeId}/records/${key}`;
            }
            ok++;
            const charge = await Actor.charge({ eventName: 'audit' });
            if (charge?.eventChargeLimitReached) {
                stopped = true;
                log.warning('Maximum charge for this run reached — stopping.');
            }
        } catch (err) {
            failed++;
            row.error = String(err?.message || err).slice(0, 500);
            log.warning(`Failed ${url} (${dev}): ${row.error}`);
        } finally {
            await browser?.close().catch(() => {});
        }
        await Actor.pushData(row);
        log.info(`[${index}/${targets.length * devicesToRun.length}] ${url} (${dev}) → ${row.status}${row.performance != null ? ` perf ${row.performance}` : ''}`);
    }
}

await Actor.setStatusMessage(`Done: ${ok} audited, ${failed} failed${stopped ? ' (stopped at max charge)' : ''}.`, { isStatusMessageTerminal: true });
await Actor.exit();

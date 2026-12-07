// Document to Text (PDF & Image OCR) — Apify Actor.
// Processes only files the user links to. No crawling, no third-party APIs: the PDF text layer is
// read with Poppler (pdftotext) and scanned pages / images are OCRed locally with Tesseract 5.
// Pay-per-event: "text-page" for a page with text read from the text layer, "ocr-page" for an OCRed
// page. A page is charged only after its text exists; failed and empty pages are never charged.
import { Actor, log } from 'apify';
import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdtemp, open, readFile, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import dns from 'node:dns/promises';
import net from 'node:net';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { imageSize } from 'image-size';

export const LANGS = ['eng', 'kor', 'jpn', 'chi_sim', 'chi_tra', 'deu', 'fra', 'spa', 'por', 'ita', 'nld', 'pol', 'rus', 'ukr', 'tur', 'vie', 'ind', 'ara', 'hin'];
const MAX_BYTES = 100 * 1024 * 1024;
const MAX_PIXELS = 60e6;      // reject images above 60 megapixels
const MAX_RENDER_PX = 5000;   // long side of a rendered PDF page
const MAX_ITEM_PAGES_BYTES = 4e6;

export function run(cmd, args, { timeoutMs = 120000 } = {}) {
    return new Promise((resolve, reject) => {
        const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
        const out = [];
        let err = '';
        child.stdout.on('data', (d) => out.push(d));
        child.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
        const t = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`${cmd} timed out`)); }, timeoutMs);
        child.on('error', (e) => { clearTimeout(t); reject(e); });
        child.on('exit', (code) => {
            clearTimeout(t);
            if (code === 0) resolve(Buffer.concat(out));
            else reject(new Error(`${cmd} failed: ${err.trim().split('\n').pop() || code}`));
        });
    });
}

export function detectType(h) {
    const s = (a, b) => h.subarray(a, b).toString('latin1');
    if (s(0, 5) === '%PDF-') return 'pdf';
    if (h[0] === 0x89 && s(1, 4) === 'PNG') return 'png';
    if (h[0] === 0xff && h[1] === 0xd8) return 'jpg';
    if (s(0, 4) === 'II*\0' || s(0, 4) === 'MM\0*') return 'tiff';
    if (s(0, 4) === 'RIFF' && s(8, 12) === 'WEBP') return 'webp';
    if (s(0, 3) === 'GIF') return 'gif';
    if (s(0, 2) === 'BM') return 'bmp';
    return null;
}

// Tesseract: txt + tsv. Multi-page TIFF yields one form feed per page → pageCount.
export async function ocrImage(imgPath, langs, psm) {
    const base = imgPath.replace(/\.[a-z]+$/i, '') + '-ocr';
    await run('tesseract', [imgPath, base, '-l', langs.join('+'), '--psm', String(psm), 'txt', 'tsv'], { timeoutMs: 300000 });
    const raw = await readFile(`${base}.txt`, 'utf8');
    const pageCount = (raw.replace(/\s+$/, '').match(/\f/g) || []).length + 1; // tesseract puts \f between pages
    const tsv = await readFile(`${base}.tsv`, 'utf8');
    const confs = tsv.split('\n').slice(1).map((l) => l.split('\t')).filter((c) => c.length >= 12 && c[11].trim() && Number(c[10]) >= 0).map((c) => Number(c[10]));
    const confidence = confs.length ? Math.round(confs.reduce((a, b) => a + b, 0) / confs.length) : null;
    return { text: raw.replace(/\f/g, '\n\n').trim(), confidence, pageCount };
}

export async function pdfInfo(pdf, page) {
    const args = page ? ['-f', String(page), '-l', String(page), pdf] : [pdf];
    return (await run('pdfinfo', args, { timeoutMs: 30000 })).toString();
}
export async function pdfPageCount(pdf) {
    const m = (await pdfInfo(pdf)).match(/^Pages:\s+(\d+)/m);
    if (!m) throw new Error('Could not read the PDF (damaged or password-protected?)');
    return Number(m[1]);
}
// Lower the DPI for huge pages so the rendered image stays ≤ MAX_RENDER_PX on its long side.
export async function safeDpi(pdf, page, dpi) {
    const m = (await pdfInfo(pdf, page)).match(/Page\s+\d+\s+size:\s+([\d.]+)\s+x\s+([\d.]+)\s+pts/);
    if (!m) return dpi;
    const longIn = Math.max(Number(m[1]), Number(m[2])) / 72;
    return Math.max(50, Math.min(dpi, Math.floor(MAX_RENDER_PX / longIn)));
}
export async function pdfPageText(pdf, n, layout) {
    const args = ['-f', String(n), '-l', String(n), '-enc', 'UTF-8'];
    if (layout) args.push('-layout');
    return (await run('pdftotext', [...args, pdf, '-'], { timeoutMs: 60000 })).toString('utf8').replace(/\f/g, '').trimEnd();
}

// Runs fn over items with limited parallelism; never rejects (fn must handle its own errors).
async function pool(items, size, fn) {
    const out = new Array(items.length);
    let i = 0;
    await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
        while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
    }));
    return out;
}

// ---- SSRF guard: public http(s) only, every redirect hop re-checked ----
const blocked = new net.BlockList();
for (const [a, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]]) blocked.addSubnet(a, p, 'ipv4');
for (const [a, p] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) blocked.addSubnet(a, p, 'ipv6');
export async function assertPublicUrl(u, allowPrivate = false) {
    const url = new URL(u);
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Only http(s) links are supported');
    if (url.port && !['80', '443'].includes(url.port) && !allowPrivate) throw new Error('Only ports 80 and 443 are allowed');
    if (allowPrivate) return url;
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const addrs = net.isIP(host) ? [{ address: host, family: net.isIP(host) }] : await dns.lookup(host, { all: true });
    for (const a of addrs) {
        const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(a.address); // IPv4-mapped IPv6
        const [ip, fam] = m ? [m[1], 'ipv4'] : [a.address, a.family === 6 ? 'ipv6' : 'ipv4'];
        if (blocked.check(ip, fam)) throw new Error('Links to private or local network addresses are not allowed');
    }
    return url;
}

// Stream the file to disk with a size cap; return path and detected type.
export async function download(src, dir, { allowPrivate = false } = {}) {
    let url = src;
    let res;
    for (let hop = 0; hop < 6; hop++) {
        await assertPublicUrl(url, allowPrivate);
        res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(120000), headers: { 'user-agent': 'Mozilla/5.0 (compatible; document-ocr-actor/0.2)' } });
        if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
            url = new URL(res.headers.get('location'), url).href;
            res.body?.cancel().catch(() => {});
            continue;
        }
        break;
    }
    if (res.status >= 300 && res.status < 400) throw new Error('Too many redirects');
    if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
    if (Number(res.headers.get('content-length') || 0) > MAX_BYTES) throw new Error('File is larger than 100 MB');
    const file = path.join(dir, 'in.bin');
    let total = 0;
    const counter = async function* (src) {
        for await (const c of src) {
            total += c.length;
            if (total > MAX_BYTES) throw new Error('File is larger than 100 MB');
            yield c;
        }
    };
    await pipeline(Readable.fromWeb(res.body), counter, createWriteStream(file));
    const fh = await open(file, 'r');
    const head = Buffer.alloc(4096);
    await fh.read(head, 0, 4096, 0);
    await fh.close();
    const type = detectType(head);
    if (!type) throw new Error('Unsupported file type (not a PDF or image). For Dropbox add ?dl=1; for Google Drive use https://drive.google.com/uc?export=download&id=FILE_ID');
    return { file, type, head };
}

export function cleanText(s) {
    return s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

// Process one downloaded file. charge(event, count) → false once the spending limit is reached.
export async function processFile({ file, type, head }, dir, opts, charge) {
    const pages = [];
    if (type === 'pdf') {
        const total = await pdfPageCount(file);
        const n = Math.min(total, opts.maxPagesPerFile);
        let stopped = false;
        const res = await pool(Array.from({ length: n }, (_, k) => k + 1), opts.concurrency, async (p) => {
            if (stopped) return null;
            try {
                let text = '';
                if (opts.ocrMode !== 'always') text = await pdfPageText(file, p, opts.keepLayout);
                const hasText = text.replace(/\s/g, '').length >= opts.minTextChars;
                if (hasText || opts.ocrMode === 'never') {
                    if (!hasText) return { page: p, method: 'empty', confidence: null, text: cleanText(text) }; // free
                    if (!(await charge('text-page', 1))) { stopped = true; return null; }
                    return { page: p, method: 'text-layer', confidence: null, text: cleanText(text) };
                }
                const prefix = path.join(dir, `p${p}`);
                const dpi = await safeDpi(file, p, opts.dpi);
                await run('pdftoppm', ['-f', String(p), '-l', String(p), '-r', String(dpi), '-gray', '-png', '-singlefile', file, prefix], { timeoutMs: 180000 });
                const o = await ocrImage(`${prefix}.png`, opts.languages, opts.psm);
                await rm(`${prefix}.png`, { force: true });
                if (!o.text) return { page: p, method: 'ocr', confidence: o.confidence, text: '' }; // nothing found: free
                if (!(await charge('ocr-page', 1))) { stopped = true; return null; }
                return { page: p, method: 'ocr', confidence: o.confidence, text: cleanText(o.text) };
            } catch (e) {
                return { page: p, method: 'failed', confidence: null, text: '', error: e.message }; // free
            }
        });
        pages.push(...res.filter(Boolean));
        return { fileType: 'pdf', totalPages: total, truncated: total > n || stopped, pages };
    }
    const dim = (() => { try { return imageSize(head); } catch { return null; } })();
    if (dim && dim.width * dim.height > MAX_PIXELS) throw new Error(`Image is too large (${dim.width}x${dim.height}); max 60 megapixels`);
    const img = path.join(dir, `in.${type}`);
    await rm(img, { force: true });
    await rename(file, img);
    const o = await ocrImage(img, opts.languages, opts.psm);
    if (o.text && !(await charge('ocr-page', o.pageCount))) return { fileType: type, totalPages: o.pageCount, truncated: true, pages: [] };
    pages.push({ page: 1, method: 'ocr', confidence: o.confidence, text: cleanText(o.text), imagePages: o.pageCount });
    return { fileType: type, totalPages: o.pageCount, truncated: false, pages };
}

function keyFor(url, i) {
    let last = 'file';
    try { last = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() || 'file'); } catch {}
    return `${String(i + 1).padStart(4, '0')}-${last.replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 60)}.txt`;
}

async function main() {
    await Actor.init();
    const input = (await Actor.getInput()) || {};
    const sources = [...new Set((input.fileUrls || []).map((u) => String(u || '').trim()).filter((u) => /^https?:\/\//i.test(u)))].slice(0, 500);
    if (!sources.length) { await Actor.fail('Add at least one file URL (http or https).'); return; }
    const languages = (input.languages && input.languages.length ? input.languages : ['eng']).filter((l) => LANGS.includes(l)).slice(0, 4);
    const mem = Actor.getEnv().memoryMbytes || 2048;
    const opts = {
        languages: languages.length ? languages : ['eng'],
        ocrMode: ['auto', 'always', 'never'].includes(input.ocrMode) ? input.ocrMode : 'auto',
        maxPagesPerFile: Math.max(1, Math.min(500, Number(input.maxPagesPerFile) || 200)),
        dpi: Math.max(150, Math.min(400, Number(input.dpi) || 300)),
        psm: [3, 4, 6, 11].includes(Number(input.pageSegmentation)) ? Number(input.pageSegmentation) : 3,
        keepLayout: input.keepLayout === true,
        minTextChars: 25,
        concurrency: Math.max(1, Math.min(4, Math.floor(mem / 1024))),
    };
    const allowPrivate = process.env.DOC_OCR_ALLOW_PRIVATE === '1' && !Actor.isAtHome(); // local tests only
    const store = await Actor.openKeyValueStore();
    let limitHit = false;
    const charge = async (eventName, count) => {
        if (limitHit) return false;
        const r = await Actor.charge({ eventName, count });
        if (r && r.eventChargeLimitReached) limitHit = true;
        return true;
    };
    log.info(`Processing ${sources.length} file(s), languages: ${opts.languages.join('+')}, OCR mode: ${opts.ocrMode}, parallel pages: ${opts.concurrency}`);
    for (let i = 0; i < sources.length; i++) {
        const source = sources[i];
        if (limitHit) { await Actor.pushData({ source, status: 'skipped', error: 'Spending limit reached' }); continue; }
        const dir = await mkdtemp(path.join(tmpdir(), 'doc-'));
        try {
            const dl = await download(source, dir, { allowPrivate });
            const r = await processFile(dl, dir, opts, charge);
            const ok = r.pages.filter((p) => p.method !== 'failed');
            const text = ok.map((p) => (r.pages.length > 1 ? `--- Page ${p.page} ---\n` : '') + p.text).join('\n\n');
            const key = keyFor(source, i);
            await store.setValue(key, text, { contentType: 'text/plain; charset=utf-8' });
            const ocrPages = r.pages.filter((p) => p.method === 'ocr');
            const confs = ocrPages.map((p) => p.confidence).filter((c) => c != null);
            let pages = input.includePages === false ? undefined : r.pages;
            let pagesOmitted = false;
            if (pages && Buffer.byteLength(JSON.stringify(pages)) > MAX_ITEM_PAGES_BYTES) { pages = undefined; pagesOmitted = true; }
            await Actor.pushData({
                source,
                status: r.pages.some((p) => p.method === 'failed') ? 'partial' : 'ok',
                fileType: r.fileType,
                totalPages: r.totalPages,
                pagesProcessed: r.pages.length,
                ocrPages: ocrPages.length,
                textLayerPages: r.pages.filter((p) => p.method === 'text-layer').length,
                failedPages: r.pages.filter((p) => p.method === 'failed').map((p) => ({ page: p.page, error: p.error })),
                avgOcrConfidence: confs.length ? Math.round(confs.reduce((a, b) => a + b, 0) / confs.length) : null,
                truncated: r.truncated,
                characters: text.length,
                text: text.length > 100000 ? text.slice(0, 100000) + '\n[...truncated, see textFileUrl]' : text,
                textFileUrl: store.getPublicUrl(key),
                pages,
                pagesOmitted,
            });
            log.info(`${source}: ${r.pages.length} page(s), ${ocrPages.length} OCR`);
        } catch (e) {
            log.warning(`${source}: ${e.message}`);
            await Actor.pushData({ source, status: 'failed', error: e.message });
        } finally {
            await rm(dir, { recursive: true, force: true }).catch(() => {});
        }
    }
    await Actor.exit();
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) main();

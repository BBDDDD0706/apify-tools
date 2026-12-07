// Document to Text (PDF & Image OCR) — Apify Actor.
// Processes only files the user links to. No crawling, no third-party APIs: the PDF text layer is
// read with Poppler (pdftotext) and scanned pages / images are OCRed locally with Tesseract 5.
// Pay-per-event: "text-page" for a page read from the text layer, "ocr-page" for an OCRed page.
// Failed files and pages are never charged.
import { Actor, log } from 'apify';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir, availableParallelism } from 'node:os';
import path from 'node:path';

export const LANGS = ['eng', 'kor', 'jpn', 'chi_sim', 'chi_tra', 'deu', 'fra', 'spa', 'por', 'ita', 'nld', 'pol', 'rus', 'ukr', 'tur', 'vie', 'ind', 'ara', 'hin'];
const MAX_BYTES = 100 * 1024 * 1024;

export function run(cmd, args, { timeoutMs = 120000, input } = {}) {
    return new Promise((resolve, reject) => {
        const child = spawn(cmd, args, { stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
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
        if (input) child.stdin.end(input);
    });
}

export function detectType(buf) {
    const h = buf.subarray(0, 12);
    if (h.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
    if (h[0] === 0x89 && h.subarray(1, 4).toString('latin1') === 'PNG') return 'png';
    if (h[0] === 0xff && h[1] === 0xd8) return 'jpg';
    if (h.subarray(0, 4).toString('latin1') === 'II*\0' || h.subarray(0, 4).toString('latin1') === 'MM\0*') return 'tiff';
    if (h.subarray(0, 4).toString('latin1') === 'RIFF' && h.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
    if (h.subarray(0, 3).toString('latin1') === 'GIF') return 'gif';
    if (h.subarray(0, 2).toString('latin1') === 'BM') return 'bmp';
    return null;
}

// Tesseract: write txt + tsv, return text and mean word confidence.
export async function ocrImage(imgPath, langs, psm) {
    const base = imgPath.replace(/\.[a-z]+$/i, '') + '-ocr';
    await run('tesseract', [imgPath, base, '-l', langs.join('+'), '--psm', String(psm), 'txt', 'tsv'], { timeoutMs: 180000 });
    const text = (await readFile(`${base}.txt`, 'utf8')).replace(/\f/g, '').trim();
    const tsv = await readFile(`${base}.tsv`, 'utf8');
    const confs = tsv.split('\n').slice(1).map((l) => l.split('\t')).filter((c) => c.length >= 12 && c[11].trim() && Number(c[10]) >= 0).map((c) => Number(c[10]));
    const confidence = confs.length ? Math.round(confs.reduce((a, b) => a + b, 0) / confs.length) : null;
    return { text, confidence };
}

export async function pdfPageCount(pdf) {
    const info = (await run('pdfinfo', [pdf], { timeoutMs: 30000 })).toString();
    const m = info.match(/^Pages:\s+(\d+)/m);
    if (!m) throw new Error('Could not read the PDF page count');
    return Number(m[1]);
}

export async function pdfPageText(pdf, n, layout) {
    const args = ['-f', String(n), '-l', String(n), '-enc', 'UTF-8'];
    if (layout) args.push('-layout');
    return (await run('pdftotext', [...args, pdf, '-'], { timeoutMs: 60000 })).toString('utf8').replace(/\f/g, '').trimEnd();
}

async function pool(items, size, fn) {
    const out = new Array(items.length);
    let i = 0;
    await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
        while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
    }));
    return out;
}

async function download(url) {
    const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(120000), headers: { 'user-agent': 'Mozilla/5.0 (compatible; document-ocr-actor/0.1)' } });
    if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
    const len = Number(res.headers.get('content-length') || 0);
    if (len > MAX_BYTES) throw new Error('File is larger than 100 MB');
    const chunks = [];
    let total = 0;
    for await (const c of res.body) {
        total += c.length;
        if (total > MAX_BYTES) throw new Error('File is larger than 100 MB');
        chunks.push(c);
    }
    return Buffer.concat(chunks);
}

export function cleanText(s) {
    return s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

// Process one file. charge(event) returns false when the user's spending limit is reached.
export async function processFile(source, buf, opts, charge) {
    const type = detectType(buf);
    if (!type) throw new Error('Unsupported file type. Use PDF, PNG, JPG, TIFF, WEBP, GIF or BMP.');
    const dir = await mkdtemp(path.join(tmpdir(), 'doc-'));
    try {
        const file = path.join(dir, `in.${type}`);
        await writeFile(file, buf);
        const pages = [];
        let stopped = false;
        if (type === 'pdf') {
            const total = await pdfPageCount(file);
            const n = Math.min(total, opts.maxPagesPerFile);
            const nums = Array.from({ length: n }, (_, k) => k + 1);
            const res = await pool(nums, opts.concurrency, async (p) => {
                if (stopped) return null;
                let text = '';
                if (opts.ocrMode !== 'always') text = await pdfPageText(file, p, opts.keepLayout).catch(() => '');
                const hasText = text.replace(/\s/g, '').length >= opts.minTextChars;
                if (hasText || opts.ocrMode === 'never') {
                    if (!(await charge('text-page'))) { stopped = true; return null; }
                    return { page: p, method: hasText ? 'text-layer' : 'empty', confidence: null, text: cleanText(text) };
                }
                const prefix = path.join(dir, `p${p}`);
                await run('pdftoppm', ['-f', String(p), '-l', String(p), '-r', String(opts.dpi), '-gray', '-png', '-singlefile', file, prefix], { timeoutMs: 120000 });
                const o = await ocrImage(`${prefix}.png`, opts.languages, opts.psm);
                await rm(`${prefix}.png`, { force: true });
                if (!(await charge('ocr-page'))) { stopped = true; return null; }
                return { page: p, method: 'ocr', confidence: o.confidence, text: cleanText(o.text) };
            });
            pages.push(...res.filter(Boolean));
            return { fileType: 'pdf', totalPages: total, truncated: total > n || stopped, pages };
        }
        const o = await ocrImage(file, opts.languages, opts.psm);
        if (!(await charge('ocr-page'))) return { fileType: type, totalPages: 1, truncated: true, pages: [] };
        pages.push({ page: 1, method: 'ocr', confidence: o.confidence, text: cleanText(o.text) });
        return { fileType: type, totalPages: 1, truncated: false, pages };
    } finally {
        await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
}

function keyFor(url, i) {
    const slug = String(url).replace(/^https?:\/\//, '').replace(/[^a-zA-Z0-9]+/g, '-').slice(0, 60).replace(/-+$/, '');
    return `${String(i + 1).padStart(4, '0')}-${slug || 'file'}.txt`;
}

async function main() {
    await Actor.init();
    const input = (await Actor.getInput()) || {};
    const sources = [...new Set((input.fileUrls || []).map((u) => String(u || '').trim()).filter((u) => /^https?:\/\//i.test(u)))];
    if (!sources.length) throw new Error('Add at least one file URL (http or https).');
    const languages = (input.languages && input.languages.length ? input.languages : ['eng']).filter((l) => LANGS.includes(l)).slice(0, 4);
    const opts = {
        languages: languages.length ? languages : ['eng'],
        ocrMode: ['auto', 'always', 'never'].includes(input.ocrMode) ? input.ocrMode : 'auto',
        maxPagesPerFile: Math.max(1, Math.min(2000, Number(input.maxPagesPerFile) || 200)),
        dpi: Math.max(150, Math.min(400, Number(input.dpi) || 300)),
        psm: [3, 4, 6, 11].includes(Number(input.pageSegmentation)) ? Number(input.pageSegmentation) : 3,
        keepLayout: input.keepLayout === true,
        minTextChars: 25,
        concurrency: Math.max(1, Math.min(8, availableParallelism())),
    };
    const store = await Actor.openKeyValueStore();
    let limitHit = false;
    const charge = async (eventName) => {
        if (limitHit) return false;
        const r = await Actor.charge({ eventName });
        if (r && r.eventChargeLimitReached) limitHit = true;
        return true;
    };
    log.info(`Processing ${sources.length} file(s), languages: ${opts.languages.join('+')}, OCR mode: ${opts.ocrMode}`);
    for (let i = 0; i < sources.length; i++) {
        const source = sources[i];
        if (limitHit) {
            await Actor.pushData({ source, status: 'skipped', error: 'Spending limit reached' });
            continue;
        }
        try {
            const buf = await download(source);
            const r = await processFile(source, buf, opts, charge);
            const text = r.pages.map((p) => (r.pages.length > 1 ? `--- Page ${p.page} ---\n` : '') + p.text).join('\n\n');
            const key = keyFor(source, i);
            await store.setValue(key, text, { contentType: 'text/plain; charset=utf-8' });
            const ocrPages = r.pages.filter((p) => p.method === 'ocr');
            const confs = ocrPages.map((p) => p.confidence).filter((c) => c != null);
            await Actor.pushData({
                source,
                status: 'ok',
                fileType: r.fileType,
                totalPages: r.totalPages,
                pagesProcessed: r.pages.length,
                ocrPages: ocrPages.length,
                textLayerPages: r.pages.length - ocrPages.length,
                avgOcrConfidence: confs.length ? Math.round(confs.reduce((a, b) => a + b, 0) / confs.length) : null,
                truncated: r.truncated,
                characters: text.length,
                text: text.length > 100000 ? text.slice(0, 100000) + '\n[...truncated, see textFileUrl]' : text,
                textFileUrl: store.getPublicUrl(key),
                pages: input.includePages === false ? undefined : r.pages,
            });
            log.info(`${source}: ${r.pages.length} page(s), ${ocrPages.length} OCR`);
        } catch (e) {
            log.warning(`${source}: ${e.message}`);
            await Actor.pushData({ source, status: 'failed', error: e.message });
        }
    }
    await Actor.exit();
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) main();

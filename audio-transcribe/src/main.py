"""Audio & Video Transcriber — Apify Actor.

Processes only files the user links to (or public podcast RSS enclosures). No crawling and no
third-party APIs: ffmpeg decodes, open-source Whisper (faster-whisper, MIT) transcribes inside the
container with model weights baked into the image at build time.
Pay-per-event: one "minute-fast" or "minute-accurate" event per started minute of the file's
duration, charged only after the transcript exists. Failed, skipped and empty files are free.
"""
from __future__ import annotations

import asyncio
import ipaddress
import math
import os
import re
import shutil
import socket
import subprocess
import tempfile
from urllib.parse import parse_qs, urljoin, urlparse

import httpx
from apify import Actor
from defusedxml import ElementTree as ET

MAX_BYTES = 1024 * 1024 * 1024  # 1 GB
HARD_MAX_MINUTES = 240
UA = 'AudioTranscriberActor/0.1 (+https://apify.com/budle-tools/audio-video-transcriber; bot)'
MODELS = {'fast': ('base', 'minute-fast'), 'accurate': ('small', 'minute-accurate')}
# Platforms whose terms forbid downloading media: refuse instead of scraping them.
BLOCKED_HOSTS = ('youtube.com', 'youtu.be', 'tiktok.com', 'instagram.com', 'facebook.com', 'fb.watch',
                 'twitter.com', 'x.com', 'vimeo.com', 'twitch.tv', 'soundcloud.com', 'spotify.com',
                 'dailymotion.com', 'reddit.com', 'linkedin.com', 'threads.net', 'snapchat.com')


# ---------- URL helpers ----------
def normalize_share_link(u: str) -> str:
    """Turn Google Drive / Dropbox share links into direct download links."""
    p = urlparse(u)
    host = p.hostname or ''
    if host == 'drive.google.com':
        m = re.search(r'/file/d/([\w-]+)', p.path)
        fid = m.group(1) if m else (parse_qs(p.query).get('id') or [None])[0]
        if fid:
            return f'https://drive.google.com/uc?export=download&id={fid}&confirm=t'
    if host.endswith('dropbox.com'):
        q = parse_qs(p.query)
        q['dl'] = ['1']
        query = '&'.join(f'{k}={v[0]}' for k, v in q.items())
        return p._replace(query=query).geturl()
    return u


def blocked_platform(u: str) -> bool:
    host = (urlparse(u).hostname or '').lower()
    return any(host == h or host.endswith('.' + h) for h in BLOCKED_HOSTS)


def assert_public_url(u: str, allow_private: bool = False) -> None:
    """SSRF guard: http(s) on ports 80/443 to public addresses only. Re-checked on every redirect hop."""
    p = urlparse(u)
    if p.scheme not in ('http', 'https'):
        raise ValueError('Only http(s) links are supported')
    if allow_private:
        return
    if p.port not in (None, 80, 443):
        raise ValueError('Only ports 80 and 443 are allowed')
    host = (p.hostname or '').strip('[]')
    if not host:
        raise ValueError('Invalid link')
    try:
        infos = socket.getaddrinfo(host, None)
    except socket.gaierror as e:
        raise ValueError(f'Cannot resolve host {host}') from e
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if getattr(ip, 'ipv4_mapped', None):
            ip = ip.ipv4_mapped
        if not ip.is_global:
            raise ValueError('Links to private or local network addresses are not allowed')


async def fetch(client: httpx.AsyncClient, url: str, allow_private: bool, stream_to: str | None = None) -> tuple[str, bytes | None]:
    """GET with manual redirects (each hop checked). Returns (final_url, body or None if streamed)."""
    for _ in range(8):
        if blocked_platform(url):
            raise ValueError('Links to YouTube, TikTok, Instagram and similar platforms are not supported (their terms forbid downloading). Use a direct link to your own file.')
        await asyncio.to_thread(assert_public_url, url, allow_private)
        req = client.build_request('GET', url, headers={'user-agent': UA})
        resp = await client.send(req, stream=True)
        if resp.status_code in (301, 302, 303, 307, 308) and resp.headers.get('location'):
            await resp.aclose()
            url = urljoin(url, resp.headers['location'])
            continue
        try:
            if resp.status_code >= 400:
                raise ValueError(f'Download failed: HTTP {resp.status_code}')
            if int(resp.headers.get('content-length') or 0) > MAX_BYTES:
                raise ValueError('File is larger than 1 GB')
            total = 0
            if stream_to is None:
                chunks = []
                async for c in resp.aiter_bytes():
                    total += len(c)
                    if total > 20 * 1024 * 1024:
                        raise ValueError('Feed is larger than 20 MB')
                    chunks.append(c)
                return url, b''.join(chunks)
            with open(stream_to, 'wb') as f:
                async for c in resp.aiter_bytes():
                    total += len(c)
                    if total > MAX_BYTES:
                        raise ValueError('File is larger than 1 GB')
                    f.write(c)
            return url, None
        finally:
            await resp.aclose()
    raise ValueError('Too many redirects')


def parse_feed(xml: bytes, limit: int) -> list[dict]:
    """Newest `limit` episodes with an audio/video enclosure from an RSS (or Atom) feed."""
    root = ET.fromstring(xml)
    out = []
    for item in root.iter():
        tag = item.tag.rsplit('}', 1)[-1]
        if tag not in ('item', 'entry'):
            continue
        title = ''
        enc = None
        for ch in item:
            t = ch.tag.rsplit('}', 1)[-1]
            if t == 'title' and ch.text:
                title = ch.text.strip()
            elif t == 'enclosure' and ch.get('url'):
                enc = ch.get('url')
            elif t == 'link' and ch.get('rel') == 'enclosure' and ch.get('href'):
                enc = ch.get('href')
        if enc:
            out.append({'url': enc.strip(), 'title': title})
        if len(out) >= limit:
            break
    return out


# ---------- media ----------
def probe_duration(path: str) -> float:
    r = subprocess.run(['ffprobe', '-v', 'error', '-protocol_whitelist', 'file', '-show_entries',
                        'format=format_name,duration', '-of', 'default=nw=1', path],
                       capture_output=True, text=True, timeout=120)
    info = dict(line.split('=', 1) for line in r.stdout.strip().splitlines() if '=' in line)
    if set((info.get('format_name') or '').split(',')) & {'hls', 'dash', 'concat', 'sdp', 'ffconcat', 'tee'}:
        raise ValueError('Playlists and stream manifests are not supported; link the media file itself')
    try:
        return float(info.get('duration', ''))
    except ValueError:
        raise ValueError('Not a readable audio or video file') from None


def to_wav(src: str, dst: str, max_sec: int) -> float:
    """Decode to 16 kHz mono PCM (at most max_sec + 1 s). Returns the real decoded duration in seconds."""
    r = subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-protocol_whitelist', 'file', '-y', '-i', src, '-vn',
                        '-ac', '1', '-ar', '16000', '-t', str(max_sec + 1), '-c:a', 'pcm_s16le', '-f', 'wav', dst],
                       capture_output=True, text=True, timeout=3600)
    if r.returncode != 0 or not os.path.exists(dst):
        raise ValueError('Could not decode audio: ' + (r.stderr.strip().splitlines() or ['no audio stream'])[-1][:300])
    return max(0.0, (os.path.getsize(dst) - 44) / 32000)


def ts(sec: float, sep: str) -> str:
    ms = int(round(sec * 1000))
    h, ms = divmod(ms, 3600000)
    m, ms = divmod(ms, 60000)
    s, ms = divmod(ms, 1000)
    return f'{h:02d}:{m:02d}:{s:02d}{sep}{ms:03d}'


def to_srt(segs: list[dict]) -> str:
    return '\n'.join(f"{i}\n{ts(s['start'], ',')} --> {ts(s['end'], ',')}\n{s['text']}\n" for i, s in enumerate(segs, 1))


def to_vtt(segs: list[dict]) -> str:
    return 'WEBVTT\n\n' + '\n'.join(f"{ts(s['start'], '.')} --> {ts(s['end'], '.')}\n{s['text']}\n" for s in segs)


def transcribe(model, wav: str, language: str | None, task: str, vad: bool, beam: int) -> tuple[list[dict], str, float]:
    import numpy as np  # noqa: PLC0415
    with open(wav, 'rb') as f:
        f.seek(44)  # our ffmpeg writes a plain 44-byte PCM WAV header
        audio = np.frombuffer(f.read(), dtype=np.int16).astype(np.float32) / 32768.0
    seg_iter, info = model.transcribe(audio, language=language or None, task=task, vad_filter=vad,
                                      beam_size=beam, condition_on_previous_text=False)
    segs = [{'start': round(s.start, 2), 'end': round(s.end, 2), 'text': s.text.strip()} for s in seg_iter if s.text.strip()]
    return segs, info.language, info.language_probability


def key_for(src: str, i: int) -> str:
    last = os.path.basename(urlparse(src).path) or 'file'
    last = re.sub(r'[^a-zA-Z0-9._-]+', '-', os.path.splitext(last)[0])[:50] or 'file'
    return f'{i + 1:04d}-{last}'


# ---------- main ----------
async def main() -> None:
    async with Actor:
        inp = await Actor.get_input() or {}
        allow_private = os.environ.get('TRANSCRIBER_ALLOW_PRIVATE') == '1' and not Actor.is_at_home()
        model_key = inp.get('model') if inp.get('model') in MODELS else 'fast'
        model_name, event = MODELS[model_key]
        task = 'translate' if inp.get('task') == 'translate' else 'transcribe'
        language = (inp.get('language') or '').strip().lower().replace('_', '-').split('-')[0] or None
        from faster_whisper.tokenizer import _LANGUAGE_CODES  # noqa: PLC0415
        if language and language not in _LANGUAGE_CODES:
            await Actor.fail(status_message=f'Unknown language code "{language}". Use an ISO 639-1 code like en, es, ko, or leave empty.')
            return
        if task == 'translate':
            model_key = 'accurate'  # base translates poorly
            model_name, event = MODELS[model_key]
        beam = 1 if model_key == 'fast' else 5
        include_segments = inp.get('includeSegments', True) is not False
        vad = inp.get('vadFilter', True) is not False
        max_min = max(1, min(HARD_MAX_MINUTES, int(inp.get('maxMinutesPerFile') or HARD_MAX_MINUTES)))
        per_feed = max(1, min(100, int(inp.get('episodesPerFeed') or 1)))

        jobs: list[dict] = []
        seen = set()
        for u in inp.get('fileUrls') or []:
            u = str(u or '').strip()
            if re.match(r'^https?://', u, re.I) and u not in seen:
                seen.add(u)
                jobs.append({'source': u, 'title': None})

        async with httpx.AsyncClient(timeout=httpx.Timeout(60, read=300), follow_redirects=False, trust_env=False) as client:
            for f in (inp.get('podcastFeeds') or [])[:50]:
                f = str(f or '').strip()
                if not re.match(r'^https?://', f, re.I):
                    continue
                try:
                    _, body = await fetch(client, f, allow_private)
                    eps = parse_feed(body, per_feed)
                    if not eps:
                        raise ValueError('No audio episodes found in the feed')
                    for e in eps:
                        if e['url'] not in seen:
                            seen.add(e['url'])
                            jobs.append({'source': e['url'], 'title': e['title'], 'feed': f})
                except Exception as e:  # noqa: BLE001
                    Actor.log.warning(f'{f}: {e}')
                    await Actor.push_data({'source': f, 'status': 'failed', 'error': f'Feed: {e}'})

            jobs = jobs[:200]
            if not jobs:
                await Actor.fail(status_message='Add at least one audio/video file URL or podcast RSS feed.')
                return

            mem = int(os.environ.get('ACTOR_MEMORY_MBYTES') or 4096)
            threads = max(1, min(os.cpu_count() or 1, mem // 4096 or 1))
            Actor.log.info(f'{len(jobs)} file(s), model whisper-{model_name}, task {task}, threads {threads}')
            from faster_whisper import WhisperModel  # imported late: heavy
            model = await asyncio.to_thread(WhisperModel, model_name, device='cpu', compute_type='int8', cpu_threads=threads)
            store = await Actor.open_key_value_store()
            state = await Actor.use_state({'done': []})  # survives migrations: never redo or re-charge a file
            done = set(state['done'])
            charging = Actor.get_charging_manager()
            run_id = os.environ.get('ACTOR_RUN_ID') or 'local'
            limit_hit = False

            for i, job in enumerate(jobs):
                if i in done:
                    continue
                src = job['source']
                row = {'source': src, 'title': job.get('title'), 'feed': job.get('feed')}
                if limit_hit:
                    await Actor.push_data({**row, 'status': 'skipped', 'error': 'Spending limit reached'})
                    state['done'] = sorted(done | {i}); done.add(i)
                    continue
                d = tempfile.mkdtemp(prefix='aud-')
                billed = 0
                try:
                    raw = os.path.join(d, 'in.bin')
                    await fetch(client, normalize_share_link(src), allow_private, stream_to=raw)
                    claimed = await asyncio.to_thread(probe_duration, raw)
                    if claimed > max_min * 60 + 5:
                        raise ValueError(f'File is {claimed / 60:.1f} min, longer than the {max_min}-minute limit (not charged)')
                    wav = os.path.join(d, 'a.wav')
                    dur = await asyncio.to_thread(to_wav, raw, wav, max_min * 60)
                    os.remove(raw)
                    if dur < 0.5:
                        raise ValueError('File has no audio (not charged)')
                    if dur > max_min * 60 + 0.5:
                        raise ValueError(f'Audio is longer than the {max_min}-minute limit (not charged)')
                    minutes = math.ceil(dur / 60)
                    room = charging.calculate_max_event_charge_count_within_limit(event)
                    if room is not None and room < minutes:
                        limit_hit = True
                        raise ValueError(f'Spending limit reached: this file needs {minutes} min, budget left for {room} (not charged)')
                    segs, lang, prob = await asyncio.to_thread(transcribe, model, wav, language, task, vad, beam)
                    text = ' '.join(s['text'] for s in segs).strip()
                    key = key_for(src, i)
                    urls = {}
                    for ext, body, ctype in (('srt', to_srt(segs), 'application/x-subrip; charset=utf-8'),
                                             ('vtt', to_vtt(segs), 'text/vtt; charset=utf-8'),
                                             ('txt', text, 'text/plain; charset=utf-8')):
                        await store.set_value(f'{key}.{ext}', body, content_type=ctype)
                        urls[ext] = await store.get_public_url(f'{key}.{ext}')
                    if text:  # files are saved first; empty transcripts are free
                        r = await Actor.charge(event, count=minutes, idempotency_key=f'{run_id}-{i}')
                        billed = r.charged_count
                        if r.event_charge_limit_reached:
                            limit_hit = True
                    await Actor.push_data({
                        **row,
                        'status': 'ok' if text else 'empty',
                        'model': f'whisper-{model_name}',
                        'task': task,
                        'language': lang,
                        'languageProbability': round(prob, 3),
                        'durationSec': round(dur, 1),
                        'billedMinutes': billed,
                        'characters': len(text),
                        'text': text if len(text) <= 100000 else text[:100000] + ' [...truncated, see txtUrl]',
                        'segments': segs if include_segments and len(segs) <= 5000 else None,
                        'srtUrl': urls['srt'],
                        'vttUrl': urls['vtt'],
                        'txtUrl': urls['txt'],
                    })
                    Actor.log.info(f'{src}: {dur / 60:.1f} min, {len(segs)} segments, language {lang}')
                except Exception as e:  # noqa: BLE001
                    Actor.log.warning(f'{src}: {e}')
                    await Actor.push_data({**row, 'status': 'failed', 'billedMinutes': billed, 'error': str(e)[:500]})
                finally:
                    shutil.rmtree(d, ignore_errors=True)
                    done.add(i)
                    state['done'] = sorted(done)

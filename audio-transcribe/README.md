# Audio & Video Transcriber — Whisper to Text, SRT, VTT

Turn audio and video files into text and subtitles in bulk. Paste file links or podcast RSS feeds, get a clean transcript, timestamped segments, and ready-to-use **SRT**, **VTT** and **TXT** files for every file.

## Why this one
- **Open-source Whisper inside the Actor**: no OpenAI, Deepgram or other third-party API. Your files are not sent anywhere else.
- **99 languages, auto-detected**, or translate any language straight to English.
- **Subtitles included**: SRT and VTT for every file, plus segment timestamps in the dataset.
- **Podcast RSS feeds**: give a feed URL, the newest episodes are transcribed.
- **Google Drive and Dropbox share links** work as-is.
- **Fair pricing**: you pay per started minute of the file's decoded audio, only when a transcript was produced. Failed, skipped and fully silent files are free.

## Pricing (pay per event)
| Mode | Model | Price |
|---|---|---|
| Fast | Whisper base | $0.006 per audio minute ($0.36 per hour) |
| Accurate | Whisper small | $0.015 per audio minute ($0.90 per hour) |

Billing counts the whole decoded audio length (including pauses), rounded up to the next minute per file. Translate-to-English always uses the Accurate model.

## Input
| Field | What it does |
|---|---|
| Audio / video file URLs | Direct links (or Google Drive / Dropbox share links) to MP3, M4A, WAV, OGG, OPUS, FLAC, AAC, MP4, MOV, WEBM, MKV… up to 1 GB and 4 hours each |
| Podcast RSS feeds | Feed URLs; the newest N episodes are transcribed |
| Accuracy | Fast (base) or Accurate (small) |
| Spoken language | ISO code (en, es, de, ko…) or empty for auto-detect |
| Output language | Transcribe (same language) or Translate to English |
| Skip silence | Voice-activity filter: faster, fewer hallucinated words in silence |
| Max minutes per file | Longer files are skipped and not charged |

Not supported: YouTube, TikTok, Instagram and other platform page links. Their terms forbid downloading media, so this Actor only takes direct file links and podcast enclosures. Process only files you have the right to use.

## Output (one row per file)
```json
{
  "source": "https://example.com/interview.mp3",
  "status": "ok",
  "model": "whisper-base",
  "language": "en",
  "durationSec": 754.2,
  "billedMinutes": 13,
  "text": "Welcome to the show...",
  "segments": [{ "start": 0.0, "end": 4.2, "text": "Welcome to the show." }],
  "srtUrl": "https://api.apify.com/v2/key-value-stores/.../records/0001-interview.srt",
  "vttUrl": "https://api.apify.com/v2/key-value-stores/.../records/0001-interview.vtt",
  "txtUrl": "https://api.apify.com/v2/key-value-stores/.../records/0001-interview.txt"
}
```

## Use it from code
```bash
curl -X POST "https://api.apify.com/v2/acts/budle-tools~audio-video-transcriber/run-sync-get-dataset-items?token=<YOUR_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"fileUrls":["https://example.com/meeting.mp3"],"model":"fast"}'
```

## Tips
- Memory: 4 GB (default) uses 1 CPU core, 8 GB uses 2 (about twice as fast). The price per minute is the same.
- Up to 200 files per run; for very long batches raise the run timeout.
- Accurate mode is worth it for accents, background noise and most non-English audio.
- Whisper can occasionally invent words in long silence or music; keep **Skip silence** on.

## Credits
Whisper (OpenAI, MIT license) via faster-whisper / CTranslate2 (MIT). Audio decoding by FFmpeg.

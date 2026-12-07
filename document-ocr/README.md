# Document to Text — PDF & Image OCR

Turn PDFs and images into clean text in bulk. Paste file links, pick languages, get the text of every page plus a downloadable `.txt` per document.

## Why this one
- **Smart per-page mode**: pages that already have a PDF text layer are read directly (fast, exact, cheaper). Only scanned pages are OCRed.
- **19 OCR languages**: English, Korean, Japanese, Chinese (Simplified/Traditional), German, French, Spanish, Portuguese, Italian, Dutch, Polish, Russian, Ukrainian, Turkish, Vietnamese, Indonesian, Arabic, Hindi. Mix up to 4.
- **Confidence scores**: every OCRed page gets Tesseract's average word confidence, so you can flag bad scans automatically.
- **No third-party AI APIs**: everything runs inside the Actor with open-source Tesseract 5 and Poppler. Your documents are not sent anywhere else.
- **Fair pricing**: you pay per processed page, never for failed files.

## Input
| Field | What it does |
|---|---|
| File URLs | Direct links to PDF, PNG, JPG, TIFF, WEBP, GIF or BMP (≤100 MB each) |
| OCR languages | Up to 4 languages used on scanned pages |
| OCR mode | Auto (recommended), Always OCR, Never OCR |
| Max pages per file | Safety cap per PDF (default 200) |
| OCR resolution | 300 DPI default, 400 for tiny print |
| Page layout | Automatic, single column, single block (receipts), sparse text (forms) |
| Keep PDF layout | Preserve columns and spacing from text-layer PDFs (tables) |

## Output (one row per file)
```json
{
  "source": "https://example.com/report.pdf",
  "status": "ok",
  "fileType": "pdf",
  "totalPages": 12,
  "pagesProcessed": 12,
  "ocrPages": 3,
  "textLayerPages": 9,
  "avgOcrConfidence": 91,
  "characters": 18342,
  "text": "--- Page 1 ---\n...",
  "textFileUrl": "https://api.apify.com/v2/key-value-stores/.../records/0001-example-com-report-pdf.txt",
  "pages": [{ "page": 1, "method": "text-layer", "confidence": null, "text": "..." }]
}
```
Failed files get `status: "failed"` and an `error` message, and are not charged.

## Pricing (pay per event)
- **Text-layer page**: a PDF page read from its embedded text.
- **OCR page**: a scanned PDF page or an image run through OCR.
See the Pricing tab for current prices. Use "Max pages per file" and the run's spending limit to cap cost.

## Tips
- For phone photos of receipts, choose **Single block** layout.
- If confidence is below ~70, try 400 DPI or the correct language.
- Password-protected PDFs (open password) cannot be read.

## Your data
Files are downloaded into the run, processed, and only the extracted text is saved to **your own** run storage. Process only documents you have the right to use; if they contain personal data, you remain the controller of that data.

## Open-source components
Tesseract OCR (Apache-2.0), Poppler utilities (GPL, used as separate command-line programs).

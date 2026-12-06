# Website Screenshot Pro — bulk full-page, mobile, element & PDF screenshots

Paste a list of URLs, get a clean screenshot of each page in seconds. Full-page or visible area, desktop / phone / tablet, one element only, PNG / JPEG / PDF. Cookie banners are hidden for you. Every result has a direct image link you can use in a spreadsheet, a report or your app.

## What you can use it for
- **Website monitoring and archiving**: capture how pages looked on a given day.
- **Client reports and audits**: before/after shots of landing pages, mobile vs desktop.
- **Design and QA**: check responsive layouts on phone and tablet sizes in bulk.
- **Content and AI pipelines**: feed page images to vision models or thumbnails to your app.
- **PDF snapshots**: printable A4 copies of web pages.

## Example output
| url | screenshotUrl | format | width | height | status |
|---|---|---|---|---|---|
| https://example.com/ | https://api.apify.com/v2/key-value-stores/…/records/0001-example-com.png | png | 1440 | 900 | 200 |

Failed pages are listed with an `error` message and are **not charged**.

## Input
| Field | What it does | Default |
|---|---|---|
| `urls` | Pages to capture (one screenshot each) | — |
| `device` | `desktop`, `mobile` (iPhone-size, touch) or `tablet` | desktop |
| `width` / `height` | Desktop viewport size | 1440 × 900 |
| `fullPage` | Whole scrollable page or only the visible area | true |
| `format` | `png`, `jpeg` or `pdf` (A4) | png |
| `quality` | JPEG quality 10–100 | 80 |
| `selector` | Capture only this element (CSS selector) | — |
| `hideSelectors` | Extra elements to hide (chat widgets, popups) | — |
| `hideCookieBanners` | Hide common consent banners (OneTrust, Cookiebot, Didomi, …) | true |
| `scrollToLoad` | Scroll first so lazy images load | true |
| `delaySecs` | Extra wait before capture | 1 |
| `darkMode` | Prefer dark color scheme | false |
| `maxConcurrency` | Pages captured in parallel | 4 |
| `proxyConfiguration` | Optional proxy | off |

## Pricing
Pay only for successful screenshots (pay-per-event). Failed pages cost nothing. You can set a maximum spend per run in Apify, and the Actor stops cleanly when it is reached.

## API example
```bash
curl -X POST "https://api.apify.com/v2/acts/<username>~website-screenshot-pro/run-sync-get-dataset-items?token=<YOUR_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"urls":["https://example.com"],"device":"mobile","format":"png"}'
```

## Good to know
- The Actor only opens the URLs you give it. It does not crawl links or extract personal data.
- You are responsible for having the right to capture the pages you submit and for how you use the images.
- Pages behind a login are not supported.
- Found a problem? Open an issue on the Actor page; we fix reported issues quickly.

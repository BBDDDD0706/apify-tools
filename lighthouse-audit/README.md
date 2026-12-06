# Bulk Lighthouse Audit — PageSpeed, SEO & Core Web Vitals

Run **Google Lighthouse** on a list of URLs and get one clean row per page:

- **Scores 0–100**: Performance, SEO, Accessibility, Best practices
- **Core Web Vitals & speed metrics**: LCP, CLS, TBT, FCP, Speed Index, TTI (ms)
- **Top issues to fix**, worst first (e.g. "Eliminate render-blocking resources", "Image elements do not have explicit width and height")
- **Full Lighthouse HTML report** link for every page (optional raw JSON too)
- **Mobile, desktop or both** — mobile uses the same throttled profile as PageSpeed Insights

No API key, no PageSpeed quota, no setup. Paste URLs, press Start, export as CSV / Excel / JSON or call it from the API, Make, Zapier or n8n.

## Who uses it
- **SEO & web agencies**: audit every client page or a whole sitemap list in one run, attach the HTML reports to your client report.
- **Developers**: check performance before and after a release, schedule weekly runs and alert on drops.
- **Site owners**: find the pages that hurt your Core Web Vitals first.

## Pricing — pay only for successful audits
**$0.025 per audited page** (per device). Pages that fail to load are **not charged**. Platform usage is included, there is no monthly fee.
100 pages = $2.50. Set "Maximum cost per run" and the Actor stops cleanly when it is reached.

## Input
| Field | What it does |
|---|---|
| URLs to audit | List of pages. Plain domains work (`example.com`). |
| Device | Mobile (default), Desktop, or Both (2 audits per URL). |
| Categories | Any of Performance, SEO, Accessibility, Best practices. |
| Top issues per page | How many failing audits to list (default 10). |
| Save full HTML report | Stores the standard Lighthouse report and returns a link (default on). |
| Save raw JSON report | Stores the full Lighthouse JSON (default off). |
| Timeout per audit | Failed/timeout audits are free. |

## Output example
```json
{
  "url": "https://example.com/",
  "device": "mobile",
  "status": "ok",
  "performance": 87,
  "seo": 92,
  "accessibility": 95,
  "bestPractices": 100,
  "lcpMs": 2310,
  "cls": 0.012,
  "tbtMs": 140,
  "fcpMs": 1210,
  "speedIndexMs": 1890,
  "ttiMs": 3400,
  "topIssues": [
    "Eliminate render-blocking resources (Est savings of 450 ms)",
    "Properly size images (Est savings of 120 KiB)"
  ],
  "reportUrl": "https://api.apify.com/v2/key-value-stores/<id>/records/0001-mobile-example-com.html"
}
```

## Notes
- Scores come from a lab run in Apify's cloud, so they can differ a little from your own machine or from PageSpeed Insights field data; run the same URL twice if you need a stable number.
- The Actor only loads the URLs you give it, one page load per audit. It does not crawl, log in, or extract personal data.
- Lighthouse is open source (Apache-2.0) by Google. This Actor is not affiliated with Google.

## Support
Found a page that fails or a wrong number? Open an issue on the Actor's Issues tab — we answer within a few days.

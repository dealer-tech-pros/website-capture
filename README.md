# Website Capture

Lightweight open-source CLI to capture **authorized** public websites as reference material for clean reconstruction and migration to modern static frameworks (for example [Astro](https://astro.build/)).

Published by **[Dealer Tech Pros](https://github.com/dealer-tech-pros)** · MIT License

> This tool collects **untrusted** snapshots and inventories. It does **not** automatically convert sites, sanitize malware, or guarantee security. You are responsible for authorization, review, and safe handling of output.

## Installation

```bash
git clone https://github.com/dealer-tech-pros/website-capture.git
cd website-capture
npm ci
npx playwright install chromium
npm run build
npm link   # optional: install `website-capture` globally
```

Requirements: **Node.js 20+**, npm, Playwright Chromium.

## CLI usage

```bash
website-capture <url> --output <dir> [options]
```

### Options

| Option | Description | Default |
|--------|-------------|---------|
| `-o, --output <dir>` | Output directory (**required**, must be outside this repo) | — |
| `--inventory-only` | Discovery + inventories without browser capture | `false` |
| `--wordpress-export <path>` | Optional WordPress WXR XML export | — |
| `--allow-pages <urls>` | Comma-separated URL allowlist | — |
| `--page-limit <n>` | Max pages | `50` |
| `--max-depth <n>` | Crawl depth | `3` |
| `--timeout <ms>` | Request/navigation timeout | `30000` |
| `--request-interval <ms>` | Delay between HTTP requests | `500` |
| `--viewport <preset>` | `desktop`, `tablet`, `mobile`, `all`, or comma-separated | `all` |
| `--max-response-bytes <n>` | HTTP body limit | 5 MiB |
| `--max-asset-bytes <n>` | Raster download limit | 10 MiB |
| `-h, --help` | Help | |
| `-V, --version` | Version | |

### Viewports (full capture)

| Preset | Size |
|--------|------|
| desktop | 1440 × 900 |
| tablet | 768 × 1024 |
| mobile | 390 × 844 |

## Examples (synthetic)

**Inventory only** (no browser; suitable for quick link/SEO/asset discovery):

```bash
website-capture https://example.test/ \
  --output /tmp/example-capture \
  --inventory-only \
  --page-limit 25
```

With WordPress export and allowlist:

```bash
website-capture https://example.test/ \
  --output /tmp/example-capture \
  --inventory-only \
  --wordpress-export ./my-export.xml \
  --allow-pages https://example.test/about/,https://example.test/contact/
```

**Full capture** (screenshots + rendered DOM text; **requires isolation** — see below):

```bash
export WEBSITE_CAPTURE_ISOLATED=1
website-capture https://example.test/ \
  --output /tmp/example-capture \
  --viewport all \
  --page-limit 25
```

## Output structure

```
<output>/
  screenshots/
    desktop/
    tablet/
    mobile/
  rendered-pages/          # *.html.txt (inert text, not intended for browser execution)
  untrusted-assets/        # quarantined JPEG/PNG/WebP/GIF only
  inventory/
    pages.json
    assets.json
    redirects.json
    seo.json
    capture-report.md
```

## Supported downloadable assets (v0.1.0)

Downloaded into `untrusted-assets/` when same-origin and within size limits:

- JPEG, PNG, WebP, GIF

Referenced but **not** downloaded: SVG, fonts, scripts, archives, and other types.

## Security model

See [SECURITY.md](./SECURITY.md). Summary:

- SSRF **risk reduction** via scheme allowlist, DNS/IP checks, redirect limits, and same-origin crawl/browser routes.
- **Not** complete SSRF protection — operate from an isolated environment.
- Captured content is **not** malware-scanned.
- Output cannot be written inside this repository; path traversal is blocked.
- Forms are not submitted; state-changing HTTP methods are blocked.

## Browser isolation requirements

Live capture against potentially compromised sites must run in a **disposable isolated environment** (container/VM) without access to host credentials, SSH keys, or unrelated repos.

A default local Playwright launch is **blocked** unless isolation is confirmed:

- `WEBSITE_CAPTURE_ISOLATED=1` (set in your isolated environment), or
- Running inside Docker (`/.dockerenv`), or
- Test-only override (Vitest): `WEBSITE_CAPTURE_TEST_UNSAFE_BROWSER=1`

### Docker setup (recommended)

Use the helper script after `npm run build` on the host:

```bash
chmod +x scripts/run-isolated-capture.sh
./scripts/run-isolated-capture.sh /tmp/capture-out https://example.test/ --viewport desktop
```

This runs capture inside `mcr.microsoft.com/playwright` with `WEBSITE_CAPTURE_ISOLATED=1`, mounting only your output directory and the project (read-only).

Harden further for your threat model (dedicated network namespace, egress firewall, non-root user, ephemeral VMs).

## Known limitations (v0.1.0)

- No Astro or static-site code generation
- No image malware scanning or sanitization
- No SVG/font/binary asset reuse pipeline
- English-only CLI messages
- Conservative crawl (same-origin; admin/auth paths blocked)
- WordPress import: pages only, published status; XML treated as inert data

## Development

```bash
npm run typecheck
npm run lint
npm test
npm run build
npm audit --audit-level=high
```

## Attribution

Copyright © 2026 Dealer Tech Pros. See [LICENSE](./LICENSE).
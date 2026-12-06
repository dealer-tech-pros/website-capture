# Website Capture

A Node.js CLI for collecting **authorized** public websites as structured reference material—page inventories, SEO metadata, raster assets, and optional screenshots—when rebuilding or migrating to a static stack (for example [Astro](https://astro.build/)).

**Maintainer:** [Dealer Tech Pros](https://github.com/dealer-tech-pros) (software engineering)  
**License:** [MIT](./LICENSE)

Capture output is **untrusted**. The tool does not convert sites to another framework, scan for malware, or sanitize HTML. You need permission to target a site, and you should review everything before reuse.

## What you get

- Crawl discovery with robots.txt respect, optional page allowlists, and request budgets
- WordPress WXR import for offline inventory (no network)
- JSON inventories (pages, assets, redirects, SEO, blocked requests) and a Markdown capture report
- Optional full-page screenshots at desktop, tablet, and mobile widths
- Defensive defaults for destination policy, redirects, sitemaps, filesystem output, and (when used) isolated live capture

## Operating modes

| Mode | Network | Browser | Typical use |
|------|---------|---------|-------------|
| **Offline XML** | None | None | Inventory from a WordPress export on disk |
| **Live inventory** | Through the isolated Docker runner | No | Discover pages and assets on a live site |
| **Full capture** | Same as live inventory | Yes | Inventory plus screenshots and rendered HTML |

Live modes **fail closed** on the host: if the machine has a normal IPv4 default route, the CLI refuses to run against a URL. Use `scripts/run-isolated-capture.sh` so the capture process runs on an internal Docker network and traffic leaves only through a separate egress proxy. That proxy enforces the same public-address policy as the rest of the tool.

Inventory-only is not “safe by default” for arbitrary sites; it still performs live HTTP against your target. Treat it with the same authorization and isolation expectations as full capture.

## Quick start

```bash
git clone https://github.com/dealer-tech-pros/website-capture.git
cd website-capture
npm ci
npx playwright install chromium   # required for full capture and screenshot tests
npm run build
```

**Node.js 20+** is required. Live capture additionally needs Docker (or OrbStack) to build and run `website-capture:0.1.0` from the included `Dockerfile` (Playwright **1.65.2**, base image `mcr.microsoft.com/playwright:v1.65.2-jammy`).

### Offline WordPress inventory

No URL argument; no network access.

```bash
node dist/cli.js --offline-xml \
  --wordpress-export ./export.xml \
  --output /tmp/wxr-out
```

### Live inventory (isolated)

The first argument to the helper is the output directory (do not pass `--output` again).

```bash
chmod +x scripts/run-isolated-capture.sh
scripts/run-isolated-capture.sh /tmp/capture-out https://example.test/ \
  --inventory-only --page-limit 25
```

The script builds the image, starts an egress proxy, and runs the CLI on an internal network without a default route.

Full browser capture uses the same runner when your environment can launch Chromium with the sandbox enabled (`chromiumSandbox: true`). The CLI does not disable the sandbox. Some container runtimes block the namespaces Chromium needs; in that case browser capture will not start until the runtime is adjusted. See [SECURITY.md](./SECURITY.md) and **Known limitations** below.

## CLI reference

```bash
website-capture [url] --output <dir> [options]
```

`--output` is required and must lie **outside** any Git working tree (including this repository).

| Option | Description | Default |
|--------|-------------|---------|
| `--offline-xml` | WordPress export inventory only; no network | off |
| `--inventory-only` | Live discovery without the browser | off |
| `--wordpress-export <path>` | Path to WXR XML | — |
| `--allow-pages <urls>` | Comma-separated allowlist (applies to the seed URL too) | — |
| `--allow-asset-origin <origins>` | Extra asset origins; still subject to destination policy | — |
| `--egress-proxy <url>` | HTTP proxy URL (IP literal); set by the isolated runner | — |
| `--page-limit <n>` | Maximum pages | `50` |
| `--max-depth <n>` | Crawl depth | `3` |
| `--timeout <ms>` | Per-request / navigation timeout (includes body) | `30000` |
| `--request-interval <ms>` | Minimum spacing between HTTP requests | `500` |
| `--max-requests <n>` | Shared budget for robots, sitemaps, pages, assets | `300` |
| `--viewport <preset>` | `desktop`, `tablet`, `mobile`, `all`, or comma-separated | `all` |
| `--max-response-bytes <n>` | HTTP response body cap | 5 MiB |
| `--max-asset-bytes <n>` | Raster download cap | 10 MiB |

**Viewports:** desktop 1440×900, tablet 768×1024, mobile 390×844.

Install globally after build: `npm link`, or run `node dist/cli.js` as above.

## Output layout

```
<output>/
  screenshots/{desktop,tablet,mobile}/
  rendered-pages/           # *.html.txt (text, not executed)
  untrusted-assets/         # validated rasters only; still untrusted
  inventory/
    pages.json
    assets.json
    redirects.json
    seo.json
    blocked-requests.json
    capture-report.md
```

Raster files are written only after magic-byte and dimension checks (JPEG, PNG, WebP, GIF). SVG, scripts, fonts, and HTML are not saved as downloadable assets.

## Security

Policy details, threat assumptions, and isolated-run requirements are documented in [SECURITY.md](./SECURITY.md).

Highlights:

- Public unicast destinations only; private, loopback, link-local, reserved, and related ranges are rejected
- DNS validation is tied to the connection path used for the request (pinned direct connect in tests; egress proxy in production live capture)
- Redirects revalidated; same-host HTTP→HTTPS allowed; downgrades and cross-origin hops blocked
- Sitemap fetching bounded (origin, visited set, depth and fetch limits)
- Browser hardening when capture runs: blocked admin paths, no service workers / WebSockets / downloads, WebRTC disabled, forms neutralized; **GET/HEAD may still change server state**
- Output path canonicalization; no writes into Git work trees; symlink hazards rejected

Test-only behavior is injected in the test suite, not via environment variables in the published CLI.

## Known limitations

- No static-site or Astro code generation
- No virus scanning or content sanitization
- Live egress proxy supports ports **80** and **443** only
- WordPress import: published pages only; password-protected posts skipped; export HTML/shortcodes kept as inert text
- English CLI messages
- Browser capture inside hardened containers depends on the host kernel/runtime allowing Chromium’s user-namespace sandbox; when it cannot start, the tool stops rather than using `--no-sandbox`

## Development

```bash
npm run typecheck
npm run lint
npm run build
npm test
npm audit --audit-level=high
```

CI runs typecheck, lint, build, tests, and audit. Screenshot tests require a local Chromium install (`npx playwright install chromium`).

## Contributing

Issues and pull requests are welcome on [GitHub](https://github.com/dealer-tech-pros/website-capture). For security issues, follow [SECURITY.md](./SECURITY.md) instead of filing a public issue with exploit details.

## License

Copyright © 2026 Dealer Tech Pros. Released under the [MIT License](./LICENSE).
# Website Capture

Lightweight open-source CLI to capture **authorized** public websites as reference material for clean reconstruction and migration to modern static frameworks (for example [Astro](https://astro.build/)).

Published by **[Dealer Tech Pros](https://github.com/dealer-tech-pros)** · MIT License

> This tool collects **untrusted** snapshots and inventories. It does **not** automatically convert sites, sanitize malware, or guarantee security. You are responsible for authorization, review, and safe handling of output.

## Modes

| Mode | Network | Browser | How to run |
|------|---------|---------|------------|
| Offline WordPress XML inventory | None | None | Host CLI with `--offline-xml` |
| Live inventory | Only through the isolated capture network | None | `scripts/run-isolated-capture.sh` |
| Full browser capture | Same network, and only if the Chromium sandbox starts | Not on OrbStack 29.8.2 | Fails closed. The sandbox is not disabled. |

Live inventory is not safe just because it skips the browser. Both live modes are refused when the process has a direct IPv4 route. An environment variable cannot turn them on.

## Installation

```bash
git clone https://github.com/dealer-tech-pros/website-capture.git
cd website-capture
npm ci
npx playwright install chromium
npm run build
```

Requirements: **Node.js 20+** and, for live capture, Docker or OrbStack on the machine that builds the image. The supported image is `mcr.microsoft.com/playwright:v1.65.2-jammy`, which matches the pinned Playwright dependency.

## CLI

```bash
website-capture [url] --output <dir> [options]
```

`--output` is required and must be outside every Git working tree, including this repository.

| Option | Description | Default |
|--------|-------------|---------|
| `--offline-xml` | Inventory a WordPress export with no network access | off |
| `--inventory-only` | Live discovery without browser capture | off |
| `--wordpress-export <path>` | WordPress WXR XML export | — |
| `--allow-pages <urls>` | Comma-separated page allowlist, applied to the seed as well | — |
| `--allow-asset-origin <origins>` | Extra asset origins. Public-address checks still apply | — |
| `--egress-proxy <url>` | Proxy used by the isolated runner. An IP literal | — |
| `--page-limit <n>` | Maximum pages | `50` |
| `--max-depth <n>` | Crawl depth | `3` |
| `--timeout <ms>` | Request and navigation timeout, including the response body | `30000` |
| `--request-interval <ms>` | Delay between HTTP requests | `500` |
| `--max-requests <n>` | Discovery and asset request budget | `300` |
| `--viewport <preset>` | `desktop`, `tablet`, `mobile`, `all`, or a comma-separated list | `all` |
| `--max-response-bytes <n>` | HTTP body limit | 5 MiB |
| `--max-asset-bytes <n>` | Raster download limit | 10 MiB |

Viewports: desktop 1440×900, tablet 768×1024, mobile 390×844.

### Offline XML

```bash
website-capture --offline-xml \
  --wordpress-export ./export.xml \
  --output /tmp/wxr-out
```

### Live inventory and full capture

```bash
chmod +x scripts/run-isolated-capture.sh
scripts/run-isolated-capture.sh /tmp/example-capture https://example.test/ --inventory-only --page-limit 25
```

The first argument is the output directory. Do not also pass `--output`. The runner builds `website-capture:0.1.0`, starts an egress proxy, and runs the CLI on an internal network with no default route.

## Output

```
<output>/
  screenshots/{desktop,tablet,mobile}/
  rendered-pages/          # *.html.txt, inert text
  untrusted-assets/        # raster files that passed structural checks; still untrusted
  inventory/
    pages.json
    assets.json
    redirects.json
    seo.json
    blocked-requests.json
    capture-report.md
```

Raster downloads are limited to JPEG, PNG, WebP, and GIF whose bytes match a real image within the dimension limit. SVG, fonts, scripts, and HTML are not stored as assets. Nothing in `untrusted-assets/` is approved for reuse.

## Security

See [SECURITY.md](./SECURITY.md). In short:

- Destinations must be public unicast. Loopback, private, link-local, reserved, multicast, metadata, and non-public addresses embedded in transition ranges are rejected.
- Each direct connection uses the address from the lookup that was just checked. Live capture sends traffic through the egress proxy instead of a second lookup.
- Redirects are checked again. Same-host HTTP to HTTPS is allowed. HTTPS to HTTP, other origins, and embedded credentials are not.
- Sitemap URLs must stay on the approved site, with a visited set and recursion limits.
- The browser blocks service workers, WebSockets, non-GET/HEAD methods, admin and authentication paths, and unapproved origins. WebRTC is disabled in the launched browser. Downloads are disabled.
- GET and HEAD can still change server state. This tool does not claim otherwise.
- Output paths are canonicalized. Symlink leaves, symlink redirects, and Git working trees are rejected.

## Known limitations

- No Astro or static-site code generation.
- No malware scanning or sanitization. Captured files stay untrusted.
- Ports other than 80 and 443 are not captured through the egress proxy.
- The capture container can still address its Docker bridge gateway. On OrbStack 29.8.2 that gateway did not forward to the host, and a host sink received no requests. That is a property of this internal network, not a general firewall.
- On that same OrbStack version, Chromium's sandbox does not start: the default Docker seccomp profile blocks unprivileged user namespaces, and dropping all capabilities blocks the setuid sandbox. Playwright's published seccomp profile crashes this runc. The CLI keeps `chromiumSandbox: true` and the browser capture stops. It was not verified.
- English-only CLI messages.
- WordPress import reads published pages only. Password-protected pages are omitted. HTML and shortcodes from the export are stored as text and are not executed.

## Development

```bash
npm run typecheck
npm run lint
npm run build
npm test
npm audit --audit-level=high
```

Screenshot tests launch Chromium. Install it with `npx playwright install chromium` before `npm test`.

## Attribution

Copyright © 2026 Dealer Tech Pros. See [LICENSE](./LICENSE).

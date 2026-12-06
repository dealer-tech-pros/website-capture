# Security Policy

## Purpose

Website Capture collects **untrusted** reference material from public websites and optional WordPress exports. It is intended for **authorized** migrations and reconstructions, not unattended ingestion of arbitrary hostile content.

## Reporting

Report vulnerabilities privately to Dealer Tech Pros via your usual open-source security contact channel for this repository. Do not file public issues containing exploit details before coordination.

## Threat model (v0.1.0)

The tool may target sites that were previously compromised. Remote HTML, XML, images, and browser subresources are treated as data, never as instructions.

### Implemented controls

1. HTTP/HTTPS targets only.
2. Blocked destinations: loopback, private, link-local, reserved, and cloud metadata addresses (validated after DNS resolution).
3. Re-validation on redirects; cross-origin redirects blocked.
4. Crawl restrictions: same-origin only; administrative/auth paths blocked; GET-only fetch and browser routes.
5. Browser routes abort non-approved origins and non-GET methods; popups closed.
6. No form submission or authenticated browser profiles.
7. Chromium sandbox enabled; TLS verification not disabled.
8. Timeouts and response/asset size limits.
9. Output path traversal and in-repo output rejection; remote filenames sanitized.
10. Raster downloads stored only under `untrusted-assets/` with checksum metadata.
11. WordPress XML: external entities / DTD subsets rejected; private/non-page content filtered.
12. Full browser capture requires explicit isolation (Docker or `WEBSITE_CAPTURE_ISOLATED=1`).

### Limitations (read carefully)

- **URL filtering and DNS checks reduce SSRF risk but are not complete SSRF protection** (DNS rebinding and complex redirect chains remain an operational risk class).
- **Captured content is not scanned or guaranteed malware-free.**
- **A normal Playwright browser context alone is not considered sufficient isolation** for compromised-site capture. Use the Docker workflow in the README.
- Inventory HTTP fetches do not execute downloaded bytes but still traverse the network—run from a controlled environment.

## Safe usage

- Obtain authorization to capture the target site.
- Respect `robots.txt` (the tool consults it; allow/disallow still reflects site policy).
- Run full capture inside an isolated container/VM without access to production credentials, SSH keys, or unrelated repositories.
- Review `untrusted-assets/` before reuse; nothing is auto-approved for production sites.

## Test-only flags

These must **never** be used for production captures:

- `WEBSITE_CAPTURE_TEST_UNSAFE_BROWSER=1` — bypasses isolation gate (Vitest only).
- `WEBSITE_CAPTURE_FIXTURE_MODE=1` — allows localhost fixture server when `VITEST=true`.
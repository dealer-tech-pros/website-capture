# Changelog

All notable changes to this project are documented in this file.

## [0.1.0] - 2026-12-06

### Security

- Live inventory and browser capture fail closed unless the process has no IPv4 default route and uses the isolated egress proxy
- Public-address policy, pinned connections, sitemap limits, raster validation, and output canonicalization
- Production CLI no longer honors test or isolation environment variables

### Added

- Initial `website-capture` CLI with offline XML inventory, live inventory, and full capture modes
- HTTP discovery (navigation links, hyperlinks, sitemaps, optional WordPress WXR)
- Playwright-based visual capture with multi-viewport screenshots
- SEO and asset inventories with quarantined raster downloads
- Security controls for SSRF reduction, output path safety, and isolation gating
- Synthetic fixtures and automated tests
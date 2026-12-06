# Contributing

Thank you for contributing to **Website Capture** by [Dealer Tech Pros](https://github.com/dealer-tech-pros).

## Development

Requirements:

- Node.js 20+
- npm

```bash
npm ci
npx playwright install chromium
npm run build
npm test
```

## Guidelines

- Use synthetic domains (`example.test`) and synthetic fixtures only in committed code.
- Never commit customer domains, exports, screenshots, or production capture output.
- Keep security controls strict; do not weaken validation to simplify tests without an isolated test-only gate.
- Output directories must remain outside this repository.

## Pull requests

- Include tests for behavior changes.
- Run `npm run typecheck`, `npm run lint`, `npm test`, and `npm run build` locally.
- Update `CHANGELOG.md` for user-visible changes.
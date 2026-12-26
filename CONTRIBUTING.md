# Contributing to scrubwave

Thanks for helping make audio privacy tooling easier and more transparent!

## Local Setup

Requires Node.js `>=20` (zero dependencies to install).

```bash
npm test
```

## Guidelines

- Keep **zero runtime dependencies** in `docs/src/`.
- All metadata parsing and DSP helpers must run offline in both Node.js and the browser.
- Add unit tests in `test/scrubwave.test.mjs` for every new container format or audio filter.

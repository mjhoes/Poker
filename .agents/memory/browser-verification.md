---
name: Browser verification
description: Why browser tests use the system Chromium wrapper in this Replit environment.
---

Use the system-provided Chromium wrapper for browser tests in this environment,
while keeping test configuration portable to ordinary developer machines.

**Why:** Playwright's downloaded Linux browser expects conventional shared-library
paths that are absent in Nix. The system wrapper supplies its library environment.

**How to apply:** Prefer the configured system browser rather than repeatedly
downloading browser binaries or changing the application's runtime. Browser caches
and test results are disposable generated files and must stay out of Git and deployment.

Playwright runs test-file imports through Node's ESM loader, not Vite's bundler.

**Why:** A workspace barrel that imports bare JSON can work in the app and Vitest
yet fail before Playwright discovers tests because Node requires JSON import
attributes.

**How to apply:** Keep browser-test workspace imports type-only or JSON-free.
Check library metadata in Vitest or in the browser instead of importing its raw
JSON-dependent barrel into the Playwright runner.

Use Vite-served imports for probes of web modules that transitively load JSX.

**Why:** A standalone `tsx` probe can use the root project-reference configuration
instead of the web package's automatic-JSX transform, failing with `React is not
defined` before the probe executes.

**How to apply:** Import the web module inside a Playwright `page.evaluate`
against an isolated review server. Pure engine-only probes can stay in Node.

Do not use performance-timeline marks as acknowledgments in tests that install
Playwright's clock.

**Why:** The installed fake clock stubs `performance.mark` and returns an empty
array from `getEntriesByName`, so signal-count assertions can pass as `0 === 0`
even after the event occurs.

**How to apply:** Use a clock-independent acknowledgment counter in clock tests.
Re-probe this behavior after upgrading Playwright rather than assuming it changed.

When a browser probe imports helpers from an isolated Git worktree, import
Playwright from that same worktree.

**Why:** Playwright refuses to load two installed copies in one Node process,
even when their versions match.

**How to apply:** Do not combine main-workspace Playwright imports with helpers
that resolve Playwright from a worktree's own dependencies.

Prefer installed Poppler tools (`pdftoppm`, `pdftotext`, `pdfinfo`) for PDF review before probing Python.

**Why:** Invoking an unconfigured interpreter merely to check an import can automatically provision its runtime and change project configuration.

**How to apply:** Check available rendering tools first. If another runtime is genuinely needed, use the package-management workflow and account for its configuration changes.

Snapshot instrumentation counters immediately around the calls under measurement, before result-reporting code.

**Why:** Reference formatting and timezone diagnostics can themselves construct `Intl` formatters, falsely suggesting that a cached helper did extra work.

**How to apply:** Prepare reference values before sampling and compute deltas from saved endpoints; keep diagnostics outside the measured interval.

Measure production CSP violations around the action being tested, after startup.

**Why:** Zod performs a caught `Function` capability probe during startup that
generates a CSP violation even though the application continues normally. Counting
all violations from navigation can incorrectly blame a later image decoder.

**How to apply:** Record startup violations separately, then check for new
violations during the feature action. Do not weaken CSP to silence the probe.
When inspecting prepared image bytes, capture the Blob passed to
`URL.createObjectURL` rather than fetching its URL: the production policy permits
blob images but does not permit blob fetches under `connect-src`.

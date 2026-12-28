# ADR 0006: Template-First Platform Primitives

- **Status:** Accepted
- **Date:** 2026-12-28
- **Scope:** `src/template-engine.js`, `src/template-engine.css`,
  `tools/manifest.mjs`, `tests/template-engine.test.mjs`,
  `README.md`

## Context

Projects built on TemplateEngine (including 3D HUD shells, live
telemetry drawers, and reusable design-system widgets) repeatedly
re-implemented lifecycle teardown (`setInterval`, `ResizeObserver`,
event listeners, stream throttling), closed-Shadow-DOM context
sharing, async abort handling, popover positioning, and keyboard
accessibility boilerplate.

The design constraints are:
1. Keep `<template>` as the first-line single source of truth for
   style, markup, and declarative behavior.
2. Provide matching JS methods on `TemplateComponent` and the
   `TemplateEngine` singleton for thin imperative glue.
3. Preserve closed Shadow DOM and strict CSP (no `new Function`).
4. Do NOT add Light-DOM child adapters.
5. Remain 100% backward-compatible with existing components.

## Decision

1. **Shared `adoptedStyleSheets` & design tokens:** Collect all
   `<style>` tags inside a `<template>` into one cached, shared
   `CSSStyleSheet` per component class. Define default `--te-*`
   semantic tokens on `:host` in `src/template-engine.css`.
2. **Typed `data-props`:** Extend `data-props` to accept
   `name[:type][=default][!reflect]` while keeping untyped lists
   (`"icon, label"`) behaving identically to ADR 0005.
3. **Reactive lifecycle controllers:** Add `addController()`,
   `abortSignal`, `useInterval()`, `useResize()`, `useStream()`,
   and `useListener()` with matching `<template>` attributes
   (`data-interval`, `data-resize`, `data-stream`).
4. **Imperative host bridge & `data-static`:** Treat `data-static`
   as an opaque non-reconciled DOM boundary (allowing 60fps loops
   to own canvas/transforms directly) and expose `data-host` /
   `mountHost()` for `{ mount, sync, resize, dispose }` adapters.
5. **Closed-Shadow-DOM context:** Propagate values via bubbling,
   composed `te-context-request` CustomEvents (`data-provide` /
   `data-consume`, `provideContext` / `updateContext` /
   `consumeContext`) with automatic teardown on disconnect.
6. **Async tasks, overlays, and A11y:** Add `data-task` /
   `createTask()` (with `AbortSignal` cancellation of stale runs),
   `data-overlay` / `data-open` / `openOverlay()` /
   `closeOverlay()` (Popover API with fixed fallback), and
   `data-live`, `data-focus-trap`, `data-roving`.
7. **Schema, manifest, and diagnostics:** Expose `getSchema()`,
   `getManifest()`, `tools/manifest.mjs` (`custom-elements.json`),
   `setDiagnostics()`, `data-debug`, and `TemplateEngine.register()`.

## Trade-offs & Explicit Non-Goals

- **No Light-DOM adapters:** Explicitly excluded to preserve closed
  Shadow DOM encapsulation and avoid global style collisions.
- **Outside TE boundary:** 60fps render loops, 3D scene graphs,
  meshes, shaders, GPU resource pooling, charting internals, and
  domain state machines stay in imperative host modules bridged via
  `data-host` / `data-static`.

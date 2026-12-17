# ADR 0001: TemplateEngine Hardening & Runtime Improvements

- **Status:** Accepted
- **Date:** 2026-12-16
- **Scope:** `src/template-engine.js`

## Context

An audit of `src/template-engine.js` identified several reliability,
correctness, and performance gaps:

1. `#init()` and `#loadComponent()` did not `await` async `#register()`,
   creating a race where custom elements could be scanned or released
   before companion `./<name>.js` scripts finished loading and
   `customElements.define()` ran.
2. `#parseMethods()` used a naive brace/paren counter without tracking
   strings, template literals, comments, or regex literals, compiled
   `async function` declarations with synchronous `new Function()`, and
   overwrote external `data-script` methods when an inline
   `<script data-script>` block was also present.
3. `setProps()` rendered synchronously on every call, `#injectComponentStyles()`
   allocated and parsed a new `CSSStyleSheet` for `template-engine.css`
   per component instance, `#loadSharedStylesheet()` cached rejected
   promises indefinitely, `get refs()` walked the Shadow DOM on every
   access, and `#eval()` recompiled `new Function()` on every binding
   while swallowing errors silently.
4. Multiple `data-for` loops sharing a parent clobbered each other's
   rendered items, `:class` dropped static classes inside loops,
   nested loop event handlers lost outer loop variables, and
   `#applyAttribute()` checked `document.activeElement` (which never
   matches elements inside a Shadow DOM).
5. `disconnectedCallback()` permanently marked `state.destroyed = true`,
   preventing components moved in the DOM from re-mounting.

## Decision

Implement targeted fixes inside `src/template-engine.js` while keeping
existing component APIs and example templates 100% compatible:

- Await `Promise.all(registrations)` in `#init()` and `await
  this.#register(...)` in `#loadComponent()`.
- Add `#findMatchingDelimiter()` with string, template-literal `${...}`,
  comment, and regex-literal awareness; use `#splitArguments()` for
  parameters; compile `async function` via `AsyncFunction`; merge
  external and inline script methods via `Object.assign`.
- Coalesce `setProps()` renders and `onUpdate` callbacks using
  `queueMicrotask` (`#scheduleRender()`), while updating `state.props`
  synchronously for immediate `getProps()` reads.
- Reset `destroyed`/`mounted`/`initialized` on re-connection in
  `connectedCallback()`.
- Cache a single shared master `CSSStyleSheet` via `#getMasterSheet()`,
  evict failed `#loadSharedStylesheet()` entries from `#styleCache`,
  and cache `refs` in `state.refsCache` (invalidated on loop renders).
- Scope `data-for` items with per-loop IDs (`data-template-engine-loop-item`),
  preserve `:class` base classes in `#renderNode()`, merge ancestor
  loop contexts outer-to-inner in `#handleEvent()`, and check
  `element.getRootNode()?.activeElement` in `#applyAttribute()`.
- Cache compiled expressions in `#exprCache` (capped at 500 entries)
  and log `TemplateEngineExpressionError` warnings on evaluation errors.

## Trade-offs

- **Delimiter scanner vs. ES module exports:** Kept `#parseMethods()`
  (with proper lexical skipping) instead of requiring `export` syntax
  so existing inline `<script data-script>` blocks and IIFE companion
  scripts in `examples/` work unchanged.
- **Microtask batching:** Rapid `setProps()` calls now collapse into one
  DOM update per microtask. Any future caller expecting synchronous DOM
  mutations immediately after `setProps()` must await a microtask or
  hook into `onUpdate()`.
- **Bounded `new Function` cache vs. CSP AST parser:** Caching up to 500
  compiled functions removes per-render allocation churn with minimal
  complexity, leaving a full CSP-safe expression parser for a future
  milestone.
- **Per-loop DOM replacement vs. keyed diffing:** Scoping cleanup per
  loop ID eliminates sibling loop clobbering without adding `data-key`
  reconciliation complexity yet.

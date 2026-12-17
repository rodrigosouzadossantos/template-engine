# ADR 0002: Structural Conditionals and Event Modifiers

- **Status:** Accepted
- **Date:** 2026-12-17
- **Scope:** `src/template-engine.js`, `examples/`, `demo/`

## Context

1. `data-if` previously toggled `style.display = "none"` instead of
   removing falsy branches from the DOM, so hidden subtrees still
   evaluated bindings, kept nodes in Shadow DOM, and had no
   `data-else-if` / `data-else` chaining.
2. `@event` bindings lacked modifiers, forcing components such as
   `examples/todo-list.html` to write boilerplate wrappers like
   `handleKeydown(event)` or manual `preventDefault()` /
   `stopPropagation()` calls.

## Decision

1. **Structural `data-if` / `data-else-if` / `data-else`:**
   - Extract adjacent conditional chains around a `<!--te-if-->`
     comment anchor in `#extractCondChains()` before top-level
     `data-for` scanning so loops inside conditional blocks are
     only bound when their branch mounts.
   - Mount/unmount branch clones via `#renderCondChain()`,
     invalidating `state.refsCache` on branch changes and patching
     the active node in place when the active branch stays the same.
   - Support nested conditionals inside `data-for` items via
     `node.__templateEngineNestedConds`.
2. **`data-show`:**
   - Introduce `data-show="expr"` for cheap CSS `display: none`
     visibility toggling without unmounting DOM state.
3. **`@event` Modifiers:**
   - Parse dot-separated modifiers on `@event.mod1.mod2` attributes
     (`.prevent`, `.stop`, `.self`, `.once`, and key filters
     `.enter`, `.escape`/`.esc`, `.tab`, `.space`, `.up`, `.down`,
     `.left`, `.right`).
   - Run key/`.self` checks before `.prevent`/`.stop` so unmatched
     keys do not swallow default browser behavior.

## Trade-offs

- **Breaking change for callers expecting hidden `data-if` nodes:**
  Any template expecting a falsy `data-if` element to remain in the
  DOM (or keep form/component state while hidden) should switch to
  `data-show`.
- **Same-element `data-if` + `data-for`:** Conditional chains are
  extracted before loops; combine them by placing `data-if` on a
  wrapper (e.g., `<ul data-if="...">`) around `data-for` items.

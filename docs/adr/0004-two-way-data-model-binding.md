# ADR 0004: Two-Way Form Binding via data-model

- **Status:** Accepted
- **Date:** 2026-12-17
- **Scope:** `src/template-engine.js`, `examples/todo-list.html`, `demo/`

## Context

Form controls in components previously required pairing `:value` or
`:checked` with manual `@input` / `@change` handlers and `this.refs`
reads (for example, reading and clearing `this.refs.input.value` in
`examples/todo-list.html`). Adding a concise two-way binding
directive removes that boilerplate while staying compatible with
closed Shadow DOM event delegation and microtask-batched `setProps`.

## Decision

1. **Shadow-root delegation (`input` and `change`):**
   - Detect `data-model` / `data-model.*` during `#register()` and
     attach delegated `input` and `change` listeners on
     `state.shadow` only when at least one control uses `data-model`.
   - Route `select`, `checkbox`, `radio`, and `.lazy` text controls
     through `change`, and all other text/textarea controls through
     `input`.
2. **Modifiers:**
   - Support `.trim` (trims string input), `.number` (casts non-empty
     values via `Number(...)` when finite/non-NaN), and `.lazy`
     (syncs on `change` instead of `input`).
3. **DOM synchronization (`#applyModel`):**
   - Evaluate the `data-model` prop after loops/conditionals render
     (so `<select>` options rendered via `data-for` already exist)
     and update `checked` or `value` only when changed, allowing
     programmatic `setProps({ draft: '' })` to clear even focused
     inputs cleanly.

## Trade-offs

- **Top-level prop target:** `data-model="propName"` writes to
  `setProps({ [propName]: value })` rather than mutating nested prop
  paths in place, keeping state updates shallow and predictable.
- **Focused input coercion:** When `.trim` or `.number` transforms
  input on `input` events, `#applyModel` preserves in-progress typing
  on the focused control (e.g. trailing spaces or `"12."`) while
  programmatic updates such as `setProps({ draft: '' })` still clear
  or replace the field cleanly.

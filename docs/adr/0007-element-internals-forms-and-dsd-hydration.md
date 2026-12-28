# ADR 0007: ElementInternals Forms and DSD Hydration

- **Status:** Accepted
- **Date:** 2026-12-28
- **Scope:** `src/template-engine.js`, `tools/ssr.mjs`,
  `tools/manifest.mjs`, `tests/template-engine.test.mjs`,
  `README.md`

## Context

Two remaining platform gaps blocked TemplateEngine components from
native HTML form participation and server-rendered initial paint:

1. Custom elements inside `<form>` could not submit values through
   `FormData`, participate in native constraint validation, or
   respond to `<fieldset disabled>` and `form.reset()`.
2. Client-only rendering always called `this.attachShadow()` and
   hid the host until styles loaded, preventing hydration of
   server-rendered Declarative Shadow DOM (DSD) trees.

## Decision

1. **Form-Associated Custom Elements (`data-form`):**
   - Declaring `data-form` (or `data-form="propName"`, defaulting
     to `"value"`) sets `static formAssociated = true`.
   - Call `attachInternals()` once in `constructor()` (safe on all
     autonomous custom elements) and wire native callbacks
     (`formAssociatedCallback`, `formDisabledCallback`,
     `formResetCallback`, `formStateRestoreCallback`).
   - Sync form value and built-in constraint attributes
     (`required`, `minlength`, `maxlength`, `pattern`) via
     `#syncFormState()` unless custom validity is active via
     `setValidity()`.
   - Expose `internals`, `form`, `validity`, `validationMessage`,
     `setFormValue()`, `setValidity()`, `checkValidity()`, and
     `reportValidity()` on the component instance.
2. **Zero-Replacement DSD Hydration:**
   - Detect existing Shadow Roots via `internals.shadowRoot` (works
     for `shadowrootmode="closed"`) or `this.shadowRoot` (`"open"`).
   - When present, skip `attachShadow()`, skip hiding host
     visibility, keep existing server-rendered DOM nodes in place,
     bind listeners/directives directly onto them, invoke
     `onHydrate()`, and emit the `onHydrate` diagnostic hook.
   - Provide `tools/ssr.mjs` (`renderToDSD()`) to emit zero-dep
     DSD markup for SSR pipelines.

## Trade-offs & Non-Goals

- **No Light-DOM form fallbacks:** Keeps closed Shadow DOM intact.
- **Simple SSR binding pass:** `renderToDSD()` pre-fills direct
  `data-spot="prop"` / `data-text="prop"` bindings; complex loops
  and conditionals still hydrate and evaluate on the client.

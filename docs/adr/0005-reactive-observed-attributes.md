# ADR 0005: Reactive Observed Attributes via data-props

- **Status:** Accepted
- **Date:** 2026-12-17
- **Scope:** `src/template-engine.js`, `examples/`, `demo/`, `README.md`

## Context

Previously, host HTML attributes were read only once inside
`#mountComponent()`. Mutating attributes later via `setAttribute()` or
`removeAttribute()` did not re-render the component unless callers used
the JS `setProps()` API directly.

## Decision

1. **Declarative `data-props` opt-in (`observedAttributes`):**
   - Parse comma-separated attribute names from `data-props` on
     `<template>` during `#register()` and expose them via
     `TemplateComponent.observedAttributes`.
   - Implement `attributeChangedCallback(attrName, oldValue, newValue)`
     to parse values with `#parseAttributeValue()` (JSON when valid,
     otherwise string; `undefined` on `null` / `removeAttribute`) and
     forward updates through `this.setProps({ [attrName]: parsed })`.
2. **Non-clobbering mount initialization:**
   - Update `#mountComponent()` to populate any HTML attribute whose
     name is not already an own property of `state.props`, ensuring
     unobserved attributes and programmatic `options.props` both
     survive when `attributeChangedCallback` runs at upgrade time.

## Trade-offs

- **Explicit opt-in vs. MutationObserver on all attributes:** Using
  native `observedAttributes` via `data-props` avoids per-instance
  `MutationObserver` overhead while keeping existing components free of
  unintended re-renders when external styling/ARIA attributes change.
- **Lowercase HTML attribute names:** Per the Custom Elements spec,
  `observedAttributes` names are lowercased.

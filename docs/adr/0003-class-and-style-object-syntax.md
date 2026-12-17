# ADR 0003: Object and Array Syntax for :class and :style

- **Status:** Accepted
- **Date:** 2026-12-17
- **Scope:** `src/template-engine.js`, `examples/`, `demo/`

## Context

Template expressions previously forced `:class` and `:style` bindings
to build strings via ternaries and concatenation (such as
`:style="'background:' + color + '18'"` in `examples/stat-card.html`).
Now that the AST expression evaluator supports array and object
literals natively, supporting structured `:class` and `:style`
values removes boilerplate and aligns with modern template syntax.

## Decision

1. **`:class` formatting (`#formatClassValue`):**
   - Accept strings, nested arrays (recursively flattened), and
     plain objects (`{ className: truthyCondition }`), combining the
     resolved dynamic tokens with `data-template-engine-base-class`
     in both `#render()` and `#renderNode()`.
2. **`:style` binding (`#applyStyle` & `#toCssProperty`):**
   - For object values, preserve `--*` CSS custom properties, convert
     camelCase keys to kebab-case, apply each entry via
     `element.style.setProperty`, and track previously applied keys
     in `element.__templateEngineStyleKeys` so properties removed or
     set to `null`/`false`/`""` are cleaned up via `removeProperty`.
   - Keep string and nullish/false fallbacks so existing `:style`
     bindings remain backward compatible.

## Trade-offs

- **Per-property updates vs. `style` attribute replacement:** Using
  `style.setProperty` / `removeProperty` for object `:style` avoids
  clobbering unrelated inline styles (such as `display: none` from
  `data-show` on the same element).
- **Space-separated keys:** Keys in `:class` objects with truthy
  values are joined as-is; callers needing multiple classes per flag
  can pass them in array syntax (`['a', cond && 'b']`).

# TemplateEngine

An ultra-lightweight, zero-dependency reactive framework for
building encapsulated, reusable Web Components using native HTML5
`<template>` tags, closed Shadow DOM boundaries, and an
Ahead-of-Time (AOT) preloaded asset server.

---

## Core Architecture

The runtime lives in `src/template-engine.js` and scans elements
for declarative directives (`data-spot`, `data-text`, `data-if`,
`data-for`, `:attr`, `@event`, and `data-ref`). Styles are isolated
via `shadowRoot.adoptedStyleSheets`, text bindings update
`textContent` safely to avoid XSS, and component methods run bound
to a component proxy.

### Directory Layout

```text
├── src/                         # Framework core
│   ├── template-engine.js       # Web Component compiler & runtime
│   └── template-engine.css      # Master stylesheet for components
│
├── examples/                    # Self-contained component library
│   ├── counter-widget.html      # Component template (plus .js)
│   ├── app-drawer.html          # Navigation drawer (plus .js)
│   ├── data-table.html          # Markdown-like table (plus .js)
│   ├── profile-card.html        # Profile card with slots & props
│   └── ...                      # Additional UI widgets
│
├── demo/                        # Interactive playground
│   ├── index.html               # Component gallery & live sandbox
│   ├── index.css                # Playground layout styles
│   ├── playground.js            # Demo bootstrapper
│   └── readme-preview.html      # README preview page
│
├── tools/                       # Build & AOT dev server tooling
│   ├── build.config.json        # Build dirs & protected HTML tags
│   ├── rollup.config.js         # Rollup/SWC/Terser/PostCSS pipeline
│   ├── clean.js                 # Cleans dist/ before builds
│   ├── package.json             # Tooling scripts & dependencies
│   ├── server.mjs               # Node.js AOT memory-cached server
│   ├── server.py                # Python 3 AOT memory-cached server
│   ├── manifest.mjs             # Custom Elements Manifest generator
│   └── start.sh                 # Launcher (Node or Python fallback)
│
├── docs/adr/                    # Architecture Decision Records
├── custom-elements.json         # Generated component manifest
├── biome.json                   # Biome formatter & linter config
└── .gitignore                   # Excludes dist/, node_modules/, .env
```

---

## Direct Engine API

`window.TemplateEngine` exposes the singleton runtime. It awaits
master styles and inline `<template data-component>` registration,
then observes `document.body` via `MutationObserver` to auto-load
hyphenated custom elements (`./<name>.html`) on demand.

### 1. Initializing and Mounting Elements

Use `TemplateEngine.create(name, options)` to instantiate a
registered component with initial props and slotted content:

```javascript
import '/src/template-engine.js';

const myCard = TemplateEngine.create('profile-card', {
  props: {
    role: 'Systems Architect',
    status: 'Active'
  },
  slots: {
    actions: '<button class="btn">View Profile</button>'
  }
});

document.getElementById('app-container').appendChild(myCard);
```

### 2. State Updates, Batching, and Events

`setProps(newProps)` updates `state.props` synchronously (so
`this.getProps()` reflects changes immediately) while coalescing
DOM re-renders and `onUpdate(nextProps, prevProps)` hooks into a
single `queueMicrotask` flush:

```javascript
// Updates props synchronously; batches DOM render in microtask
myCard.setProps({
  status: 'Away'
});

// Listen for CustomEvents emitted via this.emit(name, detail)
myCard.addEventListener('status-changed', (event) => {
  console.log('User status changed to:', event.detail);
});
```

---

## Authoring Components

Components in `examples/` are HTML files containing a `<template
data-component="name">` element, optional `<style>` rules, and
method definitions via:

- Inline `<script data-script>` blocks or companion `./<name>.js`
  files (`<template data-script>`), merged when both are present.
- Native ES modules via `data-module` (`data-module="./path.mjs"`
  or bare `data-module` defaulting to `./<name>.js`), importing
  named function exports and function properties from `export
  default`. Pairing `data-module` with the AST evaluator lets
  scripted components run cleanly under strict CSP
  (`script-src 'self'`, without `'unsafe-eval'`).

### Directives Reference

- `data-spot="expr"` / `data-text="expr"`: Binds evaluated text via
  `element.textContent` (XSS-safe).
- `data-if="expr"` / `data-else-if="expr"` / `data-else`:
  Structurally mounts and unmounts conditional DOM branches around a
  comment anchor (falsy branches are not rendered or kept in DOM).
- `data-show="expr"`: Fast CSS `display: none` visibility toggle
  for frequently flipped elements without tearing down DOM state.
- `data-for="item in items"` / `data-for="(item, idx) in items"`:
  Renders scoped loop items per loop instance; nested loops retain
  outer loop variables in event handlers. Pair with
  `data-key="expr"` to reconcile DOM nodes in place by key,
  preserving element identity, child state, and input focus across
  reorders and updates.
- `:attr="expr"` / `:class="expr"` / `:style="expr"`: Binds dynamic
  attributes and DOM properties (`value`, `checked`, `disabled`,
  etc.). `:class` accepts strings, arrays, or `{ cls: cond }`
  objects while preserving static classes even inside loops.
  `:style` accepts strings or `{ prop: val }` objects (supporting
  camelCase keys, `--custom-prop` variables, and automatic removal
  of stale keys). `:value` skips overwriting the currently focused
  element inside Shadow DOM.
- `@event.modifier="handler(args)"`: Shadow-root delegated event
  handling supporting `event`, `e`, `$event`, loop variables, and
  chained modifiers: `.prevent`, `.stop`, `.self`, `.once`, plus
  key filters (`.enter`, `.escape`/`.esc`, `.tab`, `.space`, `.up`,
  `.down`, `.left`, `.right`).
- `data-ref="name"`: Exposes cached element lookup via `this.refs`
  (invalidated automatically when loops or `data-if` branches
  change).
- `data-model="prop"` / `data-model.trim.number.lazy="prop"`:
  Two-way binds `<input>` (text, checkbox, radio), `<textarea>`, and
  `<select>` controls to a component prop (`setProps({ [prop]: val })`),
  supporting `.trim`, `.number`, and `.lazy` modifiers.
- `data-props="prop1, prop2"` or typed
  `data-props="open:boolean=false!reflect; ttl:number=5000"`:
  Declares observed HTML attributes on `<template>` via
  `observedAttributes`. Supports `boolean`, `number`, `string`,
  `json` (`object`/`array`), defaults, and `!reflect` back to host
  attributes. Untyped names preserve raw JSON/string parsing.
- `data-interval="1000:onTick"`: Auto-cleaned `setInterval`
  controller bound to component lifecycle.
- `data-resize="onResize"`: Auto-cleaned `ResizeObserver` on the
  host element.
- `data-stream="sourceExpr:onEvent|throttle:150"`: Subscribes to
  an observable/callback/EventTarget source with optional trailing
  throttle and auto-unsubscribe on disconnect.
- `data-static`: Marks an element and its subtree as opaque so TE
  never reconciles or overwrites its text, children, or external
  `style.transform` updates.
- `data-host="factoryMethod"`: Mounts an imperative engine adapter
  returning `{ sync?, resize?, dispose? }` on the element (pairs
  naturally with `data-static` for WebGL/canvas/charts).
- `data-provide="key:expr"` / `data-consume="key:prop"`: Propagates
  reactive context across nested closed Shadow DOM boundaries via
  composed `te-context-request` events with auto-unsubscribe.
- `data-task="prop:method(arg1, arg2)"`: Runs an async method with
  `{ signal }`, exposes `{ status, pending, ready, error, data,
  run, cancel }`, cancels stale runs on arg change, and aborts on
  disconnect.
- `data-overlay="top|flip|clamp|offset:8|anchor:ref"` +
  `data-open="expr"`: Top-layer Popover positioning with viewport
  flip/clamp and fixed fallback; closes automatically on disconnect.
- `data-live="polite|assertive"`, `data-focus-trap="expr"`,
  `data-roving="selector"`: Declarative A11y helpers for live
  regions, Tab/Shift+Tab trapping with focus restore, and cyclic
  Arrow/Home/End roving tabindex.
- `data-events="changed, selected"` / `data-debug`: Declares events
  for component schema/manifest generation and enables per-component
  lifecycle/render debug logging.
- Multiple `<style>` tags in one `<template>` are merged into one
  shared `CSSStyleSheet` cached per component class and adopted via
  `shadowRoot.adoptedStyleSheets`. Default `--te-*` design tokens
  live on `:host` in `src/template-engine.css`.

### JS Interface (Component & Singleton)

Component instance methods (also available on `this` inside
component scripts):

- `abortSignal`: Lazily created `AbortSignal`, aborted on destroy.
- `addController(ctrl)`: Hooks `{ hostConnected, hostUpdated,
  hostDisconnected }` into component lifecycle.
- `useInterval(ms, fn)`, `useResize(targetOrFn, fn?)`,
  `useStream(source, fn, { throttleMs, event })`,
  `useListener(target, type, fn, opts?)`.
- `mountHost(elOrRef, { mount, sync?, resize?, dispose? })`.
- `provideContext(key, val)`, `updateContext(key, val)`,
  `consumeContext(key, cb)`.
- `createTask(name, runnerFn, depsFn?)`.
- `openOverlay(elOrRef, opts)`, `closeOverlay(elOrRef)`.
- `trapFocus(elOrRef, active)`, `bindRoving(elOrRef, selector)`.

`window.TemplateEngine` singleton additions:

- `register(name, templateOrHtml)`: Registers a `<template>` node
  or HTML string programmatically.
- `getSchema(name)`: Returns cloned component schema metadata
  (`props`, `events`, `provides`, `consumes`, `parts`, `cssVars`,
  `methods`, `stylesheets`).
- `getManifest()`: Returns a Custom Elements Manifest v1.0.0 JSON
  object for all registered components.
- `setDiagnostics(hooks | null)`: Registers `{ onMount, onRender,
  onUpdate, onDestroy, onError }` hooks (zero cost when `null`).

### Lifecycle & Methods

Method extraction supports both `function` and `async function`
declarations while safely skipping strings, template literals,
comments, and regex literals:

- `onMount()`: Runs after initial render and before assets finish
  loading; FOUC is prevented until fonts and `<img>` tags decode.
- `onUpdate(nextProps, prevProps)`: Runs after each batched
  microtask render triggered by `setProps()`.
- `onDestroy()`: Runs in `disconnectedCallback`; moving a component
  to a new DOM parent cleanly resets state so it re-mounts.

### Component Example

```html
<template data-component="profile-card" data-styles="extra.css">
  <div class="card-shell">
    <h3 data-spot="self.title">Fallback Name</h3>
    <span :class="statusClass" data-text="status">Offline</span>
    <p data-if="status === 'Active'">Working</p>

    <ul>
      <li data-for="(skill, idx) in skills">
        <span data-spot="skill">Skill</span>
        (<span data-spot="idx">0</span>)
      </li>
    </ul>

    <slot name="actions"></slot>
    <button data-ref="actionBtn" @click="toggleStatus()">
      Toggle Status
    </button>
  </div>

  <style>
    .card-shell {
      padding: 1.5rem;
      border: 1px solid #eee;
    }
  </style>

  <script data-script>
    function onMount() {
      this.title = this.getProps().name || 'Anonymous User';
    }

    async function toggleStatus() {
      const current = this.getProps().status;
      const next = current === 'Active' ? 'Away' : 'Active';

      this.setProps({ status: next });
      this.emit('status-changed', { status: next });
    }

    function onDestroy() {
      console.log('Component cleaned up.');
    }
  </script>
</template>
```

---

## Quick Start & Build Tooling

All server and build scripts live in `tools/` and operate relative
to the repository root.

### Running the AOT Dev Server

```bash
# Auto-select Node.js (tools/server.mjs) or Python 3 (server.py)
bash tools/start.sh

# Force the Python 3 AOT server
bash tools/start.sh -p

# Or run Node.js directly via npm
npm --prefix tools start
```

Open `http://localhost:8000` in your browser. Both dev servers scan
`examples`, `src`, and `demo` into memory on boot and serve flat
paths (such as `/counter-widget.html`) directly from RAM.

### Production Build (`dist/`)

```bash
npm --prefix tools run build
```

This runs `tools/clean.js` followed by Rollup (`tools/rollup.config.js`),
transpiling and minifying JS/CSS/HTML from `src/`, `examples/`, and
`demo/` into `dist/`.

### Verification (`tools/check.sh` & `tools/commit.sh`)

Run the compact verification suite (prints one summary line per check
and only emits details on failure):

```bash
# Full check: lint, fmt, <= 69 cols, emoji, bash -n, py AST, tests, build
npm --prefix tools run check

# Fast check (skip Rollup dist/ build)
npm --prefix tools run check:fast

# Format src/template-engine.js via Biome
npm --prefix tools run fmt

# Regenerate custom-elements.json from examples/*.html
npm --prefix tools run manifest
node tools/manifest.mjs --check

# Selective checks directly via Bash
bash tools/check.sh --only=lint,fmt,test

# Optional pre-commit --check, stage, SSH-sign commit, and verify
bash tools/commit.sh --check -m "feat(scope): summary" -- f1 f2
```

---

## Caching & Diagnostics

- **Stylesheets:** `template-engine.css` is compiled once into a
  shared `CSSStyleSheet` and adopted across all component instances.
  Failed shared stylesheet fetches are evicted from cache so retries
  can succeed.
- **Expressions:** Binding expressions are parsed into a cached AST
  (up to 500 entries) and evaluated without `new Function`,
  enabling strict CSP (`script-src 'self'` without `'unsafe-eval'`).
  Access to `__proto__`, `prototype`, and `constructor` is blocked,
  and invalid expressions log a `TemplateEngineExpressionError`
  warning.
- **Diagnostics:** Call `TemplateEngine.setDiagnostics(hooks)` or
  add `data-debug` on `<template>` to observe mount, render, update,
  destroy, and error hooks with timing.

---

## Boundaries & What Is Still Missing

### Intentionally Outside TE

- **Light-DOM child adapters:** Explicitly excluded to keep closed
  Shadow DOM encapsulation and prevent global CSS collisions.
- **60fps render loops & GPU engines:** Three.js meshes, shaders,
  raycasting, GPU resource pools, charting engines, and per-frame
  coordinate writes belong in imperative modules bridged through
  `data-host` / `data-static`.

### Not Yet Implemented

- **SSR / Declarative Shadow DOM hydration:** Client-side runtime
  only; no server-rendered template hydration pass yet.
- **Form-associated custom elements:** No `ElementInternals` form
  value, validity, or reset integration yet.
- **TypeScript `.d.ts` generation:** `custom-elements.json` is
  emitted, but `.d.ts` typings are not generated from it yet.
- **Nested-loop directive coverage:** `data-overlay` and
  `data-focus-trap` currently scan top-level template bindings only
  (not inside `data-for` or `data-if` branches).
- **Dynamic `data-stream` re-binding:** Changing the stream object
  prop after mount does not yet re-subscribe automatically.
- **Auto-loading inside closed Shadow Roots:** `MutationObserver`
  watches `document.body` only, so nested custom elements inside
  another component's closed Shadow Root must be pre-registered.
- **Shared template-engine CSS tokens adoption in examples:** Base
  `--te-*` tokens are defined on `:host`, while existing example
  templates still carry hardcoded hex values.
- **CI manifest drift check:** `node tools/manifest.mjs --check`
  is available locally but not yet wired into
  `.github/workflows/ci.yml`.
- **Animation / FLIP transitions & DevTools panel:** Not built yet.

# 🧩 TemplateEngine

An advanced, ultra-lightweight zero-dependency reactive framework designed to build encapsulated, reusable Web Components using native standard HTML5 `<template>` tags, Shadow DOM boundaries, and an Ahead-of-Time preloaded asset server.

---

## 🎯 Core Goal

The orchestration engine resides entirely inside **`src/template-engine.js`**. Instead of performing brittle regex text substitutions, this engine acts as a compiled runtime loop that scans elements for specialized semantic properties like **`data-spot`**, **`data-text`**, **`data-if`**, and **`data-for`**. It isolates layout presentations inside the Shadow DOM, dynamically updates nodes without layout thrashing, and automates isolated scoping for inline scripts and styles.

---

## 📂 Project Architecture

The repository separates the framework core utility code from component definitions and the diagnostic sandbox preview:

```text
├── src/                          # 🔥 THE FRAMEWORK CORE
│   ├── template-engine.js        # Compiles HTML template files into native Web Components
│   └── template-engine.css       # Main presentation framework structural rules
│
├── examples/                     # 🧱 COMPONENT LIBRARY
│   ├── counter-widget.html       # Isolated, self-contained template modules
│   ├── profile-card.html         
│   ├── data-table.html           
│   └── [more-widgets].html       
│
├── demo/                         # 🧪 VISUAL PLAYGROUND
│   ├── index.html                # Local preview testing dashboard
│   ├── index.css                 # Layout configurations for the preview dashboard
│   └── playground.js             # Client bootstrapper mounting elements into the view
│
├── server.mjs                    # Ahead-of-Time (AOT) memory-cached Node.js server
├── server.py                     # Ahead-of-Time (AOT) memory-cached Python 3 server
├── package.json                  # Sandbox scripts and project metadata configurations
└── start.sh                      # Environment initializer utility helper script
```

---

## ⚡ Direct Engine API Usage

The engine binds directly to the global window environment as a class utility (`window.TemplateEngine`). It automatically tracks component states using weak references, manages standard microtask queues, and watches DOM updates in real-time via a background `MutationObserver` loop.

### 1. Initializing and Mounting Elements
To dynamically build an isolated custom element, query the class constructor using **`TemplateEngine.create(name, options)`**:

```javascript
import '/src/template-engine.js';

// Create a component and pass initial props and slotted content declarations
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

### 2. State Modifications and Event Handling
Components use a specialized state controller proxy (`setProps()`) that mutates property models and schedules automated template node re-render adjustments safely:

```javascript
// Force an isolated reactive repaint on matching bound element nodes
myCard.setProps({
    status: 'Away'
});

// Capture native, escaped custom events dispatched out of the element shadow tree
myCard.addEventListener('status-changed', (event) => {
    console.log('User status changed to:', event.detail);
});
```

---

## 🧱 Authoring Self-Contained Components

Component source files (located inside `examples/`) are standard HTML files containing an encapsulated layout `<template>`, optional scoped styles, and local element action logic.

### Component Directives Reference
*   `data-spot="var"` or `data-text="var"`: Populates inner values safely using strict `textContent` DOM nodes to mitigate Cross-Site Scripting (XSS) anomalies.
*   `data-if="expression"`: Dynamically updates the elements' visibility inline state (`display: none`) according to truthy conditions.
*   `data-for="item in items"` or `data-for="(item, index) in items"`: Clones, loops, and appends a fragment array pattern onto parent DOM structures.
*   `@event-name="method(args)"`: Direct event delegate linking that resolves contextual logic blocks instantly inside the element tree.
*   `data-ref="name"`: Exposes a direct structural pointer to that node inside the local component instance via `this.refs.name`.

### Complete Component Blueprint Example (`examples/profile-card.html`)
```html
<template data-component="profile-card" data-styles="global-modifier.css">
  <div class="card-shell">
    <!-- Reactive Dynamic Text Node Spot -->
    <h3 data-spot="self.title">Fallback Name</h3>
    <span :class="statusClass" data-text="status">Offline</span>
    
    <!-- Conditional Rendering Element -->
    <p data-if="status === 'Active'">User is currently working.</p>

    <!-- Structural Iteration Loop List -->
    <ul>
      <li data-for="(skill, idx) in skills">
        Code: <span data-spot="skill">Skill</span> (Index: <span data-spot="idx">0</span>)
      </li>
    </ul>

    <!-- Native Layout Injections Slotted Containers -->
    <slot name="actions"></slot>

    <!-- Interactive Event Triggering -->
    <button data-ref="actionBtn" @click="toggleStatus()">Toggle Status</button>
  </div>

  <!-- Encapsulated Component Stylesheet (Adopted onto Shadow DOM) -->
  <style>
    .card-shell {
      padding: 1.5rem;
      border: 1px solid #eee;
    }
  </style>

  <!-- Self-Contained Lifecycle and Method Handlers Scripts -->
  <script data-script>
    function onMount() {
      console.log('Component mounted securely into the DOM! Element references:', this.refs);
      this.title = this.getProps().name || 'Anonymous User';
    }

    function toggleStatus() {
      const current = this.getProps().status;
      const nextStatus = current === 'Active' ? 'Away' : 'Active';
      
      this.setProps({ status: nextStatus });
      this.emit('status-changed', { status: nextStatus }); // Emits a CustomEvent
    }

    function onDestroy() {
      console.log('Component teardown execution cleanups complete.');
    }
  </script>
</template>
```

---

## ⚡ Quick Start & Development Servers

The project includes two custom implementation variants (`server.mjs` and `server.py`) that handle file routing entirely inside RAM to bypass standard browser cross-origin (CORS) blocks during asynchronous template lookups.

### Running via the Launcher Bootstrapper (`start.sh`)
The environment launcher automatically detects what runtime engine is active on your host system:
```bash
chmod +x start.sh

# 1. Automatic: Launches via Node.js if present, otherwise falls back to Python 3
./start.sh

# 2. Forced Fallback: Bypass Node.js and force execution via the custom Python script
./start.sh -p
```

### Alternative: Initializing directly via Node.js Package Managers
```bash
# Triggers the bash wrapper pipeline bootstrapper
npm start

# Runs the server.mjs instance directory loop directly
npm run dev
```

Navigate to your localized dev pipeline via your browser workspace: `http://localhost:8000`

---

## 🛠️ Core Server Mechanics (Ahead-of-Time Preloading)

Both development server environments utilize an identical structural asset lookup layout strategy:
* **Boot-Up Stacking Priority:** The filesystem automatically crawls directory layers inside a sequential hierarchy queue (`examples` → `src` → `demo`). Any overlapping filenames residing in your demo environment automatically overwrite previous values.
* **Double-Key Mapping Structure:** Files are cached via their folder paths (e.g., `demo/index.css`) and their clean fallback filenames (e.g., `index.css`). This structure allows the engine inside your browser to fetch flat assets instantly (like calling `/counter-widget.html`) directly mapping straight out of memory.

---

## 🔒 Execution Flow Security

1.  **Isolated Extraction (`innerHTML`):** The initial template assembly loads raw resource text configurations via a hidden workspace canvas to identify structural nodes, compile properties, and strip script strings.
2.  **XSS Sanitization Buffer (`textContent`):** When variable mutations map values down into `data-spot` or `data-text` nodes, properties strictly interact with element `.textContent` targets. Any raw code string values passed in are completely sterilized, neutralizing runtime cross-site scripting vulnerabilities.
3.  **Adopted Style Isolation (`CSSStyleSheet`):** Component style properties, along with imported variables from global files like `template-engine.css`, are loaded via `sheet.replace()` and bound onto the element's `shadowRoot.adoptedStyleSheets` array. This guarantees that component presentation metrics never leak out or interfere with global layout stylesheets.

(async () => {
  class TemplateEngineError extends Error {
    constructor(message, options = {}) {
      super(message, options);
      this.name = "TemplateEngineError";
    }
  }

  class TemplateEngineLoadError extends TemplateEngineError {
    constructor(message, options = {}) {
      super(message, options);
      this.name = "TemplateEngineLoadError";
    }
  }

  class TemplateEngineTemplateError extends TemplateEngineError {
    constructor(message, options = {}) {
      super(message, options);
      this.name = "TemplateEngineTemplateError";
    }
  }

  class TemplateEngineExpressionError extends TemplateEngineError {
    constructor(message, options = {}) {
      super(message, options);
      this.name = "TemplateEngineExpressionError";
    }
  }

  class TemplateEngine {
    static #PROPERTY_ATTRIBUTES = new Set([
      "value",
      "checked",
      "disabled",
      "selected",
      "readonly",
      "required",
      "hidden",
      "open",
      "multiple",
      "autofocus",
    ]);

    static #ASYNC_FUNCTION = Object.getPrototypeOf(
      async () => {},
    ).constructor;

    static #REGEX_KEYWORDS = new Set([
      "return",
      "throw",
      "typeof",
      "void",
      "delete",
      "await",
      "yield",
      "case",
      "in",
      "of",
      "else",
      "do",
    ]);

    static #BLOCKED_PROPS = new Set([
      "__proto__",
      "prototype",
      "constructor",
    ]);

    static #SAFE_GLOBALS = Object.freeze({
      Number,
      String,
      Boolean,
      Math,
      Array,
      Object,
      JSON,
      Date,
      isNaN,
      isFinite,
      parseInt,
      parseFloat,
      encodeURIComponent,
      decodeURIComponent,
      Infinity,
      NaN,
    });

    static #MULTI_OPS = [
      "===",
      "!==",
      "<=",
      ">=",
      "==",
      "!=",
      "&&",
      "||",
      "??",
    ];

    static #KEY_MODIFIERS = Object.freeze({
      enter: "Enter",
      escape: "Escape",
      esc: "Escape",
      tab: "Tab",
      space: " ",
      up: "ArrowUp",
      down: "ArrowDown",
      left: "ArrowLeft",
      right: "ArrowRight",
    });

    #registry = new Map();
    #loadingTrack = new Set();
    #waitingComponents = new Map();
    #knownHelpers = new Set();

    #componentState = new WeakMap();
    #proxyComponents = new WeakMap();

    #styleCache = new Map();
    #inlineStyleCache = new Map();
    #exprCache = new Map();
    #extraGlobalLinks = [];
    #masterCSSText = "";
    #masterStylesPromise = null;
    #masterSheetPromise = null;
    #loopCounter = 0;
    #initialized = false;
    #observer = null;

    static instance = new TemplateEngine();

    static {
      if (document.readyState === "loading") {
        document.addEventListener(
          "DOMContentLoaded",
          () => TemplateEngine.instance.#init(),
          { once: true },
        );
      } else {
        queueMicrotask(() =>
          TemplateEngine.instance.#init(),
        );
      }
    }

    #createComponentState() {
      return {
        element: null,

        props: {},
        methods: {},

        bindings: {
          spots: [],
          texts: [],
          attrs: [],
          models: [],
          shows: [],
          conds: [],
          loops: [],
        },

        initialized: false,
        mounted: false,
        destroyed: false,
        stylesInjected: false,
        ready: false,
        readyPromise: null,
        renderScheduled: false,
        pendingNewProps: null,
        pendingPrevProps: null,
        refsCache: null,

        shadow: null,
        container: null,

        proxy: null,
      };
    }

    #getState(component) {
      return this.#componentState.get(component);
    }

    #resolveComponent(value) {
      if (value && this.#proxyComponents.has(value)) {
        return this.#proxyComponents.get(value);
      }

      return value;
    }

    #createComponentProxy(component, state) {
      const proxy = new Proxy(component, {
        get(target, property, _receiver) {
          if (property === "_props") return state.props;
          if (property === "_methods") return state.methods;
          if (property === "_shadow") return state.shadow;
          if (property === "_container") {
            return state.container;
          }

          if (Object.hasOwn(state.methods, property)) {
            return state.methods[property];
          }

          const value = Reflect.get(
            target,
            property,
            target,
          );

          if (typeof value === "function") {
            return value.bind(target);
          }

          return value;
        },

        set(target, property, value, receiver) {
          if (property === "_props") {
            state.props = value || {};
            return true;
          }

          if (property === "_methods") {
            state.methods = value || {};
            return true;
          }

          return Reflect.set(
            target,
            property,
            value,
            receiver,
          );
        },

        has(target, property) {
          if (
            property === "_props" ||
            property === "_methods" ||
            property === "_shadow" ||
            property === "_container"
          ) {
            return true;
          }

          return Reflect.has(target, property);
        },
      });

      this.#proxyComponents.set(proxy, component);

      return proxy;
    }

    #walk(root, whatToShow, callback) {
      if (!root || typeof callback !== "function") return;

      if (
        whatToShow & NodeFilter.SHOW_ELEMENT &&
        root.nodeType === Node.ELEMENT_NODE
      ) {
        callback(root);
      }

      if (typeof document.createTreeWalker !== "function") {
        return;
      }

      const walker = document.createTreeWalker(
        root,
        whatToShow,
      );

      let currentNode = walker.nextNode();

      while (currentNode) {
        const nextNode = walker.nextNode();

        callback(currentNode);

        if (!currentNode.parentNode && nextNode) {
          walker.currentNode = nextNode;
        }

        currentNode = nextNode;
      }
    }

    #findElement(root, predicate) {
      let result = null;

      this.#walk(
        root,
        NodeFilter.SHOW_ELEMENT,
        (element) => {
          if (!result && predicate(element)) {
            result = element;
          }
        },
      );

      return result;
    }

    async #init() {
      if (this.#initialized) return;

      this.#initialized = true;
      this.#masterStylesPromise = this.#loadMasterStyles();

      await this.#masterStylesPromise;

      const registrations = [];

      this.#walk(
        document,
        NodeFilter.SHOW_ELEMENT,
        (element) => {
          if (
            element.tagName.toLowerCase() !== "template" ||
            !element.hasAttribute("data-component")
          ) {
            return;
          }

          const name = element.dataset.component
            ?.trim()
            .toLowerCase();

          if (name) {
            registrations.push(
              this.#register(name, element),
            );
          }
        },
      );

      if (registrations.length) {
        await Promise.all(registrations);
      }

      if (document.body) {
        this.#scanAndLoad(document.body);

        if (!this.#observer) {
          this.#observer = new MutationObserver(
            (mutations) => {
              for (const mutation of mutations) {
                for (const node of mutation.addedNodes) {
                  if (node.nodeType === Node.ELEMENT_NODE) {
                    this.#scanAndLoad(node);
                  }
                }
              }
            },
          );

          this.#observer.observe(document.body, {
            childList: true,
            subtree: true,
          });
        }
      }
    }

    async #loadMasterStyles() {
      try {
        const response = await fetch(
          "./template-engine.css",
          {
            cache: "no-cache",
          },
        );

        if (!response.ok) {
          throw new TemplateEngineLoadError(
            `HTTP ${response.status}`,
          );
        }

        const cssText = await response.text();

        this.#extraGlobalLinks = [];

        const importRegex =
          /(?:\/\*[\s\S]*?\*\/)|(?:\/\/[^\n]*)|@import\s+(?:url\(\s*['"]?([^'")]+)['"]?\s*\)|['"]([^'"]+)['"])\s*;/g;

        for (const match of cssText.matchAll(importRegex)) {
          const url = match[1] || match[2];

          if (!url) continue;

          this.#extraGlobalLinks.push(url);

          const existingImport = this.#findElement(
            document.head,
            (element) =>
              element.tagName.toLowerCase() === "link" &&
              element.dataset.templateEngineImport === url,
          );

          if (!existingImport) {
            const link = document.createElement("link");
            link.rel = "stylesheet";
            link.href = url;
            link.dataset.templateEngineImport = url;
            document.head.appendChild(link);
          }
        }

        this.#masterCSSText = cssText.replace(
          importRegex,
          "",
        );

        window.dispatchEvent(
          new CustomEvent("engine-styles-loaded"),
        );
      } catch (error) {
        console.warn(
          "[TemplateEngine] Could not load template-engine.css:",
          error,
        );
      }
    }

    #scanAndLoad(root) {
      if (!root || root.nodeType !== Node.ELEMENT_NODE) {
        return;
      }

      const rootName = root.tagName.toLowerCase();

      if (this.#knownHelpers.has(rootName)) return;

      if (
        rootName.includes("-") &&
        !this.#registry.has(rootName) &&
        !this.#knownHelpers.has(rootName)
      ) {
        this.#queueOrLoad(rootName, root);
        return;
      }

      this.#walk(
        root,
        NodeFilter.SHOW_ELEMENT,
        (element) => {
          if (element === root) {
            return;
          }

          const tagName = element.tagName.toLowerCase();

          if (this.#knownHelpers.has(tagName)) return;

          let parent = element.parentElement;
          let blockedBy = null;

          while (parent && parent !== root) {
            const parentName = parent.tagName.toLowerCase();

            if (
              parentName.includes("-") &&
              !this.#registry.has(parentName) &&
              !this.#knownHelpers.has(parentName)
            ) {
              blockedBy = parentName;
              break;
            }

            parent = parent.parentElement;
          }

          if (blockedBy) {
            if (!this.#waitingComponents.has(blockedBy)) {
              this.#waitingComponents.set(
                blockedBy,
                new Set(),
              );
            }

            this.#waitingComponents
              .get(blockedBy)
              .add(element);

            return;
          }

          if (
            tagName.includes("-") &&
            !this.#registry.has(tagName) &&
            !this.#knownHelpers.has(tagName)
          ) {
            this.#queueOrLoad(tagName, element);
          }
        },
      );
    }

    #queueOrLoad(name, element) {
      if (this.#loadingTrack.has(name)) {
        if (!this.#waitingComponents.has(name)) {
          this.#waitingComponents.set(name, new Set());
        }

        this.#waitingComponents.get(name).add(element);

        return;
      }

      this.#loadComponent(name);
    }

    async #loadComponent(name) {
      name = name.toLowerCase();

      if (this.#loadingTrack.has(name)) return;

      this.#loadingTrack.add(name);

      try {
        const response = await fetch(`./${name}.html`, {
          cache: "no-cache",
        });

        if (!response.ok) {
          throw new TemplateEngineLoadError(
            `Could not load ./${name}.html: HTTP ${response.status}`,
          );
        }

        const html = await response.text();
        const parser = new DOMParser();
        const parsedDocument = parser.parseFromString(
          html,
          "text/html",
        );

        const template =
          this.#findElement(
            parsedDocument,
            (element) =>
              element.tagName.toLowerCase() ===
                "template" &&
              element.hasAttribute("data-component"),
          ) ||
          this.#findElement(
            parsedDocument,
            (element) =>
              element.tagName.toLowerCase() === "template",
          );

        if (!template) {
          throw new TemplateEngineTemplateError(
            `No <template> found in ./${name}.html`,
          );
        }

        const templateName =
          template.dataset.component
            ?.trim()
            .toLowerCase() || name;

        await this.#register(templateName, template);
        this.#releaseWaiting(templateName);
      } catch (error) {
        console.error(
          `[TemplateEngine] Auto-load failed for <${name}>:`,
          error,
        );
        this.#loadingTrack.delete(name);
      }
    }

    #releaseWaiting(name) {
      const waiting = this.#waitingComponents.get(name);

      if (!waiting) return;

      this.#waitingComponents.delete(name);

      for (const element of waiting) {
        if (!element?.isConnected) continue;
        this.#scanAndLoad(element);
      }
    }

    async #loadModuleMethods(moduleSpec, name) {
      const raw = moduleSpec.trim() || `./${name}.js`;

      try {
        const moduleUrl = new URL(raw, document.baseURI).href;
        const mod = await import(moduleUrl);
        const methods = {};

        if (mod?.default && typeof mod.default === "object") {
          for (const [key, val] of Object.entries(
            mod.default,
          )) {
            if (typeof val === "function") {
              methods[key] = val;
            }
          }
        }

        for (const [key, val] of Object.entries(mod)) {
          if (
            key !== "default" &&
            typeof val === "function"
          ) {
            methods[key] = val;
          }
        }

        return methods;
      } catch (error) {
        console.error(
          `[TemplateEngine] Failed to load module ` +
            `"${raw}" for <${name}>:`,
          error,
        );
        return {};
      }
    }

    async #register(name, templateElement) {
      name = String(name || "")
        .trim()
        .toLowerCase();

      if (!name || !templateElement) return;

      if (customElements.get(name)) {
        this.#registry.set(name, templateElement);
        this.#loadingTrack.add(name);
        return;
      }

      if (this.#registry.has(name)) return;

      this.#registry.set(name, templateElement);
      this.#loadingTrack.add(name);

      let dataScript = "";
      let moduleMethods = {};

      if (templateElement.hasAttribute("data-module")) {
        moduleMethods = await this.#loadModuleMethods(
          templateElement.getAttribute("data-module") || "",
          name,
        );
      }

      if (templateElement.hasAttribute("data-script")) {
        try {
          const scriptResponse = await fetch(
            `./${name}.js`,
            {
              cache: "no-cache",
            },
          );

          if (!scriptResponse.ok) {
            throw new TemplateEngineLoadError(
              `Could not load companion script ./${name}.js: HTTP ${scriptResponse.status}`,
            );
          }

          dataScript = await scriptResponse.text();
        } catch (scriptError) {
          console.error(
            `Failed to fetch script string:`,
            scriptError,
          );
        }
      }

      const helpers =
        templateElement.getAttribute("data-helpers") || "";

      helpers
        .split(",")
        .map((value) => value.trim().toLowerCase())
        .filter(Boolean)
        .forEach((helper) => {
          this.#knownHelpers.add(helper);
        });

      const stylesheets =
        templateElement
          .getAttribute("data-styles")
          ?.split(",")
          .map((value) => value.trim())
          .filter(Boolean) || [];

      const observedProps =
        templateElement
          .getAttribute("data-props")
          ?.split(",")
          .map((value) => value.trim().toLowerCase())
          .filter(Boolean) || [];

      const styleElement = this.#findElement(
        templateElement.content,
        (element) =>
          element.tagName.toLowerCase() === "style",
      );

      const styleText = styleElement?.textContent || "";

      const scriptElement = this.#findElement(
        templateElement.content,
        (element) =>
          element.tagName.toLowerCase() === "script" &&
          element.hasAttribute("data-script"),
      );

      const scriptText = scriptElement?.textContent || "";
      const content =
        templateElement.content.cloneNode(true);

      this.#walk(
        content,
        NodeFilter.SHOW_ELEMENT,
        (element) => {
          const tagName = element.tagName.toLowerCase();
          if (tagName === "style" || tagName === "script") {
            element.remove();
          }
        },
      );

      const wrapper = document.createElement("div");
      wrapper.appendChild(content);

      const templateHTML = wrapper.innerHTML;
      const eventTypes = new Set();
      let hasModel = false;

      this.#walk(
        templateElement.content,
        NodeFilter.SHOW_ELEMENT,
        (element) => {
          if (this.#findModelAttr(element)) {
            hasModel = true;
          }

          for (const attribute of element.attributes) {
            if (attribute.name.startsWith("@")) {
              const base = attribute.name
                .slice(1)
                .split(".")[0];
              if (base) eventTypes.add(base);
            }
          }
        },
      );

      const engine = this;

      class TemplateComponent extends HTMLElement {
        static get observedAttributes() {
          return observedProps;
        }

        constructor() {
          super();

          const state = engine.#createComponentState();

          state.element = this;
          state.shadow = this.attachShadow({
            mode: "closed",
          });
          state.proxy = engine.#createComponentProxy(
            this,
            state,
          );

          engine.#componentState.set(this, state);
          this.style.visibility = "hidden";

          state.readyPromise = engine.#initializeComponent(
            this,
            state,
            stylesheets,
            styleText,
            templateHTML,
            dataScript,
            scriptText,
            moduleMethods,
            eventTypes,
            hasModel,
            name,
          );
        }

        connectedCallback() {
          const state = engine.#getState(this);

          if (!state) return;

          if (state.destroyed) {
            state.destroyed = false;
            state.mounted = false;
            state.initialized = false;
          }

          if (state.initialized) return;

          state.initialized = true;

          state.readyPromise
            .then(() => {
              if (
                !engine.#getState(this) ||
                state.destroyed
              ) {
                return;
              }
              engine.#mountComponent(this);
            })
            .catch((error) => {
              console.error(
                `[TemplateEngine] Component <${name}> initialization failed:`,
                error,
              );
            });
        }

        disconnectedCallback() {
          const state = engine.#getState(this);

          if (state?.mounted && !state.destroyed) {
            if (typeof this.onDestroy === "function") {
              this.onDestroy.call(state.proxy);
            }
            state.destroyed = true;
            state.mounted = false;
          }
        }

        attributeChangedCallback(
          attrName,
          oldValue,
          newValue,
        ) {
          if (oldValue === newValue) return;
          const state = engine.#getState(this);
          if (!state) return;

          const parsed =
            engine.#parseAttributeValue(newValue);
          this.setProps({ [attrName]: parsed });
        }

        setProps(newProps = {}) {
          const component = engine.#resolveComponent(this);
          const state = engine.#getState(component);

          if (!state) {
            return;
          }

          if (!state.pendingPrevProps) {
            state.pendingPrevProps = { ...state.props };
          }

          state.pendingNewProps = {
            ...(state.pendingNewProps || {}),
            ...newProps,
          };

          state.props = {
            ...state.props,
            ...newProps,
          };

          if (state.mounted) {
            engine.#scheduleRender(component);
          }
        }

        getProps() {
          const component = engine.#resolveComponent(this);
          const state = engine.#getState(component);

          return {
            ...(state?.props || {}),
          };
        }

        emit(name, detail = {}) {
          const component = engine.#resolveComponent(this);

          if (
            !component ||
            typeof component.dispatchEvent !== "function"
          ) {
            return;
          }

          component.dispatchEvent(
            new CustomEvent(name, {
              detail,
              bubbles: true,
              composed: true,
            }),
          );
        }

        get refs() {
          const component = engine.#resolveComponent(this);
          const state = engine.#getState(component);

          if (!state?.shadow) {
            return {};
          }

          if (state.refsCache) {
            return state.refsCache;
          }

          const refs = {};

          engine.#walk(
            state.shadow,
            NodeFilter.SHOW_ELEMENT,
            (element) => {
              if (element.hasAttribute("data-ref")) {
                refs[element.dataset.ref] = element;
              }
            },
          );

          state.refsCache = refs;

          return refs;
        }

        get _shadow() {
          const state = engine.#getState(this);
          return state?.shadow || null;
        }

        get _container() {
          const state = engine.#getState(this);
          return state?.container || null;
        }
      }

      customElements.define(name, TemplateComponent);
    }

    async #initializeComponent(
      component,
      state,
      stylesheets,
      styleText,
      templateHTML,
      dataScript,
      scriptText,
      moduleMethods,
      eventTypes,
      hasModel,
      name,
    ) {
      try {
        if (this.#masterStylesPromise) {
          await this.#masterStylesPromise;
        }

        await this.#injectComponentStyles(
          component,
          state,
          stylesheets,
          styleText,
        );

        const container = document.createElement("div");
        container.className = "template-engine-root";
        container.innerHTML = templateHTML;

        state.shadow.appendChild(container);
        state.container = container;
        state.refsCache = null;

        if (dataScript.trim()) {
          Object.assign(
            state.methods,
            this.#parseMethods(dataScript, name),
          );
        }

        if (scriptText.trim()) {
          Object.assign(
            state.methods,
            this.#parseMethods(scriptText, name),
          );
        }

        if (moduleMethods) {
          Object.assign(state.methods, moduleMethods);
        }

        for (const [methodName, method] of Object.entries(
          state.methods,
        )) {
          component[methodName] = method.bind(state.proxy);
        }

        this.#scanBindings(container, state.bindings);

        for (const eventType of eventTypes) {
          const prefix = `@${eventType}`;

          state.shadow.addEventListener(
            eventType,
            (event) => {
              let target = event.target;

              while (target && target !== state.shadow) {
                if (target.nodeType === Node.ELEMENT_NODE) {
                  let handled = false;

                  for (const attr of Array.from(
                    target.attributes,
                  )) {
                    if (
                      attr.name !== prefix &&
                      !attr.name.startsWith(`${prefix}.`)
                    ) {
                      continue;
                    }

                    const mods = attr.name
                      .slice(1)
                      .split(".")
                      .slice(1);

                    if (
                      this.#runEventModifiers(
                        event,
                        target,
                        attr.name,
                        mods,
                      )
                    ) {
                      handled = true;
                      this.#handleEvent(
                        component,
                        attr.value.trim(),
                        event,
                        target,
                      );
                    }
                  }

                  if (handled) return;
                }
                target = target.parentElement;
              }
            },
          );
        }

        if (hasModel) {
          const onModel = (event) => {
            this.#handleModelEvent(component, event);
          };
          state.shadow.addEventListener("input", onModel);
          state.shadow.addEventListener("change", onModel);
        }

        state.ready = true;
      } catch (error) {
        state.ready = false;
        throw error;
      }
    }

    #scheduleRender(component) {
      const state = this.#getState(component);

      if (!state || state.renderScheduled) return;

      state.renderScheduled = true;

      queueMicrotask(() => {
        state.renderScheduled = false;

        const nextProps = state.pendingNewProps || {};
        const prevProps = state.pendingPrevProps || {};

        state.pendingNewProps = null;
        state.pendingPrevProps = null;

        if (!state.mounted || state.destroyed) return;

        this.#render(component);

        if (typeof component.onUpdate === "function") {
          component.onUpdate.call(
            state.proxy,
            nextProps,
            prevProps,
          );
        }
      });
    }

    #parseAttributeValue(value) {
      if (value === null) return undefined;
      try {
        return JSON.parse(value);
      } catch {
        return value;
      }
    }

    async #mountComponent(component) {
      const state = this.#getState(component);

      if (
        !state?.ready ||
        state.mounted ||
        state.destroyed
      ) {
        return;
      }

      for (const attribute of component.attributes) {
        const name = attribute.name;
        const value = attribute.value;

        if (Object.hasOwn(state.props, name)) {
          continue;
        }

        if (
          name === "style" &&
          value.trim() === "visibility: hidden;"
        ) {
          continue;
        }

        state.props[name] = this.#parseAttributeValue(value);
      }

      this.#render(component);

      if (typeof component.onMount === "function") {
        component.onMount.call(state.proxy);
        this.#render(component);
      }

      await this.#waitForAssets(state.shadow);

      if (state.destroyed) return;

      state.mounted = true;
      component.style.visibility = "";
    }

    async #waitForAssets(root) {
      const waits = [];

      if (document.fonts?.ready) {
        waits.push(document.fonts.ready.catch(() => {}));
      }

      if (root) {
        const images = [...root.querySelectorAll("img")];

        for (const image of images) {
          if (image.complete) {
            if (typeof image.decode === "function") {
              waits.push(image.decode().catch(() => {}));
            }
            continue;
          }

          waits.push(
            new Promise((resolve) => {
              const done = () => resolve();

              image.addEventListener("load", done, {
                once: true,
              });
              image.addEventListener("error", done, {
                once: true,
              });
            }),
          );
        }
      }

      if (waits.length) {
        await Promise.all(waits);
      }
    }

    #loadSharedStylesheet(url) {
      let sheetPromise = this.#styleCache.get(url);

      if (!sheetPromise) {
        sheetPromise = (async () => {
          const response = await fetch(url);
          if (!response.ok)
            throw new Error(`HTTP ${response.status}`);

          let cssText = await response.text();
          const stylesheetBase = new URL("./", url).href;

          cssText = cssText.replace(
            /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi,
            (match, _quote, resourceURL) => {
              const value = resourceURL.trim();
              if (
                !value ||
                value.startsWith("#") ||
                value.startsWith("data:") ||
                value.match(/^(https?:)?\/\//)
              )
                return match;

              try {
                return `url("${new URL(value, stylesheetBase).href}")`;
              } catch {
                return match;
              }
            },
          );

          const fontFaceRegex = /@font-face\s*\{[^}]*\}/gi;
          const fontFaces = cssText.match(fontFaceRegex);

          if (fontFaces) {
            let globalStyle = document.getElementById(
              "template-engine-global-fonts",
            );

            if (!globalStyle) {
              globalStyle = document.createElement("style");
              globalStyle.id =
                "template-engine-global-fonts";
              document.head.appendChild(globalStyle);
            }

            // Filter out fonts that have already been injected
            const currentFonts = globalStyle.textContent;
            const newFonts = fontFaces.filter(
              (font) => !currentFonts.includes(font),
            );

            if (newFonts.length > 0) {
              globalStyle.textContent +=
                (currentFonts ? "\n" : "") +
                newFonts.join("\n");
            }

            cssText = cssText.replace(fontFaceRegex, "");
          }

          const importRegex = /@import\s+[^;]+;/gi;
          cssText = cssText.replace(importRegex, "");

          const sheet = new CSSStyleSheet();
          await sheet.replace(cssText);
          return sheet;
        })().catch((error) => {
          this.#styleCache.delete(url);
          throw error;
        });

        this.#styleCache.set(url, sheetPromise);
      }

      return sheetPromise;
    }

    #getMasterSheet() {
      if (!this.#masterCSSText) return null;

      if (!this.#masterSheetPromise) {
        this.#masterSheetPromise = (async () => {
          const sheet = new CSSStyleSheet();
          await sheet.replace(this.#masterCSSText);
          return sheet;
        })().catch((error) => {
          this.#masterSheetPromise = null;
          throw error;
        });
      }

      return this.#masterSheetPromise;
    }

    async #injectComponentStyles(
      component,
      state,
      stylesheets,
      styleText,
    ) {
      if (state.stylesInjected) return;
      state.stylesInjected = true;

      const componentName = component.tagName.toLowerCase();
      const sheetsToAdopt = [];

      for (const stylesheetURL of stylesheets) {
        try {
          const absoluteURL = new URL(
            stylesheetURL,
            document.baseURI,
          ).href;
          sheetsToAdopt.push(
            await this.#loadSharedStylesheet(absoluteURL),
          );
        } catch (error) {
          console.error(
            `[TemplateEngine] Failed to load "${stylesheetURL}":`,
            error,
          );
        }
      }

      for (const url of this.#extraGlobalLinks) {
        try {
          const absoluteURL = new URL(url, document.baseURI)
            .href;
          sheetsToAdopt.push(
            await this.#loadSharedStylesheet(absoluteURL),
          );
        } catch (error) {
          console.error(
            `[TemplateEngine] Failed to load global "${url}":`,
            error,
          );
        }
      }

      if (this.#masterCSSText) {
        const masterSheet = await this.#getMasterSheet();
        if (masterSheet) {
          sheetsToAdopt.push(masterSheet);
        }
      }

      if (styleText) {
        let inlinePromise =
          this.#inlineStyleCache.get(componentName);

        if (!inlinePromise) {
          inlinePromise = (async () => {
            let processedText = styleText;
            const extractedUrls = [];

            const importRegex =
              /@import\s+(?:url\(\s*['"]?([^'")]+)['"]?\s*\)|['"]([^'"]+)['"])\s*;/gi;
            processedText = processedText.replace(
              importRegex,
              (_match, url1, url2) => {
                const url = (url1 || url2).trim();
                if (url) extractedUrls.push(url);
                return "";
              },
            );

            const sheet = new CSSStyleSheet();
            await sheet.replace(processedText);

            return { sheet, extractedUrls };
          })();

          this.#inlineStyleCache.set(
            componentName,
            inlinePromise,
          );
        }

        const { sheet, extractedUrls } =
          await inlinePromise;
        sheetsToAdopt.push(sheet);

        for (const url of extractedUrls) {
          try {
            sheetsToAdopt.push(
              await this.#loadSharedStylesheet(url),
            );
          } catch (error) {
            console.error(
              `[TemplateEngine] Failed to load inline import "${url}":`,
              error,
            );
          }
        }
      }

      state.shadow.adoptedStyleSheets = [
        ...state.shadow.adoptedStyleSheets,
        ...sheetsToAdopt,
      ];
    }

    create(name, options = {}) {
      name = String(name).trim().toLowerCase();

      const Constructor = customElements.get(name);

      if (!Constructor) {
        throw new TemplateEngineError(
          `[TemplateEngine] Component <${name}> is not registered.`,
        );
      }

      let element;

      try {
        element = new Constructor();
      } catch {
        element = document.createElement(name);
      }

      const state = this.#getState(element);

      if (state && options.props) {
        state.props = {
          ...options.props,
        };
      }

      if (options.slots) {
        for (const [slotName, content] of Object.entries(
          options.slots,
        )) {
          const values = Array.isArray(content)
            ? content
            : [content];

          for (const value of values) {
            try {
              if (typeof value === "string") {
                const wrapper =
                  document.createElement("div");
                wrapper.innerHTML = value;

                for (const node of [
                  ...wrapper.childNodes,
                ]) {
                  try {
                    const clone = node.cloneNode(true);
                    if (
                      clone.nodeType === Node.ELEMENT_NODE
                    ) {
                      clone.setAttribute("slot", slotName);
                    }
                    element.appendChild(clone);
                  } catch (cloneError) {
                    console.warn(
                      `[TemplateEngine] Skipped uncloneable string node for slot "${slotName}":`,
                      cloneError,
                    );
                  }
                }
              } else if (value instanceof Node) {
                if (
                  value instanceof Document ||
                  value instanceof ShadowRoot
                ) {
                  console.warn(
                    `[TemplateEngine] Ignored invalid slot content: Cannot clone Document or ShadowRoot into slot "${slotName}".`,
                  );
                  continue;
                }

                try {
                  const clone = value.cloneNode(true);
                  if (
                    clone.nodeType === Node.ELEMENT_NODE
                  ) {
                    clone.setAttribute("slot", slotName);
                  }
                  element.appendChild(clone);
                } catch (cloneError) {
                  console.warn(
                    `[TemplateEngine] Skipped uncloneable node for slot "${slotName}":`,
                    cloneError,
                  );
                }
              }
            } catch (slotError) {
              console.warn(
                `[TemplateEngine] Error parsing slot "${slotName}":`,
                slotError,
              );
            }
          }
        }
      }

      return element;
    }

    #findMatchingDelimiter(
      source,
      startIndex,
      openChar,
      closeChar,
    ) {
      let depth = 0;
      let quote = null;
      let inRegex = false;
      let inRegexClass = false;
      let prevChar = "";
      const templateBraces = [];

      for (let i = startIndex; i < source.length; i++) {
        const char = source[i];
        const next = source[i + 1];

        if (quote) {
          if (char === "\\") {
            i++;
            continue;
          }

          if (
            quote === "`" &&
            char === "$" &&
            next === "{"
          ) {
            templateBraces.push(0);
            quote = null;
            i++;
            prevChar = "{";
            continue;
          }

          if (char === quote) {
            quote = null;
            prevChar = char;
          }

          continue;
        }

        if (inRegex) {
          if (char === "\\") {
            i++;
            continue;
          }

          if (char === "[") {
            inRegexClass = true;
            continue;
          }

          if (char === "]" && inRegexClass) {
            inRegexClass = false;
            continue;
          }

          if (char === "/" && !inRegexClass) {
            inRegex = false;
            prevChar = "/";
          }

          continue;
        }

        if (char === "/" && next === "/") {
          while (
            i < source.length &&
            source[i] !== "\n"
          ) {
            i++;
          }
          continue;
        }

        if (char === "/" && next === "*") {
          i += 2;
          while (
            i < source.length &&
            !(
              source[i] === "*" &&
              source[i + 1] === "/"
            )
          ) {
            i++;
          }
          i++;
          continue;
        }

        if (char === "/") {
          const before = source
            .slice(Math.max(0, i - 16), i)
            .trimEnd();
          const wordMatch = before.match(/([A-Za-z_$][\w$]*)$/);
          const isRegexStart =
            !prevChar ||
            "(=,:[!&|?{};~^+-*%<>".includes(prevChar) ||
            (wordMatch &&
              TemplateEngine.#REGEX_KEYWORDS.has(
                wordMatch[1],
              ));

          if (isRegexStart) {
            inRegex = true;
            continue;
          }
        }

        if (
          char === "'" ||
          char === '"' ||
          char === "`"
        ) {
          quote = char;
          continue;
        }

        if (templateBraces.length > 0) {
          const top = templateBraces.length - 1;

          if (char === "{") {
            templateBraces[top]++;
          } else if (char === "}") {
            if (templateBraces[top] === 0) {
              templateBraces.pop();
              quote = "`";
              continue;
            }
            templateBraces[top]--;
          }
        }

        if (char === openChar) {
          depth++;
        } else if (char === closeChar) {
          depth--;
          if (depth === 0) {
            return i;
          }
        }

        if (!/\s/.test(char)) {
          prevChar = char;
        }
      }

      return -1;
    }

    #parseMethods(script, template) {
      const methods = {};
      const methodPattern =
        /(?:^|[\s;{}])(async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/;
      let cursor = 0;

      while (cursor < script.length) {
        const match = script
          .slice(cursor)
          .match(methodPattern);

        if (!match) break;

        const isAsync = Boolean(match[1]);
        const name = match[2];
        const openParen =
          cursor + match.index + match[0].lastIndexOf("(");

        const closeParen = this.#findMatchingDelimiter(
          script,
          openParen,
          "(",
          ")",
        );

        if (closeParen < 0) break;

        const openBrace = script.indexOf("{", closeParen);
        if (openBrace < 0) break;

        const closeBrace = this.#findMatchingDelimiter(
          script,
          openBrace,
          "{",
          "}",
        );

        if (closeBrace < 0) break;

        const params = script
          .slice(openParen + 1, closeParen)
          .trim();
        const body = script.slice(
          openBrace + 1,
          closeBrace,
        );

        const parameterList = params
          ? this.#splitArguments(params)
              .map((value) => value.trim())
              .filter(Boolean)
          : [];

        const FnCtor = isAsync
          ? TemplateEngine.#ASYNC_FUNCTION
          : Function;

        try {
          methods[name] = new FnCtor(
            ...parameterList,
            body,
          );
        } catch (error) {
          console.error(
            `[TemplateEngine] Failed to parse method "${name}" ("${template}"):`,
            error,
          );
        }

        cursor = closeBrace + 1;
      }

      return methods;
    }

    #createLoopDescriptor(element) {
      return {
        id: String(++this.#loopCounter),
        element,
        expression:
          element.getAttribute("data-for")?.trim() || "",
        keyExpression:
          element.getAttribute("data-key")?.trim() || null,
        parent: element.parentNode,
        template: element.cloneNode(true),
        nodesByKey: new Map(),
      };
    }

    #extractCondChains(root, skipSet) {
      const ifElements = [];
      const claimed = new Set();

      const hasAncestorIn = (element, set) => {
        let parent = element?.parentElement;
        while (parent && parent !== root) {
          if (set.has(parent)) return true;
          parent = parent.parentElement;
        }
        return false;
      };

      const hasLoopAncestor = (element) => {
        let parent = element?.parentElement;
        while (parent && parent !== root) {
          if (parent.hasAttribute("data-for")) return true;
          parent = parent.parentElement;
        }
        return false;
      };

      this.#walk(
        root,
        NodeFilter.SHOW_ELEMENT,
        (element) => {
          if (
            element === root ||
            element.hasAttribute("data-for") ||
            skipSet.has(element) ||
            hasLoopAncestor(element) ||
            hasAncestorIn(element, skipSet) ||
            hasAncestorIn(element, claimed)
          ) {
            return;
          }

          if (element.hasAttribute("data-if")) {
            ifElements.push(element);
            claimed.add(element);

            let sib = element.nextElementSibling;
            while (sib) {
              if (sib.hasAttribute("data-else-if")) {
                claimed.add(sib);
                sib = sib.nextElementSibling;
              } else if (sib.hasAttribute("data-else")) {
                claimed.add(sib);
                break;
              } else {
                break;
              }
            }
          }
        },
      );

      const chains = [];

      for (const ifEl of ifElements) {
        const parent = ifEl.parentNode;
        if (!parent) continue;

        const anchor = document.createComment("te-if");
        parent.insertBefore(anchor, ifEl);

        const group = [ifEl];
        let sib = ifEl.nextElementSibling;

        while (sib) {
          if (sib.hasAttribute("data-else-if")) {
            group.push(sib);
            sib = sib.nextElementSibling;
          } else if (sib.hasAttribute("data-else")) {
            group.push(sib);
            break;
          } else {
            break;
          }
        }

        const branches = group.map((el) => {
          let type = "if";
          let expression = "";

          if (el.hasAttribute("data-if")) {
            expression =
              el.getAttribute("data-if")?.trim() || "";
          } else if (el.hasAttribute("data-else-if")) {
            type = "else-if";
            expression =
              el.getAttribute("data-else-if")?.trim() || "";
          } else {
            type = "else";
          }

          const clone = el.cloneNode(true);
          clone.removeAttribute("data-if");
          clone.removeAttribute("data-else-if");
          clone.removeAttribute("data-else");
          el.remove();

          return { type, expression, template: clone };
        });

        chains.push({
          anchor,
          branches,
          activeIndex: -1,
          activeNode: null,
        });
      }

      return chains;
    }

    #renderCondChain(chain, context, state = null) {
      let nextIndex = -1;

      for (let i = 0; i < chain.branches.length; i++) {
        const branch = chain.branches[i];
        if (
          branch.type === "else" ||
          this.#eval(branch.expression, context)
        ) {
          nextIndex = i;
          break;
        }
      }

      if (nextIndex === chain.activeIndex) {
        if (chain.activeNode) {
          this.#renderNode(chain.activeNode, context, state);
        }
        return;
      }

      if (chain.activeNode) {
        chain.activeNode.remove();
        chain.activeNode = null;
      }

      if (state) {
        state.refsCache = null;
      }

      chain.activeIndex = nextIndex;

      if (nextIndex < 0 || !chain.anchor.parentNode) return;

      const node =
        chain.branches[nextIndex].template.cloneNode(true);
      chain.anchor.parentNode.insertBefore(
        node,
        chain.anchor.nextSibling,
      );
      chain.activeNode = node;
      this.#renderNode(node, context, state);
    }

    #scanBindings(root, bindings) {
      bindings.conds = this.#extractCondChains(
        root,
        new Set(),
      );

      const loopRoots = new Set();

      const isInsideLoop = (element) => {
        let parent = element?.parentElement;

        while (parent && parent !== root) {
          if (loopRoots.has(parent)) {
            return true;
          }
          parent = parent.parentElement;
        }

        return false;
      };

      this.#walk(
        root,
        NodeFilter.SHOW_ELEMENT,
        (element) => {
          if (
            !element.hasAttribute("data-for") ||
            isInsideLoop(element)
          ) {
            return;
          }

          bindings.loops.push(
            this.#createLoopDescriptor(element),
          );

          loopRoots.add(element);
        },
      );

      this.#walk(
        root,
        NodeFilter.SHOW_ELEMENT,
        (element) => {
          if (
            loopRoots.has(element) ||
            isInsideLoop(element)
          ) {
            return;
          }

          if (element.hasAttribute("data-spot")) {
            bindings.spots.push({
              element,
              expression:
                element.getAttribute("data-spot")?.trim() ||
                "",
            });
          }

          if (element.hasAttribute("data-text")) {
            bindings.texts.push({
              element,
              expression:
                element.getAttribute("data-text")?.trim() ||
                "",
            });
          }

          for (const attribute of element.attributes) {
            if (attribute.name === ":class") {
              if (
                !element.hasAttribute(
                  "data-template-engine-base-class",
                )
              ) {
                element.setAttribute(
                  "data-template-engine-base-class",
                  element.getAttribute("class") || "",
                );
              }

              bindings.attrs.push({
                element,
                attr: "class",
                expression: attribute.value.trim(),
                baseClass:
                  element.getAttribute(
                    "data-template-engine-base-class",
                  ) || "",
              });
            } else if (attribute.name.startsWith(":")) {
              bindings.attrs.push({
                element,
                attr: attribute.name.slice(1),
                expression: attribute.value.trim(),
              });
            }
          }

          if (element.hasAttribute("data-show")) {
            bindings.shows.push({
              element,
              expression:
                element.getAttribute("data-show")?.trim() ||
                "",
            });
          }

          const modelAttr = this.#findModelAttr(element);
          if (modelAttr) {
            bindings.models.push({
              element,
              expression: modelAttr.value.trim(),
              mods: modelAttr.name.split(".").slice(1),
            });
          }
        },
      );
    }

    #render(component) {
      const state = this.#getState(component);

      if (!state) return;

      const context = {
        ...state.props,
        ...state.methods,
        component: state.proxy,
        self: state.proxy,
      };

      const bindings = state.bindings;

      for (const binding of bindings.spots) {
        const value = this.#eval(
          binding.expression,
          context,
        );
        binding.element.textContent =
          value == null ? "" : String(value);
      }

      for (const binding of bindings.texts) {
        const value = this.#eval(
          binding.expression,
          context,
        );
        binding.element.textContent =
          value == null ? "" : String(value);
      }

      for (const binding of bindings.attrs) {
        const value = this.#eval(
          binding.expression,
          context,
        );

        if (binding.attr === "class") {
          const dynamicClass = this.#formatClassValue(value);
          binding.element.setAttribute(
            "class",
            `${binding.baseClass} ${dynamicClass}`.trim(),
          );
          continue;
        }

        this.#applyAttribute(
          binding.element,
          binding.attr,
          value,
        );
      }

      for (const binding of bindings.shows) {
        const visible = Boolean(
          this.#eval(binding.expression, context),
        );
        binding.element.style.display = visible
          ? ""
          : "none";
      }

      for (const chain of bindings.conds) {
        this.#renderCondChain(chain, context, state);
      }

      for (const loop of bindings.loops) {
        this.#renderLoop(loop, context, state);
      }

      for (const binding of bindings.models) {
        const value = this.#eval(
          binding.expression,
          context,
        );
        this.#applyModel(
          binding.element,
          value,
          binding.mods,
        );
      }
    }

    #renderLoop(loop, parentContext, state = null) {
      let parsed;

      try {
        parsed = this.#parseFor(loop.expression);
      } catch (error) {
        console.error(
          "[TemplateEngine] Invalid data-for expression:",
          error,
        );
        return;
      }

      const collection = this.#eval(
        parsed.collection,
        parentContext,
      );

      if (state) {
        state.refsCache = null;
      }

      if (loop.keyExpression) {
        this.#reconcileKeyedLoop(
          loop,
          parsed,
          collection,
          parentContext,
          state,
        );
        return;
      }

      if (loop.parent) {
        const elementsToRemove = [];

        for (const child of [...loop.parent.children]) {
          if (
            child.getAttribute(
              "data-template-engine-loop-item",
            ) === loop.id
          ) {
            elementsToRemove.push(child);
          }
        }

        for (const element of elementsToRemove) {
          element.remove();
        }
      }

      loop.element.style.display = "none";

      if (!Array.isArray(collection)) return;

      const fragment = document.createDocumentFragment();

      collection.forEach((item, index) => {
        const clone = loop.template.cloneNode(true);

        clone.removeAttribute("data-for");
        clone.removeAttribute("data-template-engine-loop");
        clone.setAttribute(
          "data-template-engine-loop-item",
          loop.id,
        );
        clone.style.display = "";

        const loopContext = {
          [parsed.itemName]: item,
          index,
        };

        if (parsed.indexName) {
          loopContext[parsed.indexName] = index;
        }

        clone.__templateEngineLoopContext = loopContext;

        this.#renderNode(
          clone,
          {
            ...parentContext,
            ...loopContext,
          },
          state,
        );

        fragment.appendChild(clone);
      });

      loop.parent.insertBefore(
        fragment,
        loop.element.nextSibling,
      );
    }

    #reconcileKeyedLoop(
      loop,
      parsed,
      collection,
      parentContext,
      state,
    ) {
      loop.element.style.display = "none";

      if (!Array.isArray(collection)) {
        for (const node of loop.nodesByKey.values()) {
          node.remove();
        }
        loop.nodesByKey.clear();
        return;
      }

      if (!loop.parent) return;

      const root = loop.parent.getRootNode?.();
      const activeEl = root?.activeElement;
      const nextNodesByKey = new Map();
      const orderedNodes = [];

      collection.forEach((item, index) => {
        const loopContext = {
          [parsed.itemName]: item,
          index,
        };

        if (parsed.indexName) {
          loopContext[parsed.indexName] = index;
        }

        const itemContext = {
          ...parentContext,
          ...loopContext,
        };

        const rawKey = this.#eval(
          loop.keyExpression,
          itemContext,
        );
        let key =
          rawKey == null
            ? `__idx_${index}`
            : String(rawKey);

        if (nextNodesByKey.has(key)) {
          key = `${key}__dup_${index}`;
        }

        let itemNode = loop.nodesByKey.get(key);

        if (itemNode) {
          loop.nodesByKey.delete(key);
          itemNode.__templateEngineLoopContext = loopContext;
          this.#renderNode(itemNode, itemContext, state);
        } else {
          itemNode = loop.template.cloneNode(true);
          itemNode.removeAttribute("data-for");
          itemNode.removeAttribute("data-key");
          itemNode.removeAttribute(
            "data-template-engine-loop",
          );
          itemNode.setAttribute(
            "data-template-engine-loop-item",
            loop.id,
          );
          itemNode.setAttribute(
            "data-template-engine-key",
            key,
          );
          itemNode.style.display = "";
          itemNode.__templateEngineLoopContext = loopContext;

          this.#renderNode(itemNode, itemContext, state);
        }

        nextNodesByKey.set(key, itemNode);
        orderedNodes.push(itemNode);
      });

      for (const stale of loop.nodesByKey.values()) {
        stale.remove();
      }

      let anchor = loop.element;

      for (const itemNode of orderedNodes) {
        if (anchor.nextSibling !== itemNode) {
          loop.parent.insertBefore(
            itemNode,
            anchor.nextSibling,
          );
        }
        anchor = itemNode;
      }

      if (
        activeEl?.isConnected &&
        root?.activeElement !== activeEl &&
        typeof activeEl.focus === "function"
      ) {
        activeEl.focus({ preventScroll: true });
      }

      loop.nodesByKey = nextNodesByKey;
    }

    #renderNode(node, context, state = null) {
      if (!node || node.nodeType !== Node.ELEMENT_NODE) {
        return;
      }

      let nestedConds = node.__templateEngineNestedConds;

      if (!nestedConds) {
        nestedConds = this.#extractCondChains(
          node,
          new Set(),
        );
        node.__templateEngineNestedConds = nestedConds;
      }

      let nestedLoops = node.__templateEngineNestedLoops;

      if (!nestedLoops) {
        nestedLoops = [];
        const nestedRoots = new Set();

        this.#walk(
          node,
          NodeFilter.SHOW_ELEMENT,
          (element) => {
            if (
              element === node ||
              !element.hasAttribute("data-for")
            ) {
              return;
            }

            let parent = element.parentElement;
            while (parent && parent !== node) {
              if (nestedRoots.has(parent)) return;
              parent = parent.parentElement;
            }

            nestedRoots.add(element);
            nestedLoops.push(
              this.#createLoopDescriptor(element),
            );
          },
        );

        node.__templateEngineNestedLoops = nestedLoops;
      }

      for (const chain of nestedConds) {
        this.#renderCondChain(chain, context, state);
      }

      for (const loop of nestedLoops) {
        this.#renderLoop(loop, context, state);
      }

      const activeCondNodes = new Set(
        nestedConds.map((c) => c.activeNode).filter(Boolean),
      );

      const isNestedSubtreeNode = (element) => {
        if (element === node) return false;
        let current = element;

        while (current && current !== node) {
          if (
            activeCondNodes.has(current) ||
            current.hasAttribute("data-for") ||
            current.hasAttribute(
              "data-template-engine-loop-item",
            )
          ) {
            return true;
          }
          current = current.parentElement;
        }

        return false;
      };

      this.#walk(
        node,
        NodeFilter.SHOW_ELEMENT,
        (element) => {
          if (isNestedSubtreeNode(element)) {
            return;
          }

          if (element.hasAttribute("data-spot")) {
            const expression =
              element.getAttribute("data-spot")?.trim() ||
              "";
            const value = this.#eval(expression, context);
            element.textContent =
              value == null ? "" : String(value);
          }

          if (element.hasAttribute("data-text")) {
            const expression =
              element.getAttribute("data-text")?.trim() ||
              "";
            const value = this.#eval(expression, context);
            element.textContent =
              value == null ? "" : String(value);
          }

          for (const attribute of Array.from(
            element.attributes,
          )) {
            if (!attribute.name.startsWith(":")) {
              continue;
            }

            const property = attribute.name.slice(1);
            const value = this.#eval(
              attribute.value.trim(),
              context,
            );

            if (property === "class") {
              if (
                !element.hasAttribute(
                  "data-template-engine-base-class",
                )
              ) {
                element.setAttribute(
                  "data-template-engine-base-class",
                  element.getAttribute("class") || "",
                );
              }

              const baseClass =
                element.getAttribute(
                  "data-template-engine-base-class",
                ) || "";
              const dynamicClass =
                this.#formatClassValue(value);
              element.setAttribute(
                "class",
                `${baseClass} ${dynamicClass}`.trim(),
              );
              continue;
            }

            this.#applyAttribute(element, property, value);
          }

          if (element.hasAttribute("data-show")) {
            const visible = Boolean(
              this.#eval(
                element.getAttribute("data-show").trim(),
                context,
              ),
            );
            element.style.display = visible ? "" : "none";
          }

          const modelAttr = this.#findModelAttr(element);
          if (modelAttr) {
            const value = this.#eval(
              modelAttr.value.trim(),
              context,
            );
            this.#applyModel(
              element,
              value,
              modelAttr.name.split(".").slice(1),
            );
          }
        },
      );
    }

    #findModelAttr(element) {
      if (!element?.attributes) return null;

      for (const attr of element.attributes) {
        if (
          attr.name === "data-model" ||
          attr.name.startsWith("data-model.")
        ) {
          return attr;
        }
      }

      return null;
    }

    #applyModel(element, value, mods = []) {
      const tag = element.tagName.toLowerCase();
      const type = (element.type || "").toLowerCase();

      if (tag === "input" && type === "checkbox") {
        element.checked = Boolean(value);
        return;
      }

      if (tag === "input" && type === "radio") {
        element.checked =
          value != null && String(value) === element.value;
        return;
      }

      const next = value == null ? "" : String(value);
      if (element.value === next) return;

      const isFocused =
        element.getRootNode?.()?.activeElement === element;

      if (isFocused) {
        if (
          mods.includes("trim") &&
          element.value.trim() === next
        ) {
          return;
        }
        if (
          mods.includes("number") &&
          element.value !== "" &&
          next !== "" &&
          Number(element.value) === Number(next)
        ) {
          return;
        }
      }

      element.value = next;
    }

    #handleModelEvent(component, event) {
      const target = event.target;
      if (target?.nodeType !== Node.ELEMENT_NODE) return;

      const attr = this.#findModelAttr(target);
      if (!attr) return;

      const prop = attr.value.trim();
      if (!prop) return;

      const mods = attr.name.split(".").slice(1);
      const tag = target.tagName.toLowerCase();
      const type = (target.type || "").toLowerCase();
      const usesChange =
        tag === "select" ||
        type === "checkbox" ||
        type === "radio" ||
        mods.includes("lazy");

      if (event.type !== (usesChange ? "change" : "input")) {
        return;
      }

      let value;

      if (tag === "input" && type === "checkbox") {
        value = target.checked;
      } else if (tag === "input" && type === "radio") {
        if (!target.checked) return;
        value = target.value;
      } else {
        value = target.value;
        if (mods.includes("trim")) {
          value = value.trim();
        }
        if (mods.includes("number") && value !== "") {
          const parsed = Number(value);
          if (!Number.isNaN(parsed)) {
            value = parsed;
          }
        }
      }

      component.setProps({ [prop]: value });
    }

    #runEventModifiers(event, target, attrName, modifiers) {
      for (const mod of modifiers) {
        if (mod === "self" && event.target !== target) {
          return false;
        }

        const expectedKey =
          TemplateEngine.#KEY_MODIFIERS[mod];
        if (expectedKey && event.key !== expectedKey) {
          return false;
        }
      }

      if (modifiers.includes("once")) {
        if (!target.__templateEngineOnceFired) {
          target.__templateEngineOnceFired = new Set();
        }
        if (target.__templateEngineOnceFired.has(attrName)) {
          return false;
        }
        target.__templateEngineOnceFired.add(attrName);
      }

      if (modifiers.includes("prevent")) {
        event.preventDefault();
      }

      if (modifiers.includes("stop")) {
        event.stopPropagation();
      }

      return true;
    }

    #formatClassValue(value) {
      if (!value) return "";
      if (typeof value === "string") return value.trim();

      if (Array.isArray(value)) {
        return value
          .map((item) => this.#formatClassValue(item))
          .filter(Boolean)
          .join(" ");
      }

      if (typeof value === "object") {
        return Object.entries(value)
          .filter(([, active]) => Boolean(active))
          .map(([cls]) => cls.trim())
          .filter(Boolean)
          .join(" ");
      }

      return "";
    }

    #toCssProperty(name) {
      if (name.startsWith("--")) return name;
      return name.replace(
        /[A-Z]/g,
        (match) => `-${match.toLowerCase()}`,
      );
    }

    #applyStyle(element, value) {
      if (
        value &&
        typeof value === "object" &&
        !Array.isArray(value)
      ) {
        const prevKeys =
          element.__templateEngineStyleKeys || new Set();
        const nextKeys = new Set();

        for (const [rawKey, rawVal] of Object.entries(
          value,
        )) {
          const prop = this.#toCssProperty(rawKey);
          if (
            rawVal == null ||
            rawVal === false ||
            rawVal === ""
          ) {
            element.style.removeProperty(prop);
          } else {
            element.style.setProperty(prop, String(rawVal));
            nextKeys.add(prop);
          }
        }

        for (const oldProp of prevKeys) {
          if (!nextKeys.has(oldProp)) {
            element.style.removeProperty(oldProp);
          }
        }

        element.__templateEngineStyleKeys = nextKeys;
        return;
      }

      element.__templateEngineStyleKeys = null;

      if (value === false || value == null || value === "") {
        element.removeAttribute("style");
      } else {
        element.setAttribute("style", String(value));
      }
    }

    #applyAttribute(element, attribute, value) {
      if (attribute === "style") {
        this.#applyStyle(element, value);
        return;
      }

      if (
        TemplateEngine.#PROPERTY_ATTRIBUTES.has(attribute)
      ) {
        const root = element.getRootNode?.();

        if (
          attribute === "value" &&
          root?.activeElement === element
        ) {
          return;
        }

        try {
          element[attribute] = value;
        } catch {
          // Ignore unsupported DOM properties.
        }

        if (value === false || value == null) {
          element.removeAttribute(attribute);
        } else if (value === true) {
          element.setAttribute(attribute, "");
        } else {
          element.setAttribute(attribute, String(value));
        }

        return;
      }

      if (value === false || value == null) {
        element.removeAttribute(attribute);
      } else if (value === true) {
        element.setAttribute(attribute, "");
      } else {
        element.setAttribute(attribute, String(value));
      }
    }

    #handleEvent(component, expression, event, target) {
      const state = this.#getState(component);

      if (!state) return;

      const loopContexts = [];
      let current = target;

      while (current && current !== state.shadow) {
        if (current.__templateEngineLoopContext) {
          loopContexts.push(
            current.__templateEngineLoopContext,
          );
        }
        current = current.parentElement;
      }

      const loopContext = {};

      for (let i = loopContexts.length - 1; i >= 0; i--) {
        Object.assign(loopContext, loopContexts[i]);
      }

      const context = {
        ...state.props,
        ...state.methods,
        ...loopContext,
        event,
        e: event,
        component: state.proxy,
        self: state.proxy,
      };

      const call = expression.match(
        /^([A-Za-z_$][\w$]*)\s*\(([\s\S]*)\)$/,
      );

      if (call) {
        const methodName = call[1];
        const argsText = call[2].trim();

        const args = argsText
          ? this.#splitArguments(argsText).map(
              (argument) => {
                argument = argument.trim();

                if (
                  argument === "event" ||
                  argument === "e" ||
                  argument === "$event"
                ) {
                  return event;
                }

                return this.#eval(argument, context);
              },
            )
          : [event];

        const method = state.methods[methodName];

        if (typeof method === "function") {
          method.apply(state.proxy, args);
          return;
        }

        if (typeof component[methodName] === "function") {
          component[methodName].apply(state.proxy, args);
        }

        return;
      }

      const method = state.methods[expression];

      if (typeof method === "function") {
        method.call(state.proxy, event);
        return;
      }

      if (typeof component[expression] === "function") {
        component[expression].call(state.proxy, event);
      }
    }

    #splitArguments(text) {
      const result = [];
      let current = "";
      let depth = 0;
      let quote = null;

      for (let i = 0; i < text.length; i++) {
        const char = text[i];

        if (
          quote &&
          char === quote &&
          text[i - 1] !== "\\"
        ) {
          quote = null;
          current += char;
          continue;
        }

        if (
          !quote &&
          (char === '"' || char === "'" || char === "`")
        ) {
          quote = char;
          current += char;
          continue;
        }

        if (!quote) {
          if (
            char === "(" ||
            char === "[" ||
            char === "{"
          ) {
            depth++;
          }

          if (
            char === ")" ||
            char === "]" ||
            char === "}"
          ) {
            depth--;
          }

          if (char === "," && depth === 0) {
            result.push(current);
            current = "";
            continue;
          }
        }

        current += char;
      }

      if (current.trim()) {
        result.push(current);
      }

      return result;
    }

    #tokenizeExpression(source) {
      const tokens = [];
      let i = 0;

      while (i < source.length) {
        const ch = source[i];

        if (/\s/.test(ch)) {
          i++;
          continue;
        }

        if (
          ch === "?" &&
          source[i + 1] === "." &&
          !/\d/.test(source[i + 2] || "")
        ) {
          tokens.push({ type: "op", value: "?." });
          i += 2;
          continue;
        }

        const multi = TemplateEngine.#MULTI_OPS.find(
          (op) => source.startsWith(op, i),
        );
        if (multi) {
          tokens.push({ type: "op", value: multi });
          i += multi.length;
          continue;
        }

        if (ch === "'" || ch === '"') {
          let value = "";
          let closed = false;
          i++;

          while (i < source.length) {
            const c = source[i++];
            if (c === ch) {
              closed = true;
              break;
            }
            if (c === "\\") {
              if (i >= source.length) break;
              const esc = source[i++];
              if (esc === "n") value += "\n";
              else if (esc === "r") value += "\r";
              else if (esc === "t") value += "\t";
              else value += esc;
            } else {
              value += c;
            }
          }

          if (!closed) {
            throw new TemplateEngineExpressionError(
              `Unterminated string in "${source}"`,
            );
          }
          tokens.push({ type: "str", value });
          continue;
        }

        if (
          /\d/.test(ch) ||
          (ch === "." && /\d/.test(source[i + 1] || ""))
        ) {
          const rest = source.slice(i);
          const m = rest.match(
            /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/,
          );
          if (m) {
            tokens.push({
              type: "num",
              value: Number(m[0]),
            });
            i += m[0].length;
            continue;
          }
        }

        if (/[A-Za-z_$]/.test(ch)) {
          let end = i + 1;
          while (
            end < source.length &&
            /[\w$]/.test(source[end])
          ) {
            end++;
          }
          tokens.push({
            type: "id",
            value: source.slice(i, end),
          });
          i = end;
          continue;
        }

        if ("!+-*/%<>".includes(ch)) {
          tokens.push({ type: "op", value: ch });
          i++;
          continue;
        }

        if ("()[]{},:?.".includes(ch)) {
          tokens.push({ type: "punc", value: ch });
          i++;
          continue;
        }

        throw new TemplateEngineExpressionError(
          `Unexpected char "${ch}" in "${source}"`,
        );
      }

      return tokens;
    }

    #parseExpression(source) {
      const tokens = this.#tokenizeExpression(source);
      let pos = 0;

      const peek = () => tokens[pos];
      const match = (type, value) => {
        const tok = tokens[pos];
        if (!tok || tok.type !== type) return false;
        if (value !== undefined && tok.value !== value) {
          return false;
        }
        pos++;
        return true;
      };
      const expect = (type, value) => {
        const tok = tokens[pos];
        if (
          !tok ||
          tok.type !== type ||
          (value !== undefined && tok.value !== value)
        ) {
          throw new TemplateEngineExpressionError(
            `Invalid expression syntax: "${source}"`,
          );
        }
        pos++;
        return tok;
      };

      const parseArgs = () => {
        const args = [];
        while (
          peek() &&
          !(peek().type === "punc" && peek().value === ")")
        ) {
          args.push(parseCond());
          if (!match("punc", ",")) break;
        }
        expect("punc", ")");
        return args;
      };

      const parsePrimary = () => {
        const tok = peek();
        if (!tok) {
          throw new TemplateEngineExpressionError(
            `Unexpected end of "${source}"`,
          );
        }

        if (tok.type === "num" || tok.type === "str") {
          pos++;
          return { type: "lit", value: tok.value };
        }

        if (tok.type === "id") {
          pos++;
          if (tok.value === "true") {
            return { type: "lit", value: true };
          }
          if (tok.value === "false") {
            return { type: "lit", value: false };
          }
          if (tok.value === "null") {
            return { type: "lit", value: null };
          }
          if (tok.value === "undefined") {
            return { type: "lit", value: undefined };
          }
          return { type: "id", name: tok.value };
        }

        if (match("punc", "(")) {
          const expr = parseCond();
          expect("punc", ")");
          return expr;
        }

        if (match("punc", "[")) {
          const items = [];
          while (
            peek() &&
            !(peek().type === "punc" && peek().value === "]")
          ) {
            items.push(parseCond());
            if (!match("punc", ",")) break;
          }
          expect("punc", "]");
          return { type: "array", items };
        }

        if (match("punc", "{")) {
          const entries = [];
          while (
            peek() &&
            !(peek().type === "punc" && peek().value === "}")
          ) {
            const keyTok = peek();
            if (
              keyTok?.type !== "id" &&
              keyTok?.type !== "str"
            ) {
              throw new TemplateEngineExpressionError(
                `Invalid object key in "${source}"`,
              );
            }
            pos++;
            const value = match("punc", ":")
              ? parseCond()
              : { type: "id", name: keyTok.value };
            entries.push({ key: keyTok.value, value });
            if (!match("punc", ",")) break;
          }
          expect("punc", "}");
          return { type: "object", entries };
        }

        throw new TemplateEngineExpressionError(
          `Unexpected token "${tok.value}" in "${source}"`,
        );
      };

      const parsePostfix = () => {
        let node = parsePrimary();

        while (peek()) {
          if (match("punc", ".")) {
            const prop = expect("id");
            node = {
              type: "member",
              object: node,
              prop: prop.value,
              computed: false,
              optional: false,
            };
          } else if (match("op", "?.")) {
            if (match("punc", "[")) {
              const prop = parseCond();
              expect("punc", "]");
              node = {
                type: "member",
                object: node,
                prop,
                computed: true,
                optional: true,
              };
            } else if (match("punc", "(")) {
              node = {
                type: "call",
                callee: node,
                args: parseArgs(),
                optional: true,
              };
            } else {
              const prop = expect("id");
              node = {
                type: "member",
                object: node,
                prop: prop.value,
                computed: false,
                optional: true,
              };
            }
          } else if (match("punc", "[")) {
            const prop = parseCond();
            expect("punc", "]");
            node = {
              type: "member",
              object: node,
              prop,
              computed: true,
              optional: false,
            };
          } else if (match("punc", "(")) {
            node = {
              type: "call",
              callee: node,
              args: parseArgs(),
              optional: false,
            };
          } else {
            break;
          }
        }

        return node;
      };

      const parseUnary = () => {
        const tok = peek();
        if (
          tok &&
          ((tok.type === "op" && "!-+".includes(tok.value)) ||
            (tok.type === "id" && tok.value === "typeof"))
        ) {
          pos++;
          return {
            type: "unary",
            op: tok.value,
            arg: parseUnary(),
          };
        }
        return parsePostfix();
      };

      const parseBin = (next, ops) => {
        let left = next();
        while (
          peek()?.type === "op" &&
          ops.includes(peek().value)
        ) {
          const op = peek().value;
          pos++;
          left = { type: "binary", op, left, right: next() };
        }
        return left;
      };

      const parseMul = () => parseBin(parseUnary, ["*", "/", "%"]);
      const parseAdd = () => parseBin(parseMul, ["+", "-"]);
      const parseRel = () =>
        parseBin(parseAdd, ["<", "<=", ">", ">="]);
      const parseEq = () =>
        parseBin(parseRel, ["===", "!==", "==", "!="]);
      const parseAnd = () => parseBin(parseEq, ["&&"]);
      const parseOr = () => parseBin(parseAnd, ["||"]);
      const parseNullish = () => parseBin(parseOr, ["??"]);

      const parseCond = () => {
        const test = parseNullish();
        if (!match("punc", "?")) return test;
        const consequent = parseCond();
        expect("punc", ":");
        const alternate = parseCond();
        return { type: "cond", test, consequent, alternate };
      };

      const ast = parseCond();
      if (pos < tokens.length) {
        throw new TemplateEngineExpressionError(
          `Unexpected token "${tokens[pos].value}"`,
        );
      }

      return ast;
    }

    #readProp(obj, prop, optional) {
      if (optional && obj == null) return undefined;
      if (obj == null) {
        throw new TypeError(
          "Cannot read property of nullish value",
        );
      }
      const key = String(prop);
      if (TemplateEngine.#BLOCKED_PROPS.has(key)) {
        throw new TemplateEngineExpressionError(
          `Blocked property "${key}"`,
        );
      }
      return obj[key];
    }

    #applyBinaryOp(op, left, right) {
      switch (op) {
        case "+":
          return left + right;
        case "-":
          return left - right;
        case "*":
          return left * right;
        case "/":
          return left / right;
        case "%":
          return left % right;
        case "<":
          return left < right;
        case "<=":
          return left <= right;
        case ">":
          return left > right;
        case ">=":
          return left >= right;
        case "===":
          return left === right;
        case "!==":
          return left !== right;
        case "==":
          // biome-ignore lint/suspicious/noDoubleEquals: JS ==
          return left == right;
        case "!=":
          // biome-ignore lint/suspicious/noDoubleEquals: JS !=
          return left != right;
        default:
          throw new TemplateEngineExpressionError(
            `Unsupported operator "${op}"`,
          );
      }
    }

    #evaluateAst(node, context) {
      switch (node.type) {
        case "lit":
          return node.value;
        case "id":
          if (Object.hasOwn(context, node.name)) {
            return context[node.name];
          }
          if (
            Object.hasOwn(
              TemplateEngine.#SAFE_GLOBALS,
              node.name,
            )
          ) {
            return TemplateEngine.#SAFE_GLOBALS[node.name];
          }
          return undefined;
        case "array":
          return node.items.map((item) =>
            this.#evaluateAst(item, context),
          );
        case "object": {
          const obj = {};
          for (const entry of node.entries) {
            if (TemplateEngine.#BLOCKED_PROPS.has(entry.key)) {
              throw new TemplateEngineExpressionError(
                `Blocked property "${entry.key}"`,
              );
            }
            obj[entry.key] = this.#evaluateAst(
              entry.value,
              context,
            );
          }
          return obj;
        }
        case "unary": {
          const val = this.#evaluateAst(node.arg, context);
          if (node.op === "typeof") return typeof val;
          if (node.op === "!") return !val;
          if (node.op === "-") return -val;
          return +val;
        }
        case "binary": {
          const left = this.#evaluateAst(node.left, context);
          if (node.op === "&&") {
            return left
              ? this.#evaluateAst(node.right, context)
              : left;
          }
          if (node.op === "||") {
            return left
              ? left
              : this.#evaluateAst(node.right, context);
          }
          if (node.op === "??") {
            return left != null
              ? left
              : this.#evaluateAst(node.right, context);
          }
          const right = this.#evaluateAst(node.right, context);
          return this.#applyBinaryOp(node.op, left, right);
        }
        case "cond":
          return this.#evaluateAst(node.test, context)
            ? this.#evaluateAst(node.consequent, context)
            : this.#evaluateAst(node.alternate, context);
        case "member": {
          const obj = this.#evaluateAst(node.object, context);
          const prop = node.computed
            ? this.#evaluateAst(node.prop, context)
            : node.prop;
          return this.#readProp(obj, prop, node.optional);
        }
        case "call": {
          let thisArg = context.self;
          let fn;

          if (node.callee.type === "member") {
            const obj = this.#evaluateAst(
              node.callee.object,
              context,
            );
            const prop = node.callee.computed
              ? this.#evaluateAst(node.callee.prop, context)
              : node.callee.prop;
            fn = this.#readProp(
              obj,
              prop,
              node.callee.optional,
            );
            thisArg = obj;
          } else {
            fn = this.#evaluateAst(node.callee, context);
          }

          if (node.optional && fn == null) return undefined;
          if (typeof fn !== "function") {
            throw new TypeError("Target is not a function");
          }
          if (
            fn === Function ||
            // biome-ignore lint/security/noGlobalEval: block
            fn === globalThis.eval
          ) {
            throw new TemplateEngineExpressionError(
              "Blocked dynamic function call",
            );
          }
          const args = node.args.map((a) =>
            this.#evaluateAst(a, context),
          );
          return fn.apply(thisArg, args);
        }
        default:
          throw new TemplateEngineExpressionError(
            `Unknown AST node "${node.type}"`,
          );
      }
    }

    #eval(expression, context) {
      try {
        if (!expression) {
          return undefined;
        }

        let ast = this.#exprCache.get(expression);

        if (!ast) {
          if (this.#exprCache.size > 500) {
            this.#exprCache.clear();
          }

          ast = this.#parseExpression(expression);
          this.#exprCache.set(expression, ast);
        }

        return this.#evaluateAst(ast, context);
      } catch (error) {
        const warning =
          error instanceof TemplateEngineExpressionError
            ? error
            : new TemplateEngineExpressionError(
                `Failed to evaluate "${expression}": ` +
                  error.message,
                { cause: error },
              );
        console.warn(warning);
        return undefined;
      }
    }

    #parseFor(expression) {
      let match = expression.match(
        /^\(\s*(\w+)\s*,\s*(\w+)\s*\)\s+in\s+(.+)$/,
      );

      if (match) {
        return {
          itemName: match[1],
          indexName: match[2],
          collection: match[3].trim(),
        };
      }

      match = expression.match(/^(\w+)\s+in\s+(.+)$/);

      if (match) {
        return {
          itemName: match[1],
          indexName: null,
          collection: match[2].trim(),
        };
      }

      throw new TemplateEngineTemplateError(
        `Invalid data-for expression: ${expression}`,
      );
    }
  }

  window.TemplateEngine = TemplateEngine.instance;
})();

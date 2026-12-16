(async () => {
  class TemplateEngineError extends Error {
    constructor(message, options = {}) {
      super(message, options);
      this.name = 'TemplateEngineError';
    }
  }

  class TemplateEngineLoadError extends TemplateEngineError {
    constructor(message, options = {}) {
      super(message, options);
      this.name = 'TemplateEngineLoadError';
    }
  }

  class TemplateEngineTemplateError extends TemplateEngineError {
    constructor(message, options = {}) {
      super(message, options);
      this.name = 'TemplateEngineTemplateError';
    }
  }

  class TemplateEngineExpressionError extends TemplateEngineError {
    constructor(message, options = {}) {
      super(message, options);
      this.name = 'TemplateEngineExpressionError';
    }
  }

  class TemplateEngine {
    static #registry = new Map();
    static #loadingTrack = new Set();
    static #waitingComponents = new Map();
    static #knownHelpers = new Set();

    static #componentState = new WeakMap();
    static #proxyComponents = new WeakMap();

    static #extraGlobalLinks = [];
    static #masterCSSText = '';
    static #masterStylesPromise = null;
    static #initialized = false;
    static #observer = null;

    static {
      if (document.readyState === 'loading') {
        document.addEventListener(
          'DOMContentLoaded',
          () => this.#init(),
          { once: true }
        );
      } else {
        queueMicrotask(() => this.#init());
      }
    }

    static #createComponentState() {
      return {
        element: null,

        props: {},
        methods: {},

        bindings: {
          spots: [],
          texts: [],
          attrs: [],
          conds: [],
          loops: []
        },

        initialized: false,
        mounted: false,
        destroyed: false,
        stylesInjected: false,
        ready: false,
        readyPromise: null,

        shadow: null,
        container: null,

        proxy: null
      };
    }

    static #getState(component) {
      return this.#componentState.get(component);
    }

    static #resolveComponent(value) {
      if (
        value && this.#proxyComponents.has(value)
      ) {
        return this.#proxyComponents.get(value);
      }

      return value;
    }

    static #getComponentContext(component) {
      const state = this.#getState(component);

      return (
        state?.proxy || component
      );
    }

    static #createComponentProxy(component, state) {
      const proxy =
        new Proxy(component, {
          get(
            target,
            property,
            receiver
          ) {
            if (property === '_props') return state.props;

            if (property === '_methods') return state.methods;

            if (property === '_shadow') return state.shadow;

            if (property === '_container') {
              return state.container;
            }

            if (
              Object.prototype.hasOwnProperty.call(
                state.methods,
                property
              )
            ) {
              return state.methods[property];
            }

           const value =
              Reflect.get(
                target,
                property,
                target
              );

            if (typeof value === 'function') {
              return value.bind(target);
            }

            return value;
          },

          set(
            target,
            property,
            value,
            receiver
          ) {
            if (property === '_props') {
              state.props = value || {};
              return true;
            }

            if (property === '_methods') {
              state.methods = value || {};
              return true;
            }

            return Reflect.set(
              target,
              property,
              value,
              receiver
            );
          },

          has(
            target,
            property
          ) {
            if (
              property === '_props'
              || property === '_methods'
              || property === '_shadow'
              || property === '_container'
            ) {
              return true;
            }

            return Reflect.has(
              target,
              property
            );
          }
        });

      this.#proxyComponents.set(
        proxy,
        component
      );

      return proxy;
    }

    static #walk(
      root,
      whatToShow,
      callback
    ) {
      if (!root || typeof callback !== 'function') return;

      if (
        whatToShow & NodeFilter.SHOW_ELEMENT
        && root.nodeType === Node.ELEMENT_NODE
      ) {
        callback(root);
      }

      if (typeof document.createTreeWalker !== 'function') {
        return;
      }

      const walker =
        document.createTreeWalker(
          root,
          whatToShow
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

    static #findElement(
      root,
      predicate
    ) {
      let result = null;

      this.#walk(
        root,
        NodeFilter.SHOW_ELEMENT,
        element => {
          if (!result && predicate(element)) {
            result = element;
          }
        }
      );

      return result;
    }

    static async #init() {
      if (this.#initialized) return;

      this.#initialized = true;

      this.#masterStylesPromise =
        this.#loadMasterStyles();

      await this.#masterStylesPromise;

      this.#walk(
        document,
        NodeFilter.SHOW_ELEMENT,
        element => {
          if (
            element.tagName.toLowerCase() !== 'template'
            || !element.hasAttribute('data-component')
          ) {
            return;
          }

          const name =
            element.dataset.component
              ?.trim()
              .toLowerCase();

          if (name) {
            this.#register(name, element);
          }
        }
      );

      if (document.body) {
        this.#scanAndLoad(document.body);

        if (!this.#observer) {
          this.#observer =
            new MutationObserver(mutations => {
              for (const mutation of mutations) {
                for (const node of mutation.addedNodes) {
                  if (
                    node.nodeType === Node.ELEMENT_NODE
                  ) {
                    this.#scanAndLoad(node);
                  }
                }
              }
            });

          this.#observer.observe(
            document.body,
            {
              childList: true,
              subtree: true
            }
          );
        }
      }
    }

    static async #loadMasterStyles() {
      try {
        const response = await fetch(
          './template-engine.css',
          {
            cache: 'no-cache'
          }
        );

        if (!response.ok) {
          throw new TemplateEngineLoadError(
            `HTTP ${response.status}`
          );
        }

        const cssText = await response.text();

        this.#extraGlobalLinks = [];

        const importRegex =
          /(?:\/\*[\s\S]*?\*\/)|(?:\/\/[^\n]*)|@import\s+(?:url\(\s*['"]?([^'")]+)['"]?\s*\)|['"]([^'"]+)['"])\s*;/g;

        let match;

        while (
          (match = importRegex.exec(cssText))
        ) {
          const url = match[1] || match[2];

          if (!url) continue;

          this.#extraGlobalLinks.push(url);

          const existingImport =
            this.#findElement(
              document.head,
              element =>
                element.tagName.toLowerCase() === 'link'
                && element.dataset.templateEngineImport
                  === url
            );

          if (!existingImport) {
            const link = document.createElement('link');

            link.rel = 'stylesheet';
            link.href = url;

            link.dataset.templateEngineImport =
              url;

            document.head.appendChild(link);
          }
        }

        this.#masterCSSText =
          cssText.replace(importRegex, '');

        window.dispatchEvent(
          new CustomEvent('engine-styles-loaded')
        );
      } catch (error) {
        console.warn(
          '[TemplateEngine] Could not load '
          + 'template-engine.css:',
          error
        );
      }
    }

    static #scanAndLoad(root) {
      if (!root || root.nodeType !== Node.ELEMENT_NODE) {
        return;
      }

      const rootName = root.tagName.toLowerCase();

      if (this.#knownHelpers.has(rootName)) return;

      if (
        rootName.includes('-')
        && !this.#registry.has(rootName)
        && !this.#knownHelpers.has(rootName)
      ) {
        this.#queueOrLoad(rootName, root);

        return;
      }

      this.#walk(
        root,
        NodeFilter.SHOW_ELEMENT,
        element => {
          if (element === root) {
            return;
          }

          const tagName =
            element.tagName.toLowerCase();

          if (this.#knownHelpers.has(tagName)) return;

          let parent = element.parentElement;
          let blockedBy = null;

          while (parent && parent !== root) {

            const parentName =
              parent.tagName.toLowerCase();

            if (
              parentName.includes('-')
              && !this.#registry.has(parentName)
              && !this.#knownHelpers.has(parentName)
            ) {
              blockedBy = parentName;

              break;
            }

            parent = parent.parentElement;
          }

          if (blockedBy) {
            if (
              !this.#waitingComponents.has(blockedBy)
            ) {
              this.#waitingComponents.set(
                blockedBy,
                new Set()
              );
            }

            this.#waitingComponents
              .get(blockedBy)
              .add(element);

            return;
          }

          if (
            tagName.includes('-')
            && !this.#registry.has(tagName)
            && !this.#knownHelpers.has(tagName)
          ) {
            this.#queueOrLoad(
              tagName,
              element
            );
          }
        }
      );
    }

    static #queueOrLoad(
      name,
      element
    ) {
      if (
        this.#loadingTrack.has(name)
      ) {
        if (
          !this.#waitingComponents.has(name)
        ) {
          this.#waitingComponents.set(
            name,
            new Set()
          );
        }

        this.#waitingComponents
          .get(name)
          .add(element);

        return;
      }

      this.#loadComponent(name);
    }

    static async #loadComponent(name) {
      name = name.toLowerCase();

      if (this.#loadingTrack.has(name)) return;

      this.#loadingTrack.add(name);

      try {
        const response = await fetch(
          `./${name}.html`,
          {
            cache: 'no-cache'
          }
        );

        if (!response.ok) {
          throw new TemplateEngineLoadError(
            `Could not load ./${name}.html: HTTP `
            + `${response.status}`
          );
        }

        const html = await response.text();

        const parser = new DOMParser();

        const parsedDocument = parser.parseFromString(
          html, 'text/html'
        );

        const template =
          this.#findElement(
            parsedDocument,
            element =>
              element.tagName.toLowerCase() === 'template'
              && element.hasAttribute('data-component')
          ) ||
          this.#findElement(
            parsedDocument,
            element =>
              element.tagName.toLowerCase() === 'template'
          );

        if (!template) {
          throw new TemplateEngineTemplateError(
            `No <template> found in ./${name}.html`
          );
        }

        const templateName =
          template.dataset.component
            ?.trim()
            .toLowerCase() ||
          name;

        this.#register(templateName, template);

        this.#releaseWaiting(templateName);
      } catch (error) {
        console.error(
          `[TemplateEngine] Auto-load failed `
          + `for <${name}>:`,
          error
        );

        this.#loadingTrack.delete(name);
      }
    }

    static #releaseWaiting(name) {
      const waiting =
        this.#waitingComponents.get(name);

      if (!waiting) return;

      this.#waitingComponents.delete(name);

      for (
        const element of waiting
      ) {
        if (!element || !element.isConnected) continue;

        this.#scanAndLoad(element);
      }
    }

    static async #register(
      name,
      templateElement
    ) {
      name =
        String(name || '')
          .trim()
          .toLowerCase();

      if (!name || !templateElement) return;

      if (
        customElements.get(name)
      ) {
        this.#registry.set(
          name,
          templateElement
        );

        this.#loadingTrack.add(name);

        return;
      }

      if (this.#registry.has(name)) return;

      this.#registry.set(
        name,
        templateElement
      );

      this.#loadingTrack.add(name);

      let dataScript = '';

      if (
        templateElement.hasAttribute('data-script')
      ) {
        try {
          const scriptResponse = await fetch(
            `./${name}.js`,
            {
              cache: 'no-cache'
            }
          );

          if (!scriptResponse.ok) {
            throw new TemplateEngineLoadError(
              `Could not load companion script `
              + `./${name}.js: HTTP `
              + `${scriptResponse.status}`
            );
          }

          dataScript = await scriptResponse.text();

        } catch (scriptError) {
          console.error(
            `Failed to fetch script string:`,
            scriptError
          );
        }
      }

      const helpers =
        templateElement.getAttribute(
          'data-helpers'
        ) || '';

      helpers
        .split(',')
        .map(value =>
          value
            .trim()
            .toLowerCase()
        )
        .filter(Boolean)
        .forEach(helper =>
          this.#knownHelpers.add(
            helper
          )
        );

      const stylesheets =
        templateElement
          .getAttribute(
            'data-styles'
          )
          ?.split(',')
          .map(value =>
            value.trim()
          )
          .filter(Boolean) || [];

      const styleElement =
        this.#findElement(
          templateElement.content,
          element =>
            element.tagName.toLowerCase() === 'style'
        );

      const styleText = styleElement?.textContent || '';

      const scriptElement =
        this.#findElement(
          templateElement.content,
          element =>
            element.tagName.toLowerCase() === 'script'
            && element.hasAttribute('data-script')
        );

      const scriptText = scriptElement?.textContent || '';

      const content =
        templateElement.content.cloneNode(true);

      this.#walk(
        content,
        NodeFilter.SHOW_ELEMENT,
        element => {
          const tagName = element.tagName.toLowerCase();

          if (
            tagName === 'style' || tagName === 'script'
          ) {
            element.remove();
          }
        }
      );

      const wrapper = document.createElement('div');
      wrapper.appendChild(content);

      const templateHTML = wrapper.innerHTML;

      const eventTypes = new Set();

      this.#walk(
        templateElement.content,
        NodeFilter.SHOW_ELEMENT,
        element => {
          for (
            const attribute of element.attributes
          ) {
            if (
              attribute.name.startsWith('@')
            ) {
              eventTypes.add(
                attribute.name.slice(1)
              );
            }
          }
        }
      );

      const engine = this;

      class TemplateComponent
        extends HTMLElement {
        constructor() {
          super();

          const state =
            engine.#createComponentState();

          state.element = this;

          state.shadow =
            this.attachShadow({
              mode: 'open'
            });

          state.proxy =
            engine.#createComponentProxy(
              this,
              state
            );

          engine.#componentState.set(
            this,
            state
          );

          this.style.visibility = 'hidden';

          state.readyPromise =
            engine.#initializeComponent(
              this,
              state,
              stylesheets,
              styleText,
              templateHTML,
              dataScript,
              scriptText,
              eventTypes,
              name
            );
        }

        connectedCallback() {
          const state =
            engine.#getState(this);

          if (!state || state.initialized) return;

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
            .catch(error => {
              console.error(
                `[TemplateEngine] Component `
                + `<${name}> initialization `
                + `failed:`,
                error
              );
            });
        }

        disconnectedCallback() {
          const state = engine.#getState(this);

          if (
            state
            && state.mounted
            && !state.destroyed
            && typeof this.onDestroy === 'function'
          ) {
            this.onDestroy.call(state.proxy);

            state.destroyed = true;
          }
        }

        setProps(newProps = {}) {
          const component =
            engine.#resolveComponent(this);

          const state =
            engine.#getState(component);

          if (!state) {
            return;
          }

          const previous = {
            ...state.props
          };

          state.props = {
            ...state.props,
            ...newProps
          };

          if (state.mounted) {
            engine.#render(component);

            if (
              typeof this.onUpdate === 'function'
            ) {
              this.onUpdate.call(
                state.proxy,
                newProps,
                previous
              );
            }
          }
        }

        getProps() {
          const component =
            engine.#resolveComponent(this);

          const state =
            engine.#getState(component);

          return {
            ...(state?.props || {})
          };
        }

        emit(name, detail = {}) {
          const component =
            engine.#resolveComponent(this);

          if (
            !component
            || typeof component.dispatchEvent
              !== 'function'
          ) {
            return ;
          }

          component.dispatchEvent(
            new CustomEvent(
              name,
              {
                detail,
                bubbles: true,
                composed: true
              }
            )
          );
        }

        get refs() {
          const refs = {};

          const component =
            engine.#resolveComponent(this);

          const state =
            engine.#getState(component);

          if (!state?.shadow) {
            return refs;
          }

          engine.#walk(
            state.shadow,
            NodeFilter.SHOW_ELEMENT,
            element => {
              if (
                element.hasAttribute('data-ref')
              ) {
                refs[element.dataset.ref] =
                  element;
              }
            }
          );

          return refs;
        }

        get _shadow() {
          const state = engine.#getState(this);

          return (
            state?.shadow || null
          );
        }

        get _container() {
          const state = engine.#getState(this);

          return (
            state?.container || null
          );
        }
      }

      customElements.define(name,TemplateComponent);
    }

    static async #initializeComponent(
      component,
      state,
      stylesheets,
      styleText,
      templateHTML,
      dataScript,
      scriptText,
      eventTypes,
      name
    ) {
      try {
        if (this.#masterStylesPromise) {
          await this.#masterStylesPromise;
        }

        await this.#injectComponentStyles(
          component,
          state,
          stylesheets,
          styleText
        );

        const container =
          document.createElement('div');

        container.className =
          'template-engine-root';

        container.innerHTML = templateHTML;

        state.shadow.appendChild(container);

        state.container = container;

        if (dataScript.trim()) {
          state.methods =
            this.#parseMethods(
              dataScript,
              name
            );

          for (
            const [methodName, method]
            of Object.entries(state.methods)
          ) {
            component[methodName] =
              method.bind(state.proxy);
          }
        }

        if (scriptText.trim()) {
          state.methods =
            this.#parseMethods(
              scriptText,
              name
            );

          for (
            const [methodName, method]
            of Object.entries(state.methods)
          ) {
            component[methodName] =
              method.bind(state.proxy);
          }
        }

        this.#scanBindings(
          container,
          state.bindings
        );

        for (
          const eventType of eventTypes
        ) {
          state.shadow.addEventListener(
            eventType,
            event => {
              let target = event.target;

              while (
                target && target !== state.shadow
              ) {

                if (
                  target.nodeType ===
                  Node.ELEMENT_NODE
                ) {
                  const expression =
                    target.getAttribute(
                      `@${eventType}`
                    );

                  if (expression) {
                    this.#handleEvent(
                      component,
                      expression.trim(),
                      event,
                      target
                    );

                    return;
                  }
                }

                target = target.parentElement;
              }
            }
          );
        }

        state.ready = true;
      } catch (error) {
        state.ready = false;
        throw error;
      }
    }

    static async #mountComponent(component) {
      const state = this.#getState(component);

      if (
        !state ||
        !state.ready ||
        state.mounted ||
        state.destroyed
      ) {
        return;
      }

      if (
        Object.keys(state.props).length === 0
      ) {
        for (
          const attribute of component.attributes
        ) {
          const name = attribute.name;
          const value = attribute.value;

          try {
            state.props[name] = JSON.parse(value);
          } catch {
            state.props[name] = value;
          }
        }
      }

      this.#render(component);

      if (
        typeof component.onMount === 'function'
      ) {
        component.onMount.call(state.proxy);
        this.#render(component);
      }

      await this.#waitForAssets(state.shadow);

      if (state.destroyed) return;

      state.mounted = true;
      component.style.visibility = '';
    }

    static async #waitForAssets(root) {
      const waits = [];

      if (
        document.fonts &&
        document.fonts.ready
      ) {
        waits.push(
          document.fonts.ready.catch(() => {})
        );
      }

      if (root) {
        const images = [
          ...root.querySelectorAll('img')
        ];

        for (const image of images) {
          if (image.complete) {
            if (
              typeof image.decode === 'function'
            ) {
              waits.push(
                image.decode().catch(() => {})
              );
            }
            continue;
          }

          waits.push(
            new Promise(resolve => {
              const done = () => resolve();

              image.addEventListener(
                'load',
                done,
                { once: true }
              );

              image.addEventListener(
                'error',
                done,
                { once: true }
              );
            })
          );
        }
      }

      if (waits.length) {
        await Promise.all(waits);
      }
    }

    static async #injectComponentStyles(
      component,
      state,
      stylesheets,
      styleText
    ) {
      if (state.stylesInjected) return;

      state.stylesInjected = true;

      for (const stylesheetURL of stylesheets) {
        try {
          const absoluteURL = new URL(
            stylesheetURL,
            document.baseURI
          ).href;

          const response = await fetch(
            absoluteURL,
            {
              cache: 'no-cache'
            }
          );

          if (!response.ok) {
            throw new Error(
              `HTTP ${response.status}`
            );
          }

          let cssText = await response.text();

          const stylesheetBase = new URL(
            './',
            absoluteURL
          ).href;

          cssText =
            cssText.replace(
              /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi,
              (match, quote, resourceURL) => {
                const value =
                  resourceURL.trim();

                if (
                  !value
                  || value.startsWith('#')
                  || value.startsWith('data:')
                  || value.startsWith('blob:')
                  || value.startsWith('http://')
                  || value.startsWith('https://')
                  || value.startsWith('//')
                ) {
                  return match;
                }

                try {
                  const resolved = new URL(
                    value,
                    stylesheetBase
                  ).href;

                  return `url("${resolved}")`;
                } catch {
                  return match;
                }
              }
            );

          const fontFaceRegex =
            /@font-face\s*\{[^}]*\}/gi;

          const fontFaces =
            cssText.match(fontFaceRegex);

          if (fontFaces) {
            const globalStyle =
              document.createElement('style');

            globalStyle.textContent =
              fontFaces.join('\n');

            document.head.appendChild(
              globalStyle
            );

            cssText =
              cssText.replace(
                fontFaceRegex,
                ''
              );
          }

          const importRegex =
            /@import\s+[^;]+;/gi;

          const extractedImports =
            cssText.match(importRegex);

          if (extractedImports) {
            const importStyle =
              document.createElement('style');

            importStyle.textContent =
              extractedImports.join('\n');

            state.shadow.appendChild(
              importStyle
            );

            cssText =
              cssText.replace(
                importRegex,
                ''
              );
          }

          const sheet = new CSSStyleSheet();

          await sheet.replace(cssText);

          state.shadow.adoptedStyleSheets = [
            ...state.shadow.adoptedStyleSheets,
            sheet
          ];

        } catch (error) {
          console.error(
            `[TemplateEngine] Failed to load `
            + `component stylesheet `
            + `"${stylesheetURL}":`,
            error
          );
        }
      }

      for (
        const url of this.#extraGlobalLinks
      ) {
        try {
          const absoluteURL = new URL(
            url,
            document.baseURI
          ).href;

          const response = await fetch(
            absoluteURL,
            {
              cache: 'no-cache'
            }
          );

          if (!response.ok) {
            throw new Error(
              `HTTP ${response.status}`
            );
          }

          let cssText = await response.text();

          const stylesheetBase = new URL(
            './',
            absoluteURL
          ).href;

          cssText =
            cssText.replace(
              /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi,
              (match, quote, resourceURL) => {
                const value =
                  resourceURL.trim();

                if (
                  !value
                  || value.startsWith('#')
                  || value.startsWith('data:')
                  || value.startsWith('blob:')
                  || value.startsWith('http://')
                  || value.startsWith('https://')
                  || value.startsWith('//')
                ) {
                  return match;
                }

                try {
                  const resolved = new URL(
                    value,
                    stylesheetBase
                  ).href;

                  return `url("${resolved}")`;
                } catch {
                  return match;
                }
              }
            );

          const importRegex =
            /@import\s+[^;]+;/gi;

          const extractedImports =
            cssText.match(importRegex);

          if (extractedImports) {
            const importStyle =
              document.createElement('style');

            importStyle.textContent =
              extractedImports.join('\n');

            state.shadow.appendChild(
              importStyle
            );

            cssText =
              cssText.replace(
                importRegex,
                ''
              );
          }

          const sheet = new CSSStyleSheet();

          await sheet.replace(cssText);

          state.shadow.adoptedStyleSheets = [
            ...state.shadow.adoptedStyleSheets,
            sheet
          ];

        } catch (error) {
          console.error(
            `[TemplateEngine] Failed to load `
            + `global stylesheet "${url}" `
            + `into Shadow DOM:`,
            error
          );
        }
      }

      if (this.#masterCSSText) {
        const sheet = new CSSStyleSheet();

        await sheet.replace(
          this.#masterCSSText
        );

        state.shadow.adoptedStyleSheets = [
          ...state.shadow.adoptedStyleSheets,
          sheet
        ];
      }

      if (styleText) {
        const importRegex =
          /@import\s+[^;]+;/gi;

        const extractedImports =
          styleText.match(importRegex);

        if (extractedImports) {
          const importStyle =
            document.createElement('style');

          importStyle.textContent =
            extractedImports.join('\n');

          state.shadow.appendChild(
            importStyle
          );

          styleText =
            styleText.replace(
              importRegex,
              ''
            );
        }

        const sheet = new CSSStyleSheet();

        await sheet.replace(styleText);

        state.shadow.adoptedStyleSheets = [
          ...state.shadow.adoptedStyleSheets,
          sheet
        ];
      }

      if (!this.#masterCSSText) {
        const handleStylesLoaded =
          async () => {
            const currentState =
              this.#getState(
                component
              );

            if (
              !currentState
              || currentState.shadow !==
                state.shadow
            ) {
              return;
            }

            if (!this.#masterCSSText) return;

            const sheet = new CSSStyleSheet();

            await sheet.replace(
              this.#masterCSSText
            );

            currentState.shadow
              .adoptedStyleSheets = [
                ...currentState.shadow
                  .adoptedStyleSheets,
                sheet
              ];
          };

        window.addEventListener(
          'engine-styles-loaded',
          handleStylesLoaded,
          { once: true }
        );
      }
    }

    static create(
      name,
      options = {}
    ) {
      name =
        String(name)
          .trim()
          .toLowerCase();

      const Constructor =
        customElements.get(name);

      if (!Constructor) {
        throw new TemplateEngineError(
          `[TemplateEngine] Component `
          + `<${name}> is not registered.`
        );
      }

      let element;

      try {
        element = new Constructor();
      } catch (error) {
        element =
          document.createElement(name);
      }

      const state = this.#getState(element);

      if (state && options.props) {
        state.props = {
          ...options.props
        };
      }

      if (options.slots) {
        for (
          const [slotName, content]
          of Object.entries(options.slots)
        ) {
          const values =
            Array.isArray(content)
              ? content
              : [content];

          for (
            const value of values
          ) {
            try {
              if (
                typeof value === 'string'
              ) {
                const wrapper =
                  document.createElement(
                    'div'
                  );

                wrapper.innerHTML = value;

                for (
                  const node of
                  [...wrapper.childNodes]
                ) {
                  try {
                    const clone =
                      node.cloneNode(true);

                    if (
                      clone.nodeType ===
                      Node.ELEMENT_NODE
                    ) {
                      clone.setAttribute(
                        'slot',
                        slotName
                      );
                    }

                    element.appendChild(
                      clone
                    );
                  } catch (cloneError) {
                    console.warn(
                      `[TemplateEngine] `
                      + `Skipped uncloneable `
                      + `string node for `
                      + `slot "${slotName}":`,
                      cloneError
                    );
                  }
                }
              } else if (
                value instanceof Node
              ) {
                if (
                  value instanceof Document
                  || value instanceof
                    ShadowRoot
                ) {
                  console.warn(
                    `[TemplateEngine] `
                    + `Ignored invalid slot `
                    + `content: Cannot clone `
                    + `Document or `
                    + `ShadowRoot into `
                    + `slot "${slotName}".`
                  );

                  continue;
                }

                try {
                  const clone =
                    value.cloneNode(true);

                  if (
                    clone.nodeType ===
                    Node.ELEMENT_NODE
                  ) {
                    clone.setAttribute(
                      'slot',
                      slotName
                    );
                  }

                  element.appendChild(
                    clone
                  );
                } catch (cloneError) {
                  console.warn(
                    `[TemplateEngine] `
                    + `Skipped uncloneable `
                    + `node for `
                    + `slot "${slotName}":`,
                    cloneError
                  );
                }
              }
            } catch (slotError) {
               console.warn(
                 `[TemplateEngine] `
                 + `Error parsing slot `
                 + `"${slotName}":`,
                 slotError
               );
            }
          }
        }
      }

      return element;
    }

    static #parseMethods(script, template) {
      const methods = {};
      let cursor = 0;

      while (
        cursor < script.length
      ) {
        const match = script
          .slice(cursor)
          .match(
            /(?:^|\s)(?:async\s+)?(?:function\s+)?([A-Za-z_$][\w$]*)\s*\(/
          );

        if (!match) break;

        const name = match[1];

        const openParen =
          cursor +
          match.index +
          match[0].lastIndexOf('(');

        let depth = 0;
        let closeParen = -1;

        for (
          let i = openParen;
          i < script.length;
          i++
        ) {
          if (script[i] === '(') {
            depth++;
          } else if (script[i] === ')') {
            depth--;

            if (depth === 0) {
              closeParen = i;
              break;
            }
          }
        }

        if (closeParen < 0) {
          break;
        }

        const openBrace =
          script.indexOf('{',closeParen);

        if (openBrace < 0) {
          break;
        }

        depth = 0;

        let closeBrace = -1;

        for (
          let i = openBrace;
          i < script.length;
          i++
        ) {
          if (script[i] === '{') {
            depth++;
          } else if (script[i] === '}') {
            depth--;

            if (depth === 0) {
              closeBrace = i;
              break;
            }
          }
        }

        if (closeBrace < 0) break;

        const params =
          script
            .slice(
              openParen + 1,
              closeParen
            )
            .trim();

        const body =
          script.slice(
            openBrace + 1,
            closeBrace
          );

        const parameterList =
          params
            ? params
                .split(',')
                .map(value =>
                  value.trim()
                )
                .filter(Boolean)
            : [];

        try {
          methods[name] =
            new Function(
              ...parameterList,
              body
            );
        } catch (error) {
          console.error(
            `[TemplateEngine] Failed to `
            + `parse method "${name}" `
            + `("${template}"):`,
            error
          );
        }

        cursor = closeBrace + 1;
      }

      return methods;
    }

    static #scanBindings(
      root,
      bindings
    ) {
      const loopRoots = new Set();

      this.#walk(
        root,
        NodeFilter.SHOW_ELEMENT,
        element => {
          if (!element.hasAttribute('data-for')) return;

          bindings.loops.push({
            element,

            expression:
              element
                .getAttribute(
                  'data-for'
                )
                ?.trim() || '',

            parent:
              element.parentNode,

            template:
              element.cloneNode(
                true
              )
          });

          loopRoots.add(element);
        }
      );

      const isInsideLoop =
        element => {
          let parent =
            element?.parentElement;

          while (
            parent && parent !== root
          ) {
            if (
              loopRoots.has(parent)
            ) {
              return true;
            }

            parent = parent.parentElement;
          }

          return false;
        };

      this.#walk(
        root,
        NodeFilter.SHOW_ELEMENT,
        element => {
          if (
            loopRoots.has(element)
            || isInsideLoop(element)
          ) {
            return;
          }

          if (
            element.hasAttribute('data-spot')
          ) {
            bindings.spots.push({
              element,

              expression:
                element
                  .getAttribute(
                    'data-spot'
                  )
                  ?.trim() || ''
            });
          }

          if (
            element.hasAttribute(
              'data-text'
            )
          ) {
            bindings.texts.push({
              element,

              expression:
                element
                  .getAttribute(
                    'data-text'
                  )
                  ?.trim() || ''
            });
          }

          for (
            const attribute of element.attributes
          ) {
            if (
              attribute.name === ':class'
            ) {
              if (
                !element.hasAttribute(
                  'data-template-engine-base-class'
                )
              ) {
                element.setAttribute(
                  'data-template-engine-base-class',
                  element.getAttribute('class') || ''
                );
              }

              bindings.attrs.push({
                element,
                attr: 'class',

                expression:
                  attribute.value.trim(),

                baseClass:
                  element.getAttribute(
                    'data-template-engine-base-class'
                  ) || ''
              });
            } else if (
              attribute.name.startsWith(
                ':'
              )
            ) {
              bindings.attrs.push({
                element,

                attr:
                  attribute.name.slice(
                    1
                  ),

                expression:
                  attribute.value.trim()
              });
            }
          }

          if (
            element.hasAttribute('data-if')
          ) {
            bindings.conds.push({
              element,

              expression:
                element
                  .getAttribute(
                    'data-if'
                  )
                  ?.trim() || ''
            });
          }
        }
      );
    }

    static #render(component) {
      const state =
        this.#getState(component);

      if (!state) return;

      const context = {
        ...state.props,

        ...state.methods,

        component: state.proxy,

        self: state.proxy
      };

      const bindings = state.bindings;

      for (
        const binding of bindings.spots
      ) {
        const value =
          this.#eval(
            binding.expression,
            context
          );

        binding.element.textContent =
          value == null
            ? ''
            : String(value);
      }

      for (
        const binding of bindings.texts
      ) {
        const value =
          this.#eval(
            binding.expression,
            context
          );

        binding.element.textContent =
          value == null
            ? ''
            : String(value);
      }

      for (
        const binding of bindings.attrs
      ) {
        const value =
          this.#eval(
            binding.expression,
            context
          );

        if (
          binding.attr === 'class'
        ) {
          binding.element.setAttribute(
            'class',
            `${binding.baseClass} ${
              value || ''
            }`.trim()
          );

          continue;
        }

        this.#applyAttribute(
          binding.element,
          binding.attr,
          value
        );
      }

      for (
        const binding of bindings.conds
      ) {
        const visible =
          Boolean(
            this.#eval(
              binding.expression,
              context
            )
          );

        binding.element.style.display =
          visible
            ? ''
            : 'none';
      }

      for (
        const loop of bindings.loops
      ) {
        this.#renderLoop(
          loop,
          context
        );
      }
    }

    static #renderLoop(
      loop,
      parentContext
    ) {
      let parsed;

      try {
        parsed = this.#parseFor(loop.expression);
      } catch (error) {
        console.error(
          '[TemplateEngine] Invalid '
          + 'data-for expression:',
          error
        );

        return;
      }

      const collection =
        this.#eval(
          parsed.collection,
          parentContext
        );

      if (loop.parent) {
        const elementsToRemove = [];

        for (
          const child of [...loop.parent.children]
        ) {
          if (
            child.hasAttribute(
              'data-template-engine-loop-item'
            )
          ) {
            elementsToRemove.push(child);
          }
        }

        for (
          const element of elementsToRemove
        ) {
          element.remove();
        }
      }

      loop.element.style.display = 'none';

      if (!Array.isArray(collection)) return;

      const fragment =
        document.createDocumentFragment();

      collection.forEach(
        (item, index) => {
          const clone =
            loop.template.cloneNode(
              true
            );

          clone.removeAttribute(
            'data-for'
          );

          clone.removeAttribute(
            'data-template-engine-loop'
          );

          clone.setAttribute(
            'data-template-engine-loop-item',
            ''
          );

          clone.style.display = '';

          const loopContext = {
            [parsed.itemName]:
              item,

            index
          };

          if (
            parsed.indexName
          ) {
            loopContext[parsed.indexName] = index;
          }

          clone.__templateEngineLoopContext =
            loopContext;

          this.#renderNode(
            clone,
            {
              ...parentContext,
              ...loopContext
            }
          );

          fragment.appendChild(clone);
        }
      );

      loop.parent.insertBefore(
        fragment,
        loop.element.nextSibling
      );
    }

    static #renderNode(
      node,
      context
    ) {
      if (
        !node || node.nodeType !== Node.ELEMENT_NODE
      ) {
        return;
      }

      const nestedLoops = [];
      this.#walk(
        node,
        NodeFilter.SHOW_ELEMENT,
        element => {
          if (
            element !== node &&
            element.hasAttribute('data-for')
          ) {
            nestedLoops.push({
              element,
              expression:
                element
                  .getAttribute('data-for')
                  ?.trim() || '',
              parent: element.parentNode,
              template: element.cloneNode(true)
            });
          }
        }
      );

      for (const loop of nestedLoops) {
        this.#renderLoop(loop, context);
      }

      const isInsideNestedLoop =
        element => {
          let parent =
            element?.parentElement;

          while (
            parent && parent !== node
          ) {
            if (
              parent.hasAttribute('data-for')
            ) {
              return true;
            }

            parent = parent.parentElement;
          }

          return false;
        };

      this.#walk(
        node,
        NodeFilter.SHOW_ELEMENT,
        element => {
          if (
            isInsideNestedLoop(element)
          ) {
            return;
          }

          if (
            element.hasAttribute(
              'data-spot'
            )
          ) {
            const expression =
              element
                .getAttribute(
                  'data-spot'
                )
                ?.trim() || '';

            const value =
              this.#eval(expression,context);

            element.textContent =
              value == null
                ? ''
                : String(value);
          }

          if (
            element.hasAttribute('data-text')
          ) {
            const expression =
              element
                .getAttribute(
                  'data-text'
                )
                ?.trim() || '';

            const value =
              this.#eval(expression,context);

            element.textContent =
              value == null
                ? ''
                : String(value);
          }

          for (
            const attribute of
            Array.from(element.attributes)
          ) {
            if (!attribute.name.startsWith(':')) {
              continue;
            }

            const property =
              attribute.name.slice(1);

            const value =
              this.#eval(
                attribute.value.trim(),
                context
              );

            if (
              property === 'class'
            ) {
              const baseClass =
                element.getAttribute(
                  'data-template-engine-base-class'
                ) || '';

              element.setAttribute(
                'class',
                `${baseClass} ${value || ''}`
                  .trim()
              );

              continue;
            }

            this.#applyAttribute(
              element,
              property,
              value
            );
          }

          if (
            element.hasAttribute('data-if')
          ) {
            const visible =
              Boolean(
                this.#eval(
                  element
                    .getAttribute(
                      'data-if'
                    )
                    .trim(),
                  context
                )
              );

            element.style.display =
              visible
                ? ''
                : 'none';
          }
        }
      );
    }

    static #applyAttribute(
      element,
      attribute,
      value
    ) {
      const propertyAttributes =
        new Set([
          'value',
          'checked',
          'disabled',
          'selected',
          'readonly',
          'required',
          'hidden',
          'open',
          'multiple',
          'autofocus'
        ]);

      if (
        propertyAttributes.has(attribute)
      ) {
        if (
          attribute === 'value'
          && document.activeElement === element
        ) {
          return;
        }

        try {
          element[attribute] = value;
        } catch {
          // Ignore unsupported DOM properties.
        }

        if (
          value === false || value == null
        ) {
          element.removeAttribute(
            attribute
          );
        } else if (
          value === true
        ) {
          element.setAttribute(
            attribute,
            ''
          );
        } else {
          element.setAttribute(
            attribute,
            String(value)
          );
        }

        return;
      }

      if (
        value === false || value == null
      ) {
        element.removeAttribute(
          attribute
        );
      } else if (
        value === true
      ) {
        element.setAttribute(
          attribute,
          ''
        );
      } else {
        element.setAttribute(
          attribute,
          String(value)
        );
      }
    }

    static #handleEvent(
      component,
      expression,
      event,
      target
    ) {
      const state = this.#getState(component);

      if (!state) return;

      let loopContext = {};
      let current = target;

      while (
        current && current !== state.shadow
      ) {
        if (
          current.__templateEngineLoopContext
        ) {
          loopContext =
            current.__templateEngineLoopContext;

          break;
        }

        current = current.parentElement;
      }

      const context = {
        ...state.props,

        ...state.methods,

        ...loopContext,

        event,
        e: event,

        component: state.proxy,

        self: state.proxy
      };

      const call =
        expression.match(
          /^([A-Za-z_$][\w$]*)\s*\(([\s\S]*)\)$/
        );

      if (call) {
        const methodName = call[1];

        const argsText = call[2].trim();

        const args =
          argsText
            ? this.#splitArguments(
                argsText
              ).map(argument => {
                argument =
                  argument.trim();

                if (
                  argument === 'event'
                  || argument === 'e'
                  || argument === '$event'
                ) {
                  return event;
                }

                return this.#eval(
                  argument,
                  context
                );
              })
            : [event];

        const method = state.methods[methodName];

        if (
          typeof method === 'function'
        ) {
          method.apply(state.proxy,args);

          return;
        }

        if (
          typeof component[methodName] === 'function'
        ) {
          component[methodName].apply(
            state.proxy,
            args
          );
        }

        return;
      }

      const method = state.methods[expression];

      if (
        typeof method === 'function'
      ) {
        method.call(state.proxy,event);

        return;
      }

      if (
        typeof component[expression] === 'function'
      ) {
        component[expression].call(
          state.proxy,
          event
        );
      }
    }

    static #splitArguments(text) {
      const result = [];
      let current = '';
      let depth = 0;
      let quote = null;

      for (
        let i = 0;
        i < text.length;
        i++
      ) {
        const char = text[i];

        if (
          quote
          && char === quote
          && text[i - 1] !== '\\'
        ) {
          quote = null;
          current += char;
          continue;
        }

        if (
          !quote
          && (
            char === '"' ||
            char === "'" ||
            char === '`'
          )
        ) {
          quote = char;
          current += char;
          continue;
        }

        if (!quote) {
          if (
            char === '(' ||
            char === '[' ||
            char === '{'
          ) {
            depth++;
          }

          if (
            char === ')' ||
            char === ']' ||
            char === '}'
          ) {
            depth--;
          }

          if (char === ',' && depth === 0) {
            result.push(current);

            current = '';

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

    static #eval(
      expression,
      context
    ) {
      try {
        if (!expression) {
          return undefined;
        }

        const keys = Object.keys(context);

        const values = Object.values(context);

        return new Function(
          ...keys,
          `"use strict"; return (${expression});`
        )(...values);
      } catch {
        return undefined;
      }
    }

    static #parseFor(expression) {
      let match =
        expression.match(
          /^\(\s*(\w+)\s*,\s*(\w+)\s*\)\s+in\s+(.+)$/
        );

      if (match) {
        return {
          itemName: match[1],
          indexName: match[2],
          collection: match[3].trim()
        };
      }

      match =
        expression.match(
          /^(\w+)\s+in\s+(.+)$/
        );

      if (match) {
        return {
          itemName: match[1],
          indexName: null,
          collection: match[2].trim()
        };
      }

      throw new TemplateEngineTemplateError(
        `Invalid data-for expression: ${expression}`
      );
    }
  }

  window.TemplateEngine = TemplateEngine;
})();

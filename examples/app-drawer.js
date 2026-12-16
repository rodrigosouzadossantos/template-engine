(async () => {
  function onMount() {
    const self = this;
    const main = document.querySelector('main');
    const header = document.querySelector('header');
    const footer = document.querySelector('footer');

    const CONTENT_GAP = 10;
    const DEFAULT_COLLAPSED_WIDTH = 64;

    if (main && !this._hasSetMainMargin) {
      const rootStyle = getComputedStyle(
        document.documentElement
      );
      const prop = rootStyle.getPropertyValue(
        '--app-drawer-collapsed-width'
      );
      const baseWidth = parseFloat(prop) ||
        DEFAULT_COLLAPSED_WIDTH;

      main.style.marginLeft = (baseWidth + CONTENT_GAP) + 'px';
      this._hasSetMainMargin = true;
    }

    const updateLayout = () => {
      let headerOverlap = 0;
      if (header) {
        const headerBottom = header.getBoundingClientRect().bottom;

        if (headerBottom > 0) {
          headerOverlap = headerBottom;
        }
      }
      self.style.setProperty(
        '--app-header-height',
        headerOverlap + 'px'
      );

      let footerOverlap = 0;
      if (footer) {
        const footerTop = footer.getBoundingClientRect().top;
        const vpHeight = window.innerHeight;
        if (footerTop < vpHeight) {
          footerOverlap = Math.max(0, vpHeight - footerTop);
        }
      }
      self.style.setProperty(
        '--app-footer-overlap',
        footerOverlap + 'px'
      );
    };

    updateLayout();

    this._onScrollOrResize = () => updateLayout();
    window.addEventListener('scroll', this._onScrollOrResize, {
      passive: true
    });
    window.addEventListener('resize', this._onScrollOrResize, {
      passive: true
    });

    this.resizeObserver = new ResizeObserver(() => {
      updateLayout();
    });

    if (header) this.resizeObserver.observe(header);
    if (footer) this.resizeObserver.observe(footer);

    let items = this._props.items;
    if (typeof items === 'string') {
      try {
        items = JSON.parse(items);
      } catch(e) {
        items = null;
      }
    }

    if (!Array.isArray(items)) {
      items = [
        { label: 'Components', icon: 'fa-solid fa-shapes', active: true },
        { label: 'Playground', icon: 'fa-solid fa-terminal' },
        { label: 'Reference API', icon: 'fa-solid fa-book-bookmark' },
        { label: 'Lifecycle', icon: 'fa-solid fa-arrows-spin' },
        { label: 'Templates', icon: 'fa-solid fa-code' },
        { label: 'Settings', icon: 'fa-solid fa-gear' }
      ];
    }

    this.setProps({
      expanded: this._props.expanded === true ||
      this._props.expanded === 'true',
      brand: this._props.brand || 'TemplateEngine',
      userName: this._props.userName ||
      this._props['user-name'] || 'Elena Voss',
      userRole: this._props.userRole ||
      this._props['user-role'] || 'Design Engineer',
      avatar: this._props.avatar ||
      'https://picsum.photos/seed/elena/80/80.jpg',
      items: items
    });

    // Show element only after directives and styles settle
    requestAnimationFrame(() => {
      self.setAttribute('data-ready', 'true');
    });
  }

  function onDestroy() {
    if (this._onScrollOrResize) {
      window.removeEventListener(
        'scroll',
        this._onScrollOrResize
      );
      window.removeEventListener(
        'resize',
        this._onScrollOrResize
      );
    }
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
    }
  }

  function toggle() {
    this.setProps({
      expanded: !this._props.expanded
    });
  }

  function select(index) {
    if (!Array.isArray(this._props.items)) return;

    const items = this._props.items.map((item, idx) => {
      const copy = Object.assign({}, item);
      copy.active = idx === index;
      return copy;
    });

    this.setProps({ items: items });
    this.emit('select', { item: items[index], index: index });
  }
})();

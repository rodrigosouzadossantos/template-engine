//import TemplateEngine from './template-engine.js';

const select = document.getElementById('pg-select');
const propsInput = document.getElementById('pg-props');
const slotsInput = document.getElementById('pg-slots');
const createButton = document.getElementById('pg-create');
const clearButton = document.getElementById('pg-clear');
const output = document.getElementById('pg-output');

const defaults = {
  'profile-card': {
    name: 'Jane Cooper',
    role: 'Frontend Lead',
    bio: 'Building the future, one component at a time.',
    avatar: 'https://picsum.photos/seed/jane/80/80.jpg'
  },

  'counter-widget': {
    count: 0
  },

  'alert-banner': {
    type: 'success',
    message: 'Deployment completed successfully.'
  },

  'todo-list': {
    items: [
      { text: 'Buy milk', done: false },
      { text: 'Review component API', done: true }
    ]
  },

  'stat-card': {
    icon: 'users',
    label: 'Active Users',
    value: '12,847',
    trend: 12.5,
    color: '#f0a030'
  }
};

function updateEditor() {
  const value = select.value;

  propsInput.value = JSON.stringify(
    defaults[value] || {},
    null,
    2
  );

  slotsInput.value =
    value === 'profile-card'
      ? '<button style="padding:.4rem 1rem;border-radius:6px;border:1px solid #f0a030;background:transparent;color:#f0a030;cursor:pointer;">Follow</button>'
      : '';
}

function createInstance() {
  output.replaceChildren();

  const name = select.value;

  let props;

  try {
    props = JSON.parse(
      propsInput.value || '{}'
    );
  } catch (error) {
    showToast(
      'Invalid JSON in Props.',
      'error'
    );
    return;
  }

  let instance;

  try {
    instance =
      TemplateEngine.create(
        name,
        { props }
      );

    showToast('Created <' + name + '>');

    instance.addEventListener('change', (e) => {
      showToast('Counter changed: ' + e.detail.count);
    });
    instance.addEventListener('dismiss', () => {
      showToast('Alert dismissed');
    });

  } catch (error) {
    console.error(error);

    showToast(
      error.message,
      'error'
    );

    return;
  }

  const slotHTML =
    slotsInput.value.trim();

  if (slotHTML) {
    const wrapper =
      document.createElement('div');

    wrapper.innerHTML = slotHTML;

    for (const node of [
      ...wrapper.childNodes
    ]) {
      if (
        node.nodeType ===
        Node.ELEMENT_NODE
      ) {
        node.setAttribute(
          'slot',
          'actions'
        );
      }

      instance.appendChild(node);
    }
  }

  output.appendChild(instance);
}

function showToast(
  message,
  type = 'success'
) {
  const container =
    document.getElementById('toasts');

  const toast =
    document.createElement('div');

  toast.textContent = message;

  toast.style.cssText = `
    padding:.7rem .9rem;
    border-radius:7px;
    border:1px solid ${
      type === 'error'
        ? 'rgba(239,107,115,.35)'
        : type === 'debug'
          ? 'rgba(100,150,240,.35)'
          : 'rgba(101,214,139,.35)'
    };
    background:${
      type === 'error'
        ? '#241216'
        : type === 'debug'
          ? '#101424'
          : '#102016'
    };
    color:${
      type === 'error'
        ? '#ef6b73'
        : type === 'debug'
          ? '#6496f0'
          : '#65d68b'
    };
    font:600 .75rem "Space Grotesk",sans-serif;
    box-shadow:0 10px 30px rgba(0,0,0,.25);
  `;

  container.appendChild(toast);

  setTimeout(() => {
    toast.remove();
  }, 3000);
}

const originalLog = console.log;
const originalDebug = console.debug;

function formatArgs(args) {
  return args
    .map(arg => {
      if (arg === null || arg === undefined) return String(arg);

      if (arg instanceof Element) {
        return `<${arg.tagName.toLowerCase()}${arg.id ? '#' + arg.id : ''}>`;
      }

      if (typeof arg === 'object') {
        try {
          return JSON.stringify(arg);
        } catch (e) {
          return `[Object: ${arg.constructor?.name || 'Unknown'}]`;
        }
      }

      return String(arg);
    })
    .join(' ');
}

const originalConsole = {};
[
  'log', 'debug', 'info',
  'warn', 'error', 'assert'
].forEach(method => {
  originalConsole[method] = console[method];

  console[method] = function (...args) {
    originalConsole[method].apply(console, args);

    if (
      typeof document === 'undefined'
      || !document.getElementById('toasts')
    ) return;

    if (method === 'assert') {
      const [assertion, ...restArgs] = args;
      if (assertion) return;
      args = ['Assertion failed:', ...restArgs];
    }

    let toastType = 'success';
    if (method === 'error' || method === 'assert') toastType = 'error';
    if (method === 'warn') toastType = 'error';
    if (method === 'debug') toastType = 'debug';

    showToast(formatArgs(args), toastType);
  };
});

select.addEventListener(
  'change',
  updateEditor
);

createButton.addEventListener(
  'click',
  createInstance
);

clearButton.addEventListener(
  'click',
  () => output.replaceChildren()
);

document.addEventListener(
  'click',
  event => {
    const tab =
      event.target.closest(
        '.comp-tab'
      );

    if (!tab) return;

    const card =
      tab.closest('comp-card');

    if (!card) return;

    const info =
      tab.closest('[slot="info"]');

    if (!info) return;

    const targetId =
      tab.dataset.target;

    info
      .querySelectorAll('.comp-tab')
      .forEach(button => {
        button.classList.toggle(
          'active',
          button === tab
        );
      });

    info
      .querySelectorAll('.comp-code')
      .forEach(panel => {
        panel.classList.toggle(
          'active',
          panel.id === targetId
        );
      });
  }
);

document.addEventListener(
  'tab-change',
  event => {
    const detail =
      event.detail || {};

    if (detail.label) {
      console.debug(
        '[TemplateEngine] tab-change:',
        detail.label
      );
    }
  }
);

updateEditor();

window.TemplatePlayground = {
  create: createInstance,
  defaults
};

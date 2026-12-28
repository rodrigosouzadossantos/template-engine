import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  chromium,
} from "../tools/node_modules/playwright/index.mjs";
import { renderToDSD } from "../tools/ssr.mjs";

const __dirname = path.dirname(
  fileURLToPath(import.meta.url),
);
const rootDir = path.resolve(__dirname, "..");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};

const ASSET_DIRS = ["examples", "src", "demo"];

async function loadStaticAssets() {
  const { readdir } = await import("node:fs/promises");
  const assets = new Map();

  for (const dir of ASSET_DIRS) {
    const dirPath = path.join(rootDir, dir);
    const entries = await readdir(dirPath, {
      withFileTypes: true,
    });

    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const fullPath = path.join(dirPath, entry.name);
      const data = await readFile(fullPath);
      assets.set(`${dir}/${entry.name}`, data);
      assets.set(entry.name, data);
    }
  }

  return assets;
}

function buildShellPage(bodyHtml) {
  return [
    "<!doctype html>",
    "<html>",
    "<head>",
    '  <meta charset="utf-8">',
    '  <script src="/template-engine.js"></script>',
    "</head>",
    "<body>",
    bodyHtml,
    "</body>",
    "</html>",
  ].join("\n");
}

function resolveChromiumPath() {
  const override =
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  if (override) return override;

  if (existsSync(chromium.executablePath())) {
    return undefined;
  }

  const candidates = [
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
  ];
  return candidates.find((p) => existsSync(p));
}

describe("TemplateEngine browser regressions", () => {
  let server;
  let baseUrl;
  let browser;
  const fixtures = new Map();

  before(async () => {
    const assets = await loadStaticAssets();

    server = createServer((req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      const key = url.pathname.replace(/^\/+/, "");
      const entry = fixtures.get(key) ?? assets.get(key);

      if (!entry) {
        res.writeHead(404, {
          "Content-Type": "text/plain; charset=utf-8",
        });
        res.end("Not found");
        return;
      }

      const isObj =
        typeof entry === "object" && !Buffer.isBuffer(entry);
      const body = isObj ? entry.body : entry;
      const ext = path.extname(key).toLowerCase();
      const mime =
        MIME_TYPES[ext] || "application/octet-stream";
      res.writeHead(200, {
        "Content-Type": mime,
        ...(isObj ? entry.headers : {}),
      });
      res.end(body);
    });

    await new Promise((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });

    const address = server.address();
    baseUrl = `http://127.0.0.1:${address.port}`;
    browser = await chromium.launch({
      headless: true,
      executablePath: resolveChromiumPath(),
    });
  });

  after(async () => {
    await browser?.close();
    await new Promise((resolve) => server?.close(resolve));
  });

  async function withPage(html, fn, options = {}) {
    fixtures.set("test-page.html", {
      body: buildShellPage(html),
      headers: options.headers || {},
    });
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (err) => errors.push(err));

    try {
      await page.goto(`${baseUrl}/test-page.html`);
      await fn(page);
      const errMsg = errors.map((e) => e.message).join("; ");
      assert.equal(
        errors.length,
        0,
        `Unexpected page errors: ${errMsg}`,
      );
    } finally {
      fixtures.delete("test-page.html");
      await page.close();
    }
  }

  async function waitReady(page, selector) {
    await page.waitForFunction((sel) => {
      const el = document.querySelector(sel);
      if (!el?._shadow) return false;
      return el.style.visibility !== "hidden";
    }, selector);
  }

  it("renders counter-widget and emits change", async () => {
    await withPage(
      "<counter-widget></counter-widget>",
      async (p) => {
      await waitReady(p, "counter-widget");

      const result = await p.evaluate(async () => {
        const el = document.querySelector("counter-widget");
        const events = [];
        el.addEventListener("change", (ev) => {
          events.push(ev.detail);
        });

        const span = el._shadow.querySelector(".count");
        const initial = span.textContent;
        const buttons = el._shadow.querySelectorAll("button");

        buttons[1].click();
        await Promise.resolve();
        const afterInc = span.textContent;

        buttons[0].click();
        await Promise.resolve();
        const afterDec = span.textContent;

        return { initial, afterInc, afterDec, events };
      });

      assert.equal(result.initial, "0");
      assert.equal(result.afterInc, "1");
      assert.equal(result.afterDec, "0");
      assert.deepEqual(result.events, [
        { count: 1 },
        { count: 0 },
      ]);
    });
  });

  it("adds and removes items in todo-list", async () => {
    await withPage("<todo-list></todo-list>", async (p) => {
      await waitReady(p, "todo-list");

      const counts = await p.evaluate(async () => {
        const el = document.querySelector("todo-list");
        const itemSel =
          "ul > li[data-template-engine-loop-item]";
        const initialItems = el._shadow.querySelectorAll(itemSel);
        const before = initialItems.length;
        const secondNode = initialItems[1];

        el.refs.input.value = "  Ship Playwright tests  ";
        el.refs.input.dispatchEvent(
          new Event("input", { bubbles: true }),
        );
        el.refs.input.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Enter",
            bubbles: true,
          }),
        );
        await Promise.resolve();

        const afterAdd =
          el._shadow.querySelectorAll(itemSel).length;
        const inputVal = el.refs.input.value;

        el._shadow
          .querySelector(`${itemSel} button`)
          .click();
        await Promise.resolve();

        const remaining = el._shadow.querySelectorAll(itemSel);
        const afterRemove = remaining.length;
        const reusedSecond = remaining[0] === secondNode;

        while (el._shadow.querySelector(`${itemSel} button`)) {
          el._shadow
            .querySelector(`${itemSel} button`)
            .click();
          await Promise.resolve();
        }

        const hasUlEmpty = Boolean(
          el._shadow.querySelector("ul"),
        );
        const hasEmptyEl = Boolean(
          el._shadow.querySelector(".empty"),
        );

        return {
          before,
          afterAdd,
          inputVal,
          afterRemove,
          reusedSecond,
          hasUlEmpty,
          hasEmptyEl,
        };
      });

      assert.equal(counts.before, 2);
      assert.equal(counts.afterAdd, 3);
      assert.equal(counts.inputVal, "");
      assert.equal(counts.afterRemove, 2);
      assert.equal(counts.reusedSecond, true);
      assert.equal(counts.hasUlEmpty, false);
      assert.equal(counts.hasEmptyEl, true);
    });
  });

  it("parses code-box regex literal and highlights", async () => {
    const html = "<code-box>const x = 1; greet();</code-box>";
    await withPage(html, async (p) => {
      await waitReady(p, "code-box");

      const highlighted = await p.evaluate(() => {
        const el = document.querySelector("code-box");
        const out = el.refs.output;
        return {
          kw: out.querySelector(".kw")?.textContent,
          fn: out.querySelector(".fn")?.textContent,
        };
      });

      assert.equal(highlighted.kw, "const");
      assert.equal(highlighted.fn, "greet");
    });
  });

  it("batches rapid setProps into one microtask", async () => {
    fixtures.set(
      "batch-demo.html",
      `<template data-component="batch-demo">
        <span data-spot="count">0</span>
        <script data-script>
          function onMount() {
            this._updates = [];
          }
          function onUpdate(nextProps, prevProps) {
            this._updates.push({ nextProps, prevProps });
          }
        </script>
      </template>`,
    );

    try {
      await withPage(
        '<batch-demo count="0"></batch-demo>',
        async (p) => {
          await waitReady(p, "batch-demo");

          const res = await p.evaluate(async () => {
            const el = document.querySelector("batch-demo");
            el.setProps({ count: 1 });
            el.setProps({ count: 2 });
            el.setProps({ count: 3 });

            const syncProp = el.getProps().count;
            const syncDom =
              el._shadow.querySelector("span").textContent;

            await Promise.resolve();

            const asyncDom =
              el._shadow.querySelector("span").textContent;
            return {
              syncProp,
              syncDom,
              asyncDom,
              updates: el._updates,
            };
          });

          assert.equal(res.syncProp, 3);
          assert.equal(res.syncDom, "0");
          assert.equal(res.asyncDom, "3");
          assert.equal(res.updates.length, 1);
          assert.deepEqual(res.updates[0].nextProps, {
            count: 3,
          });
          assert.deepEqual(res.updates[0].prevProps, {
            count: 0,
          });
        },
      );
    } finally {
      fixtures.delete("batch-demo.html");
    }
  });

  it("merges scripts and runs async methods", async () => {
    fixtures.set(
      "async-demo.html",
      `<template data-component="async-demo" data-script>
        <span data-spot="label">init</span>
        <script data-script>
          function syncTag() {
            return "sync-ok";
          }
        </script>
      </template>`,
    );
    fixtures.set(
      "async-demo.js",
      `async function loadLabel() {
        // { brace inside comment }
        const raw = "{ brace in string }";
        await Promise.resolve(raw);
        this.setProps({ label: this.syncTag() + "-async" });
      }`,
    );

    try {
      await withPage("<async-demo></async-demo>", async (p) => {
        await waitReady(p, "async-demo");

        const text = await p.evaluate(async () => {
          const el = document.querySelector("async-demo");
          await el.loadLabel();
          await Promise.resolve();
          return el._shadow.querySelector("span").textContent;
        });

        assert.equal(text, "sync-ok-async");
      });
    } finally {
      fixtures.delete("async-demo.html");
      fixtures.delete("async-demo.js");
    }
  });

  it("isolates sibling loops and keeps :class", async () => {
    fixtures.set(
      "loop-demo.html",
      `<template data-component="loop-demo">
        <div class="box">
          <span class="a" data-for="x in left" data-spot="x"></span>
          <span class="b" data-for="y in right" data-spot="y"></span>
        </div>
        <div class="groups">
          <div data-for="grp in groups">
            <button
              type="button"
              class="pill"
              data-for="tag in grp.tags"
              :class="tag.on ? 'active' : 'idle'"
              @click="pick(grp.name, tag.name)"
              data-spot="tag.name"></button>
          </div>
        </div>
        <script data-script>
          function onMount() {
            this.picked = null;
          }
          function pick(groupName, tagName) {
            this.picked = groupName + ":" + tagName;
          }
        </script>
      </template>`,
    );

    try {
      await withPage("<loop-demo></loop-demo>", async (p) => {
        await waitReady(p, "loop-demo");

        const res = await p.evaluate(async () => {
          const el = document.querySelector("loop-demo");
          el.setProps({
            left: ["L1", "L2"],
            right: ["R1"],
            groups: [
              {
                name: "g1",
                tags: [{ name: "t1", on: true }],
              },
            ],
          });
          await Promise.resolve();

          el.setProps({ left: ["L3"] });
          await Promise.resolve();

          const itemAttr = "[data-template-engine-loop-item]";
          const left = [
            ...el._shadow.querySelectorAll(`.a${itemAttr}`),
          ].map((n) => n.textContent);
          const right = [
            ...el._shadow.querySelectorAll(`.b${itemAttr}`),
          ].map((n) => n.textContent);

          const pill = el._shadow.querySelector(
            `.pill${itemAttr}`,
          );
          const classes = pill.className;
          pill.click();

          return {
            left,
            right,
            classes,
            picked: el.picked,
          };
        });

        assert.deepEqual(res.left, ["L3"]);
        assert.deepEqual(res.right, ["R1"]);
        assert.equal(res.classes, "pill active");
        assert.equal(res.picked, "g1:t1");
      });
    } finally {
      fixtures.delete("loop-demo.html");
    }
  });

  it("preserves focused input :value in Shadow DOM", async () => {
    fixtures.set(
      "focus-demo.html",
      `<template data-component="focus-demo">
        <input data-ref="field" type="text" :value="val">
      </template>`,
    );

    try {
      await withPage(
        '<focus-demo val="initial"></focus-demo>',
        async (p) => {
          await waitReady(p, "focus-demo");

          const res = await p.evaluate(async () => {
            const el = document.querySelector("focus-demo");
            const input = el.refs.field;
            input.focus();
            input.value = "editing";

            el.setProps({ val: "external" });
            await Promise.resolve();
            const whileFocused = input.value;

            input.blur();
            el.setProps({ val: "synced" });
            await Promise.resolve();
            const afterBlur = input.value;

            return { whileFocused, afterBlur };
          });

          assert.equal(res.whileFocused, "editing");
          assert.equal(res.afterBlur, "synced");
        },
      );
    } finally {
      fixtures.delete("focus-demo.html");
    }
  });

  it("remounts cleanly after DOM move", async () => {
    fixtures.set(
      "move-demo.html",
      `<template data-component="move-demo">
        <span data-spot="label">start</span>
        <script data-script>
          function onMount() {
            this.mounts = (this.mounts || 0) + 1;
          }
          function onDestroy() {
            this.destroys = (this.destroys || 0) + 1;
          }
        </script>
      </template>`,
    );

    const host =
      '<div id="a"><move-demo label="one"></move-demo></div>' +
      '<div id="b"></div>';

    try {
      await withPage(host, async (p) => {
        await waitReady(p, "move-demo");

        const res = await p.evaluate(async () => {
          const el = document.querySelector("move-demo");
          const first = {
            mounts: el.mounts,
            destroys: el.destroys || 0,
          };

          document.getElementById("b").appendChild(el);
          await new Promise((r) => setTimeout(r, 50));

          el.setProps({ label: "moved" });
          await Promise.resolve();

          return {
            first,
            mounts: el.mounts,
            destroys: el.destroys,
            text: el._shadow.querySelector("span").textContent,
          };
        });

        assert.deepEqual(res.first, { mounts: 1, destroys: 0 });
        assert.equal(res.destroys, 1);
        assert.equal(res.mounts, 2);
        assert.equal(res.text, "moved");
      });
    } finally {
      fixtures.delete("move-demo.html");
    }
  });

  it("warns on expression error without crashing", async () => {
    fixtures.set(
      "err-demo.html",
      `<template data-component="err-demo">
        <span data-spot="missing.deep.prop">fallback</span>
      </template>`,
    );

    try {
      await withPage("<err-demo></err-demo>", async (p) => {
        const warnings = [];
        p.on("console", (msg) => {
          if (msg.type() === "warning") {
            warnings.push(msg.text());
          }
        });

        await waitReady(p, "err-demo");

        const text = await p.evaluate(() => {
          const el = document.querySelector("err-demo");
          return el._shadow.querySelector("span").textContent;
        });

        assert.equal(text, "");
        assert.ok(
          warnings.some((w) =>
            w.includes("TemplateEngineExpressionError"),
          ),
          `Expected expression warning, got: ${warnings.join(", ")}`,
        );
      });
    } finally {
      fixtures.delete("err-demo.html");
    }
  });

  it("reconciles keyed data-for nodes in place", async () => {
    fixtures.set(
      "keyed-demo.html",
      `<template data-component="keyed-demo">
        <ul>
          <li data-for="(row, idx) in rows" data-key="row.id">
            <span data-spot="row.label"></span>
            <input type="text" :value="row.note">
            <button
              type="button"
              @click="select(row.id, idx)">Pick</button>
          </li>
        </ul>
        <script data-script>
          function onMount() {
            this.selected = null;
          }
          function select(id, index) {
            this.selected = { id, index };
          }
        </script>
      </template>`,
    );

    try {
      await withPage("<keyed-demo></keyed-demo>", async (p) => {
        await waitReady(p, "keyed-demo");

        const res = await p.evaluate(async () => {
          const el = document.querySelector("keyed-demo");
          el.setProps({
            rows: [
              { id: "a", label: "A", note: "n1" },
              { id: "b", label: "B", note: "n2" },
              { id: "c", label: "C", note: "n3" },
            ],
          });
          await Promise.resolve();

          const sel =
            "ul > li[data-template-engine-loop-item]";
          const initial = [...el._shadow.querySelectorAll(sel)];
          const nodeA = initial[0];
          const nodeB = initial[1];
          const nodeC = initial[2];

          const inputB = nodeB.querySelector("input");
          inputB.focus();
          inputB.value = "draft";

          el.setProps({
            rows: [
              { id: "d", label: "D", note: "n4" },
              { id: "b", label: "B-next", note: "n2" },
              { id: "a", label: "A", note: "n1" },
            ],
          });
          await Promise.resolve();

          const after = [...el._shadow.querySelectorAll(sel)];
          const labels = after.map(
            (li) => li.querySelector("span").textContent,
          );
          const keys = after.map((li) =>
            li.getAttribute("data-template-engine-key"),
          );

          after[1].querySelector("button").click();

          return {
            labels,
            keys,
            sameB: after[1] === nodeB,
            sameA: after[2] === nodeA,
            removedC: !nodeC.isConnected,
            inputVal: inputB.value,
            keptFocus: el._shadow.activeElement === inputB,
            selected: el.selected,
          };
        });

        assert.deepEqual(res.labels, ["D", "B-next", "A"]);
        assert.deepEqual(res.keys, ["d", "b", "a"]);
        assert.equal(res.sameB, true);
        assert.equal(res.sameA, true);
        assert.equal(res.removedC, true);
        assert.equal(res.inputVal, "draft");
        assert.equal(res.keptFocus, true);
        assert.deepEqual(res.selected, { id: "b", index: 1 });
      });
    } finally {
      fixtures.delete("keyed-demo.html");
    }
  });

  it("reuses nested keyed loops without dupes", async () => {
    fixtures.set(
      "nested-keyed-demo.html",
      `<template data-component="nested-keyed-demo">
        <div class="list">
          <section
            data-for="grp in groups"
            data-key="grp.id">
            <h4 data-spot="grp.id"></h4>
            <span
              class="tag"
              data-for="tag in grp.tags"
              data-key="tag"
              data-spot="tag"></span>
          </section>
        </div>
      </template>`,
    );

    try {
      await withPage(
        "<nested-keyed-demo></nested-keyed-demo>",
        async (p) => {
          await waitReady(p, "nested-keyed-demo");

          const res = await p.evaluate(async () => {
            const el = document.querySelector(
              "nested-keyed-demo",
            );
            el.setProps({
              groups: [
                { id: "g1", tags: ["t1"] },
                { id: "g2", tags: ["t2"] },
              ],
            });
            await Promise.resolve();

            const secSel =
              "section[data-template-engine-loop-item]";
            const firstG1 =
              el._shadow.querySelectorAll(secSel)[0];

            el.setProps({
              groups: [
                { id: "g2", tags: ["t2"] },
                { id: "g1", tags: ["t1", "t3"] },
              ],
            });
            await Promise.resolve();

            const sections = [
              ...el._shadow.querySelectorAll(secSel),
            ];
            const order = sections.map(
              (s) => s.querySelector("h4").textContent,
            );
            const g1Tags = [
              ...sections[1].querySelectorAll(
                ".tag[data-template-engine-loop-item]",
              ),
            ].map((t) => t.textContent);

            return {
              order,
              sameG1: sections[1] === firstG1,
              g1Tags,
            };
          });

          assert.deepEqual(res.order, ["g2", "g1"]);
          assert.equal(res.sameG1, true);
          assert.deepEqual(res.g1Tags, ["t1", "t3"]);
        },
      );
    } finally {
      fixtures.delete("nested-keyed-demo.html");
    }
  });

  it("evaluates expressions under strict CSP", async () => {
    fixtures.set(
      "csp-demo.html",
      `<template data-component="csp-demo">
        <span
          class="badge"
          :class="Number(score) >= 10 ? 'high' : 'low'"
          data-spot="label ?? 'untitled'"></span>
        <span
          class="math"
          data-spot="Math.max(2, Number(score))"></span>
        <span
          class="chain"
          data-spot="user?.name ?? 'anon'"></span>
        <span
          class="idx"
          data-spot="tags.indexOf('b') !== -1 ? 'yes' : 'no'">
        </span>
        <span
          class="lit"
          data-if="!hidden && [1, 2].length === 2"
          data-spot="({ ok: 'ready' }).ok"></span>
      </template>`,
    );

    const cspHeaders = {
      "Content-Security-Policy": "script-src 'self'",
    };

    try {
      await withPage(
        '<csp-demo score="12" hidden="false"></csp-demo>',
        async (p) => {
          await waitReady(p, "csp-demo");

          const res = await p.evaluate(async () => {
            let cspViolations = 0;
            document.addEventListener(
              "securitypolicyviolation",
              () => {
                cspViolations++;
              },
            );

            const el = document.querySelector("csp-demo");
            el.setProps({
              score: "12",
              hidden: false,
              tags: ["a", "b"],
              user: null,
            });
            await Promise.resolve();

            const q = (s) => el._shadow.querySelector(s);
            return {
              badgeClass: q(".badge").className,
              badgeText: q(".badge").textContent,
              mathText: q(".math").textContent,
              chainText: q(".chain").textContent,
              idxText: q(".idx").textContent,
              litText: q(".lit").textContent,
              litDisplay: q(".lit").style.display,
              cspViolations,
            };
          });

          assert.equal(res.badgeClass, "badge high");
          assert.equal(res.badgeText, "untitled");
          assert.equal(res.mathText, "12");
          assert.equal(res.chainText, "anon");
          assert.equal(res.idxText, "yes");
          assert.equal(res.litText, "ready");
          assert.equal(res.litDisplay, "");
          assert.equal(res.cspViolations, 0);
        },
        { headers: cspHeaders },
      );
    } finally {
      fixtures.delete("csp-demo.html");
    }
  });

  it("blocks prototype and constructor access", async () => {
    fixtures.set(
      "proto-demo.html",
      `<template data-component="proto-demo">
        <span class="ctor" data-spot="self.constructor"></span>
        <span
          class="proto"
          data-spot="item['__proto__']"></span>
      </template>`,
    );

    try {
      await withPage("<proto-demo></proto-demo>", async (p) => {
        const warnings = [];
        p.on("console", (msg) => {
          if (msg.type() === "warning") {
            warnings.push(msg.text());
          }
        });

        await waitReady(p, "proto-demo");

        const res = await p.evaluate(async () => {
          const el = document.querySelector("proto-demo");
          el.setProps({ item: { name: "safe" } });
          await Promise.resolve();
          return {
            ctor: el._shadow.querySelector(".ctor").textContent,
            proto:
              el._shadow.querySelector(".proto").textContent,
          };
        });

        assert.equal(res.ctor, "");
        assert.equal(res.proto, "");
        const blocked = warnings.filter((w) =>
          w.includes("Blocked property"),
        );
        assert.ok(
          blocked.length >= 2,
          `Expected blocked warnings, got: ${warnings.join(", ")}`,
        );
      });
    } finally {
      fixtures.delete("proto-demo.html");
    }
  });

  it("loads data-module ESM scripts under strict CSP", async () => {
    fixtures.set("esm-helper.mjs", "export const STEP = 2;\n");
    fixtures.set(
      "esm-demo.mjs",
      `import { STEP } from "./esm-helper.mjs";
      export function onMount() {
        this.setProps({ count: 0 });
      }
      export async function bump() {
        await Promise.resolve();
        const next = (this.getProps().count || 0) + STEP;
        this.setProps({ count: next });
        this.emit("bumped", { count: next });
      }
      export default {
        reset() {
          this.setProps({ count: 0 });
        },
      };`,
    );
    fixtures.set(
      "esm-demo.html",
      `<template
        data-component="esm-demo"
        data-module="./esm-demo.mjs">
        <span data-spot="count"></span>
        <button type="button" class="inc" @click="bump">+</button>
        <button
          type="button"
          class="rst"
          @click="reset">0</button>
      </template>`,
    );

    const cspHeaders = {
      "Content-Security-Policy": "script-src 'self'",
    };

    try {
      await withPage(
        "<esm-demo></esm-demo>",
        async (p) => {
          await waitReady(p, "esm-demo");

          const res = await p.evaluate(async () => {
            let cspViolations = 0;
            document.addEventListener(
              "securitypolicyviolation",
              () => {
                cspViolations++;
              },
            );

            const el = document.querySelector("esm-demo");
            const events = [];
            el.addEventListener("bumped", (ev) => {
              events.push(ev.detail);
            });

            const span = el._shadow.querySelector("span");
            const initial = span.textContent;

            el._shadow.querySelector(".inc").click();
            await new Promise((r) => setTimeout(r, 20));
            const afterBump = span.textContent;

            el._shadow.querySelector(".rst").click();
            await Promise.resolve();
            const afterReset = span.textContent;

            return {
              initial,
              afterBump,
              afterReset,
              events,
              cspViolations,
            };
          });

          assert.equal(res.initial, "0");
          assert.equal(res.afterBump, "2");
          assert.equal(res.afterReset, "0");
          assert.deepEqual(res.events, [{ count: 2 }]);
          assert.equal(res.cspViolations, 0);
        },
        { headers: cspHeaders },
      );
    } finally {
      fixtures.delete("esm-helper.mjs");
      fixtures.delete("esm-demo.mjs");
      fixtures.delete("esm-demo.html");
    }
  });

  it(
    "mounts data-if/else-if/else and toggles data-show",
    async () => {
    fixtures.set(
      "cond-demo.html",
      `<template data-component="cond-demo">
        <div class="branch-a" data-if="mode === 'a'">
          <span data-spot="label"></span>
        </div>
        <div class="branch-b" data-else-if="mode === 'b'">
          B
        </div>
        <div class="branch-else" data-else>Else</div>
        <p class="shown" data-show="visible">Visible</p>
      </template>`,
    );

    try {
      await withPage(
        '<cond-demo mode="a" label="v1"></cond-demo>',
        async (p) => {
          await waitReady(p, "cond-demo");

          const res = await p.evaluate(async () => {
            const el = document.querySelector("cond-demo");
            el.setProps({ visible: false });
            await Promise.resolve();

            const q = (s) => el._shadow.querySelector(s);
            const firstA = q(".branch-a");
            el.setProps({ label: "v2" });
            await Promise.resolve();
            const patchedA = q(".branch-a");
            const textA = patchedA.querySelector("span").textContent;

            el.setProps({ mode: "b", visible: true });
            await Promise.resolve();
            const stateB = {
              hasA: Boolean(q(".branch-a")),
              hasB: Boolean(q(".branch-b")),
              hasElse: Boolean(q(".branch-else")),
              shownDisplay: q(".shown").style.display,
            };

            el.setProps({ mode: "other" });
            await Promise.resolve();
            const stateElse = {
              hasA: Boolean(q(".branch-a")),
              hasB: Boolean(q(".branch-b")),
              hasElse: Boolean(q(".branch-else")),
            };

            return {
              reusedA: firstA === patchedA,
              textA,
              stateB,
              stateElse,
            };
          });

          assert.equal(res.reusedA, true);
          assert.equal(res.textA, "v2");
          assert.deepEqual(res.stateB, {
            hasA: false,
            hasB: true,
            hasElse: false,
            shownDisplay: "",
          });
          assert.deepEqual(res.stateElse, {
            hasA: false,
            hasB: false,
            hasElse: true,
          });
        },
      );
    } finally {
      fixtures.delete("cond-demo.html");
    }
  });

  it(
    "applies @event modifiers (prevent, stop, self, once, keys)",
    async () => {
    fixtures.set(
      "mod-demo.html",
      `<template data-component="mod-demo">
        <div class="outer" @click.self="onOuterSelf">
          <button
            type="button"
            class="child"
            @click.stop.once="onChildOnce">Hit</button>
        </div>
        <form @submit.prevent="onSubmit">
          <button type="submit" class="sub">Go</button>
        </form>
        <input
          type="text"
          class="keys"
          @keydown.enter="onEnter"
          @keydown.escape="onEscape">
        <script data-script>
          function onMount() {
            this.log = [];
          }
          function onOuterSelf() {
            this.log.push("self");
          }
          function onChildOnce() {
            this.log.push("once");
          }
          function onSubmit() {
            this.log.push("submit");
          }
          function onEnter() {
            this.log.push("enter");
          }
          function onEscape() {
            this.log.push("escape");
          }
        </script>
      </template>`,
    );

    try {
      await withPage("<mod-demo></mod-demo>", async (p) => {
        await waitReady(p, "mod-demo");

        const res = await p.evaluate(() => {
          const el = document.querySelector("mod-demo");
          let hostClicks = 0;
          el.addEventListener("click", () => {
            hostClicks++;
          });

          const q = (s) => el._shadow.querySelector(s);
          q(".child").click();
          q(".child").click();
          q(".outer").click();

          const subEv = new Event("submit", {
            bubbles: true,
            cancelable: true,
          });
          q("form").dispatchEvent(subEv);

          const inp = q(".keys");
          inp.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "a",
              bubbles: true,
            }),
          );
          inp.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "Enter",
              bubbles: true,
            }),
          );
          inp.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "Escape",
              bubbles: true,
            }),
          );

          return {
            log: el.log,
            hostClicks,
            prevented: subEv.defaultPrevented,
          };
        });

        assert.deepEqual(res.log, [
          "once",
          "self",
          "submit",
          "enter",
          "escape",
        ]);
        assert.equal(res.hostClicks, 2);
        assert.equal(res.prevented, true);
      });
    } finally {
      fixtures.delete("mod-demo.html");
    }
  });

  it(
    "renders app-drawer nested data-if inside data-for cleanly",
    async () => {
      const pixel =
        "data:image/gif;base64," +
        "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
      const html = `<app-drawer avatar="${pixel}"></app-drawer>`;

      await withPage(html, async (p) => {
        const warnings = [];
        p.on("console", (msg) => {
          if (msg.type() === "warning") {
            warnings.push(msg.text());
          }
        });

        await waitReady(p, "app-drawer");

        const res = await p.evaluate(async () => {
          const el = document.querySelector("app-drawer");
          const itemSel =
            "li.nav-item[data-template-engine-loop-item]";
          const initialCount =
            el._shadow.querySelectorAll(itemSel).length;

          el.setProps({
            items: [
              {
                label: "Home",
                icon: "fa-solid fa-house",
                badge: 3,
              },
              {
                label: "Docs",
                icon: "fa-solid fa-book",
              },
            ],
          });
          await Promise.resolve();

          const rows = [
            ...el._shadow.querySelectorAll(itemSel),
          ];
          return {
            initialCount,
            count: rows.length,
            firstBadge:
              rows[0].querySelector(".badge")?.textContent ||
              null,
            secondBadge: Boolean(
              rows[1].querySelector(".badge"),
            ),
          };
        });

        assert.equal(res.initialCount, 6);
        assert.equal(res.count, 2);
        assert.equal(res.firstBadge, "3");
        assert.equal(res.secondBadge, false);
        assert.equal(warnings.length, 0);
      });
    },
  );

  it(
    "supports :class and :style object/array syntax",
    async () => {
      fixtures.set(
        "style-demo.html",
        `<template data-component="style-demo">
          <div
            class="box"
            data-show="visible"
            :class="{ on: active, muted: !active }"
            :style="{
              backgroundColor: bg,
              '--accent': accent,
              opacity: alpha
            }"></div>
          <span
            class="lbl"
            :class="['tag', bold && 'strong']">ok</span>
        </template>`,
      );

      try {
        await withPage("<style-demo></style-demo>", async (p) => {
          await waitReady(p, "style-demo");

          const res = await p.evaluate(async () => {
            const el = document.querySelector("style-demo");
            el.setProps({
              visible: false,
              active: true,
              bold: true,
              bg: "#112233",
              accent: "#f0a030",
              alpha: "0.5",
            });
            await Promise.resolve();

            const box = el._shadow.querySelector(".box");
            const lbl = el._shadow.querySelector(".lbl");
            const first = {
              boxClass: box.className,
              lblClass: lbl.className,
              bg: box.style.backgroundColor,
              accent: box.style.getPropertyValue("--accent"),
              opacity: box.style.opacity,
              display: box.style.display,
            };

            el.setProps({
              visible: true,
              active: false,
              bold: false,
              bg: "#223344",
              accent: "#ffffff",
              alpha: null,
            });
            await Promise.resolve();

            return {
              first,
              second: {
                boxClass: box.className,
                lblClass: lbl.className,
                bg: box.style.backgroundColor,
                accent:
                  box.style.getPropertyValue("--accent"),
                opacity: box.style.opacity,
                display: box.style.display,
              },
            };
          });

          assert.deepEqual(res.first, {
            boxClass: "box on",
            lblClass: "lbl tag strong",
            bg: "rgb(17, 34, 51)",
            accent: "#f0a030",
            opacity: "0.5",
            display: "none",
          });
          assert.deepEqual(res.second, {
            boxClass: "box muted",
            lblClass: "lbl tag",
            bg: "rgb(34, 51, 68)",
            accent: "#ffffff",
            opacity: "",
            display: "",
          });
        });
      } finally {
        fixtures.delete("style-demo.html");
      }
    },
  );

  it(
    "renders stat-card with :style and :class object syntax",
    async () => {
      const html =
        '<stat-card icon="users" label="Users" ' +
        'value="42" trend="5" color="#f0a030"></stat-card>';

      await withPage(html, async (p) => {
        await waitReady(p, "stat-card");

        const res = await p.evaluate(async () => {
          const el = document.querySelector("stat-card");
          const wrap =
            el._shadow.querySelector(".icon-wrap");
          const icon = el._shadow.querySelector(".icon");
          const trend = el._shadow.querySelector(".trend");

          const up = {
            hasBg: Boolean(wrap.style.background),
            color: icon.style.color,
            trendClass: trend.className,
          };

          el.setProps({ trend: -2 });
          await Promise.resolve();

          return {
            up,
            downClass:
              el._shadow.querySelector(".trend").className,
          };
        });

        assert.equal(res.up.hasBg, true);
        assert.equal(res.up.color, "rgb(240, 160, 48)");
        assert.equal(res.up.trendClass, "trend up");
        assert.equal(res.downClass, "trend down");
      });
    },
  );

  it(
    "supports two-way data-model across form controls",
    async () => {
      fixtures.set(
        "model-demo.html",
        `<template data-component="model-demo">
          <input
            type="text"
            class="txt"
            data-model.trim="name">
          <input
            type="text"
            class="num"
            data-model.number="age">
          <input
            type="text"
            class="lazy"
            data-model.lazy="bio">
          <input
            type="checkbox"
            class="chk"
            data-model="agree">
          <input
            type="radio"
            name="tier"
            value="free"
            class="rad-free"
            data-model="tier">
          <input
            type="radio"
            name="tier"
            value="pro"
            class="rad-pro"
            data-model="tier">
          <select class="sel" data-model="role">
            <option value="dev">Dev</option>
            <option value="ops">Ops</option>
          </select>
        </template>`,
      );

      try {
        await withPage(
          `<model-demo
            name="Ada"
            age="30"
            bio="hi"
            agree="false"
            tier="free"
            role="dev"></model-demo>`,
          async (p) => {
            await waitReady(p, "model-demo");

            const res = await p.evaluate(async () => {
              const el = document.querySelector("model-demo");
              const q = (s) => el._shadow.querySelector(s);

              const initial = {
                name: q(".txt").value,
                age: q(".num").value,
                agree: q(".chk").checked,
                free: q(".rad-free").checked,
                pro: q(".rad-pro").checked,
                role: q(".sel").value,
              };

              q(".txt").focus();
              q(".txt").value = "  Grace  ";
              q(".txt").dispatchEvent(
                new Event("input", { bubbles: true }),
              );

              q(".num").value = "42";
              q(".num").dispatchEvent(
                new Event("input", { bubbles: true }),
              );

              q(".lazy").value = "pending";
              q(".lazy").dispatchEvent(
                new Event("input", { bubbles: true }),
              );
              const lazyBeforeChange = el.getProps().bio;

              q(".lazy").dispatchEvent(
                new Event("change", { bubbles: true }),
              );

              q(".chk").checked = true;
              q(".chk").dispatchEvent(
                new Event("change", { bubbles: true }),
              );

              q(".rad-pro").checked = true;
              q(".rad-pro").dispatchEvent(
                new Event("change", { bubbles: true }),
              );

              q(".sel").value = "ops";
              q(".sel").dispatchEvent(
                new Event("change", { bubbles: true }),
              );

              await Promise.resolve();
              const propsAfter = el.getProps();

              q(".txt").focus();
              q(".txt").value = "Buy ";
              q(".txt").dispatchEvent(
                new Event("input", { bubbles: true }),
              );
              await Promise.resolve();
              const spaceTyped = {
                prop: el.getProps().name,
                dom: q(".txt").value,
              };

              q(".num").focus();
              q(".num").value = "12.";
              q(".num").dispatchEvent(
                new Event("input", { bubbles: true }),
              );
              await Promise.resolve();
              const decimalTyped = {
                prop: el.getProps().age,
                dom: q(".num").value,
              };

              q(".txt").focus();
              el.setProps({ name: "" });
              await Promise.resolve();

              return {
                initial,
                lazyBeforeChange,
                propsAfter,
                spaceTyped,
                decimalTyped,
                clearedInput: q(".txt").value,
              };
            });

            assert.deepEqual(res.initial, {
              name: "Ada",
              age: "30",
              agree: false,
              free: true,
              pro: false,
              role: "dev",
            });
            assert.equal(res.lazyBeforeChange, "hi");
            assert.equal(res.propsAfter.name, "Grace");
            assert.strictEqual(res.propsAfter.age, 42);
            assert.equal(res.propsAfter.bio, "pending");
            assert.equal(res.propsAfter.agree, true);
            assert.equal(res.propsAfter.tier, "pro");
            assert.equal(res.propsAfter.role, "ops");
            assert.deepEqual(res.spaceTyped, {
              prop: "Buy",
              dom: "Buy ",
            });
            assert.deepEqual(res.decimalTyped, {
              prop: 12,
              dom: "12.",
            });
            assert.equal(res.clearedInput, "");
          },
        );
      } finally {
        fixtures.delete("model-demo.html");
      }
    },
  );

  it(
    "reacts to observed attribute changes via data-props",
    async () => {
      fixtures.set(
        "attr-demo.html",
        `<template data-component="attr-demo" data-props="count">
          <span class="lbl" data-spot="label"></span>
          <span class="cnt" data-spot="count"></span>
        </template>`,
      );

      const html = [
        "<counter-widget></counter-widget>",
        '<stat-card icon="users" label="Users" ' +
          'value="10" trend="5" color="#f0a030"></stat-card>',
        '<attr-demo label="hello" count="1"></attr-demo>',
      ].join("\n");

      try {
        await withPage(html, async (p) => {
          await waitReady(p, "counter-widget");
          await waitReady(p, "stat-card");
          await waitReady(p, "attr-demo");

          const res = await p.evaluate(async () => {
            const cw = document.querySelector("counter-widget");
            cw.setAttribute("count", "42");

            const sc = document.querySelector("stat-card");
            sc.setAttribute("trend", "-7");

            const ad = document.querySelector("attr-demo");
            const initialAd = {
              lbl: ad._shadow.querySelector(".lbl").textContent,
              cnt: ad._shadow.querySelector(".cnt").textContent,
            };
            ad.setAttribute("count", "99");

            await Promise.resolve();

            const cwCount =
              cw._shadow.querySelector(".count").textContent;
            const scDown = {
              cls: sc._shadow.querySelector(".trend").className,
              val: sc._shadow.querySelector(".trend span")
                .textContent,
            };

            sc.removeAttribute("trend");
            await Promise.resolve();

            return {
              cwCount,
              cwProp: cw.getProps().count,
              scDown,
              scTrendExists: Boolean(
                sc._shadow.querySelector(".trend"),
              ),
              initialAd,
              updatedAdCnt:
                ad._shadow.querySelector(".cnt").textContent,
            };
          });

          assert.equal(res.cwCount, "42");
          assert.strictEqual(res.cwProp, 42);
          assert.equal(res.scDown.cls, "trend down");
          assert.equal(res.scDown.val, "-7");
          assert.equal(res.scTrendExists, false);
          assert.deepEqual(res.initialAd, {
            lbl: "hello",
            cnt: "1",
          });
          assert.equal(res.updatedAdCnt, "99");
        });
      } finally {
        fixtures.delete("attr-demo.html");
      }
    },
  );

  it(
    "shares multi-style adoptedStyleSheets and --te-* tokens",
    async () => {
      fixtures.set(
        "multi-style.html",
        `<template data-component="multi-style">
          <style>
            :host { color: var(--te-fg); }
            .a { padding: var(--te-pad); }
          </style>
          <style>
            .b { border-radius: var(--te-radius); }
          </style>
          <div class="a b" part="box">ok</div>
        </template>`,
      );
      try {
        await withPage(
          "<multi-style></multi-style>"
            + "<multi-style></multi-style>",
          async (page) => {
            await page.waitForFunction(() => {
            const els = [
              ...document.querySelectorAll("multi-style"),
            ];
            return (
              els.length === 2
              && els.every(
                (el) => el.style.visibility !== "hidden",
              )
            );
          });
          const res = await page.evaluate(() => {
            const [e1, e2] =
              document.querySelectorAll("multi-style");
            const s1 = e1._shadow.adoptedStyleSheets;
            const s2 = e2._shadow.adoptedStyleSheets;
            const box = e1._shadow.querySelector(".b");
            const cs = getComputedStyle(box);
            const shared =
              s1.length > 0 && s1.at(-1) === s2.at(-1);
            return {
              shared,
              pad: cs.paddingTop,
              radius: cs.borderTopLeftRadius,
              part: box.getAttribute("part"),
            };
          });
          assert.equal(res.shared, true);
          assert.equal(res.pad, "12px");
          assert.equal(res.radius, "8px");
          assert.equal(res.part, "box");
        });
      } finally {
        fixtures.delete("multi-style.html");
      }
    },
  );

  it(
    "coerces typed data-props with defaults and !reflect",
    async () => {
      fixtures.set(
        "typed-props.html",
        `<template
          data-component="typed-props"
          data-props="open:boolean=false!reflect;
            ttl:number=5000;
            label:string=hi;
            meta:json={}"
        >
          <span class="lbl" data-spot="label"></span>
          <span class="ttl" data-spot="ttl"></span>
          <span class="open" data-spot="open"></span>
        </template>`,
      );
      try {
        await withPage(
          "<typed-props></typed-props>",
          async (page) => {
            await page.waitForFunction(() => {
            const el = document.querySelector("typed-props");
            return el && el.style.visibility !== "hidden";
          });
          const res = await page.evaluate(async () => {
            const el = document.querySelector("typed-props");
            const init = el.getProps();
            const initAttr = el.hasAttribute("open");
            el.setProps({ open: true, ttl: "2500" });
            await Promise.resolve();
            const openAttr = el.hasAttribute("open");
            const after = el.getProps();
            el.removeAttribute("open");
            await Promise.resolve();
            return {
              init,
              initAttr,
              openAttr,
              afterTtl: after.ttl,
              closed: el.getProps().open,
            };
          });
          assert.equal(res.init.open, false);
          assert.equal(res.init.ttl, 5000);
          assert.equal(res.init.label, "hi");
          assert.deepEqual(res.init.meta, {});
          assert.equal(res.initAttr, false);
          assert.equal(res.openAttr, true);
          assert.strictEqual(res.afterTtl, 2500);
          assert.equal(res.closed, false);
        });
      } finally {
        fixtures.delete("typed-props.html");
      }
    },
  );

  it(
    "runs lifecycle controllers and cleans up on remove",
    async () => {
      fixtures.set(
        "ctrl-demo.html",
        `<template
          data-component="ctrl-demo"
          data-interval="25:onTick"
          data-resize="onResize"
          data-stream="stream:onEvent|throttle:10"
        >
          <span class="ticks" data-spot="ticks">0</span>
          <span class="ev" data-spot="last"></span>
          <script data-script>
            function onTick() {
              const cur = this.getProps().ticks || 0;
              this.setProps({ ticks: cur + 1 });
            }
            function onResize(_e, rect) {
              this.resized = rect.width >= 0;
            }
            function onEvent(val) {
              this.setProps({ last: val });
            }
          </script>
        </template>`,
      );
      try {
        await withPage("", async (page) => {
          const res = await page.evaluate(async () => {
            let unsubCalls = 0;
            let emitStream;
            const stream = {
              subscribe(cb) {
                emitStream = cb;
                return () => {
                  unsubCalls++;
                };
              },
            };
            await window.TemplateEngine.register(
              "ctrl-demo",
              await (await fetch("/ctrl-demo.html")).text(),
            );
            const el = window.TemplateEngine.create(
              "ctrl-demo",
              { props: { ticks: 0, stream } },
            );
            document.body.appendChild(el);
            await new Promise((resolve) => {
              const check = () => {
                if (
                  el.style.visibility !== "hidden"
                  && el.getProps().ticks >= 1
                )
                  resolve();
                else setTimeout(check, 15);
              };
              check();
            });
            const before = el.getProps().ticks;
            emitStream("ping");
            await new Promise((r) => setTimeout(r, 40));
            const last = el.getProps().last;
            const sig = el.abortSignal;
            el.remove();
            const ticksAfterRm = el.getProps().ticks;
            await new Promise((r) => setTimeout(r, 80));
            return {
              before,
              last,
              aborted: sig.aborted,
              unsubCalls,
              stable: el.getProps().ticks === ticksAfterRm,
              resized: Boolean(el.resized),
            };
          });
          assert.ok(res.before >= 1);
          assert.equal(res.last, "ping");
          assert.equal(res.aborted, true);
          assert.equal(res.unsubCalls, 1);
          assert.equal(res.stable, true);
          assert.equal(res.resized, true);
        });
      } finally {
        fixtures.delete("ctrl-demo.html");
      }
    },
  );

  it(
    "preserves data-static DOM and bridges data-host",
    async () => {
      fixtures.set(
        "host-demo.html",
        `<template data-component="host-demo">
          <div
            data-ref="vp"
            data-host="makeScene"
            data-static
          >initial</div>
          <span class="label" data-spot="label"></span>
          <script data-script>
            function makeScene(el, props) {
              this.log = ["mount:" + props.label];
              el.innerHTML = "<canvas></canvas>";
              el.style.transform = "translate3d(10px,20px,0)";
              const self = this;
              return {
                sync(next) {
                  self.log.push("sync:" + next.label);
                },
                dispose() {
                  self.log.push("dispose");
                },
              };
            }
          </script>
        </template>`,
      );
      try {
        await withPage(
          '<host-demo label="v1"></host-demo>',
          async (page) => {
            await page.waitForFunction(() => {
            const el = document.querySelector("host-demo");
            return (
              el && el.style.visibility !== "hidden" && el.log
            );
          });
          const res = await page.evaluate(async () => {
            const el = document.querySelector("host-demo");
            el.setProps({ label: "v2" });
            await Promise.resolve();
            const vp = el.refs.vp;
            const hasCanvas = Boolean(
              vp.querySelector("canvas"),
            );
            const transform = vp.style.transform;
            const lbl =
              el._shadow.querySelector(".label").textContent;
            el.remove();
            return {
              hasCanvas,
              transform,
              lbl,
              log: el.log,
            };
          });
          assert.equal(res.hasCanvas, true);
          assert.equal(
            res.transform,
            "translate3d(10px, 20px, 0px)",
          );
          assert.equal(res.lbl, "v2");
          assert.deepEqual(res.log, [
            "mount:v1",
            "sync:v2",
            "dispose",
          ]);
        });
      } finally {
        fixtures.delete("host-demo.html");
      }
    },
  );

  it(
    "propagates context across closed Shadow DOM",
    async () => {
      fixtures.set(
        "ctx-parent.html",
        `<template
          data-component="ctx-parent"
          data-provide="theme:theme"
        >
          <ctx-child></ctx-child>
        </template>`,
      );
      fixtures.set(
        "ctx-child.html",
        `<template
          data-component="ctx-child"
          data-consume="theme:activeTheme"
        >
          <span class="t" data-spot="activeTheme"></span>
        </template>`,
      );
      try {
        await withPage("", async (page) => {
          const res = await page.evaluate(async () => {
            await window.TemplateEngine.register(
              "ctx-parent",
              await (await fetch("/ctx-parent.html")).text(),
            );
            await window.TemplateEngine.register(
              "ctx-child",
              await (await fetch("/ctx-child.html")).text(),
            );
            const p = window.TemplateEngine.create(
              "ctx-parent",
              { props: { theme: "dark" } },
            );
            document.body.appendChild(p);
            await new Promise((resolve) => {
              const check = () => {
                const c =
                  p._shadow?.querySelector("ctx-child");
                if (
                  c?._shadow
                  && c.style.visibility !== "hidden"
                )
                  resolve();
                else setTimeout(check, 15);
              };
              check();
            });
            const c = p._shadow.querySelector("ctx-child");
            const t1 =
              c._shadow.querySelector(".t").textContent;
            p.setProps({ theme: "light" });
            await Promise.resolve();
            await Promise.resolve();
            const t2 =
              c._shadow.querySelector(".t").textContent;
            return { t1, t2 };
          });
          assert.equal(res.t1, "dark");
          assert.equal(res.t2, "light");
        });
      } finally {
        fixtures.delete("ctx-parent.html");
        fixtures.delete("ctx-child.html");
      }
    },
  );

  it(
    "manages data-task states and aborts stale runs",
    async () => {
      fixtures.set(
        "task-demo.html",
        `<template
          data-component="task-demo"
          data-task="result:load(itemId)"
        >
          <span class="st" data-spot="result.status"></span>
          <span class="dt" data-spot="result.data"></span>
          <script data-script>
            function load(id, opts) {
              return new Promise((resolve, reject) => {
                if (id === "err") {
                  reject(new Error("boom"));
                  return;
                }
                const delay = id === "slow" ? 250 : 10;
                const t = setTimeout(
                  () => resolve("ok:" + id),
                  delay,
                );
                opts.signal.addEventListener("abort", () => {
                  clearTimeout(t);
                  this.aborted = (this.aborted || 0) + 1;
                });
              });
            }
          </script>
        </template>`,
      );
      try {
        await withPage(
          '<task-demo itemId="init"></task-demo>',
          async (page) => {
            await page.waitForFunction(() => {
            const el = document.querySelector("task-demo");
            return el && el.style.visibility !== "hidden";
          });
          const res = await page.evaluate(async () => {
            const el = document.querySelector("task-demo");
            el.aborted = 0;
            el.setProps({ itemId: "slow" });
            await Promise.resolve();
            el.setProps({ itemId: "fast" });
            await new Promise((r) => setTimeout(r, 150));
            const okData = el.getProps().result.data;
            const okStatus = el.getProps().result.status;
            const aborted = el.aborted || 0;
            el.setProps({ itemId: "err" });
            await new Promise((r) => setTimeout(r, 40));
            return {
              okData,
              okStatus,
              aborted,
              errStatus: el.getProps().result.status,
              errMsg: el.getProps().result.error?.message,
            };
          });
          assert.equal(res.okStatus, "ready");
          assert.equal(res.okData, "ok:fast");
          assert.ok(res.aborted >= 1);
          assert.equal(res.errStatus, "error");
          assert.equal(res.errMsg, "boom");
        });
      } finally {
        fixtures.delete("task-demo.html");
      }
    },
  );

  it(
    "positions data-overlay and wires a11y directives",
    async () => {
      fixtures.set(
        "a11y-demo.html",
        `<template data-component="a11y-demo">
          <div class="live" data-live="polite"
            data-spot="notice"></div>
          <div class="tabs" data-roving="button">
            <button id="t1">One</button>
            <button id="t2">Two</button>
          </div>
          <div class="trap" data-focus-trap="trapped">
            <button id="b1">A</button>
            <button id="b2">B</button>
          </div>
          <div class="tip" data-overlay="top|flip|clamp"
            data-open="open">tip</div>
        </template>`,
      );
      try {
        await withPage(
          '<a11y-demo notice="ready"></a11y-demo>',
          async (page) => {
            await page.waitForFunction(() => {
            const el = document.querySelector("a11y-demo");
            return el && el.style.visibility !== "hidden";
          });
          const res = await page.evaluate(async () => {
            const el = document.querySelector("a11y-demo");
            const s = el._shadow;
            const live = s.querySelector(".live");
            const t1 = s.querySelector("#t1");
            const t2 = s.querySelector("#t2");
            t1.focus();
            t1.dispatchEvent(
              new KeyboardEvent("keydown", {
                key: "ArrowRight",
                bubbles: true,
              }),
            );
            const rovingMoved = s.activeElement === t2;

            el.setProps({ open: true, trapped: true });
            await Promise.resolve();
            const tip = s.querySelector(".tip");
            const tipOpen = tip.matches(":popover-open");
            const b1 = s.querySelector("#b1");
            const b2 = s.querySelector("#b2");
            b2.focus();
            b2.dispatchEvent(
              new KeyboardEvent("keydown", {
                key: "Tab",
                bubbles: true,
                cancelable: true,
              }),
            );
            const wrapped = s.activeElement === b1;
            el.setProps({ open: false, trapped: false });
            await Promise.resolve();
            return {
              ariaLive: live.getAttribute("aria-live"),
              ariaAtomic: live.getAttribute("aria-atomic"),
              rovingMoved,
              tipOpen,
              wrapped,
              tipClosed: !tip.matches(":popover-open"),
            };
          });
          assert.equal(res.ariaLive, "polite");
          assert.equal(res.ariaAtomic, "true");
          assert.equal(res.rovingMoved, true);
          assert.equal(res.tipOpen, true);
          assert.equal(res.wrapped, true);
          assert.equal(res.tipClosed, true);
        });
      } finally {
        fixtures.delete("a11y-demo.html");
      }
    },
  );

  it(
    "exposes schema, manifest, and diagnostics hooks",
    async () => {
      fixtures.set(
        "diag-demo.html",
        `<template
          data-component="diag-demo"
          data-props="count:number=0"
          data-events="changed"
        >
          <style>:host { color: var(--te-fg); }</style>
          <span part="val" data-spot="count"></span>
        </template>`,
      );
      try {
        await withPage("", async (page) => {
          const res = await page.evaluate(async () => {
            const events = [];
            window.TemplateEngine.setDiagnostics({
              onMount: (p) => events.push(["mount", p.tag]),
              onRender: (p) => events.push(["render", p.tag]),
              onUpdate: (p) => events.push(["update", p.tag]),
              onDestroy: (p) =>
                events.push(["destroy", p.tag]),
            });
            await window.TemplateEngine.register(
              "diag-demo",
              await (await fetch("/diag-demo.html")).text(),
            );
            const el =
              window.TemplateEngine.create("diag-demo");
            document.body.appendChild(el);
            await new Promise((resolve) => {
              const check = () => {
                if (events.some((e) => e[0] === "mount"))
                  resolve();
                else setTimeout(check, 15);
              };
              check();
            });
            el.setProps({ count: 5 });
            await Promise.resolve();
            const schema =
              window.TemplateEngine.getSchema("diag-demo");
            const manifest =
              window.TemplateEngine.getManifest();
            el.remove();
            window.TemplateEngine.setDiagnostics(null);
            return { events, schema, manifest };
          });
          assert.equal(res.schema.tagName, "diag-demo");
          assert.deepEqual(res.schema.events, ["changed"]);
          assert.deepEqual(res.schema.parts, ["val"]);
          assert.ok(res.schema.cssVars.includes("--te-fg"));
          assert.equal(res.manifest.schemaVersion, "1.0.0");
          const names = res.events.map((e) => e[0]);
          assert.ok(names.includes("mount"));
          assert.ok(names.includes("render"));
          assert.ok(names.includes("update"));
          assert.ok(names.includes("destroy"));
        });
      } finally {
        fixtures.delete("diag-demo.html");
      }
    },
  );

  it(
    "auto-loads custom elements inside closed Shadow DOM",
    async () => {
      fixtures.set(
        "auto-parent.html",
        `<template data-component="auto-parent">
          <auto-child msg="hello"></auto-child>
        </template>`,
      );
      fixtures.set(
        "auto-child.html",
        `<template data-component="auto-child">
          <span class="m" data-spot="msg"></span>
        </template>`,
      );
      try {
        await withPage(
          "<auto-parent></auto-parent>",
          async (page) => {
            await page.waitForFunction(() => {
              const p =
                document.querySelector("auto-parent");
              const c =
                p?._shadow?.querySelector("auto-child");
              return (
                Boolean(c?._shadow)
                && c.style.visibility !== "hidden"
              );
            });
            const text = await page.evaluate(() => {
              const p =
                document.querySelector("auto-parent");
              const c =
                p._shadow.querySelector("auto-child");
              return c._shadow.querySelector(".m")
                .textContent;
            });
            assert.equal(text, "hello");
          },
        );
      } finally {
        fixtures.delete("auto-parent.html");
        fixtures.delete("auto-child.html");
      }
    },
  );

  it(
    "handles nested overlay and focus-trap in data-if",
    async () => {
      fixtures.set(
        "nested-a11y.html",
        `<template data-component="nested-a11y">
          <div class="box" data-if="show">
            <div class="trap" data-focus-trap="true">
              <button id="nb1">First</button>
              <button id="nb2">Last</button>
            </div>
            <div class="tip" data-overlay="top|clamp"
              data-open="true">tip</div>
          </div>
        </template>`,
      );
      try {
        await withPage(
          "<nested-a11y></nested-a11y>",
          async (page) => {
            await page.waitForFunction(() => {
              const el =
                document.querySelector("nested-a11y");
              return el && el.style.visibility !== "hidden";
            });
            const res = await page.evaluate(async () => {
              const el =
                document.querySelector("nested-a11y");
              const s = el._shadow;
              el.setProps({ show: true });
              await Promise.resolve();
              const tip = s.querySelector(".tip");
              const tipOpen = tip.matches(":popover-open");
              const nb1 = s.querySelector("#nb1");
              const nb2 = s.querySelector("#nb2");
              nb2.focus();
              nb2.dispatchEvent(
                new KeyboardEvent("keydown", {
                  key: "Tab",
                  bubbles: true,
                  cancelable: true,
                }),
              );
              const wrapped = s.activeElement === nb1;
              el.setProps({ show: false });
              await Promise.resolve();
              return {
                tipOpen,
                wrapped,
                removed: !s.querySelector(".box"),
                tipClosed: !tip.matches(":popover-open"),
              };
            });
            assert.equal(res.tipOpen, true);
            assert.equal(res.wrapped, true);
            assert.equal(res.removed, true);
            assert.equal(res.tipClosed, true);
          },
        );
      } finally {
        fixtures.delete("nested-a11y.html");
      }
    },
  );

  it(
    "rebinds data-stream when source prop changes",
    async () => {
      fixtures.set(
        "stream-swap.html",
        `<template
          data-component="stream-swap"
          data-stream="stream:onMsg"
        >
          <span class="val" data-spot="val"></span>
          <script data-script>
            function onMsg(v) {
              this.setProps({ val: v });
            }
          </script>
        </template>`,
      );
      try {
        await withPage("", async (page) => {
          const res = await page.evaluate(async () => {
            let emit1;
            let emit2;
            let unsub1 = 0;
            let unsub2 = 0;
            const s1 = {
              subscribe(cb) {
                emit1 = cb;
                return () => {
                  unsub1++;
                };
              },
            };
            const s2 = {
              subscribe(cb) {
                emit2 = cb;
                return () => {
                  unsub2++;
                };
              },
            };
            await window.TemplateEngine.register(
              "stream-swap",
              await (
                await fetch("/stream-swap.html")
              ).text(),
            );
            const el = window.TemplateEngine.create(
              "stream-swap",
              { props: { stream: s1, val: "" } },
            );
            document.body.appendChild(el);
            await new Promise((resolve) => {
              const check = () => {
                if (
                  el.style.visibility !== "hidden"
                  && emit1
                )
                  resolve();
                else setTimeout(check, 15);
              };
              check();
            });
            emit1("from-1");
            await Promise.resolve();
            const v1 = el.getProps().val;
            el.setProps({ stream: s2 });
            await new Promise((r) => setTimeout(r, 20));
            const unsub1AfterSwap = unsub1;
            emit2("from-2");
            await Promise.resolve();
            const v2 = el.getProps().val;
            el.remove();
            return {
              v1,
              v2,
              unsub1AfterSwap,
              unsub2,
            };
          });
          assert.equal(res.v1, "from-1");
          assert.equal(res.v2, "from-2");
          assert.equal(res.unsub1AfterSwap, 1);
          assert.equal(res.unsub2, 1);
        });
      } finally {
        fixtures.delete("stream-swap.html");
      }
    },
  );

  it(
    "supports ElementInternals form-associated elements",
    async () => {
      fixtures.set(
        "te-input.html",
        `<template
          data-component="te-input"
          data-form="value"
          data-props="value:string=; disabled:boolean=false"
        >
          <input
            type="text"
            data-model="value"
            :disabled="disabled"
          />
          <script data-script>
            function onFormReset() {
              this.resetCount = (this.resetCount || 0) + 1;
            }
            function onFormDisabled(flag) {
              this.disabledFlag = flag;
            }
          </script>
        </template>`,
      );
      try {
        await withPage(
          `<form id="f">
            <fieldset id="fs">
              <te-input
                id="u"
                name="username"
                required
                minlength="3"
                value="ab"
              ></te-input>
            </fieldset>
          </form>`,
          async (page) => {
            await page.waitForFunction(() => {
              const el = document.querySelector("#u");
              return el && el.style.visibility !== "hidden";
            });
            const res = await page.evaluate(async () => {
              const form = document.querySelector("#f");
              const fs = document.querySelector("#fs");
              const el = document.querySelector("#u");

              const tooShort = {
                valid: form.checkValidity(),
                flag: el.validity.tooShort,
              };

              el.setProps({ value: "" });
              await Promise.resolve();
              const missing = {
                valid: form.checkValidity(),
                flag: el.validity.valueMissing,
                data: new FormData(form).get("username"),
              };

              el.setProps({ value: "alice" });
              await Promise.resolve();
              const valid = {
                valid: form.checkValidity(),
                data: new FormData(form).get("username"),
              };

              el.setValidity(
                { customError: true },
                "taken",
              );
              const custom = {
                valid: el.checkValidity(),
                msg: el.validationMessage,
              };

              fs.disabled = true;
              const disabledFlag = el.disabledFlag;
              fs.disabled = false;

              form.reset();
              await Promise.resolve();
              const afterReset = {
                value: el.getProps().value,
                resetCount: el.resetCount,
                valid: el.checkValidity(),
                data: new FormData(form).get("username"),
              };

              return {
                tooShort,
                missing,
                valid,
                custom,
                disabledFlag,
                afterReset,
              };
            });
            assert.equal(res.tooShort.valid, false);
            assert.equal(res.tooShort.flag, true);
            assert.equal(res.missing.valid, false);
            assert.equal(res.missing.flag, true);
            assert.equal(res.valid.valid, true);
            assert.equal(res.valid.data, "alice");
            assert.equal(res.custom.valid, false);
            assert.equal(res.custom.msg, "taken");
            assert.equal(res.disabledFlag, true);
            assert.equal(res.afterReset.value, "ab");
            assert.equal(res.afterReset.resetCount, 1);
            assert.equal(res.afterReset.data, "ab");
          },
        );
      } finally {
        fixtures.delete("te-input.html");
      }
    },
  );

  it(
    "hydrates closed and open Declarative Shadow DOM",
    async () => {
      const tpl = `<template
        data-component="dsd-card"
        data-props="title:string; count:number=0"
      >
        <style>.t { color: var(--te-fg); }</style>
        <span class="t" data-spot="title"></span>
        <span class="c" data-spot="count"></span>
        <button class="inc" @click="inc()">+</button>
        <script data-script>
          function onHydrate() {
            this.hydratedCount =
              (this.hydratedCount || 0) + 1;
            this.initialNode =
              this._shadow.querySelector(".t");
          }
          function inc() {
            const cur = this.getProps().count || 0;
            this.setProps({ count: cur + 1 });
          }
        </script>
      </template>`;

      fixtures.set("dsd-card.html", tpl);

      const closedHost = renderToDSD(
        tpl,
        { title: "From SSR", count: 7 },
        { mode: "closed" },
      );
      const openHost = renderToDSD(
        tpl,
        { title: "Open SSR", count: 3 },
        { mode: "open" },
      );

      try {
        await withPage(
          `<div id="wrap">${closedHost}${openHost}</div>`,
          async (page) => {
            await page.waitForFunction(() => {
              const els = [
                ...document.querySelectorAll("dsd-card"),
              ];
              return (
                els.length === 2
                && els.every((el) => el.hydratedCount === 1)
              );
            });
            const res = await page.evaluate(async () => {
              const [closedEl, openEl] =
                document.querySelectorAll("dsd-card");

              const closedBefore =
                closedEl._shadow.querySelector(".t");
              const openBefore =
                openEl.shadowRoot.querySelector(".t");

              closedEl._shadow
                .querySelector(".inc")
                .click();
              await Promise.resolve();

              closedEl.setProps({ title: "Updated" });
              await Promise.resolve();

              return {
                closedHydrated: closedEl.isHydrated,
                openHydrated: openEl.isHydrated,
                closedNullPublic:
                  closedEl.shadowRoot === null,
                openHasPublic:
                  openEl.shadowRoot !== null,
                preservedClosedNode:
                  closedEl.initialNode === closedBefore,
                preservedOpenNode:
                  openEl.initialNode === openBefore,
                closedTitle: closedBefore.textContent,
                closedCount:
                  closedEl._shadow.querySelector(".c")
                    .textContent,
                openTitle: openBefore.textContent,
                openCount:
                  openEl._shadow.querySelector(".c")
                    .textContent,
                hydratedRuns: closedEl.hydratedCount,
              };
            });
            assert.equal(res.closedHydrated, true);
            assert.equal(res.openHydrated, true);
            assert.equal(res.closedNullPublic, true);
            assert.equal(res.openHasPublic, true);
            assert.equal(res.preservedClosedNode, true);
            assert.equal(res.preservedOpenNode, true);
            assert.equal(res.closedTitle, "Updated");
            assert.equal(res.closedCount, "8");
            assert.equal(res.openTitle, "Open SSR");
            assert.equal(res.openCount, "3");
            assert.equal(res.hydratedRuns, 1);
          },
        );
      } finally {
        fixtures.delete("dsd-card.html");
      }
    },
  );

  it(
    "renders demo/index.html API reference tables cleanly",
    async () => {
      const page = await browser.newPage();
      const errors = [];
      const local404 = [];
      page.on("pageerror", (err) => errors.push(err));
      page.on("response", (res) => {
        if (
          res.status() === 404
          && res.url().startsWith(baseUrl)
        ) {
          local404.push(res.url());
        }
      });
      await page.route(
        /^https?:\/\/(?!127\.0\.0\.1)/,
        (route) => route.abort(),
      );

      try {
        await page.goto(`${baseUrl}/index.html`);
        await page.waitForFunction(() => {
          const tables = document.querySelectorAll(
            "#api data-table",
          );
          if (tables.length < 6) return false;
          return [...tables].every((t) => {
            const rows = t._shadow?.querySelectorAll(
              "tbody tr",
            );
            return rows && rows.length > 0;
          });
        });

        const report = await page.evaluate(() => {
          const tables = [
            ...document.querySelectorAll("#api data-table"),
          ];
          const mismatches = [];
          const badCells = [];
          const texts = [];

          for (const t of tables) {
            const thCount =
              t._shadow.querySelectorAll("thead th").length;
            const rows =
              t._shadow.querySelectorAll("tbody tr");
            for (const row of rows) {
              const cells = row.querySelectorAll("td");
              if (cells.length !== thCount) {
                mismatches.push(
                  `${cells.length}!=${thCount}`,
                );
              }
              for (const cell of cells) {
                const txt = cell.textContent || "";
                texts.push(txt);
                if (
                  txt.includes("&lt;")
                  || txt.includes("&gt;")
                  || txt.includes("\\|")
                ) {
                  badCells.push(txt);
                }
              }
            }
          }

          return {
            tableCount: tables.length,
            mismatches,
            badCells,
            joined: texts.join("\n"),
          };
        });

        assert.equal(errors.length, 0, `${errors}`);
        assert.deepEqual(local404, []);
        assert.equal(report.tableCount, 6);
        assert.deepEqual(report.mismatches, []);
        assert.deepEqual(report.badCells, []);

        const expected = [
          "TemplateEngine.register",
          "TemplateEngine.getManifest",
          "TemplateEngine.setDiagnostics",
          "el.mountHost",
          "el.createTask",
          "el.setFormValue",
          "onHydrate()",
          'data-stream="source:onMsg|throttle:150"',
          'data-overlay="top|flip|clamp|offset:8|anchor:btn"',
          "data-form",
          "<slot>",
          "--te-accent",
        ];
        for (const token of expected) {
          assert.ok(
            report.joined.includes(token),
            `Missing API doc entry: ${token}`,
          );
        }
      } finally {
        await page.close();
      }
    },
  );

  it(
    "document.createElement after register() obeys spec",
    async () => {
      await withPage("", async (page) => {
        const res = await page.evaluate(async () => {
          const tpl =
            '<template data-component="ctor-box">'
            + '<p class="hi">Hi</p></template>';
          await window.TemplateEngine.register(
            "ctor-box",
            tpl,
          );
          const el = document.createElement("ctor-box");
          const attrsBefore = el.attributes.length;
          const styleBefore = el.getAttribute("style");
          document.body.appendChild(el);
          const visOnConnect = el.style.visibility;

          await new Promise((resolve) => {
            const tick = () => {
              if (
                el._shadow?.querySelector(".hi")
                && el.style.visibility === ""
              ) {
                resolve();
              } else {
                requestAnimationFrame(tick);
              }
            };
            tick();
          });

          const text =
            el._shadow.querySelector(".hi").textContent;
          const visAfter = el.style.visibility;

          el.remove();
          document.body.appendChild(el);

          await new Promise((resolve) => {
            const tick = () => {
              if (
                el._shadow?.querySelector(".hi")
                && el.style.visibility === ""
              ) {
                resolve();
              } else {
                requestAnimationFrame(tick);
              }
            };
            tick();
          });

          return {
            attrsBefore,
            styleBefore,
            visOnConnect,
            text,
            visAfter,
            remountText:
              el._shadow.querySelector(".hi").textContent,
            remountVis: el.style.visibility,
          };
        });

        assert.equal(res.attrsBefore, 0);
        assert.equal(res.styleBefore, null);
        assert.equal(res.visOnConnect, "hidden");
        assert.equal(res.text, "Hi");
        assert.equal(res.visAfter, "");
        assert.equal(res.remountText, "Hi");
        assert.equal(res.remountVis, "");
      });
    },
  );

  it(
    "register() guards pre-existing tag from auto-load",
    async () => {
      fixtures.set(
        "race-box.mjs",
        'export function onMount() {'
          + ' this.setProps({ msg: "from-module" }); }',
      );
      const html = [
        "<race-box></race-box>",
        "<script>",
        "  window.TemplateEngine.register(",
        '    "race-box",',
        '    \'<template data-component="race-box" '
          + 'data-module="./race-box.mjs">'
          + '<span class="out" data-spot="msg">'
          + "</span></template>',",
        "  );",
        "</script>",
      ].join("\n");
      fixtures.set("test-page.html", {
        body: buildShellPage(html),
        headers: {},
      });

      const page = await browser.newPage();
      const errors = [];
      const raceHtmlRequests = [];
      page.on("pageerror", (err) => errors.push(err));
      page.on("request", (req) => {
        if (req.url().endsWith("/race-box.html")) {
          raceHtmlRequests.push(req.url());
        }
      });

      try {
        await page.goto(`${baseUrl}/test-page.html`);
        await page.waitForFunction(() => {
          const el = document.querySelector("race-box");
          const out = el?._shadow?.querySelector(".out");
          return (
            out?.textContent === "from-module"
            && el.style.visibility === ""
          );
        });

        const res = await page.evaluate(() => {
          const el = document.querySelector("race-box");
          return {
            outText:
              el._shadow.querySelector(".out").textContent,
            visibility: el.style.visibility,
          };
        });

        assert.equal(errors.length, 0, `${errors}`);
        assert.deepEqual(raceHtmlRequests, []);
        assert.equal(res.outText, "from-module");
        assert.equal(res.visibility, "");
      } finally {
        fixtures.delete("race-box.mjs");
        fixtures.delete("test-page.html");
        await page.close();
      }
    },
  );
});

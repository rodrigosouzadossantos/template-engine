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
});

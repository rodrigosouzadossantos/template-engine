import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const examplesDir = path.join(rootDir, "examples");
const outPath = path.join(rootDir, "custom-elements.json");

function extractAttr(tagText, attrName) {
  const re = new RegExp(
    `\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`,
    "i",
  );
  const m = tagText.match(re);
  return m ? (m[1] ?? m[2] ?? "") : null;
}

function splitTopLevel(raw, separators = ",;") {
  const out = [];
  if (!raw) return out;
  let cur = "";
  let depth = 0;
  let quote = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote) {
      if (ch === "\\") {
        cur += ch + (raw[++i] || "");
        continue;
      }
      if (ch === quote) quote = null;
      cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}")
      depth = Math.max(0, depth - 1);
    if (depth === 0 && separators.includes(ch)) {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function parseProps(raw) {
  const attrs = [];
  for (const part of splitTopLevel(raw, ",;")) {
    let entry = part.trim();
    if (entry.endsWith("!reflect"))
      entry = entry.slice(0, -"!reflect".length).trim();
    const eqIdx = entry.indexOf("=");
    let defaultVal;
    if (eqIdx >= 0) {
      defaultVal = entry.slice(eqIdx + 1).trim();
      entry = entry.slice(0, eqIdx).trim();
    }
    const colIdx = entry.indexOf(":");
    let name = entry;
    let type = "any";
    if (colIdx >= 0) {
      name = entry.slice(0, colIdx).trim();
      type = entry.slice(colIdx + 1).trim().toLowerCase();
    }
    name = name.toLowerCase();
    if (!name) continue;
    const item = { name, type: { text: type } };
    if (defaultVal !== undefined) item.default = defaultVal;
    attrs.push(item);
  }
  return attrs;
}

function parseEvents(raw) {
  if (!raw) return [];
  return raw
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean)
    .map((name) => ({
      name,
      type: { text: "CustomEvent" },
    }));
}

function parseParts(html) {
  const parts = new Set();
  for (const m of html.matchAll(/\bpart\s*=\s*"([^"]*)"/gi)) {
    for (const p of m[1].split(/\s+/)) {
      if (p) parts.add(p);
    }
  }
  return [...parts].map((name) => ({ name }));
}

function parseCssVars(html) {
  const vars = new Set();
  for (const m of html.matchAll(/--te-[a-z0-9-]+/gi)) {
    vars.add(m[0]);
  }
  return [...vars].map((name) => ({ name }));
}

function parseMethods(html) {
  const names = new Set();
  const re = new RegExp(
    "(?:^|[\\s;{}])(?:async\\s+)?function\\s+"
      + "([A-Za-z_$][\\w$]*)\\s*\\(",
    "g",
  );
  for (const m of html.matchAll(re)) names.add(m[1]);
  return [...names].map((name) => ({
    kind: "method",
    name,
  }));
}

function parseTemplate(fileName, html) {
  const openMatch = html.match(/<template\b([^>]*)>/i);
  if (!openMatch) return null;
  const openAttrs = openMatch[1];
  const fallback = fileName.replace(/\.html$/i, "");
  const tagName = (
    extractAttr(openAttrs, "data-component") || fallback
  )
    .trim()
    .toLowerCase();
  const formAssociated = /\bdata-form(?:\s*=|\s|$)/i.test(
    openAttrs,
  );
  return {
    kind: "javascript-module",
    path: `examples/${fileName}`,
    declarations: [
      {
        kind: "class",
        name: tagName,
        tagName,
        customElement: true,
        ...(formAssociated ? { formAssociated: true } : {}),
        attributes: parseProps(
          extractAttr(openAttrs, "data-props"),
        ),
        events: parseEvents(
          extractAttr(openAttrs, "data-events"),
        ),
        cssParts: parseParts(html),
        cssProperties: parseCssVars(html),
        members: parseMethods(html),
      },
    ],
    exports: [
      {
        kind: "custom-element-definition",
        name: tagName,
        declaration: { name: tagName },
      },
    ],
  };
}

async function main() {
  const checkOnly = process.argv.includes("--check");
  const files = (await readdir(examplesDir))
    .filter((f) => f.endsWith(".html"))
    .sort();
  const modules = [];
  for (const file of files) {
    const html = await readFile(
      path.join(examplesDir, file),
      "utf-8",
    );
    const mod = parseTemplate(file, html);
    if (mod) modules.push(mod);
  }
  const output = `${JSON.stringify(
    { schemaVersion: "1.0.0", modules },
    null,
    2,
  )}\n`;

  if (checkOnly) {
    let existing = null;
    try {
      existing = await readFile(outPath, "utf-8");
    } catch {}
    if (existing !== output) {
      console.error("custom-elements.json is out of sync.");
      process.exit(1);
    }
    console.log("CHECK OK: custom-elements.json in sync");
    return;
  }

  await writeFile(outPath, output, "utf-8");
  console.log(
    `MANIFEST OK: ${modules.length} components written`,
  );
}

main();

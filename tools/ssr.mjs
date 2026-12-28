function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function extractAttr(tagText, attrName) {
  const re = new RegExp(
    `\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`,
    "i",
  );
  const m = tagText.match(re);
  return m ? (m[1] ?? m[2] ?? "") : null;
}

function serializeHostAttrs(props) {
  const attrs = [];
  for (const [key, val] of Object.entries(props || {})) {
    if (val === undefined || val === null || val === false)
      continue;
    if (
      typeof val === "object"
      || typeof val === "function"
    )
      continue;
    if (val === true) {
      attrs.push(`${escapeHtml(key)}`);
    } else {
      attrs.push(
        `${escapeHtml(key)}="${escapeHtml(val)}"`,
      );
    }
  }
  return attrs.length ? ` ${attrs.join(" ")}` : "";
}

function fillSimpleBindings(html, props) {
  const re = new RegExp(
    "(<([a-z][\\w-]*)\\b[^>]*\\bdata-(?:spot|text)"
      + "\\s*=\\s*\"([a-zA-Z_$][\\w$]*)\"[^>]*>)"
      + "([\\s\\S]*?)(</\\2>)",
    "gi",
  );
  return html.replace(
    re,
    (match, openTag, _tag, propName, _inner, closeTag) => {
      if (!Object.hasOwn(props, propName)) return match;
      const val = props[propName];
      const text = val == null ? "" : escapeHtml(val);
      return `${openTag}${text}${closeTag}`;
    },
  );
}

/**
 * Render a TemplateEngine <template> string into a
 * Declarative Shadow DOM host element for SSR hydration.
 */
export function renderToDSD(
  templateHtml,
  props = {},
  options = {},
) {
  const tplMatch = templateHtml.match(
    /<template\b([^>]*)>([\s\S]*?)<\/template>/i,
  );
  if (!tplMatch) {
    throw new Error("No <template> element found in input");
  }

  const openAttrs = tplMatch[1];
  let body = tplMatch[2];
  const tagName = (
    options.tagName
    || extractAttr(openAttrs, "data-component")
    || ""
  )
    .trim()
    .toLowerCase();

  if (!tagName) {
    throw new Error(
      "Missing tagName or data-component attribute",
    );
  }

  const mode = options.mode === "open" ? "open" : "closed";
  const styles = [];

  if (options.extraCss) styles.push(options.extraCss);

  body = body.replace(
    /<style\b[^>]*>([\s\S]*?)<\/style>/gi,
    (_m, css) => {
      if (css.trim()) styles.push(css.trim());
      return "";
    },
  );

  body = body.replace(
    /<script\b[^>]*>[\s\S]*?<\/script>/gi,
    "",
  );

  body = fillSimpleBindings(body, props).trim();

  const styleBlock = styles.length
    ? `<style>${styles.join("\n")}</style>`
    : "";
  const hostAttrs = serializeHostAttrs(props);

  return (
    `<${tagName}${hostAttrs}>`
    + `<template shadowrootmode="${mode}">`
    + `${styleBlock}`
    + `<div class="template-engine-root">${body}</div>`
    + `</template>`
    + `</${tagName}>`
  );
}

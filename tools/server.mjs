import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
//import { readFile, stat, readdir } from 'node:fs/promises';
import { readFile, readdir } from 'node:fs/promises';
//import { dirname, extname, join, normalize, basename } from 'node:path';
import { dirname, extname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const rootDir = process.env.INIT_CWD || process.cwd();

const srcDir = dirname(
  fileURLToPath(import.meta.url)
);

const configPath = join(srcDir, 'build.config.json');
const {
  buildDir: rawBuildDir,
  srcDirs,
  protectedTags
} = JSON.parse(
  readFileSync(configPath, 'utf8')
);

const buildDir = join(rootDir, rawBuildDir)

//const root = fileURLToPath(new URL('.', import.meta.url));
const port = Number(process.env.PORT || 8000);

const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp'
};

// Global in-memory cache map to store files pre-loaded at launch
const fileCache = new Map();

function compactBuffer(buffer, ext) {
  let content = buffer.toString('utf8');

  if (false && ext === '.html') {
    content = content
      .replace(/<!--[\s\S]*?-->/g, '') // Strip comments
      .split('\n') // Break layout into single lines
      .map(line => line.trim()) // Clean indentations on edges
      .filter(Boolean) // Exclude blank lines
      .join('\n');
  } else if (ext === '.css') {
    content = content
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\s+/g, ' ')
      .replace(/\s*([\{\}:;,\(\)=])\s*/g, '$1')
      .trim();
  } else if (false && ext === '.js') {
    content = content
      .replace(/\/\*[\s\S]*?\*\//g, '') // Remove multi-line comments
      .replace(/(?<!:|'|"|`)\/\/[^\n]*/g, '') // Safely remove true inline comments
      .split('\n') // Break down into individual lines
      .map(line => line.trim()) // Trim spaces around line edges
      .filter(Boolean) // Remove any empty lines
      .join(' ');
  }

  return Buffer.from(content, 'utf8');
}

/**
 * Recursively scans a directory and loads target file buffers
 * directly into cache memory
 */
async function scanAndPreload(dirName) {
  const dirPath = join(buildDir, dirName);

  try {
    const entries = await readdir(dirPath, { withFileTypes: true });

    for (const entry of entries) {
      const fullPath = join(dirPath, entry.name);

      if (entry.isDirectory()) {
        // Recursively handle nested directories if any exist
        await scanAndPreload(join(dirName, entry.name));
      } else if (entry.isFile()) {
        let rawBuffer = await readFile(fullPath);
        const relativeRoute = join(dirName, entry.name);

        console.log(
          `📦 Pre-processing file: "${relativeRoute}" ` +
          `(Original Size: ${rawBuffer.length} bytes)`
        );

        const ext = extname(entry.name).toLowerCase();
        if (['.html', '.css', '.js'].includes(ext)) {
          rawBuffer = compactBuffer(rawBuffer, ext);
          console.log(
            `   ✨ Compacted Size: ${rawBuffer.length} bytes`
          );
        }

        // Full AOT Encoding Stacking Pipeline Matrix
        const variants = {
          raw: rawBuffer,

          gzip: zlib.gzipSync(rawBuffer),
          deflate: zlib.deflateSync(rawBuffer),

          zstd: typeof zlib.zstdCompressSync === 'function'
            ? zlib.zstdCompressSync(rawBuffer) : null,

          br: typeof zlib.brotliCompressSync === 'function'
            ? zlib.brotliCompressSync(rawBuffer) : null
        };

        console.log(
          `   Compressed Matrix -> GZIP: ${variants.gzip.length}B ` +
          `| BR: ${variants.br ? variants.br.length : 'N/A'}B ` +
          `| ZSTD: ${variants.zstd ? variants.zstd.length : 'N/A'}B`
        );

        // Save variations inside the memory matrix map
        fileCache.set(relativeRoute, variants);

        // Also map via flat filename lookup reference
        if (!fileCache.has(entry.name)) {
          fileCache.set(entry.name, variants);
          console.log(
            `   🔗 Mapped root alias: "/${entry.name}" ` +
            `-> points to "${relativeRoute}"`
          );
        } else {
          // If a higher priority directory (like 'demo') already
          // mapped it, log the skipped fallback
          console.log(
            `   ⚠️ Flat alias "/${entry.name}" already ` +
            `claimed by higher-priority folder path.`
          );
        }
      }
    }
  } catch (err) {
    console.warn(
      `⚠️ Skipping pre-scan directory "${dirName}": ${err.message}`
    );
  }
}

// Initialize Bootstrapper: Preload directories
// sequentially according to priority
console.log('⚡ Starting TemplateEngine Asset Preload Pipeline...');
await scanAndPreload('examples'); // Lower priority flat mapping fallback
await scanAndPreload('src');
await scanAndPreload('demo'); // Top priority (overrides duplicates like index.css/html if overlapping)
console.log(
  `✅ Preload complete. ${fileCache.size} asset` +
  `mapping variants loaded into memory.`
);

const server = createServer(async (req, res) => {
  try {
    const pathname = decodeURIComponent(
      new URL(req.url, `http://${req.headers.host}`).pathname
    );

    // Normalize and clean up incoming request paths
    let lookupKey = pathname === '/'
      ? 'index.html' : pathname.replace(/^\//, '');

    console.log(
      `🚀 Request: "${pathname}" -> Lookup key: "${lookupKey}"`
    );

    // Memory-only check: Instantly fetch the file buffer from the cache map
    const variants = fileCache.get(lookupKey);

    if (!variants) {
      console.log(
        `   ❌ 404: "${lookupKey}" not found in memory cache.`
      );
      res.writeHead(
        404, { 'Content-Type': 'text/plain; charset=utf-8' }
      );
      res.end('Not found');
      return;
    }

    const acceptEncoding = req.headers['accept-encoding'] || '';
    const candidates = [];

    for (
      const type of ['zstd', 'br', 'gzip', 'deflate']
    ) {
      if (variants[type] && acceptEncoding.includes(type)) {
        candidates.push({ type, buffer: variants[type] });
      }
    }

    let body = variants.raw;
    let contentEncoding = null;

    if (candidates.length > 0) {
      const smallest = candidates.reduce((min, curr) =>
        curr.buffer.length < min.buffer.length ? curr : min
      );

      if (smallest.buffer.length < variants.raw.length) {
        body = smallest.buffer;
        contentEncoding = smallest.type;
      }
    }

    console.log(
      `   ✅ Serving payload: "${lookupKey}" ` +
      `| Selected: ${contentEncoding || 'raw/identity'} ` +
      `| Length: ${body.length} bytes (Raw: ${variants.raw.length}B)`
    );
    //console.log(
    //  `   ✅ Serving payload: "${lookupKey}"\n` +
    //  `      ├─ Selected:  ${contentEncoding || 'raw/identity'}\n` +
    //  `      ├─ Delivered: ${body.length} bytes\n` +
    //  `      └─ Raw Size:  ${variants.raw.length} bytes`
    //);

    // Resolve content type using the filename suffix
    const ext = extname(basename(lookupKey)).toLowerCase();

    const headers = {
      'Content-Type': types[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'Vary': 'Accept-Encoding'
    };

    if (contentEncoding) {
      headers['Content-Encoding'] = contentEncoding;
    }

    res.writeHead(200, headers);

    res.end(body);
  } catch (err) {
    res.writeHead(
      500, { 'Content-Type': 'text/plain; charset=utf-8' }
    );
    res.end(`Internal Server Error: ${err.message}`);
  }
});

server.listen(port, () => {
  console.log(
    `TemplateEngine server running live at: http://localhost:${port}`
  );
});

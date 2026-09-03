import { createServer } from 'node:http';
import { readFile, stat, readdir } from 'node:fs/promises';
import { extname, join, normalize, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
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

/**
 * Recursively scans a directory and loads target file buffers
 * directly into cache memory
 */
async function scanAndPreload(dirName) {
  const dirPath = join(root, dirName);

  try {
    const entries = await readdir(dirPath, { withFileTypes: true });

    for (const entry of entries) {
      const fullPath = join(dirPath, entry.name);

      if (entry.isDirectory()) {
        // Recursively handle nested directories if any exist
        await scanAndPreload(join(dirName, entry.name));
      } else if (entry.isFile()) {
        const fileBuffer = await readFile(fullPath);

        // Store under its directory-relative route
        // (e.g., 'examples/app-drawer.html')
        const relativeRoute = join(dirName, entry.name);
        fileCache.set(relativeRoute, fileBuffer);

        // Store under its flat filename (e.g., 'app-drawer.html')
        // for asset lookups
        if (!fileCache.has(entry.name)) {
          fileCache.set(entry.name, fileBuffer);
        }
      }
    }
  } catch (err) {
    console.warn(`⚠️ Skipping pre-scan directory "${dirName}": ${err.message}`);
  }
}

// Initialize Bootstrapper: Preload directories sequentially according to priority
console.log('⚡ Starting TemplateEngine Asset Preload Pipeline...');
await scanAndPreload('examples'); // Lower priority flat mapping fallback
await scanAndPreload('src');
await scanAndPreload('demo'); // Top priority (overrides duplicates like index.css/html if overlapping)
console.log(`✅ Preload complete. ${fileCache.size} asset mapping variants loaded into memory.`);

const server = createServer(async (req, res) => {
  try {
    const pathname = decodeURIComponent(
      new URL(req.url, `http://${req.headers.host}`).pathname
    );

    // Normalize and clean up incoming request paths
    let lookupKey = pathname === '/' ? 'index.html' : pathname.replace(/^\//, '');

    console.log(`🚀 Request: "${pathname}" -> Lookup key: "${lookupKey}"`);

    // Memory-only check: Instantly fetch the file buffer from the cache map
    const body = fileCache.get(lookupKey);

    if (!body) {
      console.log(`   ❌ 404: "${lookupKey}" not found in memory cache.`);
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }

    // Resolve content type using the filename suffix
    const ext = extname(basename(lookupKey)).toLowerCase();
    res.writeHead(200, {
      'Content-Type': types[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache'
    });

    res.end(body);
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(`Internal Server Error: ${err.message}`);
  }
});

server.listen(port, () => {
  console.log(`TemplateEngine server running live at: http://localhost:${port}`);
});

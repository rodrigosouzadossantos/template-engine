#!/usr/bin/env python3
import os
import sys
import urllib.parse
from http.server import HTTPServer, BaseHTTPRequestHandler

PORT = int(os.environ.get("PORT", 8000))
TOOLS_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT_DIR = os.path.dirname(TOOLS_DIR)

MIME_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp'
}

# Global in-memory cache map to store files pre-loaded at launch
file_cache = {}

def scan_and_preload(dir_name):
    """Recursively scans a directory and loads file bytes into memory cache."""
    dir_path = os.path.join(ROOT_DIR, dir_name)
    if not os.path.exists(dir_path):
        print(f"⚠️ Skipping pre-scan directory \"{dir_name}\": Path not found")
        return

    for root_elements, _, files in os.walk(dir_path):
        for file_name in files:
            full_path = os.path.join(root_elements, file_name)

            # Compute directory-relative route (e.g., 'examples/app-drawer.html')
            rel_dir = os.path.relpath(root_elements, ROOT_DIR)
            relative_route = os.path.join(rel_dir, file_name).replace('\\', '/')

            try:
                with open(full_path, 'rb') as f:
                    file_bytes = f.read()

                # Store under its relative directory route
                file_cache[relative_route] = file_bytes

                # Store under flat filename if not already occupied by higher priority
                if file_name not in file_cache:
                    file_cache[file_name] = file_bytes
            except Exception as e:
                print(f"❌ Failed to cache {full_path}: {e}")

# Initialize Bootstrapper: Preload matching directory priorities in sequence
print("⚡ Starting TemplateEngine Python Asset Preload Pipeline...")
scan_and_preload('examples')  # Lower priority
scan_and_preload('src')
scan_and_preload('demo') # Top priority (overwrites duplicates like index.css/html)
print(f"✅ Preload complete. {len(file_cache)} asset mapping variants loaded into memory.")

class PreloadedHTTPRequestHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        try:
            # Decode URL pathways safely
            pathname = urllib.parse.unquote(urllib.parse.urlparse(self.path).path)

            # Normalize and clean up incoming request paths
            lookup_key = 'index.html' if pathname == '/' else pathname.lstrip('/')

            print(f"🚀 Request: \"{pathname}\" -> Lookup key: \"{lookup_key}\"")

            # Memory-only check: Instantly fetch the file bytes from the cache map
            body = file_cache.get(lookup_key)

            if body is None:
                print(f"   ❌ 404: \"{lookup_key}\" not found in memory cache.")
                self.send_response(404)
                self.send_header('Content-Type', 'text/plain; charset=utf-8')
                self.end_headers()
                self.wfile.write(b'Not found')
                return

            # Resolve content type using file suffix extension
            _, ext = os.path.splitext(os.path.basename(lookup_key))
            content_type = MIME_TYPES.get(ext.lower(), 'application/octet-stream')

            # Serve the response headers and payload directly out of RAM
            self.send_response(200)
            self.send_header('Content-Type', content_type)
            self.send_header('Cache-Control', 'no-cache')
            self.end_headers()
            self.wfile.write(body)

        except Exception as err:
            self.send_response(500)
            self.send_header('Content-Type', 'text/plain; charset=utf-8')
            self.end_headers()
            self.wfile.write(f"Internal Server Error: {err}".encode('utf-8'))

def run():
    server_address = ('', PORT)
    httpd = HTTPServer(server_address, PreloadedHTTPRequestHandler)
    print(f"TemplateEngine Python server running live at: http://localhost:{PORT}")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down server.")
        sys.exit(0)

if __name__ == '__main__':
    run()

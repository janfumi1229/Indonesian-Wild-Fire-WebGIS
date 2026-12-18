# serve.py: a basic static HTTP server for local testing (no caching, so edits show at once).
#   python scripts/serve.py            -> serves the repository root on http://127.0.0.1:8000/
#   python scripts/serve.py 8000 docs  -> serves only docs/ (what GitHub Pages publishes)
# Open http://127.0.0.1:8000/docs/ (or /HW6/image/src/) to test the site under a sub-path,
# the same way GitHub Pages serves it under /<repository>/.
import functools
import http.server
import os
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    extensions_map = dict(http.server.SimpleHTTPRequestHandler.extensions_map,
                          **{".geojson": "application/geo+json", ".json": "application/json",
                             ".js": "text/javascript", ".tif": "image/tiff"})

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    folder = os.path.join(ROOT, sys.argv[2]) if len(sys.argv) > 2 else ROOT
    handler = functools.partial(NoCacheHandler, directory=folder)
    print("Serving %s at http://127.0.0.1:%d/" % (folder, port))
    http.server.ThreadingHTTPServer(("127.0.0.1", port), handler).serve_forever()

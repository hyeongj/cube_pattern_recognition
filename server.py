#!/usr/bin/env python3
"""
server.py — Lightweight local web server for CubeLens (Rubik's Cube Solve Analyzer).

Why serve via localhost instead of file://?
  1. Browsers require a secure context (http://localhost or https://) for
     navigator.mediaDevices.getUserMedia() webcam access.
  2. ES Modules (<script type="module">) require proper HTTP MIME types.

Usage:
  python server.py              # serves on http://localhost:8000
  python server.py --port 8080  # custom port
  python server.py --open       # automatically opens browser
"""

import argparse
import functools
import http.server
import os
import socketserver
import webbrowser


class CubeLensHandler(http.server.SimpleHTTPRequestHandler):
    # Ensure explicit MIME types on Windows (registry sometimes maps .js to text/plain)
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "application/javascript; charset=utf-8",
        ".mjs": "application/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".html": "text/html; charset=utf-8",
        ".json": "application/json; charset=utf-8",
        ".svg": "image/svg+xml",
        ".webm": "video/webm",
        ".mp4": "video/mp4",
    }

    def end_headers(self):
        self.send_header("Cache-Control", "no-store, must-revalidate")
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        super().end_headers()


class ReusableTCPServer(socketserver.ThreadingMixIn, socketserver.TCPServer):
    # Threaded: browsers open several connections at once and an idle one must not block the rest
    allow_reuse_address = True
    daemon_threads = True
    request_queue_size = 64


def main():
    parser = argparse.ArgumentParser(description="Serve the CubeLens Rubik's Cube web app locally.")
    parser.add_argument("--port", type=int, default=int(os.environ.get("PORT", "8000")), help="Port to listen on")
    parser.add_argument("--host", default="127.0.0.1", help="Host address to bind")
    parser.add_argument("--open", action="store_true", help="Open the app in the default browser")
    args = parser.parse_args()

    root_dir = os.path.dirname(os.path.abspath(__file__))
    handler = functools.partial(CubeLensHandler, directory=root_dir)

    with ReusableTCPServer((args.host, args.port), handler) as httpd:
        url = f"http://localhost:{args.port}/"
        print(f"CubeGuide (Step-by-Step Camera Solver): {url}solver.html")
        print(f"CubeLens  (Video Solve Analyzer):       {url}")
        print(f"Self-test suite:                        {url}tests.html")
        print("Press Ctrl+C to stop.")
        if args.open:
            webbrowser.open(url)
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\nServer stopped.")


if __name__ == "__main__":
    main()

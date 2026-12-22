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
import datetime
import functools
import http.server
import json
import os
import re
import socketserver
import webbrowser

PHOTO_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "test-photos")
PHOTO_API = "/api/photos"
MAX_PHOTO_BYTES = 25 * 1024 * 1024

VIDEO_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "test-videos")
VIDEO_API = "/api/videos"
VIDEO_TYPES = {"video/webm": "webm", "video/mp4": "mp4", "video/quicktime": "mov"}
VIDEO_NAME = re.compile(r"solve-[0-9-]+\.(webm|mp4|mov)")
MAX_VIDEO_BYTES = 2 * 1024 * 1024 * 1024
MAX_REPORT_BYTES = 5 * 1024 * 1024


def save_photo(data):
    """Write a JPEG under a new timestamped name (never overwriting) and return that name."""
    os.makedirs(PHOTO_DIR, exist_ok=True)
    stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S-%f")[:-3]
    n = 0
    while True:
        name = f"cube-{stamp}{f'-{n}' if n else ''}.jpg"
        try:
            with open(os.path.join(PHOTO_DIR, name), "xb") as f:
                f.write(data)
            return name
        except FileExistsError:
            n += 1


def list_photos():
    """Photo names in the folder, newest first."""
    if not os.path.isdir(PHOTO_DIR):
        return []
    names = [n for n in os.listdir(PHOTO_DIR) if n.lower().endswith((".jpg", ".jpeg", ".png", ".webp"))]
    return sorted(names, key=lambda n: os.path.getmtime(os.path.join(PHOTO_DIR, n)), reverse=True)


def looks_like_video(head):
    return head.startswith(b"\x1a\x45\xdf\xa3") or head[4:8] in (b"ftyp", b"wide", b"moov", b"mdat")


def save_video(source, length, extension):
    """Copy a video from the request into a new timestamped file; returns its name, or None if it is damaged."""
    os.makedirs(VIDEO_DIR, exist_ok=True)
    stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S-%f")[:-3]
    name = f"solve-{stamp}.{extension}"
    path = os.path.join(VIDEO_DIR, name)
    partial = path + ".part"
    try:
        with open(partial, "xb") as f:
            head = b""
            left = length
            while left > 0:
                block = source.read(min(1 << 20, left))
                if not block:
                    return None
                if not head:
                    head = block[:16]
                    if not looks_like_video(head):
                        return None
                f.write(block)
                left -= len(block)
        os.rename(partial, path)
        return name
    finally:
        if os.path.exists(partial):
            os.remove(partial)


def store_report(path, report):
    """Write a report, carrying over the user's corrections and the analysis made while recording."""
    try:
        with open(path, encoding="utf-8") as f:
            old = json.load(f)
    except (OSError, ValueError):
        old = {}
    if "correctedMoves" not in report and "correctedMoves" in old:
        report["correctedMoves"] = old["correctedMoves"]
        report["correctedHold"] = old.get("correctedHold")
    if not report.get("live"):
        recorded = old if old.get("live") else old.get("whileRecording")
        if recorded:
            report["whileRecording"] = recorded
    with open(path, "w", encoding="utf-8") as f:
        json.dump(report, f, indent=1)


def list_videos():
    """Saved videos, newest first, each with the analysis report stored next to it (or None)."""
    if not os.path.isdir(VIDEO_DIR):
        return []
    videos = []
    for name in sorted(filter(VIDEO_NAME.fullmatch, os.listdir(VIDEO_DIR)), reverse=True):
        path = os.path.join(VIDEO_DIR, name)
        try:
            with open(path + ".json", encoding="utf-8") as f:
                report = json.load(f)
        except (OSError, ValueError):
            report = None
        summary = report and {k: report.get(k) for k in ("error", "moves", "correctedMoves", "warnings")}
        videos.append({"name": name, "bytes": os.path.getsize(path), "report": summary})
    return videos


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

    def do_GET(self):
        if self.path.split("?")[0] == PHOTO_API:
            self.send_json(200, {"folder": PHOTO_DIR, "files": list_photos()})
        elif self.path.split("?")[0] == VIDEO_API:
            self.send_json(200, {"folder": VIDEO_DIR, "videos": list_videos()})
        else:
            super().do_GET()

    def do_POST(self):
        self.close_connection = True  # a refused upload may leave unread data behind
        path = self.path.split("?")[0]
        if path != PHOTO_API and path != VIDEO_API and not path.startswith(VIDEO_API + "/"):
            return self.send_json(404, {"error": "Unknown address"})
        # Only this app's own pages may save files, not other websites open in the browser
        origin = self.headers.get("Origin")
        if origin and origin != f"http://{self.headers.get('Host')}":
            return self.send_json(403, {"error": "Not allowed from another site"})
        try:
            length = int(self.headers.get("Content-Length", ""))
        except ValueError:
            length = 0
        content_type = self.headers.get("Content-Type", "").split(";")[0].strip().lower()
        if path == VIDEO_API:
            return self.receive_video(content_type, length)
        if path != PHOTO_API:
            return self.receive_report(path[len(VIDEO_API) + 1:], content_type, length)
        if content_type != "image/jpeg":
            return self.send_json(415, {"error": "Only JPEG photos can be saved"})
        if not 0 < length <= MAX_PHOTO_BYTES:
            return self.send_json(413, {"error": "The photo is empty or too large"})
        data = self.rfile.read(length)
        if len(data) != length or not data.startswith(b"\xff\xd8\xff"):
            return self.send_json(400, {"error": "That is not a complete JPEG photo"})
        try:
            name = save_photo(data)
        except OSError as err:
            return self.send_json(500, {"error": f"Could not write the photo: {err.strerror}"})
        self.send_json(201, {"saved": name, "folder": PHOTO_DIR, "files": list_photos()})

    def receive_video(self, content_type, length):
        if content_type not in VIDEO_TYPES:
            return self.send_json(415, {"error": "Only WebM, MP4 and MOV videos can be saved"})
        if not 0 < length <= MAX_VIDEO_BYTES:
            return self.send_json(413, {"error": "The video is empty or too large"})
        try:
            name = save_video(self.rfile, length, VIDEO_TYPES[content_type])
        except OSError as err:
            return self.send_json(500, {"error": f"Could not write the video: {err.strerror}"})
        if name is None:
            return self.send_json(400, {"error": "That is not a complete video"})
        self.send_json(201, {"saved": name, "folder": VIDEO_DIR})

    def receive_report(self, name, content_type, length):
        """Store what the analyzer found in a saved video next to it, as <video>.json."""
        if content_type != "application/json":
            return self.send_json(415, {"error": "A report must be JSON"})
        if not VIDEO_NAME.fullmatch(name) or not os.path.isfile(os.path.join(VIDEO_DIR, name)):
            return self.send_json(404, {"error": "No such video"})
        if not 0 < length <= MAX_REPORT_BYTES:
            return self.send_json(413, {"error": "The report is empty or too large"})
        try:
            report = json.loads(self.rfile.read(length))
        except ValueError:
            report = None
        if not isinstance(report, dict):
            return self.send_json(400, {"error": "That is not a report"})
        try:
            store_report(os.path.join(VIDEO_DIR, name + ".json"), report)
        except OSError as err:
            return self.send_json(500, {"error": f"Could not write the report: {err.strerror}"})
        self.send_json(200, {"saved": name + ".json"})

    def send_json(self, status, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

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
        print(f"Take & save cube photos:                {url}photos.html")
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

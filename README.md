# CubeLens — Rubik's Cube Camera Solve Recorder & Step-by-Step Reconstructor

**CubeLens** is a zero-build, browser-based web application that uses your device's built-in camera to record you solving a 3×3×3 Rubik's Cube by hand, analyzes the video frames using computer vision, reconstructs the move-by-move solution, and presents a clear, interactive step-by-step explanation.

## Features

- **Record a solve**: press Record, turn the cube slowly to show all six sides, solve it, and hold the solved cube still for a second. The cube can be held at any angle; no alignment guide, colour calibration or pauses are needed.
  - Every frame is read in background workers while you record, so the solution appears a few seconds after you stop.
  - Also accepts **video files** (`.webm`, `.mp4`, `.mov`) and has a one-click **demo solve**. 
  - Every recording is saved in `test-videos/` with a report of what was found (`.json`); saved videos can be analyzed again from the list.
  - As soon as the cube is recognised, its scramble is shown in standard notation (white on top, green in front). It makes the same cube; the turns actually used cannot be seen.
- **Move reconstruction**: finds the one sequence of legal turns that explains the whole recording, starting from the scramble you showed and/or working back from the solved cube. Either one is enough; both together also bridge moments when the cube was hidden. Turns nobody could see are reported as `?` instead of being guessed, and when the cube was hidden for most of the solve, only the scramble is shown. Hold the cube close to the camera, with two sides in view and good light, and avoid very fast turning.
- **Step-by-Step Explanation & Synchronized Playback Studio**:
  - Automatically groups moves into human solving phases (**Cross**, **First Layer / F2L**, **OLL**, **PLL**, **AUF**) and detects named algorithms & triggers (*Sune*, *T-Perm*, *Ua/Ub-Perm*, *Sexy Move*, *Sledgehammer*, etc.).
  - Side-by-side **Recorded Video** synced with an **Interactive 3D Cube** (drag to orbit, smooth per-layer turn animations) and **2D Unfolded 6-Face Net**.
  - Interactive timeline, per-move plain-English instructions, coaching efficiency tips, manual **Move Inspector / Editor**, and **Markdown / JSON Export**.

## Quick Start

Requires only **Python 3** (no Node.js or external packages needed):

```powershell
python server.py --open
```

Two companion apps are included:
- **CubeGuide (Camera Cube Solver & Step-by-Step Coach):** [http://localhost:8000/solver.html](http://localhost:8000/solver.html) — Turn your scrambled cube in front of the camera, without stopping, (or click *Try Example Cube*), then follow one clear plain-English turn at a time with a looping 3D arrow animation and optional voice readout.
- **Save Photos:** [http://localhost:8000/photos.html](http://localhost:8000/photos.html) — Take photos with the computer's camera; they are saved in `test-photos/`.
- **CubeLens (Video Solve Analyzer):** [http://localhost:8000/](http://localhost:8000/) — Record yourself solving a cube by hand, reconstruct the moves from video pixels, and view a synchronized phase-by-phase breakdown.
- **Self-Test Suite:** [http://localhost:8000/tests.html](http://localhost:8000/tests.html)

*(Serving over `localhost` provides the secure context required by browsers for webcam access.)*

## Project Structure

- `index.html` / `styles.css` — Single-page studio interface
- `js/cube.js` — 54-sticker 3×3×3 cube model, Singmaster move engine, progress evaluator & human LBL/CFOP solver
- `js/color.js` — Standard cube colours and colour-space conversions
- `js/solver-app.js` — CubeGuide UI: moving-cube scan, review & guided solver
- `photos.html` / `js/photos-app.js` — Takes camera photos and saves them to `test-photos/`
- `js/cube-pose.js` — Finds a cube held at any angle in a picture and reads every visible side
- `js/multi-view.js` — Combines pictures from different angles into the one legal cube that fits them all, or reports what is still unclear
- `js/sweep-scan.js` / `js/sweep-worker.js` — Collects live frames and photos and processes them in background workers
- `js/grid-detector.js` — Finds the 9 stickers in a photo or live camera frame
- `js/color-solver.js` — Joint colour/exposure estimation & exact search for the most likely legal cube
- `js/photo-processor.js` — 6-photo pipeline tying detection, sampling & decoding together
- `js/cube3d.js` — Zero-dependency interactive 3D canvas cube renderer & synthetic solve video recorder
- `js/solve-reader.js` — Reads every frame of a solve in the background, live or from a video file
- `js/scramble.js` / `js/scramble-worker.js` — Finds a short scramble (white on top, green in front) for any cube state
- `js/video-store.js` — Saves recordings and their reports through `server.py`
- `js/move-tracker.js` — Finds the sequence of legal turns that explains all frames
- `js/reconstructor.js` — Turns tracked moves into a solution to step through, held the way it is easiest to follow
- `js/explainer.js` — Phase detector, algorithm/trigger recognizer, plain-English guide & Markdown/JSON exporter
- `js/app.js` — UI controller, webcam recorder & synchronized playback studio
- `tests.html` / `js/tests.js` — Automated in-browser test suite
- `server.py` — Lightweight local HTTP server

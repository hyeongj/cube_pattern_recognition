# CubeLens — Rubik's Cube Camera Solve Recorder & Step-by-Step Reconstructor

**CubeLens** is a zero-build, browser-based web application that uses your device's built-in camera to record you solving a 3×3×3 Rubik's Cube by hand, analyzes the video frames using computer vision, reconstructs the move-by-move solution, and presents a clear, interactive step-by-step explanation.

## Features

- **Built-in Camera Recorder (`getUserMedia` + `MediaRecorder`)**:
  - Live webcam preview with camera device switcher, mirror toggle, and live readability indicator.
  - Translucent **3-Face Isometric Guide (`U, F, R`)** (recommended — every one of the 18 basic face turns produces a unique visual change) and **Front-Face 3×3 Guide (`F`)**.
  - Optional **Room Lighting Color Calibration** (click any sticker on the live feed to calibrate CIELAB prototypes for warm/cool room lights) and ROI alignment sliders.
  - Also supports **Video File Upload** (`.webm`, `.mp4`, `.mov`) and a one-click **Synthetic Demo Solve Video** generator (records a genuine animated 3D cube solve video and runs the real pixel CV analyzer on it).
- **Computer Vision & 3D State Reconstruction**:
  - Decodes video frames onto an offscreen canvas, samples sticker patches with luminance trimming (glare & border rejection), classifies colors in perceptual **CIELAB** space, and detects hand occlusion.
  - Computes ROI motion energy & segments the recording into stable consensus **Keyframes** and **Turn Windows**.
  - Runs **Backward-from-Solved Beam Search** (1-move & 2-move occlusion-bridging search) to recover every turn *and* the complete 54-sticker starting cube state—even without pre-scanning the back faces.
- **Step-by-Step Explanation & Synchronized Playback Studio**:
  - Automatically groups moves into human solving phases (**Cross**, **First Layer / F2L**, **OLL**, **PLL**, **AUF**) and detects named algorithms & triggers (*Sune*, *T-Perm*, *Ua/Ub-Perm*, *Sexy Move*, *Sledgehammer*, etc.).
  - Side-by-side **Recorded Video** synced with an **Interactive 3D Cube** (drag to orbit, smooth per-layer turn animations) and **2D Unfolded 6-Face Net**.
  - Interactive motion-energy timeline scrubber, per-move plain-English instructions, coaching efficiency tips, manual **Move Inspector / Editor**, and **Markdown / JSON Export**.

## Quick Start

Requires only **Python 3** (no Node.js or external packages needed):

```powershell
python server.py --open
```

Two companion apps are included:
- **CubeGuide (Camera Cube Solver & Step-by-Step Coach):** [http://localhost:8000/solver.html](http://localhost:8000/solver.html) — Turn your scrambled cube in front of the camera, without stopping, (or click *Try Example Cube*), then follow one clear plain-English turn at a time with a looping 3D arrow animation and optional voice readout.
- **CubeLens (Video Solve Analyzer):** [http://localhost:8000/](http://localhost:8000/) — Record yourself solving a cube by hand, reconstruct the moves from video pixels, and view a synchronized phase-by-phase breakdown.
- **Self-Test Suite:** [http://localhost:8000/tests.html](http://localhost:8000/tests.html)

*(Serving over `localhost` provides the secure context required by browsers for webcam access.)*

## Project Structure

- `index.html` / `styles.css` — Single-page studio interface
- `js/cube.js` — 54-sticker 3×3×3 cube model, Singmaster move engine, progress evaluator & human LBL/CFOP solver
- `js/color.js` — sRGB → CIELAB color classification, lighting calibration & luminance-trimmed patch sampling
- `js/solver-app.js` — CubeGuide UI: moving-cube scan, review & guided solver
- `js/sweep-scan.js` / `js/sweep-worker.js` — Records a turning cube and reads the frames in background workers
- `js/grid-detector.js` — Finds the 9 stickers in a photo or live camera frame
- `js/color-solver.js` — Joint colour/exposure estimation & exact search for the most likely legal cube
- `js/photo-processor.js` — 6-photo pipeline tying detection, sampling & decoding together
- `js/cube3d.js` — Zero-dependency interactive 3D canvas cube renderer & synthetic solve video recorder
- `js/vision.js` — Video frame decoder, isometric/front guide projection, motion energy & keyframe segmentation
- `js/reconstructor.js` — Backward/Forward Beam-Search move reconstructor with 2-move occlusion bridging
- `js/explainer.js` — Phase detector, algorithm/trigger recognizer, plain-English guide & Markdown/JSON exporter
- `js/app.js` — UI controller, webcam recorder, calibration & synchronized playback studio
- `tests.html` / `js/tests.js` — Automated in-browser test suite
- `server.py` — Lightweight local HTTP server

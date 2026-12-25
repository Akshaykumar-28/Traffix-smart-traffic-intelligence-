# Traffix — AI-Powered Smart Traffic Safety Command Center

**Don't just monitor traffic. Understand road danger.**

Traffix is a full-stack Smart City Traffic Intelligence dashboard designed to detect traffic violations, highlight near-miss interactions (TTC / PET), compare junction **Danger Fingerprints**, and forecast 15-minute traffic-conflict risk.

## Quick Start (Important!)

> **Note:** Because Traffix is a full-stack React + TypeScript + Vite + Express app, double-clicking `index.html` directly will show a blank page. Use one of the launch options below, or open **`START_HERE.html`** for an offline visual guide.

### Option A: One-Click Launcher
- **Windows:** Double-click `start-windows.bat`
- **macOS / Linux:** Run `bash start-mac-linux.sh`

### Option B: Terminal
1. Install Node.js v20+ from https://nodejs.org/
2. Install dependencies:
   ```bash
   npm install
   ```
3. Copy `.env.example` to `.env`:
   ```bash
   cp .env.example .env
   ```
   *(Optional)* Add your `GEMINI_API_KEY` inside `.env` to enable live AI frame analysis inside **Video Analysis** and **Live Monitoring**.
4. Start the full-stack server (Express API + Vite frontend on port `3000`):
   ```bash
   npm run dev
   ```
5. Open **http://localhost:3000** in your browser.

### Production Build
```bash
npm run build
npx tsx server.ts
```

## Key Features

- **Overview Command Center**: Hero status panel, 6 animated KPI cards, 24h / 7d / 30d traffic & near-miss activity charts, distribution donuts, and a side-by-side spotlight illustrating why high near-miss counts can matter more than formal violation counts.
- **Live Monitoring Room**: Multi-junction demo surveillance view with animated tracking overlays, TTC conflict vectors, stop-line / no-park zone toggles, local video loading, and live AI frame scanning.
- **Video & Frame Analysis**: Drag-and-drop MP4/MOV/WebM video or JPG/PNG upload with frame extraction, configurable confidence & TTC thresholds, real server-side Gemini Vision inspection (`/api/analyze-frame`), side-by-side comparison, and one-click saving to the incident database.
- **Traffic Violations & Near-Misses**: Searchable, filterable, sortable incident manager with a slide-over evidence drawer, review workflow (`Detected`, `Under Review`, `Reviewed`, `Dismissed`), notes editor, and delete support.
- **Traffic Analytics**: Volume trends, vehicle category mix, weekday vs. weekend comparisons, violations vs. near-misses scatter plot, and a 7×24 conflict intensity heatmap.
- **15-Minute Risk Prediction**: Interactive forecast runner with an animated 0–100 Risk Score gauge, ablation comparison (**Full Traffix Model vs. Violations-Only Baseline**), feature attribution chart, and 6-axis **Danger Fingerprint** radar overlay.
- **Interactive Risk Hotspot Map**: Dark-themed Leaflet map with camera markers, toggleable radial heatmap layer, risk tier filters, and map/list view switching.
- **Reports & Exports**: Configurable report builder with live print/PDF preview and downloadable CSV exports.
- **Model Performance**: Reference benchmark overview covering YOLO11m + ByteTrack metrics, detector Precision/Recall/F1/FPR, model ablation bar charts, 3×3 confusion matrix, and validation convergence curves.
- **Settings**: Persisted detection confidence, TTC/PET triggers, illegal parking dwell threshold, risk tier cutoffs, demo dataset reset, and ZIP export.

## Tech Stack

- **Frontend**: React 19, TypeScript, Vite, Tailwind CSS v4, Framer Motion, Recharts, Leaflet, Lucide Icons, Sonner
- **Backend**: Node.js, Express, `@google/genai` (server-side Interactions API), `archiver` (project ZIP download)
- **Persistence**: Local JSON datastore (`data/traffix_store.json`), auto-seeded with clearly labeled demonstration data on first launch.

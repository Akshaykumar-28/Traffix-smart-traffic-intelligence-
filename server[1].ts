import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';
import { ZipArchive } from 'archiver';
import { createSeedStore } from './server/seedData.ts';
import { runRiskPrediction } from './server/riskEngine.ts';
import { analyzeTrafficFrame } from './server/geminiAnalyzer.ts';
import type {
  DataStore,
  GeneratedReport,
  RiskCategory,
  TrafficIncident,
  TrafficSeriesPoint,
  ViolationType,
} from './server/types.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.resolve(__dirname, 'data');
const STORE_PATH = path.join(DATA_DIR, 'traffix_store.json');

function ensureStore(): DataStore {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(STORE_PATH)) {
    const fresh = createSeedStore();
    fs.writeFileSync(STORE_PATH, JSON.stringify(fresh, null, 2), 'utf-8');
    return fresh;
  }
  try {
    const raw = fs.readFileSync(STORE_PATH, 'utf-8');
    return JSON.parse(raw) as DataStore;
  } catch {
    const fresh = createSeedStore();
    fs.writeFileSync(STORE_PATH, JSON.stringify(fresh, null, 2), 'utf-8');
    return fresh;
  }
}

function saveStore(store: DataStore): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  fs.writeFileSync(STORE_PATH, JSON.stringify(store, null, 2), 'utf-8');
}

function riskCategoryFor(score: number, lowMax: number, medMax: number): RiskCategory {
  if (score <= lowMax) return 'Low';
  if (score <= medMax) return 'Medium';
  return 'High';
}

function buildTimeSeries(store: DataStore, range: string): TrafficSeriesPoint[] {
  const totalDaily = store.junctions.reduce((s, j) => s + j.totalVehicles24h, 0);
  if (range === '24h') {
    const hours = Array.from({ length: 24 }, (_, h) => h);
    return hours.map((h) => {
      const avgFactor =
        store.junctions.reduce((sum, j) => sum + (store.hourlyPatterns[j.id]?.[h] ?? 0.4), 0) /
        store.junctions.length;
      const vehicles = Math.round((totalDaily / 13.5) * avgFactor);
      const nearMisses = Math.max(0, Math.round(avgFactor * 16 - 2 + (h >= 17 && h <= 20 ? 5 : 0)));
      const violations = Math.max(0, Math.round(avgFactor * 13 + (h >= 8 && h <= 11 ? 3 : 0)));
      const density = Math.min(98, Math.round(avgFactor * 88 + 6));
      return {
        label: `${String(h).padStart(2, '0')}:00`,
        vehicles,
        violations,
        nearMisses,
        density,
      };
    });
  }

  if (range === '30d') {
    const points: TrafficSeriesPoint[] = [];
    for (let i = 29; i >= 0; i--) {
      const d = new Date(Date.now() - i * 86_400_000);
      const dow = d.getDay();
      const isWeekend = dow === 0 || dow === 6;
      const wave = 0.88 + Math.sin(i * 0.65) * 0.1 + (isWeekend ? -0.14 : 0.05);
      points.push({
        label: d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
        vehicles: Math.round(totalDaily * wave),
        violations: Math.round(9.2 * wave + (i % 5 === 0 ? 3 : 0)),
        nearMisses: Math.round(10.8 * wave + (i % 4 === 0 ? 4 : 0)),
        density: Math.min(96, Math.round(68 * wave)),
      });
    }
    return points;
  }

  // Default: 7d
  const points: TrafficSeriesPoint[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86_400_000);
    const dow = d.getDay();
    const isWeekend = dow === 0 || dow === 6;
    const wave = isWeekend ? 0.78 : 0.96 + (i % 3) * 0.04;
    points.push({
      label: d.toLocaleDateString('en-US', { weekday: 'short', day: 'numeric' }),
      vehicles: Math.round(totalDaily * wave),
      violations: Math.round(39 * wave + (i === 1 ? 6 : 0)),
      nearMisses: Math.round(45 * wave + (i === 2 ? 9 : 0)),
      density: Math.min(95, Math.round(70 * wave)),
    });
  }
  return points;
}

const app = express();
app.use(express.json({ limit: '15mb' }));

// Health
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, mode: 'demo_plus_ai', geminiConfigured: Boolean(process.env.GEMINI_API_KEY) });
});

// Overview
app.get('/api/overview', (req, res) => {
  const store = ensureStore();
  const range = String(req.query.range || '7d');
  const totalVehicles = store.junctions.reduce((s, j) => s + j.totalVehicles24h, 0);
  const totalViolations30d = store.junctions.reduce((s, j) => s + j.violationCount30d, 0);
  const totalNearMisses30d = store.junctions.reduce((s, j) => s + j.nearMissCount30d, 0);
  const highRiskCount = store.junctions.filter(
    (j) => riskCategoryFor(j.currentRiskScore, store.settings.riskLowMax, store.settings.riskMediumMax) === 'High'
  ).length;
  const mediumRiskCount = store.junctions.filter(
    (j) => riskCategoryFor(j.currentRiskScore, store.settings.riskLowMax, store.settings.riskMediumMax) === 'Medium'
  ).length;
  const lowRiskCount = store.junctions.length - highRiskCount - mediumRiskCount;
  const avgDensity = Math.round(
    store.junctions.reduce((s, j) => s + j.avgTrafficDensity, 0) / Math.max(1, store.junctions.length)
  );
  const activeCameras = store.junctions.filter((j) => j.cameraStatus !== 'Maintenance').length;

  const violationTypeCounts: Record<string, number> = {
    'Signal Jumping': 74,
    'Wrong-Way Driving': 38,
    'Illegal Parking': 69,
    'Lane Violation': 52,
    'Helmet Violation': 43,
  };
  // Include any user-saved AI upload incidents dynamically
  for (const inc of store.incidents) {
    if (inc.source === 'ai_upload' && inc.kind === 'violation') {
      violationTypeCounts[inc.type] = (violationTypeCounts[inc.type] || 0) + 1;
    }
  }

  const nearMissTypeCounts: Record<string, number> = {
    'Lateral Swerve': 114,
    'Sudden Braking': 88,
    'Pedestrian Conflict': 67,
    'Red-Light Encroachment': 47,
  };
  for (const inc of store.incidents) {
    if (inc.source === 'ai_upload' && inc.kind === 'near_miss') {
      const key = inc.type.replace('Near-Miss: ', '');
      nearMissTypeCounts[key] = (nearMissTypeCounts[key] || 0) + 1;
    }
  }

  const sortedJunctions = [...store.junctions].sort((a, b) => b.currentRiskScore - a.currentRiskScore);
  const recentIncidents = [...store.incidents]
    .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
    .slice(0, 8);

  res.json({
    kpis: {
      totalVehicles24h: totalVehicles,
      totalViolations30d:
        totalViolations30d + store.incidents.filter((i) => i.source === 'ai_upload' && i.kind === 'violation').length,
      totalNearMisses30d:
        totalNearMisses30d + store.incidents.filter((i) => i.source === 'ai_upload' && i.kind === 'near_miss').length,
      highRiskLocations: highRiskCount,
      avgTrafficDensity: avgDensity,
      activeCameras,
      totalCameras: store.junctions.length,
      avgTtcSeconds: Number(
        (store.junctions.reduce((s, j) => s + j.avgTtcSeconds, 0) / Math.max(1, store.junctions.length)).toFixed(2)
      ),
    },
    series: buildTimeSeries(store, range),
    violationDistribution: Object.entries(violationTypeCounts).map(([name, value]) => ({ name, value })),
    nearMissDistribution: Object.entries(nearMissTypeCounts).map(([name, value]) => ({ name, value })),
    riskDistribution: {
      low: lowRiskCount,
      medium: mediumRiskCount,
      high: highRiskCount,
    },
    topJunctions: sortedJunctions,
    recentIncidents,
    paradoxSpotlight: {
      highDangerLowViolation: store.junctions.find((j) => j.id === 'junc-01') || sortedJunctions[0],
      highViolationLowerDanger: store.junctions.find((j) => j.id === 'junc-02') || sortedJunctions[1],
    },
    seededAt: store.seededAt,
    isDemoData: true,
  });
});

// Junctions
app.get('/api/junctions', (_req, res) => {
  const store = ensureStore();
  res.json({
    junctions: store.junctions.map((j) => ({
      ...j,
      currentRiskCategory: riskCategoryFor(j.currentRiskScore, store.settings.riskLowMax, store.settings.riskMediumMax),
    })),
    isDemoData: true,
  });
});

app.get('/api/junctions/:id', (req, res) => {
  const store = ensureStore();
  const junction = store.junctions.find((j) => j.id === req.params.id);
  if (!junction) {
    res.status(404).json({ error: 'Junction not found' });
    return;
  }
  const incidents = store.incidents
    .filter((i) => i.junctionId === junction.id)
    .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
  const hourly = store.hourlyPatterns[junction.id] || [];
  res.json({ junction, incidents, hourly });
});

// Violations & Near-Misses
app.get('/api/violations', (req, res) => {
  const store = ensureStore();
  const kind = String(req.query.kind || 'all');
  const junctionId = String(req.query.junctionId || 'all');
  const status = String(req.query.status || 'all');
  const severity = String(req.query.severity || 'all');
  const type = String(req.query.type || 'all');
  const q = String(req.query.q || '').trim().toLowerCase();

  let items = [...store.incidents];
  if (kind !== 'all') items = items.filter((i) => i.kind === kind);
  if (junctionId !== 'all') items = items.filter((i) => i.junctionId === junctionId);
  if (status !== 'all') items = items.filter((i) => i.status === status);
  if (severity !== 'all') items = items.filter((i) => i.severity === severity);
  if (type !== 'all') items = items.filter((i) => i.type === type);
  if (q) {
    items = items.filter(
      (i) =>
        i.id.toLowerCase().includes(q) ||
        i.type.toLowerCase().includes(q) ||
        i.junctionName.toLowerCase().includes(q) ||
        i.vehicleType.toLowerCase().includes(q) ||
        i.trackingId.toLowerCase().includes(q) ||
        i.notes.toLowerCase().includes(q)
    );
  }

  items.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
  res.json({
    incidents: items,
    totals: {
      all: store.incidents.length,
      violations: store.incidents.filter((i) => i.kind === 'violation').length,
      nearMisses: store.incidents.filter((i) => i.kind === 'near_miss').length,
      underReview: store.incidents.filter((i) => i.status === 'Under Review').length,
      highSeverity: store.incidents.filter((i) => i.severity === 'High').length,
    },
  });
});

app.post('/api/violations', (req, res) => {
  const store = ensureStore();
  const body = req.body as Partial<TrafficIncident>;
  const junction = store.junctions.find((j) => j.id === body.junctionId) || store.junctions[0];
  if (!body.type || !body.kind) {
    res.status(400).json({ error: 'Incident kind and type are required.' });
    return;
  }

  const prefix = body.kind === 'near_miss' ? 'NM' : 'VL';
  const incident: TrafficIncident = {
    id: `${prefix}-AI-${String(Math.floor(1000 + Math.random() * 8999))}`,
    kind: body.kind,
    type: body.type as ViolationType,
    junctionId: junction.id,
    junctionName: junction.name,
    cameraId: junction.cameraId,
    vehicleType: body.vehicleType || 'Car',
    secondaryActor: body.secondaryActor,
    timestamp: new Date().toISOString(),
    confidence: Math.max(0.1, Math.min(0.99, Number(body.confidence || 0.85))),
    trackingId: body.trackingId || `TRK-${Math.floor(700 + Math.random() * 290)}`,
    secondaryTrackingId: body.secondaryTrackingId,
    status: 'Detected',
    severity: body.severity || 'Medium',
    ttcSeconds: body.ttcSeconds,
    petSeconds: body.petSeconds,
    speedEstimateKmh: body.speedEstimateKmh,
    evidenceImage: body.evidenceImage || junction.previewImage,
    notes: body.notes || 'Saved from AI frame analysis.',
    source: 'ai_upload',
    boxes: body.boxes,
  };

  store.incidents.unshift(incident);
  saveStore(store);
  res.status(201).json({ incident });
});

app.patch('/api/violations/:id', (req, res) => {
  const store = ensureStore();
  const idx = store.incidents.findIndex((i) => i.id === req.params.id);
  if (idx === -1) {
    res.status(404).json({ error: 'Incident not found' });
    return;
  }
  const { status, notes } = req.body as { status?: TrafficIncident['status']; notes?: string };
  if (status) store.incidents[idx].status = status;
  if (typeof notes === 'string') store.incidents[idx].notes = notes;
  saveStore(store);
  res.json({ incident: store.incidents[idx] });
});

app.delete('/api/violations/:id', (req, res) => {
  const store = ensureStore();
  const before = store.incidents.length;
  store.incidents = store.incidents.filter((i) => i.id !== req.params.id);
  if (store.incidents.length === before) {
    res.status(404).json({ error: 'Incident not found' });
    return;
  }
  saveStore(store);
  res.json({ ok: true });
});

// Analytics
app.get('/api/analytics', (req, res) => {
  const store = ensureStore();
  const junctionId = String(req.query.junctionId || 'all');
  const days = Number(req.query.days || 30);

  const scopeJunctions =
    junctionId === 'all' ? store.junctions : store.junctions.filter((j) => j.id === junctionId);

  const volumeScale = days === 7 ? 0.25 : days === 14 ? 0.48 : 1;

  const vehicleCategories = [
    { name: 'Motorcycles', count: Math.round(31240 * (scopeJunctions.length / 5) * volumeScale), share: 41 },
    { name: 'Cars', count: Math.round(23820 * (scopeJunctions.length / 5) * volumeScale), share: 31 },
    { name: 'Auto-Rickshaws', count: Math.round(9860 * (scopeJunctions.length / 5) * volumeScale), share: 13 },
    { name: 'Buses', count: Math.round(4590 * (scopeJunctions.length / 5) * volumeScale), share: 6 },
    { name: 'Trucks', count: Math.round(3810 * (scopeJunctions.length / 5) * volumeScale), share: 5 },
    { name: 'Bicycles', count: Math.round(3040 * (scopeJunctions.length / 5) * volumeScale), share: 4 },
  ];

  const hourlyComparison = Array.from({ length: 24 }, (_, hour) => {
    const avgFactor =
      scopeJunctions.reduce((s, j) => s + (store.hourlyPatterns[j.id]?.[hour] ?? 0.4), 0) /
      Math.max(1, scopeJunctions.length);
    return {
      hour: `${String(hour).padStart(2, '0')}:00`,
      weekday: Math.round(avgFactor * 1450 * (scopeJunctions.length / 5)),
      weekend: Math.round(avgFactor * 980 * (scopeJunctions.length / 5) + (hour >= 11 && hour <= 15 ? 210 : 0)),
      conflicts: Math.max(1, Math.round(avgFactor * 19 * (scopeJunctions.length / 5) + (hour >= 17 && hour <= 20 ? 4 : 0))),
    };
  });

  const dayNames = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const heatmap = dayNames.map((day, dIdx) => ({
    day,
    hours: Array.from({ length: 24 }, (_, h) => {
      const avgFactor =
        scopeJunctions.reduce((s, j) => s + (store.hourlyPatterns[j.id]?.[h] ?? 0.4), 0) /
        Math.max(1, scopeJunctions.length);
      const dayMod = dIdx === 4 ? 1.12 : dIdx >= 5 ? 0.78 : 1.0;
      const intensity = Math.min(100, Math.round(avgFactor * dayMod * 92 + ((dIdx * 7 + h * 3) % 9)));
      return intensity;
    }),
  }));

  const scatterComparison = store.junctions.map((j) => ({
    id: j.id,
    code: j.code,
    name: j.name,
    violations: j.violationCount30d,
    nearMisses: j.nearMissCount30d,
    riskScore: j.currentRiskScore,
    density: j.avgTrafficDensity,
    category: j.currentRiskCategory,
  }));

  res.json({
    rangeDays: days,
    series: buildTimeSeries(store, days === 7 ? '7d' : '30d'),
    vehicleCategories,
    hourlyComparison,
    heatmap,
    scatterComparison,
    junctionSummary: store.junctions.map((j) => ({
      code: j.code,
      name: j.name,
      violations: Math.round(j.violationCount30d * volumeScale),
      nearMisses: Math.round(j.nearMissCount30d * volumeScale),
      density: j.avgTrafficDensity,
      riskScore: j.currentRiskScore,
    })),
    isDemoData: true,
  });
});

// Risk Prediction
app.get('/api/predictions', (_req, res) => {
  const store = ensureStore();
  res.json({ predictions: store.predictions });
});

app.post('/api/predict', (req, res) => {
  const store = ensureStore();
  const { junctionId, horizonMinutes, hourOfDay, weather, volumeOverride } = req.body as {
    junctionId?: string;
    horizonMinutes?: 15 | 30 | 60;
    hourOfDay?: number;
    weather?: 'Clear' | 'Light Rain' | 'Heavy Rain' | 'Fog / Low Visibility';
    volumeOverride?: number;
  };
  const junction = store.junctions.find((j) => j.id === junctionId);
  if (!junction) {
    res.status(400).json({ error: 'Valid junctionId is required.' });
    return;
  }

  const record = runRiskPrediction({
    junction,
    horizonMinutes: horizonMinutes === 30 || horizonMinutes === 60 ? horizonMinutes : 15,
    hourOfDay: typeof hourOfDay === 'number' ? Math.max(0, Math.min(23, Math.round(hourOfDay))) : new Date().getHours(),
    weather: weather || 'Clear',
    volumeOverride: typeof volumeOverride === 'number' ? volumeOverride : undefined,
    settings: store.settings,
  });

  store.predictions.unshift(record);
  if (store.predictions.length > 30) store.predictions = store.predictions.slice(0, 30);
  saveStore(store);
  res.json({ prediction: record });
});

// Real Gemini Multimodal Frame Analysis
app.post('/api/analyze-frame', async (req, res) => {
  try {
    const { imageBase64, mimeType, junctionName, confidenceThreshold, ttcThresholdSeconds, selectedCategories } =
      req.body as {
        imageBase64?: string;
        mimeType?: string;
        junctionName?: string;
        confidenceThreshold?: number;
        ttcThresholdSeconds?: number;
        selectedCategories?: string[];
      };

    if (!imageBase64 || !mimeType) {
      res.status(400).json({ error: 'Image frame data and MIME type are required.' });
      return;
    }

    const result = await analyzeTrafficFrame({
      imageBase64,
      mimeType,
      junctionName: junctionName || 'Uploaded Traffic Footage',
      confidenceThreshold: Number(confidenceThreshold || 0.6),
      ttcThresholdSeconds: Number(ttcThresholdSeconds || 1.8),
      selectedCategories: Array.isArray(selectedCategories) ? selectedCategories : [],
    });

    res.json({ analysis: result });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to analyze frame with AI model.';
    res.status(502).json({ error: msg });
  }
});

// Reports
app.get('/api/reports', (_req, res) => {
  const store = ensureStore();
  res.json({ reports: store.reports });
});

app.post('/api/reports', (req, res) => {
  const store = ensureStore();
  const { title, type, dateRange, junctionScope, sections, format } = req.body as Partial<GeneratedReport>;
  if (!title || !type) {
    res.status(400).json({ error: 'Report title and type are required.' });
    return;
  }

  const scopedJunctions =
    !junctionScope || junctionScope.includes('All')
      ? store.junctions
      : store.junctions.filter((j) => junctionScope.includes(j.code));

  const report: GeneratedReport = {
    id: `RPT-2026-${String(15 + store.reports.length).padStart(3, '0')}`,
    title,
    type,
    dateRange: dateRange || 'Last 30 Days',
    junctionScope: junctionScope || 'All 5 Monitored Junctions',
    createdAt: new Date().toISOString(),
    totalViolations: scopedJunctions.reduce((s, j) => s + j.violationCount30d, 0),
    totalNearMisses: scopedJunctions.reduce((s, j) => s + j.nearMissCount30d, 0),
    highRiskJunctions: scopedJunctions.filter((j) => j.currentRiskScore > store.settings.riskMediumMax).length,
    avgRiskScore: Math.round(
      scopedJunctions.reduce((s, j) => s + j.currentRiskScore, 0) / Math.max(1, scopedJunctions.length)
    ),
    sections: Array.isArray(sections) && sections.length ? sections : ['Executive KPIs', 'Violation Registry'],
    format: format === 'CSV' ? 'CSV' : 'PDF',
    status: 'Ready',
  };

  store.reports.unshift(report);
  saveStore(store);
  res.status(201).json({ report });
});

app.get('/api/reports/:id/csv', (req, res) => {
  const store = ensureStore();
  const headers = [
    'ID',
    'Kind',
    'Type',
    'Junction',
    'Camera',
    'Vehicle',
    'SecondaryActor',
    'Timestamp',
    'Confidence',
    'Severity',
    'TTC_Seconds',
    'PET_Seconds',
    'Status',
    'Source',
  ];
  const rows = store.incidents.map((i) =>
    [
      i.id,
      i.kind,
      `"${i.type}"`,
      `"${i.junctionName}"`,
      i.cameraId,
      i.vehicleType,
      i.secondaryActor || '',
      i.timestamp,
      i.confidence.toFixed(2),
      i.severity,
      i.ttcSeconds ?? '',
      i.petSeconds ?? '',
      i.status,
      i.source,
    ].join(',')
  );
  const csv = [headers.join(','), ...rows].join('\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="traffix-report-${req.params.id}.csv"`);
  res.send(csv);
});

// Model Performance Evaluation Benchmarks (explicitly marked reference benchmark / synthetic validation)
app.get('/api/models', (_req, res) => {
  res.json({
    isBenchmarkDemo: true,
    evaluationDate: '2026-12-18',
    datasetInfo: 'Reference Validation Split — 4,820 Annotated Frames & 1,940 Junction Time-Windows (Synthetic Baseline)',
    objectDetection: {
      model: 'YOLO11m + ByteTrack',
      precision: 0.914,
      recall: 0.889,
      f1: 0.901,
      mAP50: 0.926,
      mAP50_95: 0.684,
      trackingIdSwitchRate: 0.032,
      fpsTarget: 34,
    },
    violationAndNearMiss: [
      { category: 'Signal Jumping', precision: 0.93, recall: 0.89, f1: 0.91, fpr: 0.04 },
      { category: 'Wrong-Way Driving', precision: 0.95, recall: 0.92, f1: 0.93, fpr: 0.02 },
      { category: 'Illegal Parking', precision: 0.96, recall: 0.94, f1: 0.95, fpr: 0.03 },
      { category: 'Lane Violation', precision: 0.87, recall: 0.84, f1: 0.85, fpr: 0.07 },
      { category: 'Helmet Violation', precision: 0.85, recall: 0.81, f1: 0.83, fpr: 0.09 },
      { category: 'Near-Miss (TTC < 1.8s)', precision: 0.88, recall: 0.86, f1: 0.87, fpr: 0.06 },
    ],
    riskModelsComparison: [
      { model: 'XGBoost (Full + Near-Miss)', accuracy: 88.4, precision: 87.9, recall: 86.8, f1: 87.3, auc: 0.932 },
      { model: 'Random Forest (Full + Near-Miss)', accuracy: 85.7, precision: 84.8, recall: 84.1, f1: 84.4, auc: 0.908 },
      { model: 'Decision Tree (Full + Near-Miss)', accuracy: 79.2, precision: 78.5, recall: 77.9, f1: 78.2, auc: 0.841 },
      { model: 'XGBoost (Violations Only)', accuracy: 73.1, precision: 71.8, recall: 70.4, f1: 71.1, auc: 0.789 },
      { model: 'Logistic Regression (Baseline)', accuracy: 69.8, precision: 68.2, recall: 67.1, f1: 67.6, auc: 0.752 },
    ],
    confusionMatrix: {
      labels: ['Low Risk', 'Medium Risk', 'High Risk'],
      rows: [
        [248, 22, 4],
        [19, 214, 24],
        [3, 18, 198],
      ],
    },
    trainingHistory: Array.from({ length: 12 }, (_, idx) => {
      const epoch = idx + 1;
      return {
        epoch: `E${epoch}`,
        trainLoss: Number((0.68 * Math.exp(-idx * 0.24) + 0.11).toFixed(3)),
        valLoss: Number((0.72 * Math.exp(-idx * 0.21) + 0.15 + (idx > 8 ? 0.01 : 0)).toFixed(3)),
        fullF1: Number((0.62 + 0.253 * (1 - Math.exp(-idx * 0.34))).toFixed(3)),
        baselineF1: Number((0.55 + 0.161 * (1 - Math.exp(-idx * 0.32))).toFixed(3)),
      };
    }),
  });
});

// Settings
app.get('/api/settings', (_req, res) => {
  const store = ensureStore();
  res.json({ settings: store.settings });
});

app.patch('/api/settings', (req, res) => {
  const store = ensureStore();
  store.settings = { ...store.settings, ...req.body };
  // Re-classify junction risk categories whenever cutoffs change
  store.junctions = store.junctions.map((j) => ({
    ...j,
    currentRiskCategory: riskCategoryFor(j.currentRiskScore, store.settings.riskLowMax, store.settings.riskMediumMax),
  }));
  saveStore(store);
  res.json({ settings: store.settings });
});

app.post('/api/reset-demo', (_req, res) => {
  const fresh = createSeedStore();
  saveStore(fresh);
  res.json({ ok: true, seededAt: fresh.seededAt });
});

// Download entire project as a clean flat-root ZIP bundle with exact Content-Length
app.get('/api/download-project', async (_req, res) => {
  const projectRoot = __dirname;
  const tmpZip = path.join(os.tmpdir(), `traffix-export-${Date.now()}.zip`);

  try {

    await new Promise<void>((resolve, reject) => {
      const output = fs.createWriteStream(tmpZip);
      const archive = new ZipArchive({ zlib: { level: 6 } });

      output.on('close', () => resolve());
      output.on('error', reject);
      archive.on('error', reject);

      archive.pipe(output);

      // Put all project files cleanly at the ZIP root so index.html & START_HERE.html are immediately visible
      archive.glob('**/*', {
        cwd: projectRoot,
        dot: true,
        ignore: [
          'node_modules/**',
          'dist/**',
          '.git/**',
          '.aistudio/**',
          '.env',
          '.env.local',
          '.env.*.local',
          '**/*.zip',
          'data/.traffix-export-*.zip',
          'server.js',
        ],
      });

      archive.finalize();
    });

    const stat = fs.statSync(tmpZip);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Length', String(stat.size));
    res.setHeader('Content-Disposition', 'attachment; filename="traffix-smart-traffic-intelligence.zip"');
    res.setHeader('Cache-Control', 'no-store');

    res.download(tmpZip, 'traffix-smart-traffic-intelligence.zip', (err) => {
      fs.unlink(tmpZip, () => {});
      if (err && !res.headersSent) {
        res.status(500).json({ error: 'Failed to send project ZIP archive.' });
      }
    });
  } catch (err) {
    fs.unlink(tmpZip, () => {});
    const message = err instanceof Error ? err.message : 'Failed to create ZIP archive.';
    res.status(500).json({ error: message });
  }
});

// Vite middleware in dev / static dist in prod
async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';
  const port = Number(process.env.PORT || 3000);

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`Traffix Command Center running at http://localhost:${port}`);
  });
}

startServer();

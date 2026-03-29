require('dotenv').config();

/**
 * ═══════════════════════════════════════════════════════════
 *  FOTO → LUOGO v3  —  server.js
 *  Backend Express minimale
 *
 *  Endpoints:
 *    POST /api/analyze      → Vision API (OCR + Landmark)
 *    POST /api/places       → Places API Text Search
 *    POST /api/feedback     → salva feedback in feedback.json
 *    GET  /api/config       → invia Maps JS API key al frontend
 *    GET  /api/feedback     → legge tutti i feedback salvati
 * ═══════════════════════════════════════════════════════════
 */

'use strict';



const express  = require('express');
const cors     = require('cors');
const multer   = require('multer');
const fs       = require('fs');
const path     = require('path');
const { findByHash, addOrUpdate } = require('./utils/memory');

const app  = express();
const PORT = process.env.PORT || 3000;

// ── File feedback locale ───────────────────────────────────
// ── File feedback locale (data/feedback.json) ──────────────────
const DATA_DIR = path.join(__dirname, 'data');
const FEEDBACK_FILE = path.join(DATA_DIR, 'feedback.json');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(FEEDBACK_FILE)) fs.writeFileSync(FEEDBACK_FILE, '[]', 'utf8');

// ── Multer: upload in memoria (nessun file salvato su disco) ──
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 }, // 20 MB max
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith('image/')) cb(null, true);
    else cb(new Error('Solo immagini accettate'), false);
  },
});

// ── Middleware ─────────────────────────────────────────────
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ═══════════════════════════════════════════════════════════
//  GET /api/config
//  Invia al frontend la Maps API key (solo per Maps JS SDK)
// ═══════════════════════════════════════════════════════════
app.get('/api/config', (req, res) => {
  res.json({
    mapsApiKey: process.env.GOOGLE_MAPS_API_KEY || '',
  });
});

// ═══════════════════════════════════════════════════════════
//  POST /api/analyze
//  Chiama Google Cloud Vision API con l'immagine caricata.
//  Esegue:
//    - TEXT_DETECTION  (OCR)
//    - LANDMARK_DETECTION
//  Restituisce testo grezzo, testo pulito e landmark trovati.
// ═══════════════════════════════════════════════════════════
app.post('/api/analyze', upload.single('image'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Nessuna immagine ricevuta' });

  const apiKey = process.env.GOOGLE_CLOUD_VISION_API_KEY;
  if (!apiKey) return res.status(500).json({ error: 'GOOGLE_CLOUD_VISION_API_KEY non configurata nel file .env' });

  // Converti il buffer dell'immagine in base64
  const imageBase64 = req.file.buffer.toString('base64');

  // Corpo della richiesta Vision API
  const visionBody = {
    requests: [{
      image: { content: imageBase64 },
      features: [
        { type: 'TEXT_DETECTION',     maxResults: 1  },
        { type: 'LANDMARK_DETECTION', maxResults: 5  },
      ],
    }],
  };

  try {
    const visionRes = await fetch(
      `https://vision.googleapis.com/v1/images:annotate?key=${apiKey}`,
      {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify(visionBody),
      }
    );

    if (!visionRes.ok) {
      const errText = await visionRes.text();
      console.error('[Vision API error]', errText);
      return res.status(502).json({ error: 'Errore Vision API', detail: errText });
    }

    const visionData = await visionRes.json();
    const response   = visionData.responses?.[0] || {};

    // ── Estrai testo grezzo ──────────────────────────────
    const rawText = response.fullTextAnnotation?.text || '';

    // ── Pulizia testo (stessa logica V2, centralizzata qui) ──
    const cleanedWords = cleanOcrText(rawText);

    // ── Estrai landmark ──────────────────────────────────
    const landmarks = (response.landmarkAnnotations || []).map(lm => ({
      name:        lm.description,
      score:       lm.score,           // confidenza 0-1
      mid:         lm.mid || null,     // Knowledge Graph ID
      locations:   (lm.locations || []).map(loc => ({
        lat: loc.latLng?.latitude,
        lng: loc.latLng?.longitude,
      })),
    }));

    res.json({
      rawText,
      cleanedWords,
      landmarks,
    });

  } catch (err) {
    console.error('[/api/analyze error]', err);
    res.status(500).json({ error: err.message });
  }
});

// ═══════════════════════════════════════════════════════════
//  POST /api/places
//  Chiama Google Places API Text Search (New).
//  Riceve un array di query candidate, restituisce top 3 per query.
//
//  Body: { queries: string[] }
//  Response: { candidates: PlaceCandidate[] }
// ═══════════════════════════════════════════════════════════
app.post('/api/places', async (req, res) => {
  const { queries } = req.body;
  if (!queries || !Array.isArray(queries) || queries.length === 0) {
    return res.status(400).json({ error: 'Array queries mancante o vuoto' });
  }

  const apiKey = process.env.GOOGLE_MAPS_API_KEY;
  if (!apiKey) return res.status(500).json({ error: 'GOOGLE_MAPS_API_KEY non configurata nel file .env' });

  // Campi da richiedere a Places API (Field Mask)
  const FIELD_MASK = [
    'places.displayName',
    'places.formattedAddress',
    'places.location',
    'places.id',
    'places.rating',
    'places.types',
    'places.editorialSummary',
  ].join(',');

  try {
    // Esegui le query in parallelo (max 3 queries per chiamata)
    const queryBatch = queries.slice(0, 3);
    const results = await Promise.allSettled(
      queryBatch.map(q => searchPlace(q, apiKey, FIELD_MASK))
    );

    // Raccogli i candidati, deduplicando per place id
    const seenIds  = new Set();
    const candidates = [];

    results.forEach((result, idx) => {
      if (result.status !== 'fulfilled') return;
      const places = result.value || [];
      places.forEach((place, rank) => {
        if (seenIds.has(place.id)) return;
        seenIds.add(place.id);
        candidates.push({
          ...place,
          sourceQuery:   queryBatch[idx],
          queryRank:     rank,
          queryIndex:    idx,
        });
      });
    });

    // Prendi i migliori 3 candidati
    const top3 = candidates.slice(0, 3);
    res.json({ candidates: top3 });

  } catch (err) {
    console.error('[/api/places error]', err);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Chiama Places API Text Search (New) per una singola query.
 * @param {string} query
 * @param {string} apiKey
 * @param {string} fieldMask
 * @returns {Promise<object[]>} Array di place objects
 */
async function searchPlace(query, apiKey, fieldMask) {
  const placesRes = await fetch(
    'https://places.googleapis.com/v1/places:searchText',
    {
      method:  'POST',
      headers: {
        'Content-Type':    'application/json',
        'X-Goog-Api-Key':  apiKey,
        'X-Goog-FieldMask': fieldMask,
      },
      body: JSON.stringify({ textQuery: query, maxResultCount: 3 }),
    }
  );

  if (!placesRes.ok) {
    const errText = await placesRes.text();
    console.error('[Places API error]', query, errText);
    return [];
  }

  const data = await placesRes.json();
  return (data.places || []).map(p => ({
    id:       p.id,
    name:     p.displayName?.text || query,
    address:  p.formattedAddress || '',
    lat:      p.location?.latitude,
    lng:      p.location?.longitude,
    rating:   p.rating || null,
    types:    p.types || [],
    summary:  p.editorialSummary?.text || '',
  }));
}

// ═══════════════════════════════════════════════════════════
//  POST /api/feedback
//  Salva il feedback utente in feedback.json
//
//  Body: { imageHash, verdict, correctedPlace, topCandidate, timestamp }
// ═══════════════════════════════════════════════════════════
app.post('/api/feedback', (req, res) => {
  const { verdict, correctedPlace, topCandidate, imageHash, sessionId } = req.body;
  if (!verdict) return res.status(400).json({ error: 'Verdict mancante' });

  try {
    const existing = JSON.parse(fs.readFileSync(FEEDBACK_FILE, 'utf8'));
    existing.push({
      id:             Date.now(),
      sessionId:      sessionId || null,
      imageHash:      imageHash || null,
      verdict,
      correctedPlace: correctedPlace || null,
      topCandidate:   topCandidate   || null,
      timestamp:      new Date().toISOString(),
    });
    fs.writeFileSync(FEEDBACK_FILE, JSON.stringify(existing, null, 2), 'utf8');
    res.json({ ok: true, saved: existing.length });
  } catch (err) {
    console.error('[/api/feedback error]', err);
    res.status(500).json({ error: err.message });
  }
});

// ── GET /api/feedback — legge tutti i feedback salvati ────
app.get('/api/feedback', (req, res) => {
  try {
    const data = JSON.parse(fs.readFileSync(FEEDBACK_FILE, 'utf8'));
    res.json(data);
  } catch {
    res.json([]);
  }
});

// ═══════════════════════════════════════════════════════════
//  FUNZIONE: pulizia testo OCR
//  (Eseguita lato server per coerenza con il backend)
// ═══════════════════════════════════════════════════════════

const STOP_WORDS = new Set([
  'il','la','lo','gli','le','un','una','uno',
  'del','della','dello','degli','delle','dei',
  'dal','dalla','dagli','dalle',
  'nel','nella','nello','nelle',
  'sul','sulla','sullo','sugli','sulle',
  'al','alla','allo','agli','alle',
  'con','per','tra','fra','che','non','più',
  'the','and','for','with','from','that','this',
  'are','was','not','but','you','have','had',
  'www','http','https','com','org','net','info',
]);

const PLACE_KEYWORDS = new Set([
  'hotel','albergo','ostello','hostel','motel','resort','inn',
  'restaurant','ristorante','trattoria','osteria','pizzeria',
  'bar','cafe','caffè','bistro','bakery','gelateria',
  'stazione','station','aeroporto','airport','porto',
  'via','viale','corso','piazza','vicolo','largo','strada',
  'street','avenue','road','boulevard','square','plaza',
  'museo','museum','chiesa','church','cattedrale','cathedral',
  'duomo','basilica','castello','castle','palazzo','palace',
  'torre','tower','ponte','bridge','fontana','fountain',
  'parco','park','giardino','teatro','teatro','gallery',
  'centro','quartiere','borgo',
]);

/**
 * Pulisce il testo OCR grezzo e restituisce le parole utili.
 * @param {string} rawText
 * @returns {string[]}
 */
function cleanOcrText(rawText) {
  if (!rawText) return [];

  const lines = rawText.split(/\n+/).map(l => l.trim()).filter(Boolean);
  const candidates = [];
  const seen = new Set();

  for (const line of lines) {
    // Scarta righe troppo rumorose
    const nonAlpha = (line.match(/[^a-zA-ZÀ-ÿ\s\d'-]/g) || []).length;
    if (nonAlpha / line.length > 0.35) continue;

    const tokens = line.split(/\s+/);
    const singleChars = tokens.filter(t => t.length === 1).length;
    if (tokens.length >= 3 && singleChars / tokens.length > 0.5) continue;

    for (const token of tokens) {
      const word = token.replace(/^[^a-zA-ZÀ-ÿ]+|[^a-zA-ZÀ-ÿ]+$/g, '').trim();
      if (!word || word.length < 3) continue;

      const lower = word.toLowerCase();
      if (STOP_WORDS.has(lower)) continue;
      if (!/[aeiouàèéìîòù]/i.test(word)) continue;       // nessuna vocale
      if (/^(.)\1{2,}$/.test(word)) continue;             // caratteri ripetuti
      if (/\d/.test(word) && word.length < 6) continue;   // misto breve
      if (seen.has(lower)) continue;
      seen.add(lower);

      let score = 0;
      if (PLACE_KEYWORDS.has(lower)) score += 12;
      if (/^[A-ZÀÈÉÌÎÒÙ]/.test(word)) score += 5;
      score += Math.min(word.length - 3, 6);

      if (score > 0) candidates.push({ word, score });
    }
  }

  return candidates
    .sort((a, b) => b.score - a.score)
    .slice(0, 8)
    .map(c => c.word);
}

// ═══════════════════════════════════════════════════════════
//  Avvio server
// ═══════════════════════════════════════════════════════════
app.listen(PORT, () => {
  console.log(`\n  ◎ Foto → Luogo v3 avviato`);
  console.log(`  → http://localhost:${PORT}\n`);
});

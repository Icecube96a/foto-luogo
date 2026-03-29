/**
 * ═══════════════════════════════════════════════════════════
 *  utils/memory.js  —  Sistema di memoria locale
 *
 *  Salva ogni analisi in data/places_memory.json.
 *  Evita chiamate API ripetute per immagini già viste.
 *
 *  API pubblica:
 *    loadMemory()            → { entries: [] }
 *    saveMemory(db)          → void
 *    findByHash(hash)        → entry | null
 *    addOrUpdate(entry)      → entry salvata
 * ═══════════════════════════════════════════════════════════
 */

'use strict';

const fs   = require('fs');
const path = require('path');

// ── Percorso file database ────────────────────────────────
const MEMORY_FILE = path.join(__dirname, '..', 'data', 'places_memory.json');
const DATA_DIR    = path.join(__dirname, '..', 'data');

// ── Struttura vuota di default ────────────────────────────
const EMPTY_DB = { entries: [] };

// ── Quante ore prima che una entry possa essere rinfrescata ──
// (non usato per ora, pronto per implementazioni future)
const CACHE_TTL_HOURS = 72;

/* ──────────────────────────────────────────────────────────
   loadMemory()
   Legge il file JSON. Se non esiste o è corrotto,
   restituisce un database vuoto e ricrea il file.
────────────────────────────────────────────────────────── */
function loadMemory() {
  try {
    // Assicura che la cartella data/ esista
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }

    if (!fs.existsSync(MEMORY_FILE)) {
      fs.writeFileSync(MEMORY_FILE, JSON.stringify(EMPTY_DB, null, 2), 'utf8');
      return { ...EMPTY_DB, entries: [] };
    }

    const raw = fs.readFileSync(MEMORY_FILE, 'utf8');
    const db  = JSON.parse(raw);

    // Validazione struttura minima
    if (!Array.isArray(db.entries)) {
      console.warn('[MEMORY] File corrotto, ripristino database vuoto');
      return { ...EMPTY_DB, entries: [] };
    }

    return db;

  } catch (err) {
    console.error('[MEMORY] Errore lettura:', err.message);
    return { ...EMPTY_DB, entries: [] };
  }
}

/* ──────────────────────────────────────────────────────────
   saveMemory(db)
   Scrive il database su disco in modo atomico:
   scrive su un file .tmp poi rinomina, per evitare
   corruzione in caso di crash a metà scrittura.
────────────────────────────────────────────────────────── */
function saveMemory(db) {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }

    const tmpFile = MEMORY_FILE + '.tmp';
    fs.writeFileSync(tmpFile, JSON.stringify(db, null, 2), 'utf8');
    fs.renameSync(tmpFile, MEMORY_FILE);

  } catch (err) {
    console.error('[MEMORY] Errore scrittura:', err.message);
  }
}

/* ──────────────────────────────────────────────────────────
   findByHash(imageHash)
   Cerca una entry per hash immagine.
   Restituisce la entry trovata o null.
────────────────────────────────────────────────────────── */
function findByHash(imageHash) {
  if (!imageHash) return null;

  try {
    const db = loadMemory();
    const entry = db.entries.find(e => e.imageHash === imageHash);
    return entry || null;
  } catch (err) {
    console.error('[MEMORY] Errore ricerca hash:', err.message);
    return null;
  }
}

/* ──────────────────────────────────────────────────────────
   addOrUpdate(entryData)
   Aggiunge una nuova entry o aggiorna quella esistente.

   Se l'hash esiste già:
     - incrementa votes
     - aggiorna lastSeen
     - aggiorna bestMatch se la nuova confidenza è maggiore

   Se non esiste:
     - aggiunge entry nuova con id univoco

   @param {object} entryData
     imageHash   {string}   hash MD5 dell'immagine
     bestMatch   {object}   { name, address, lat, lng }
     confidence  {number}   0-1
     landmarks   {string[]} nomi landmark trovati (opzionale)
     ocrWords    {string[]} parole OCR pulite (opzionale)
   @returns {object} entry salvata
────────────────────────────────────────────────────────── */
function addOrUpdate(entryData) {
  const { imageHash, bestMatch, confidence, landmarks = [], ocrWords = [] } = entryData;

  if (!imageHash) {
    console.warn('[MEMORY] addOrUpdate chiamato senza imageHash, skip');
    return null;
  }

  try {
    const db = loadMemory();
    const now = new Date().toISOString();

    const existing = db.entries.find(e => e.imageHash === imageHash);

    if (existing) {
      // ── Aggiornamento entry esistente ──────────────────
      existing.votes    += 1;
      existing.lastSeen  = now;

      // Aggiorna il bestMatch solo se la nuova confidenza è migliore
      if (confidence > existing.confidence) {
        existing.bestMatch  = bestMatch;
        existing.confidence = confidence;
        existing.landmarks  = landmarks;
        existing.ocrWords   = ocrWords;
      }

      saveMemory(db);
      console.log(`[MEMORY UPDATE] "${existing.bestMatch?.name}" — votes: ${existing.votes}`);
      return existing;

    } else {
      // ── Nuova entry ────────────────────────────────────
      const newEntry = {
        id:         generateId(),
        imageHash,
        bestMatch,
        confidence,
        landmarks,
        ocrWords,
        votes:      1,
        firstSeen:  now,
        lastSeen:   now,
      };

      db.entries.push(newEntry);
      saveMemory(db);
      console.log(`[MEMORY SAVE] "${bestMatch?.name}" — hash: ${imageHash.slice(0, 12)}…`);
      return newEntry;
    }

  } catch (err) {
    console.error('[MEMORY] Errore addOrUpdate:', err.message);
    return null;
  }
}

/* ──────────────────────────────────────────────────────────
   generateId()
   Genera un ID univoco basato su timestamp + random.
   Non richiede librerie esterne.
────────────────────────────────────────────────────────── */
function generateId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

// ── Export ────────────────────────────────────────────────
module.exports = { loadMemory, saveMemory, findByHash, addOrUpdate };

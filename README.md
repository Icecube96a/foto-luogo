# Foto → Luogo · v3

Riconoscimento di luoghi geografici da foto tramite pipeline multi-stadio:
**Cloud Vision OCR + Landmark Detection → Places API → Ranking → Mappa**

---

## Requisiti

- **Node.js 18+** — scarica da [nodejs.org](https://nodejs.org)
- **npm** (incluso con Node.js)
- Account **Google Cloud** con fatturazione attiva (le API usate hanno un tier gratuito generoso)

---

## Installazione

### 1. Entra nella cartella del progetto

```bash
cd photo-place-v3
```

### 2. Installa le dipendenze

```bash
npm install
```

### 3. Crea il file `.env`

Copia il file di esempio:

```bash
# Windows (Prompt dei comandi)
copy .env.example .env

# macOS / Linux
cp .env.example .env
```

Apri `.env` con un editor di testo e compila le chiavi:

```env
GOOGLE_CLOUD_VISION_API_KEY=la_tua_chiave_qui
GOOGLE_MAPS_API_KEY=la_tua_chiave_qui
PORT=3000
```

### 4. Avvia il server

```bash
npm start
```

### 5. Apri nel browser

```
http://localhost:3000
```

---

## Configurazione Google Cloud

### API da attivare nella Google Cloud Console

Vai su [console.cloud.google.com](https://console.cloud.google.com) → seleziona o crea un progetto → **API e servizi** → **Abilita API**.

Devi attivare:

| API | Usata per |
|-----|-----------|
| **Cloud Vision API** | OCR (estrazione testo) + Landmark Detection |
| **Places API (New)** | Ricerca testi candidati luogo |
| **Maps JavaScript API** | Visualizzazione mappa interattiva nel browser |

### Creazione chiavi API

**Vai su:** API e servizi → Credenziali → Crea credenziali → Chiave API

Puoi usare:
- **Una sola chiave** per tutto (più semplice, consigliato per sviluppo locale)
- **Due chiavi distinte** (più sicuro in produzione):
  - `GOOGLE_CLOUD_VISION_API_KEY` → solo per Vision API (usata solo lato server)
  - `GOOGLE_MAPS_API_KEY` → per Maps JS + Places API

#### Limitazione chiave (consigliata per sicurezza)

Per `GOOGLE_MAPS_API_KEY`:
- Restrizioni applicazione → **Referrer HTTP** → aggiungi `http://localhost:3000/*`
- Restrizioni API → seleziona: Maps JavaScript API, Places API (New)

Per `GOOGLE_CLOUD_VISION_API_KEY`:
- Restrizioni API → seleziona: Cloud Vision API

### Tier gratuito (monthly, per progetto)

| API | Gratuito |
|-----|---------|
| Cloud Vision — OCR | 1.000 immagini/mese |
| Cloud Vision — Landmark | 1.000 immagini/mese |
| Places Text Search | 100 richieste/mese (poi ~$17/1000) |
| Maps JavaScript API | $200 credito mensile (~28.000 caricamenti mappa) |

---

## Struttura file

```
photo-place-v3/
├── server.js          # Backend Express: Vision API, Places API, feedback
├── package.json       # Dipendenze npm
├── .env               # Chiavi API (NON committare in git!)
├── .env.example       # Template variabili d'ambiente
├── feedback.json      # Feedback utenti (generato automaticamente)
└── public/
    ├── index.html     # HTML semantico
    ├── style.css      # Stile dark/industriale
    └── app.js         # Logica frontend: pipeline, mappa, feedback
```

---

## Architettura e logica

### Pipeline di analisi (6 stadi)

```
[Upload foto]
     ↓
[1] Pre-analisi locale (canvas)
     ↓
     ├── Foto panoramica? → messaggio "Travel mode"
     └── Foto con testo/struttura → continua
     ↓
[2+3] Cloud Vision API (server)
     ├── TEXT_DETECTION → testo grezzo → pulizia → parole utili
     └── LANDMARK_DETECTION → landmark con score di confidenza
     ↓
[4] Generazione query candidate
     ├── landmark forte (score ≥ 0.5) → query 1
     ├── landmark + OCR combinati → query 2
     └── solo OCR → query 3-4
     ↓
[5] Places API Text Search (server)
     └── top 3 candidati per query → deduplicati
     ↓
[6] Ranking finale
     ├── S1: Match con landmark (40 pt max)
     ├── S2: Posizione nella query (20 pt max)
     ├── S3: Coerenza OCR ↔ nome/indirizzo (20 pt max)
     └── S4: Qualità Places (rating + tipo) (20 pt max)
     ↓
[Output] Top 3 candidati + mappa + score + feedback
```

### Score affidabilità finale (0-100)

| Dimensione | Max | Logica |
|---|---|---|
| Landmark | 35 | `score_landmark × 35` |
| OCR | 25 | `min(25, parole_utili × 4)` |
| Candidato | 40 | `score_migliore_candidato × 0.4` |

**Soglie:**
- ≥ 65 → **Affidabile**
- 35–64 → **Debole**
- < 35 → **Bassa confidenza**

### Comportamento intelligente

- Se né OCR né landmark danno segnale → nessuna query generata, messaggio chiaro
- Se landmark forte ma OCR debole → landmark come driver principale
- Se OCR buono ma nessun landmark → query solo testuale via Places
- Se entrambi forti → score finale elevato, candidato affidabile

---

## Feedback

I feedback sono salvati in `feedback.json` nella root del progetto.

Ogni record contiene:
```json
{
  "id": 1234567890,
  "sessionId": "uuid",
  "verdict": "correct | almost | wrong | unknown",
  "correctedPlace": "Colosseo, Roma",
  "topCandidate": { "name": "...", "address": "...", "score": 72 },
  "timestamp": "2025-01-01T12:00:00Z"
}
```

Per leggere tutti i feedback:
```bash
# Via browser
http://localhost:3000/api/feedback

# Via curl
curl http://localhost:3000/api/feedback
```

---

## Troubleshooting

| Problema | Soluzione |
|---------|-----------|
| `GOOGLE_CLOUD_VISION_API_KEY non configurata` | Crea il file `.env` copiando `.env.example` |
| `Errore Vision API 403` | Controlla che Cloud Vision API sia attivata nel progetto |
| `Errore Places API 400` | Controlla che Places API (New) sia attivata, non la vecchia |
| Mappa non visibile | Configura `GOOGLE_MAPS_API_KEY` e attiva Maps JavaScript API |
| `Cannot find module 'express'` | Esegui `npm install` nella cartella del progetto |
| File caricato ma nessun testo | Immagine con testo troppo piccolo o sfocato — prova con foto più nitida |

---

## Roadmap — 5 miglioramenti immediati dopo v3

### 1. Feedback su file JSON persistente strutturato
Il file `feedback.json` attuale è un array piatto. Il prossimo passo è strutturarlo per `imageHash → [feedbacks]`, così da accumulare feedback multipli sulla stessa foto e costruire un ground truth locale.

### 2. Clustering foto per luogo
Raggruppare automaticamente le sessioni con lo stesso `topCandidate.name` o coordinate simili (es. entro 500m). Utile per capire quali luoghi vengono fotografati più spesso e come migliorare il riconoscimento per quei cluster.

### 3. Mappa con pins da contributi utenti
Aggiungere una seconda vista "mappa contributi" che mostra tutti i luoghi identificati e corretti dagli utenti come marker su mappa, con colori diversi per confidenza (verde = confermato, giallo = debole, rosso = sbagliato).

### 4. Sistema reputazione utenti
Assegnare un punteggio di affidabilità a ciascun `sessionId` in base alla storia dei feedback. Se un utente ha corretto molte volte con precisione, i suoi feedback "Sbagliato + correzione" vengono pesati di più nel training futuro.

### 5. Modalità community (multi-utente)
Sostituire il salvataggio locale con un database semplice (SQLite o Supabase free tier) e permettere a più utenti di contribuire allo stesso dataset. La community valida i risultati → i luoghi più confermati aumentano di priorità nel ranking.

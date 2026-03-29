/**
 * ═══════════════════════════════════════════════════════════
 *  FOTO → LUOGO v3  —  app.js
 *
 *  Orchestrazione frontend:
 *    1. Upload + pre-analisi canvas locale
 *    2. POST /api/analyze → Vision OCR + Landmark
 *    3. Generazione query candidate
 *    4. POST /api/places → Places Text Search
 *    5. Ranking finale candidati
 *    6. Rendering mappa Google Maps JS API
 *    7. Feedback utente → POST /api/feedback
 * ═══════════════════════════════════════════════════════════
 */

'use strict';

/* ──────────────────────────────────────────────────────────
   DOM refs
────────────────────────────────────────────────────────── */
const $ = id => document.getElementById(id);

const dom = {
  fileInput:     $('file-input'),
  dropZone:      $('drop-zone'),
  cardUpload:    $('card-upload'),
  cardPreview:   $('card-preview'),
  previewImg:    $('preview-img'),
  previewMeta:   $('preview-meta'),
  btnAnalyze:    $('btn-analyze'),
  btnReset:      $('btn-reset'),

  // Pipeline
  psPreanalysis: $('ps-preanalysis'),
  psOcr:         $('ps-ocr'),
  psLandmark:    $('ps-landmark'),
  psPlaces:      $('ps-places'),
  psRanking:     $('ps-ranking'),

  // Result cards
  cardTexts:     $('card-texts'),
  textRaw:       $('text-raw'),
  textClean:     $('text-clean'),
  cardLandmarks: $('card-landmarks'),
  landmarkList:  $('landmark-list'),
  cardQueries:   $('card-queries'),
  queryChips:    $('query-chips'),
  cardResults:   $('card-results'),
  candidatesList:$('candidates-list'),
  cardScore:     $('card-score'),
  scoreRow:      $('score-row'),
  cardMap:       $('card-map'),
  mapContainer:  $('map-container'),
  mapBtns:       $('map-btns'),
  cardNoresult:  $('card-noresult'),
  noResultTitle: $('no-result-title'),
  noResultDesc:  $('no-result-desc'),

  // Feedback
  cardFeedback:     $('card-feedback'),
  correctionArea:   $('correction-area'),
  correctionInput:  $('correction-input'),
  btnSaveCorrection:$('btn-save-correction'),
  correctionCands:  $('correction-candidates'),
  feedbackSaved:    $('feedback-saved'),
};

/* ──────────────────────────────────────────────────────────
   Stato applicazione
────────────────────────────────────────────────────────── */
const state = {
  file:         null,
  imageDataUrl: null,
  running:      false,
  mapsApiKey:   '',
  mapInstance:  null,
  candidates:   [],
  currentVerdict: null,
  sessionId:    crypto.randomUUID(),
};

/* ──────────────────────────────────────────────────────────
   Boot: carica Maps API key dal server
────────────────────────────────────────────────────────── */
(async () => {
  try {
    const cfg = await fetch('/api/config').then(r => r.json());
    state.mapsApiKey = cfg.mapsApiKey || '';
    if (state.mapsApiKey) loadMapsScript(state.mapsApiKey);
  } catch {
    console.warn('[Config] Impossibile caricare configurazione dal server');
  }
})();

function loadMapsScript(apiKey) {
  const s = document.createElement('script');
  s.src = `https://maps.googleapis.com/maps/api/js?key=${apiKey}`;
  s.async = true;
  document.head.appendChild(s);
}

/* ──────────────────────────────────────────────────────────
   Upload e drag & drop
────────────────────────────────────────────────────────── */
dom.dropZone.addEventListener('dragover', e => { e.preventDefault(); dom.dropZone.classList.add('active'); });
dom.dropZone.addEventListener('dragleave', () => dom.dropZone.classList.remove('active'));
dom.dropZone.addEventListener('drop', e => {
  e.preventDefault(); dom.dropZone.classList.remove('active');
  const f = e.dataTransfer.files[0];
  if (f && f.type.startsWith('image/')) loadFile(f);
});
dom.fileInput.addEventListener('change', () => { if (dom.fileInput.files[0]) loadFile(dom.fileInput.files[0]); });
dom.btnReset.addEventListener('click', resetAll);
dom.btnAnalyze.addEventListener('click', () => { if (!state.running) runPipeline(); });

function loadFile(file) {
  state.file = file;
  const reader = new FileReader();
  reader.onload = e => {
    state.imageDataUrl = e.target.result;
    dom.previewImg.src = e.target.result;
    dom.previewMeta.textContent = `${file.name} · ${(file.size/1024).toFixed(0)} KB`;
    dom.cardUpload.classList.add('hidden');
    dom.cardPreview.classList.remove('hidden');
    resetResults();
  };
  reader.readAsDataURL(file);
}

function resetAll() {
  state.file = null; state.imageDataUrl = null; state.candidates = [];
  dom.cardUpload.classList.remove('hidden');
  dom.cardPreview.classList.add('hidden');
  dom.fileInput.value = '';
  resetResults();
}

function resetResults() {
  const cards = [
    dom.cardTexts, dom.cardLandmarks, dom.cardQueries, dom.cardResults,
    dom.cardScore, dom.cardMap, dom.cardNoresult, dom.cardFeedback,
  ];
  cards.forEach(c => c.classList.add('hidden'));
  ['psPreanalysis','psOcr','psLandmark','psPlaces','psRanking'].forEach(k => setStep(k, 'idle', 'In attesa'));
  dom.feedbackSaved.classList.add('hidden');
  dom.correctionArea.classList.add('hidden');
  document.querySelectorAll('.fbtn').forEach(b => b.classList.remove('active'));
}

/* ──────────────────────────────────────────────────────────
   PIPELINE PRINCIPALE
────────────────────────────────────────────────────────── */
async function runPipeline() {
  state.running = true;
  dom.btnAnalyze.disabled = true;
  resetResults();

  try {

    /* ── STEP 1: Pre-analisi locale canvas ─────────────── */
    setStep('psPreanalysis', 'running', 'Analisi locale immagine...');
    const preAnalysis = await localPreAnalysis(state.imageDataUrl);
    setStep('psPreanalysis', 'done', `Tipo stimato: ${preAnalysis.imageType}`);

    /* ── STEP 2+3: Cloud Vision (OCR + Landmark) ───────── */
    setStep('psOcr',      'running', 'Invio a Cloud Vision API...');
    setStep('psLandmark', 'running', 'Landmark detection...');

    const formData = new FormData();
    formData.append('image', state.file);

    const visionRes = await fetch('/api/analyze', { method: 'POST', body: formData });
    if (!visionRes.ok) {
      const err = await visionRes.json();
      throw new Error(err.error || 'Errore Vision API');
    }
    const { rawText, cleanedWords, landmarks } = await visionRes.json();

    // Mostra testi
    dom.textRaw.textContent    = rawText.trim() || '(nessun testo rilevato)';
    dom.textClean.textContent  = cleanedWords.length ? cleanedWords.join('  ·  ') : '(nessuna parola utile)';
    dom.cardTexts.classList.remove('hidden');

    const ocrOk = cleanedWords.length >= 2;
    setStep('psOcr', ocrOk ? 'done' : 'warn',
      ocrOk ? `${cleanedWords.length} parole utili` : 'Poco testo rilevato');

    // Mostra landmark
    const lmOk = landmarks.length > 0;
    setStep('psLandmark', lmOk ? 'done' : 'warn',
      lmOk ? `${landmarks.length} landmark trovati` : 'Nessun landmark rilevato');

    if (lmOk) {
      dom.landmarkList.innerHTML = landmarks.map(lm => `
        <li class="landmark-item">
          <div class="lm-score">${Math.round(lm.score * 100)}%</div>
          <div>
            <div class="lm-name">${escHtml(lm.name)}</div>
            ${lm.locations[0] ? `<div class="lm-coords">${lm.locations[0].lat?.toFixed(4)}, ${lm.locations[0].lng?.toFixed(4)}</div>` : ''}
          </div>
          <div class="lm-badge">Landmark</div>
        </li>
      `).join('');
      dom.cardLandmarks.classList.remove('hidden');
    }

    /* ── STEP 4: Generazione query candidate ───────────── */
    const queries = buildQueryCandidates(landmarks, cleanedWords, preAnalysis);

    dom.queryChips.innerHTML = queries.map((q, i) =>
      `<div class="chip ${i === 0 ? 'chip-main' : ''}">${escHtml(q)}</div>`
    ).join('');
    dom.cardQueries.classList.remove('hidden');

    /* ── Controllo segnale minimo ──────────────────────── */
    if (queries.length === 0) {
      setStep('psPlaces',  'warn', 'Saltato — nessuna query');
      setStep('psRanking', 'warn', 'Saltato');
      showNoResult(
        'Segnale insufficiente',
        'Non ho abbastanza indizi affidabili per proporre un luogo con sicurezza. Prova con una foto che contenga un\'insegna, un cartello o un monumento riconoscibile.'
      );
      return;
    }

    /* ── STEP 5: Places API ────────────────────────────── */
    setStep('psPlaces', 'running', `Ricerca ${queries.length} query su Places API...`);

    const placesRes = await fetch('/api/places', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ queries }),
    });
    if (!placesRes.ok) {
      const err = await placesRes.json();
      throw new Error(err.error || 'Errore Places API');
    }
    const { candidates } = await placesRes.json();
    setStep('psPlaces', candidates.length ? 'done' : 'warn',
      candidates.length ? `${candidates.length} candidati trovati` : 'Nessun candidato');

    if (candidates.length === 0) {
      setStep('psRanking', 'warn', 'Saltato');
      showNoResult(
        'Nessun luogo trovato',
        'La ricerca su Places API non ha prodotto risultati utili. Il luogo potrebbe essere fuori dalla copertura di Google Places o la query non è sufficientemente precisa.'
      );
      return;
    }

    /* ── STEP 6: Ranking finale ────────────────────────── */
    setStep('psRanking', 'running', 'Calcolo ranking...');
    const ranked = rankCandidates(candidates, landmarks, cleanedWords, preAnalysis);
    state.candidates = ranked;
    setStep('psRanking', 'done', `Miglior candidato: ${ranked[0]?.name || '—'}`);

    /* ── Score affidabilità complessivo ────────────────── */
    const finalScore = computeFinalScore(ranked, landmarks, cleanedWords);
    renderScore(finalScore, landmarks, cleanedWords);

    /* ── Render candidati ──────────────────────────────── */
    renderCandidates(ranked);

    /* ── Mappa ─────────────────────────────────────────── */
    renderMap(ranked);

    /* ── Feedback ──────────────────────────────────────── */
    renderFeedback(ranked);

  } catch (err) {
    console.error('[Pipeline error]', err);
    setStep('psRanking', 'error', `Errore: ${err.message}`);
    showNoResult('Errore durante l\'analisi', err.message);
  } finally {
    state.running = false;
    dom.btnAnalyze.disabled = false;
  }
}

/* ──────────────────────────────────────────────────────────
   PRE-ANALISI LOCALE (canvas)
────────────────────────────────────────────────────────── */
function localPreAnalysis(dataUrl) {
  return new Promise(resolve => {
    const img = new Image();
    img.onload = () => {
      const W = 180, H = Math.round(180 * img.height / img.width);
      const canvas = document.createElement('canvas');
      canvas.width = W; canvas.height = H;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, W, H);
      const data = ctx.getImageData(0, 0, W, H).data;

      // Luminosità
      const luma = [];
      for (let i = 0; i < data.length; i += 4)
        luma.push(0.299*data[i] + 0.587*data[i+1] + 0.114*data[i+2]);

      const mean = luma.reduce((a,b)=>a+b,0) / luma.length;
      const stdDev = Math.sqrt(luma.reduce((s,v)=>s+(v-mean)**2,0)/luma.length);

      // Edge density
      let edges = 0;
      for (let y = 0; y < H; y++)
        for (let x = 0; x < W-1; x++)
          if (Math.abs(luma[y*W+x] - luma[y*W+x+1]) > 38) edges++;
      const edgeDensity = edges / (W*H);

      // Color diversity
      const buckets = new Set();
      for (let i = 0; i < data.length; i += 4*6) {
        const r=data[i], g=data[i+1], b=data[i+2];
        if (Math.max(r,g,b) > 30) buckets.add(Math.round(((r>>3)+(g>>3)+(b>>3))/3));
      }
      const colorDiv = buckets.size;

      const isTravelScenic = colorDiv > 55 && edgeDensity < 0.13 && stdDev < 72;
      const isTextHeavy    = edgeDensity > 0.16 && stdDev > 55;

      let imageType = 'generico';
      if      (isTravelScenic) imageType = 'panoramico/landmark';
      else if (isTextHeavy)    imageType = 'insegna/cartello';
      else                     imageType = 'facciata/edificio';

      resolve({ isTravelScenic, isTextHeavy, imageType, edgeDensity, stdDev, colorDiv });
    };
    img.src = dataUrl;
  });
}

/* ──────────────────────────────────────────────────────────
   GENERAZIONE QUERY CANDIDATE
   Strategia:
     - Landmark forti → query con nome landmark
     - OCR pulito → query combinata
     - Fallback → solo OCR
────────────────────────────────────────────────────────── */
function buildQueryCandidates(landmarks, cleanedWords, preAnalysis) {
  const queries = [];

  // Query 1: landmark con confidenza > 0.5
  const strongLandmarks = landmarks.filter(lm => lm.score >= 0.5);
  if (strongLandmarks.length > 0) {
    queries.push(strongLandmarks[0].name);
    // Combina landmark + parole OCR utili
    if (cleanedWords.length >= 2) {
      queries.push(`${strongLandmarks[0].name} ${cleanedWords.slice(0,3).join(' ')}`);
    }
  }

  // Query 2: landmark deboli + OCR
  const weakLandmarks = landmarks.filter(lm => lm.score > 0 && lm.score < 0.5);
  if (weakLandmarks.length > 0 && cleanedWords.length >= 2) {
    queries.push(`${weakLandmarks[0].name} ${cleanedWords[0]}`);
  }

  // Query 3: solo OCR
  if (cleanedWords.length >= 2) {
    queries.push(cleanedWords.slice(0, 6).join(' '));
  }
  if (cleanedWords.length >= 4) {
    queries.push(cleanedWords.slice(0, 4).join(' '));
  }

  // Deduplication e limite
  const seen = new Set();
  return queries
    .map(q => q.trim())
    .filter(q => q.length >= 4 && !seen.has(q) && seen.add(q))
    .slice(0, 5);
}

/* ──────────────────────────────────────────────────────────
   RANKING CANDIDATI
   Fattori:
     - Match con landmark (peso 40)
     - Posizione nella query di origine (peso 20)
     - Qualità del candidato Places (rating/types) (peso 20)
     - Coerenza con OCR (peso 20)
────────────────────────────────────────────────────────── */
function rankCandidates(candidates, landmarks, cleanedWords) {
  const LANDMARK_NAMES = landmarks.map(lm => lm.name.toLowerCase());
  const OCR_WORDS      = cleanedWords.map(w => w.toLowerCase());

  const scored = candidates.map(c => {
    let score = 0;
    let reasons = [];
    const nameLower = c.name.toLowerCase();
    const addrLower = (c.address || '').toLowerCase();

    // ── Match landmark (40 punti max) ──
    const lmMatch = landmarks.find(lm =>
      nameLower.includes(lm.name.toLowerCase()) ||
      lm.name.toLowerCase().includes(nameLower.split(' ')[0])
    );
    if (lmMatch) {
      const lmPts = Math.round(lmMatch.score * 40);
      score += lmPts;
      reasons.push(`Match landmark "${lmMatch.name}" (confidenza ${Math.round(lmMatch.score*100)}%)`);
    }

    // ── Posizione query (20 punti max) ──
    // queryIndex 0 = query più forte (landmark forte)
    const queryBonus = Math.max(0, 20 - c.queryIndex * 7 - c.queryRank * 3);
    score += queryBonus;
    if (queryBonus > 10) reasons.push(`Alta posizione nella query (rank ${c.queryIndex+1})`);

    // ── Coerenza OCR con nome/indirizzo (20 punti max) ──
    let ocrMatches = 0;
    for (const word of OCR_WORDS) {
      if (word.length < 4) continue;
      if (nameLower.includes(word) || addrLower.includes(word)) ocrMatches++;
    }
    const ocrPts = Math.min(20, ocrMatches * 6);
    score += ocrPts;
    if (ocrMatches > 0) reasons.push(`${ocrMatches} parole OCR coincidono con nome/indirizzo`);

    // ── Qualità Places (20 punti max) ──
    if (c.rating) {
      const ratingPts = Math.round((c.rating / 5) * 10);
      score += ratingPts;
      if (c.rating >= 4) reasons.push(`Rating elevato su Google Maps (${c.rating}/5)`);
    }
    // Bonus tipo luogo utile
    const USEFUL_TYPES = ['tourist_attraction','museum','church','establishment','hotel','restaurant','point_of_interest'];
    if (c.types?.some(t => USEFUL_TYPES.includes(t))) {
      score += 8;
      reasons.push('Categoria luogo coerente (attraction/hotel/museo/…)');
    }

    if (reasons.length === 0) reasons.push('Trovato tramite corrispondenza testuale Places API');

    return { ...c, finalScore: Math.min(100, score), reasons };
  });

  return scored.sort((a, b) => b.finalScore - a.finalScore).slice(0, 3);
}

/* ──────────────────────────────────────────────────────────
   SCORE AFFIDABILITÀ FINALE (0-100)
────────────────────────────────────────────────────────── */
function computeFinalScore(ranked, landmarks, cleanedWords) {
  const best = ranked[0];

  // S1: landmark presenti e forti
  const lmScore = landmarks.length > 0
    ? Math.min(35, Math.round(landmarks[0].score * 35))
    : 0;

  // S2: qualità OCR
  const ocrScore = Math.min(25, cleanedWords.length * 4);

  // S3: score candidato migliore (normalizzato su 40)
  const candScore = best ? Math.round((best.finalScore / 100) * 40) : 0;

  const total = Math.min(100, lmScore + ocrScore + candScore);

  return {
    landmark: lmScore, ocr: ocrScore, candidate: candScore, total,
    verdict: total >= 65 ? 'Affidabile' : total >= 35 ? 'Debole' : 'Bassa confidenza',
    verdictColor: total >= 65 ? '#47FFAA' : total >= 35 ? '#FF9B30' : '#FF5C4A',
  };
}

/* ──────────────────────────────────────────────────────────
   RENDER CANDIDATI
────────────────────────────────────────────────────────── */
function renderCandidates(ranked) {
  dom.candidatesList.innerHTML = ranked.map((c, i) => `
    <div class="candidate ${i === 0 ? 'best' : ''}">
      <div class="candidate-rank">${i+1}</div>
      <div class="candidate-body">
        <div class="candidate-name">${escHtml(c.name)}</div>
        <div class="candidate-addr">${escHtml(c.address)}</div>
        ${c.reasons.length ? `<div class="candidate-reason">${escHtml(c.reasons[0])}</div>` : ''}
        <div class="candidate-meta">
          ${(c.types||[]).slice(0,3).map(t => `<span class="meta-tag">${t.replace(/_/g,' ')}</span>`).join('')}
          ${c.rating ? `<span class="meta-tag">★ ${c.rating}</span>` : ''}
          <span class="meta-tag">score ${c.finalScore}</span>
        </div>
      </div>
    </div>
  `).join('');
  dom.cardResults.classList.remove('hidden');
}

/* ──────────────────────────────────────────────────────────
   RENDER SCORE
────────────────────────────────────────────────────────── */
function renderScore(s, landmarks, cleanedWords) {
  const blocks = [
    { label: 'Landmark',   value: s.landmark,  max: 35,  color: '#D4FF47' },
    { label: 'OCR',        value: s.ocr,        max: 25,  color: '#47AAFF' },
    { label: 'Candidato',  value: s.candidate,  max: 40,  color: '#47FFAA' },
  ];
  dom.scoreRow.innerHTML = blocks.map(b => `
    <div class="score-block">
      <div class="sb-label">${b.label}</div>
      <div class="sb-value" style="color:${b.color}">${b.value}<small style="font-size:.7rem;color:var(--muted)">/${b.max}</small></div>
      <div class="sb-bar"><div class="sb-fill" style="width:${(b.value/b.max*100).toFixed(0)}%;background:${b.color}"></div></div>
    </div>
  `).join('') + `
    <div class="score-block" style="flex:1;min-width:120px">
      <div class="sb-label">Totale</div>
      <div class="sb-value" style="color:${s.verdictColor}">${s.total}<small style="font-size:.7rem;color:var(--muted)">/100</small></div>
      <div style="margin-top:6px;font-size:.75rem;color:${s.verdictColor};font-weight:600">${s.verdict}</div>
    </div>
  `;
  dom.cardScore.classList.remove('hidden');
}

/* ──────────────────────────────────────────────────────────
   RENDER MAPPA
────────────────────────────────────────────────────────── */
function renderMap(ranked) {
  dom.cardMap.classList.remove('hidden');

  const best = ranked[0];
  if (!best?.lat || !best?.lng) {
    dom.mapContainer.innerHTML = '<p style="padding:20px;color:var(--muted);font-size:.85rem">Coordinate non disponibili per questo candidato.</p>';
    renderMapButtons(ranked);
    return;
  }

  if (typeof google === 'undefined' || !google.maps) {
    dom.mapContainer.innerHTML = `
      <div style="padding:20px;text-align:center;color:var(--muted)">
        <p style="margin-bottom:6px">Mappa non disponibile.</p>
        <p style="font-size:.75rem">Configura GOOGLE_MAPS_API_KEY nel file .env</p>
      </div>`;
    renderMapButtons(ranked);
    return;
  }

  const center = { lat: best.lat, lng: best.lng };
  const map = new google.maps.Map(dom.mapContainer, {
    center, zoom: 15,
    styles: DARK_MAP_STYLE,
    mapTypeControl: false,
    streetViewControl: false,
    fullscreenControl: false,
  });

  // Marker per ogni candidato
  ranked.forEach((c, i) => {
    if (!c.lat || !c.lng) return;
    new google.maps.Marker({
      position: { lat: c.lat, lng: c.lng },
      map,
      title: c.name,
      label: {
        text: String(i+1),
        color: i === 0 ? '#0E0E0D' : '#E6E2D9',
        fontWeight: 'bold',
        fontSize: '13px',
      },
      icon: {
        path: google.maps.SymbolPath.CIRCLE,
        scale: 18,
        fillColor:   i === 0 ? '#D4FF47' : '#2A2A27',
        fillOpacity: 1,
        strokeColor: i === 0 ? '#D4FF47' : '#747068',
        strokeWeight: 2,
      },
    });
  });

  state.mapInstance = map;
  renderMapButtons(ranked);
}

function renderMapButtons(ranked) {
  const best = ranked[0];
  if (!best) return;
  const mapsUrl = best.lat && best.lng
    ? `https://www.google.com/maps/search/?api=1&query=${best.lat},${best.lng}&query_place_id=${best.id || ''}`
    : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(best.name)}`;

  dom.mapBtns.innerHTML = `
    <a href="${mapsUrl}" target="_blank" rel="noopener" class="btn-maps">
      🗺 Apri in Google Maps
    </a>
  `;
}

/* Google Maps dark style */
const DARK_MAP_STYLE = [
  { elementType: 'geometry',           stylers: [{ color: '#1a1a18' }] },
  { elementType: 'labels.text.fill',   stylers: [{ color: '#747068' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#0e0e0d' }] },
  { featureType: 'road',               elementType: 'geometry',         stylers: [{ color: '#2a2a27' }] },
  { featureType: 'road',               elementType: 'geometry.stroke',  stylers: [{ color: '#202020' }] },
  { featureType: 'road.highway',       elementType: 'geometry',         stylers: [{ color: '#353430' }] },
  { featureType: 'water',              elementType: 'geometry',         stylers: [{ color: '#0d1117' }] },
  { featureType: 'poi',                elementType: 'geometry',         stylers: [{ color: '#181816' }] },
  { featureType: 'transit',            elementType: 'geometry',         stylers: [{ color: '#2a2a27' }] },
  { featureType: 'administrative',     elementType: 'geometry.stroke',  stylers: [{ color: '#353430' }] },
  { featureType: 'landscape',          elementType: 'geometry',         stylers: [{ color: '#16161A' }] },
];

/* ──────────────────────────────────────────────────────────
   NO RESULT
────────────────────────────────────────────────────────── */
function showNoResult(title, desc) {
  dom.noResultTitle.textContent = title;
  dom.noResultDesc.textContent  = desc;
  dom.cardNoresult.classList.remove('hidden');
  dom.cardFeedback.classList.remove('hidden');
  dom.cardFeedback.querySelector('.card-label').textContent = 'Hai informazioni su questo luogo?';
}

/* ──────────────────────────────────────────────────────────
   FEEDBACK UTENTE
────────────────────────────────────────────────────────── */
function renderFeedback(ranked) {
  dom.cardFeedback.classList.remove('hidden');
  dom.feedbackSaved.classList.add('hidden');
  dom.correctionArea.classList.add('hidden');

  // Popola i candidati nella sezione correzione
  if (ranked.length > 1) {
    dom.correctionCands.innerHTML = `<p class="mini-label" style="margin-bottom:8px">...oppure scegli tra i candidati:</p>` +
      ranked.map((c, i) => `
        <div class="corr-candidate" data-name="${escHtml(c.name)}" data-idx="${i}">
          <span class="cc-num">${i+1}</span>
          <span>${escHtml(c.name)} — <small style="color:var(--muted)">${escHtml(c.address)}</small></span>
        </div>
      `).join('');
    dom.correctionCands.classList.remove('hidden');
    dom.correctionCands.querySelectorAll('.corr-candidate').forEach(el => {
      el.addEventListener('click', () => {
        dom.correctionInput.value = el.dataset.name;
      });
    });
  }
}

// Gestisci click bottoni feedback
document.querySelectorAll('.fbtn').forEach(btn => {
  btn.addEventListener('click', async () => {
    document.querySelectorAll('.fbtn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    const verdict = btn.dataset.verdict;
    state.currentVerdict = verdict;

    if (verdict === 'wrong') {
      dom.correctionArea.classList.remove('hidden');
    } else {
      dom.correctionArea.classList.add('hidden');
      // Salva immediatamente se non è "no"
      await saveFeedback(verdict, null);
    }
  });
});

dom.btnSaveCorrection.addEventListener('click', async () => {
  const place = dom.correctionInput.value.trim();
  await saveFeedback(state.currentVerdict || 'wrong', place);
});

async function saveFeedback(verdict, correctedPlace) {
  const top = state.candidates[0] || null;
  try {
    await fetch('/api/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        verdict, correctedPlace,
        topCandidate: top ? { name: top.name, address: top.address, score: top.finalScore } : null,
        sessionId: state.sessionId,
        imageHash: null, // in V4 si può calcolare un hash dell'immagine
      }),
    });
    dom.feedbackSaved.classList.remove('hidden');
    dom.correctionArea.classList.add('hidden');
  } catch (err) {
    console.error('[Feedback save error]', err);
  }
}

/* ──────────────────────────────────────────────────────────
   UTILITÀ
────────────────────────────────────────────────────────── */
function setStep(domKey, state, msg) {
  const el = dom[domKey];
  if (!el) return;
  el.className = `pstep ${state}`;
  el.querySelector('.pstep-msg').textContent = msg;
}

function escHtml(str) {
  if (!str) return '';
  return str.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

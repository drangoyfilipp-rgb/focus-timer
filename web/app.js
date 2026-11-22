(() => {
  'use strict';
  const M = window.EdgeModel;
  const { clamp, round1, LEVELS, pctToScale, scaleToPct } = M;
  const $ = (id) => document.getElementById(id);
  const randF = (a, b) => a + Math.random() * (b - a);

  /* =================== 1. ХРАНЕНИЕ =================== */
  const SETTINGS_KEY = 'edge_settings_v4';
  const PROFILE_KEY = 'edge_profile_v4';
  const STATS_KEY = 'edge_stats_v4';

  function defaultSettings() {
    return { runMode: 'infinite', difficulty: 'normal', warmth: 0, fullPaceControl: true, goalDry: false,
      dryPct: 106, dryAfter: 2, dryAdj: 0, reminderMin: 0, edgeTargetOverride: null, warmCeiling: 88, warmSteps: 'auto',
      scaleTraining: true, soundEnabled: true, voiceEnabled: true, vibrationEnabled: true };
  }
  function sanitizeSettings(r) {
    const d = defaultSettings();
    if (!r || typeof r !== 'object') return d;
    const bool = (v, def) => (typeof v === 'boolean' ? v : def);
    let dryPct = Number(r.dryPct);
    if (!Number.isFinite(dryPct) && Number.isFinite(Number(r.squeezeOffset))) {
      dryPct = ((8.7 + Number(r.squeezeOffset) - 1) / 7.8) * 100; // миграция v4 (8.8 = 100%)
    }
    const et = Number(r.edgeTargetOverride);
    const ws = r.warmSteps === 'auto' ? 'auto' : Number(r.warmSteps);
    return {
      runMode: r.runMode === 'calibration' ? 'calibration' : 'infinite',
      difficulty: LEVELS[r.difficulty] ? r.difficulty : d.difficulty,
      warmth: [0, 1, 2, 3].includes(Number(r.warmth)) ? Number(r.warmth) : 0,
      fullPaceControl: bool(r.fullPaceControl, d.fullPaceControl),
      goalDry: bool(r.goalDry, d.goalDry),
      // v5.4: «Сухой» — порог у точки невозврата (9.5), а не 8.4 как раньше
      dryPct: Number.isFinite(dryPct) && !(r.scaleV !== 3 && dryPct < 100) ? clamp(Math.round(dryPct), 95, 112) : d.dryPct,
      dryAfter: [1, 2, 3].includes(Number(r.dryAfter)) ? Number(r.dryAfter) : d.dryAfter,
      dryAdj: Number.isFinite(Number(r.dryAdj)) ? clamp(Math.round(Number(r.dryAdj)), -15, 15) : 0,
      reminderMin: [0, 15, 20, 30].includes(Number(r.reminderMin)) ? Number(r.reminderMin) : 0,
      edgeTargetOverride: r.edgeTargetOverride != null && Number.isInteger(et) && et >= 1 && et <= 10 ? et : null,
      // v5.2: «лестница» 7→4→8→5→9 — старый потолок по умолчанию 85% (7.8) поднимаем до 88% (8.0)
      warmCeiling: Number.isFinite(Number(r.warmCeiling)) ? clamp(Math.round(!(r.scaleV >= 2) && Number(r.warmCeiling) === 85 ? 88 : Number(r.warmCeiling)), 65, 92) : d.warmCeiling,
      scaleV: 3,
      warmSteps: ws === 'auto' || (Number.isInteger(ws) && ws >= 0 && ws <= 4) ? ws : 'auto',
      scaleTraining: bool(r.scaleTraining, d.scaleTraining),
      soundEnabled: bool(r.soundEnabled, true), voiceEnabled: bool(r.voiceEnabled, true), vibrationEnabled: bool(r.vibrationEnabled, true),
    };
  }
  function defaultStats() { return { totalPracticeSec: 0, totalEdges: 0, totalDryCatches: 0, bestSessionSec: 0, kegels: 0, history: [] }; }
  function sanitizeStats(r) {
    const d = defaultStats();
    if (!r || typeof r !== 'object') return d;
    const n = (v) => (Number.isFinite(Number(v)) ? Math.max(0, Number(v)) : 0);
    return {
      totalPracticeSec: n(r.totalPracticeSec), totalEdges: Math.floor(n(r.totalEdges)),
      totalDryCatches: Math.floor(n(r.totalDryCatches)), bestSessionSec: Math.floor(n(r.bestSessionSec)), kegels: Math.floor(n(r.kegels)),
      history: Array.isArray(r.history) ? r.history.filter((h) => h && typeof h === 'object').slice(-40) : [],
    };
  }
  const load = (key, fn, def) => { try { const raw = localStorage.getItem(key); return raw ? fn(JSON.parse(raw)) : def(); } catch { return def(); } };
  const save = (key, v) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch {} };

  let settings = load(SETTINGS_KEY, sanitizeSettings, defaultSettings);
  let profile = load(PROFILE_KEY, M.sanitizeProfile, M.newProfile);
  let stats = load(STATS_KEY, sanitizeStats, defaultStats);
  const saveSettings = () => save(SETTINGS_KEY, settings);
  const saveProfile = () => save(PROFILE_KEY, profile);
  const saveStats = () => save(STATS_KEY, stats);
  try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch {}

  /* =================== 2. ЗВУК, ГОЛОС, ВИБРО =================== */
  const canVibrate = typeof navigator.vibrate === 'function';
  const canSpeak = 'speechSynthesis' in window;
  let audioCtx = null, ruVoice = null;
  function unlockAudio() {
    try {
      const C = window.AudioContext || window.webkitAudioContext;
      if (!C) return;
      if (!audioCtx) audioCtx = new C();
      if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    } catch {}
  }
  function pickVoice() {
    if (!canSpeak) return;
    const vs = speechSynthesis.getVoices();
    ruVoice = vs.find((v) => /^ru/i.test(v.lang) && /google|milena|yuri|premium|enhanced/i.test(v.name)) || vs.find((v) => /^ru/i.test(v.lang)) || null;
  }
  if (canSpeak) { pickVoice(); speechSynthesis.onvoiceschanged = pickVoice; }
  function vibrate(p) {
    if (!settings.vibrationEnabled) return;
    if (window.AndroidBridge) { try { window.AndroidBridge.vibrate(JSON.stringify([].concat(p))); } catch {} return; }
    if (canVibrate) try { navigator.vibrate(p); } catch {}
  }
  function tone(freq, at, dur, vol, type = 'sine') {
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.type = type; o.frequency.setValueAtTime(freq, at);
    g.gain.setValueAtTime(vol, at); g.gain.exponentialRampToValueAtTime(0.001, at + dur);
    o.connect(g); g.connect(audioCtx.destination); o.start(at); o.stop(at + dur + 0.01);
  }
  function tick(accent, hot) {
    vibrate(hot ? 40 : accent ? 24 : 12);
    if (!settings.soundEnabled || !audioCtx) return;
    try { const t = audioCtx.currentTime; tone(hot ? 640 : accent ? 520 : 400, t, 0.06, hot ? 0.24 : accent ? 0.2 : 0.12, hot ? 'triangle' : 'sine'); } catch {}
  }
  const CUES = { go: [360, 520], stop: [560, 320], dozhim: [480, 640, 760], dry: [660, 880, 740], reminder: [587, 659], check: [700, 880], ok: [520, 780] };
  const VIBS = { go: [60, 40, 60], stop: [120, 60, 120, 60, 180], dozhim: [55, 45, 55, 45, 90], dry: [200, 70, 200], reminder: [90, 50, 90], check: [30, 40, 30], ok: [30] };
  const FLASH = { go: '#2dd4bf', stop: '#60a5fa', dozhim: '#f43f5e', dry: '#e879f9', check: '#a78bfa', reminder: '#fbbf24' };
  function flash(kind) {
    const f = document.getElementById('flash'); if (!f || !FLASH[kind]) return;
    f.style.background = FLASH[kind]; f.classList.add('on');
    requestAnimationFrame(() => requestAnimationFrame(() => f.classList.remove('on')));
  }
  function cue(kind) {
    vibrate(VIBS[kind] || 40);
    if (!settings.soundEnabled && !app.stealth) flash(kind); // без звука — вспышка экрана
    if (!settings.soundEnabled || !audioCtx) return;
    try { const t = audioCtx.currentTime; (CUES[kind] || [440]).forEach((f, i) => tone(f, t + i * 0.11, 0.16, 0.22, kind === 'stop' ? 'triangle' : 'sine')); } catch {}
  }
  const NATIVE = window.AndroidBridge || null; // APK: озвучка и вибро через Android
  function speak(text) {
    if (!settings.voiceEnabled || app.stealth) return;
    if (NATIVE) { try { NATIVE.speak(text); } catch {} return; }
    if (!canSpeak) return;
    try {
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'ru-RU'; if (ruVoice) u.voice = ruVoice; u.rate = 1.05; u.pitch = 0.96;
      speechSynthesis.speak(u);
    } catch {}
  }
  const hush = () => { try { if (NATIVE) NATIVE.stop(); else if (canSpeak) speechSynthesis.cancel(); } catch {} };

  /* =================== 3. СОСТОЯНИЕ =================== */
  const app = {
    screen: 'start', stealth: false, paused: false, sheet: null,
    isCal: false, calTarget: 4, game: null,
    phase: 'go', stage: 'warm', activeSec: 0, lastSavedSec: 0, phaseStart: 0, phaseTarget: null, lastTick: 0,
    pct: 5, cycleStartPct: 5, coolFrom: 5, coolStart: 0, coolFloor: 20, dozhimAt: null,
    warmPeaks: [], warmDone: 0, cycle: null, cycles: [], timeline: [], feelMarks: [], lastSample: -1,
    baseBpm: 94, bpm: 94, beat: 0, burstLeft: 0, burstTimer: 14, slowNext: false,
    fpAt: null, fpShown: false, fpOpenAt: null, readyBuffer: false, restWasEdge: false,
    nearConfirmUntil: 0, dryFired: false, dryCatches: 0, reminderFired: false, milestone: false, wakeLock: null, toastT: null,
  };

  let dragV = null; // значение ползунка, пока его тянут

  /* =================== 4. ВСПОМОГАТЕЛЬНОЕ =================== */
  const mmss = (s) => { s = Math.max(0, Math.floor(s)); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
  const practiceHM = (s) => { const m = Math.floor(s / 60), h = Math.floor(m / 60); return h ? `${h} ч ${m % 60} м` : `${m} мин`; };
  const fmtSec = (s) => (s >= 90 ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}` : `${Math.round(s)}с`);
  const plural = (n, a, b, c) => { const m10 = n % 10, m100 = n % 100; return m10 === 1 && m100 !== 11 ? a : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? b : c; };
  const level = () => LEVELS[app.game ? app.game.level : settings.difficulty];
  const edgeTarget = () => settings.edgeTargetOverride ?? LEVELS[settings.difficulty].edges;
  const startPctByWarmth = [5, 30, 55, 85];
  function stepsCount(warmth) {
    if (settings.warmSteps !== 'auto') return settings.warmSteps;
    return [2, 2, 1, 1][warmth];
  }
  const sc = (p) => pctToScale(p).toFixed(1);           // % модели → балл шкалы
  const scErr = (maePct) => `±${(maePct * 0.08).toFixed(1)}`; // ошибка в баллах
  const SCALE_WORD = ['', 'спокойно', 'интерес', 'первое тепло', 'комфортно', 'нарастает', 'сильно', 'очень сильно', 'подход', 'край', 'оргазм'];
  const scaleWord = (p) => SCALE_WORD[clamp(Math.floor(pctToScale(p) + 1e-6), 1, 10)];
  const dryLearned = () => M.dryThreshold(profile.dryLog, settings.dryPct);
  const dryLimit = () => clamp(dryLearned().pct + settings.dryAdj, 92, 115);
  function setDryLimit(p) { // ручная граница: сдвиг поверх выученной
    settings.dryAdj = clamp(Math.round(p - dryLearned().pct), -15, 15); saveSettings();
    if (app.screen === 'game') { drawMarks(app.markTarget ?? null, app.markCeil ?? null); render(); }
  }
  function zoneColor(p) { return p >= 100 ? '#f43f5e' : p >= 87.5 ? '#fb923c' : p >= 62.5 ? '#fbbf24' : '#2dd4bf'; }
  function caption(p) {
    const v = pctToScale(p);
    if (v < 4) return '1–3: тепло и интерес. Дыхание глубокое, таз мягкий.';
    if (v < 6) return '4–5: возбуждение растёт ровно. Держи ритм, живот расслаблен.';
    if (v < 7.5) return '6–7: сильно, но полный контроль. Можно остановиться в любой момент.';
    if (v < 8.5) return '8: подход. Мышцы таза начинают напрягаться — жми «Близко».';
    if (v < 9.3) return '9: край. Ещё пара движений — и не удержишь. «На краю» — сразу стоп.';
    return '10 — оргазм. Сюда не идём.';
  }
  function toast(msg, ms = 2600, err = false) {
    const t = $('toast');
    clearTimeout(app.toastT);
    t.textContent = msg; t.classList.toggle('err', err); t.classList.add('show');
    app.toastT = setTimeout(() => t.classList.remove('show'), ms);
  }
  function flushPractice() {
    const d = app.activeSec - app.lastSavedSec;
    if (d > 0.2) { stats.totalPracticeSec += d; app.lastSavedSec = app.activeSec; saveStats(); }
  }

  /* =================== 5. ДУГА-ШКАЛА =================== */
  const CX = 150, CY = 140, R = 112, A0 = 150, SWEEP = 240;
  const PMAX = 112.5; // 10/10
  const ang = (p) => ((A0 + (SWEEP * clamp(p, 0, PMAX)) / PMAX) * Math.PI) / 180;
  const pt = (p, r = R) => [CX + r * Math.cos(ang(p)), CY + r * Math.sin(ang(p))];
  function arcPath(p0, p1, r = R) {
    const [x0, y0] = pt(p0, r), [x1, y1] = pt(p1, r);
    const large = (SWEEP * (p1 - p0)) / PMAX > 180 ? 1 : 0;
    return `M${x0.toFixed(1)} ${y0.toFixed(1)} A${r} ${r} 0 ${large} 1 ${x1.toFixed(1)} ${y1.toFixed(1)}`;
  }
  function buildGauge() {
    const ns = 'http://www.w3.org/2000/svg';
    const gz = $('gz');
    gz.textContent = '';
    const track = document.createElementNS(ns, 'path');
    track.setAttribute('d', arcPath(0, PMAX)); track.setAttribute('stroke', '#1c2130'); track.setAttribute('stroke-width', '16');
    track.setAttribute('fill', 'none'); track.setAttribute('stroke-linecap', 'round'); gz.appendChild(track);
    [[0, 62.5, '#2dd4bf'], [62.5, 87.5, '#fbbf24'], [87.5, 100, '#fb923c'], [100, PMAX, '#f43f5e']].forEach(([a, b, c]) => {
      const z = document.createElementNS(ns, 'path');
      z.setAttribute('d', arcPath(a + 0.6, b - 0.6, R + 15)); z.setAttribute('stroke', c); z.setAttribute('stroke-opacity', '.55');
      z.setAttribute('stroke-width', '3'); z.setAttribute('fill', 'none'); gz.appendChild(z);
    });
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].forEach((v) => {
      const p = scaleToPct(v);
      const [x, y] = pt(p, R - 24);
      const t = document.createElementNS(ns, 'text');
      t.setAttribute('x', x.toFixed(1)); t.setAttribute('y', (y + 4).toFixed(1)); t.setAttribute('text-anchor', 'middle');
      t.setAttribute('fill', v >= 9 ? '#f87171' : '#5b6377'); t.setAttribute('font-size', '10'); t.setAttribute('font-weight', '700');
      t.textContent = String(v); gz.appendChild(t);
    });
  }
  function drawMarks(target, ceiling) {
    app.markTarget = target; app.markCeil = ceiling;
    const ns = 'http://www.w3.org/2000/svg';
    const g = $('g-marks'); g.textContent = '';
    const mark = (p, color, label, dash) => {
      const [x0, y0] = pt(p, R - 11), [x1, y1] = pt(p, R + 19);
      const l = document.createElementNS(ns, 'line');
      l.setAttribute('x1', x0); l.setAttribute('y1', y0); l.setAttribute('x2', x1); l.setAttribute('y2', y1);
      l.setAttribute('stroke', color); l.setAttribute('stroke-width', '2.5'); l.setAttribute('stroke-linecap', 'round');
      if (dash) l.setAttribute('stroke-dasharray', '3 3');
      g.appendChild(l);
      if (label) {
        const [tx, ty] = pt(p, R + 30);
        const t = document.createElementNS(ns, 'text');
        t.setAttribute('x', tx); t.setAttribute('y', ty + 3); t.setAttribute('text-anchor', 'middle');
        t.setAttribute('fill', color); t.setAttribute('font-size', '9.5'); t.setAttribute('font-weight', '800');
        t.textContent = label; g.appendChild(t);
      }
    };
    if (ceiling != null) mark(ceiling, '#fbbf24', sc(ceiling), true);
    if (target != null && target !== ceiling) mark(target, '#ffffff', `цель ${sc(target)}`);
    if (app.phase === 'stop' && app.valley != null) mark(app.valley, '#60a5fa', `до ${sc(app.valley)}`);
    if (settings.goalDry && !app.isCal && app.stage !== 'warm') mark(dryLimit(), '#e879f9', `сухой ${sc(dryLimit())}`, !app.dryTry);
  }

  /* =================== 6. МЕТРОНОМ, WAKE LOCK =================== */
  let metroT = null;
  function stopMetro() { clearTimeout(metroT); metroT = null; $('g-beat').classList.remove('on'); }
  function metroActive() {
    return app.screen === 'game' && !app.paused && !app.stealth && !app.isCal &&
      ((app.phase === 'go' && settings.fullPaceControl) || app.phase === 'dozhim');
  }
  function scheduleBeat() {
    stopMetro();
    if (!metroActive()) return;
    const hot = app.phase === 'dozhim';
    const bpm = hot ? app.bpm + 24 : app.bpm;
    const ms = clamp(Math.round(60000 / bpm), 240, 1500);
    metroT = setTimeout(() => {
      if (!metroActive()) return;
      app.beat++;
      const b = $('g-beat');
      b.classList.add('on'); b.classList.toggle('hot', hot);
      const appEl = $('app');
      appEl.classList.toggle('silent-beat', !settings.soundEnabled);
      appEl.classList.add('beat-on');
      tick(app.beat % 4 === 1, hot);
      setTimeout(() => { b.classList.remove('on'); appEl.classList.remove('beat-on'); }, Math.min(110, ms * 0.4));
      scheduleBeat();
    }, ms);
  }
  async function syncWake() {
    const need = app.screen === 'game' && !app.paused && !app.stealth;
    try {
      if (need && 'wakeLock' in navigator && !app.wakeLock) {
        app.wakeLock = await navigator.wakeLock.request('screen');
        app.wakeLock.addEventListener('release', () => { app.wakeLock = null; });
      } else if (!need && app.wakeLock) { await app.wakeLock.release(); app.wakeLock = null; }
    } catch {}
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') { syncWake(); app.lastTick = performance.now(); }
  });

  /* =================== 7. ПЛАН ПОДХОДА =================== */
  // Цель и «страховка» текущего подхода
  function cycleSpec() {
    if (app.stage === 'warm') return { target: app.cycle.target, guard: M.WARM_GUARD_PCT, q: M.WARM_GUARD_Q };
    if (app.stage === 'edge') return { target: level().edgePeak, guard: 100, q: level().safeQ };
    return null; // калибровка: без отсечки
  }
  function plannedDuration() {
    const spec = cycleSpec();
    if (!spec) return null;
    const g = app.game;
    return M.planDuration({ targetPct: spec.target, guardPct: spec.guard, s: app.cycleStartPct,
      tMed: g.tMed(), tSafe: g.tQuant(spec.q), k: profile.curveK, minSec: 6 });
  }
  // Пересчёт после нового ощущения: продлить, укоротить или закончить прямо сейчас
  function replan() {
    if (app.isCal || app.dryTry || !app.game.inGo) return;
    const e = app.activeSec - app.phaseStart;
    const dur = plannedDuration();
    const ds = app.stage === 'edge' ? level().dozhimSec : 0;
    if (dur <= e + 0.5) {
      if (app.stage === 'edge' && ds > 0 && app.phase === 'go') { app.phaseTarget = e + ds; app.dozhimAt = e; }
      else { app.phaseTarget = e; }
      return;
    }
    app.phaseTarget = dur;
    app.dozhimAt = ds > 0 && app.stage === 'edge' ? Math.max(e, dur - ds) : null;
  }
  function shownPct(e) {
    let p = modelPct(e);
    if (app.isCal) p = Math.min(p, 99);
    if (app.stage === 'warm') p = Math.min(p, settings.warmCeiling + 2);
    return clamp(p, 0, app.dryTry ? 112 : 105);
  }
  function modelPct(e) {
    const g = app.game;
    return M.pctAt(e, g.tMed(), app.cycleStartPct, profile.curveK);
  }

  /* =================== 8. ФАЗЫ =================== */
  function setCmd(t, s) { $('g-cmd').textContent = t; $('g-sub').textContent = s || ''; }
  function setStateClass() {
    const a = $('app');
    a.classList.remove('state-go', 'state-stop', 'state-dozhim', 'state-dry', 'state-warm', 'state-drytry');
    if (app.screen !== 'game') return;
    a.classList.add(app.phase === 'go' && app.stage === 'warm' ? 'state-warm' : app.phase === 'go' && app.dryTry ? 'state-drytry'
      : app.phase === 'dryrelax' || app.phase === 'dryask' ? 'state-stop' : `state-${app.phase}`);
  }
  function nextStage() {
    if (app.isCal) return { stage: 'cal' };
    while (app.warmDone < app.warmPeaks.length) {
      const t = app.warmPeaks[app.warmDone];
      if (app.pct < t - 3) return { stage: 'warm', target: t };
      app.warmDone++; // уже теплее этой ступени — пропускаем
    }
    return { stage: 'edge', target: level().edgePeak };
  }

  function beginGo() {
    const g = app.game;
    const st = nextStage();
    app.stage = st.stage;
    app.phase = 'go';
    app.valley = null; app.preCut = false;
    app.phaseStart = app.activeSec;
    app.cycleStartPct = app.pct;
    app.dryFired = false; app.readyBuffer = false; app.burstLeft = 0; app.burstTimer = randF(10, 16);
    g.startGo(app.activeSec, app.pct);
    app.cycle = { n: app.cycles.length + 1, stage: st.stage, target: st.target ?? null, startAt: app.activeSec,
      startPct: app.pct, peak: app.pct, planned: null, end: null, kind: null, feels: 0 };
    const dur = plannedDuration();
    app.phaseTarget = app.isCal ? null : dur;
    app.cycle.planned = dur;
    const ds = st.stage === 'edge' ? level().dozhimSec : 0;
    app.dozhimAt = ds > 0 && dur != null ? Math.max(3, dur - ds) : null;
    // попытка сухого: без отсечки по таймеру, ведёшь ты — «ЖМУ» на первом толчке
    app.dryTry = !app.isCal && settings.goalDry && st.stage === 'edge' && g.edge >= settings.dryAfter && !app.dryCleanDone;
    app.dryArmed = false;
    if (app.dryTry) { app.phaseTarget = null; app.dozhimAt = null; app.cycle.stage = 'drytry'; }

    // сверка шкалы: один раз за подход, в середине (в разогреве — обязательно, это и есть «понимание»)
    const ref = dur ?? g.tMed();
    app.fpShown = false;
    app.fpAt = settings.scaleTraining && ref > 14 && !app.dryTry ? ref * randF(0.45, 0.7) : null;

    // темп
    if (!app.isCal) {
      if (app.slowNext) { app.baseBpm = Math.max(58, app.baseBpm - 8); app.slowNext = false; }
      app.bpm = st.stage === 'warm' ? clamp(app.baseBpm - 14 + app.warmDone * 5, 56, 150)
        : clamp(app.baseBpm + Math.round(randF(-4, 6)), 58, 160);
    }

    if (st.stage === 'warm') {
      const i = app.warmDone + 1, n = app.warmPeaks.length;
      setCmd(`Разогрев ${i}/${n} · до ${sc(st.target)}`, `Дошёл до ${Math.round(pctToScale(st.target))} раньше — жми «Я на ${Math.round(pctToScale(st.target))}». До края не поведу.`);
      speak(`Разогрев, ступень ${i}`);
    } else if (app.dryTry) {
      setCmd('Попытка сухого', 'Иди к краю как обычно. Ближе к 9 скажу «готовь мышцу».');
      speak('Попытка сухого');
    } else if (st.stage === 'edge') {
      setCmd(`Подход к краю #${g.edge + 1}`, '«Близко» — на 8. «На краю» (9) — сразу стоп.');
      speak('Подход к краю');
    } else {
      setCmd(`Калибровка · цикл ${g.edge + 1} из ${app.calTarget}`, 'Без таймера. «Близко» на 8, «На краю» — на 9.');
      speak(`Калибровка, цикл ${g.edge + 1}`);
    }
    cue('go');
    drawMarks(app.dryTry ? null : st.target ?? null, st.stage === 'warm' ? settings.warmCeiling : null);
    render(); scheduleBeat();
  }

  function beginDozhim() {
    app.phase = 'dozhim';
    hideFeelPrompt();
    setCmd('Дожим! Держи грань', 'Пара секунд на пике — потом стоп. Край — жми кнопку.');
    cue('dozhim'); speak('Дожим');
    render(); scheduleBeat();
  }

  function beginStop(sec, title, sub, isEdgeRest) {
    stopMetro();
    app.phase = 'stop';
    app.phaseStart = app.activeSec;
    app.phaseTarget = app.isCal ? null : sec;
    app.readyBuffer = false;
    app.restWasEdge = Boolean(isEdgeRest);
    app.coolFrom = app.pct; app.coolStart = app.activeSec;
    app.rcDone = false; closeRestCheck(); app.restN = (app.restN || 0) + 1;
    hideFeelPrompt();
    setCmd(title || 'СТОП. Руки убрать', sub || 'Длинный выдох, расслабь живот и промежность.');
    cue('stop'); speak(title || 'Стоп');
    drawMarks(null, null);
    render();
  }

  function edgeRest() {
    const need = M.coolTimeTo(Math.max(app.pct, 90), app.coolFloor, app.valley, profile.recover);
    return clamp(Math.max(app.game.stopSeconds(), need), 10, 150);
  }
  function finishCycle(kind) {
    const c = app.cycle;
    if (!c) return;
    c.end = app.activeSec; c.kind = kind; c.peak = Math.max(c.peak, app.pct);
    app.cycles.push(c); app.cycle = null;
  }

  // Подход закончился по таймеру модели (края не было)
  function cutCycle() {
    const g = app.game;
    g.cutSilently(app.activeSec);
    const st = app.stage;
    finishCycle('cut');
    flushPractice();
    if (st === 'warm') {
      app.warmDone++;
      const last = app.warmDone >= app.warmPeaks.length;
      app.valley = M.valleyPct(app.cycles[app.cycles.length - 1].target ?? app.pct, false); // 7→4, 8→5 по ступени, а не по факту
      const rest = clamp(M.coolTimeTo(app.pct, app.coolFloor, app.valley, profile.recover), 8, 90);
      beginStop(rest, `Стоп. Отпусти до ${sc(app.valley)}`,
        last ? 'Разогрев готов. Дальше — подходы к краю.' : 'Выдохни. Следующая ступень на балл выше.', false);
    } else {
      g.edge++; stats.totalEdges++; saveStats(); milestone();
      app.valley = M.valleyPct(app.pct, true, g.edge - 1);
      beginStop(edgeRest(), `Стоп · подход #${g.edge}`, `Руки убрать, выдох. Отпусти до ${sc(app.valley)} — и «Готов».`, true);
    }
  }

  function pressEdge() {
    const g = app.game;
    if (!g || app.paused || (app.phase !== 'go' && app.phase !== 'dozhim')) return;
    const e = app.activeSec - app.phaseStart;
    const expected = g.tMed();
    app.pct = 100;
    g.pressEdge(app.activeSec);
    const wasWarm = app.stage === 'warm';
    finishCycle('edge');
    g.edge++; stats.totalEdges++; flushPractice(); saveStats();
    if (!app.isCal && e < expected * 0.85) app.slowNext = true;
    if (wasWarm) {
      app.warmDone = app.warmPeaks.length; // край уже был — разогрев закончен
      toast('Край пришёл в разогреве — модель ускорит прогноз', 3200);
    }
    milestone();
    if (app.isCal) {
      const last = g.edge >= app.calTarget;
      beginStop(null, last ? 'Последнее остывание' : `Стоп · замер ${g.edge}/${app.calTarget}`,
        last ? 'Остынь и жми «Готов» — сохраню всё.' : 'Убери руку, выдохни. Остыл — «Готов».', true);
    } else {
      app.valley = M.valleyPct(100, true, g.edge - 1);
      beginStop(edgeRest(), `Стоп · край #${g.edge}`, `Руки убрать, выдох. Отпусти до ${sc(app.valley)} — и «Готов».`, true);
    }
  }

  function pressNear() {
    const g = app.game;
    if (!g || app.paused || app.phase !== 'go' || !g.inGo) return;
    const e = app.activeSec - app.phaseStart;
    const before = shownPct(e);
    if (app.stage === 'warm') {
      // «лестница»: ты сам говоришь, что дошёл до ступени — фиксируем и отпускаем
      if (e < 3) return;
      const tgt = app.cycle && app.cycle.target != null ? app.cycle.target : settings.warmCeiling;
      app.nearConfirmUntil = 0;
      if (app.cycle) app.cycle.feels++;
      if (tgt > app.cycleStartPct + 3) g.applyFelt(e, tgt, 0.85, true);
      logFeel(before, tgt);
      app.pct = Math.max(before, Math.min(tgt, settings.warmCeiling + 2));
      vibrate(25);
      toast(Math.abs(before - tgt) < 4 ? `Ступень ${sc(tgt)} — в точку с моделью` : `Ступень ${sc(tgt)} · модель думала ${sc(before)} → учла`, 2600);
      cutCycle();
      return;
    }
    const early = e < 8 || before < 45;
    // случайное раннее нажатие: просим подтвердить вторым нажатием
    if (early && !(app.nearConfirmUntil > performance.now())) {
      app.nearConfirmUntil = performance.now() + 3000;
      vibrate(15); toast('Рано для «Близко». Нажми ещё раз, если правда близко', 2600);
      return;
    }
    app.nearConfirmUntil = 0;
    if (!g.markNear(app.activeSec)) return;
    g.applyFelt(e, M.NEAR_PCT, early ? 0.45 : 0.85);
    logFeel(before, M.NEAR_PCT);
    vibrate(25);
    if (early) toast('Учёл «Близко» мягко — оно было рано', 2400);
    else toast(`Близко · модель думала ${sc(before)} → прогноз уточнён`, 2400);
    replan(); render();
  }

  function armDry() {
    app.dryArmed = true;
    cue('dozhim'); speak('Готовь мышцу');
    setCmd('Медленнее. Мышца наготове', 'Вдох животом. Первый толчок или «вот-вот» — жми «ЖМУ» и сжимай изо всех сил.');
    if (settings.fullPaceControl) { app.bpm = Math.max(56, app.bpm - 18); scheduleBeat(); }
    render();
  }
  function pressSqueeze() {
    const g = app.game;
    if (!g || app.paused || app.phase !== 'go' || !app.dryTry) return;
    const e = app.activeSec - app.phaseStart;
    app.dryPressPct = Math.max(shownPct(e), 95);
    g.inGo = false; // это не «край» для модели времени — не пишем наблюдение
    stopMetro(); hideFeelPrompt();
    finishCycle('dry');
    g.edge++; stats.totalEdges++; flushPractice(); saveStats();
    app.phase = 'dry'; app.dryTry = false;
    app.phaseStart = app.activeSec; app.phaseTarget = 12;
    app.pct = Math.min(112, app.dryPressPct);
    setCmd('ЖМИ! Держи замок', 'Изо всех сил 12 секунд. Дыши коротко — не задерживай. Рукой не двигай.');
    cue('dry'); speak('Жми! Держи'); vibrate([400, 80, 400]);
    drawMarks(null, null); render();
  }
  function beginDryRelax() {
    app.phase = 'dryrelax'; app.phaseStart = app.activeSec; app.phaseTarget = 8;
    setCmd('Отпусти полностью', 'Длинный выдох, живот и таз мягкие — мышца должна «упасть».');
    cue('stop'); speak('Отпусти. Выдох');
    render();
  }
  function askDry() {
    app.phase = 'dryask';
    setCmd('Как прошло?', '');
    $('modal-dry').classList.remove('hidden');
    render();
  }
  function answerDry(r) {
    const g = app.game;
    $('modal-dry').classList.add('hidden');
    profile.dryLog.push({ p: round1(app.dryPressPct), r }); profile.dryLog = profile.dryLog.slice(-30); saveProfile();
    const lim = sc(dryLimit());
    if (r === 'clean') {
      app.dryCatches++; stats.totalDryCatches++; app.dryCleanDone = true; saveStats();
      toast(`Сухой засчитан. Граница ${lim}. Дальше обычные края — или заверши.`, 4200); speak('Отлично');
    } else if (r === 'leak') {
      toast(`Учёл: жми раньше — на «вот-вот», а не на толчке. Граница теперь ${lim}. Лучше завершить сессию.`, 5200);
    } else {
      toast(`Учёл: жми чуть позже, когда уже накатывает. Граница теперь ${lim}.`, 4200);
    }
    app.valley = M.valleyPct(100, true, g.edge - 1);
    beginStop(clamp(edgeRest() * 1.3, 20, 100), r === 'clean' ? 'Отдых после сухого' : 'Отдых', 'Дыши по кругу. Остыл — «Готов».', true);
  }

  function afterStop() {
    const g = app.game;
    if (app.isCal && g.edge >= app.calTarget) { endSession(true); return; }
    beginGo();
  }

  // «Остыл до N?» — спрашиваем, пока не выучили, как ты остываешь; потом раз в 4 паузы для проверки
  function needRestCheck() {
    return !app.isCal && app.valley != null && !app.readyBuffer && !app.rcDone && (profile.coolConf < 3 || app.restN % 4 === 0);
  }
  function openRestCheck() {
    app.rcOpen = true; app.rcOpenAt = performance.now();
    $('rc-h').textContent = `Остыл до ${Math.round(pctToScale(app.valley))}?`;
    $('rest-check').classList.remove('hidden');
    cue('check'); speak(`Остыл до ${Math.round(pctToScale(app.valley))}?`);
    clearInterval(app.rcTimer);
    app.rcTimer = setInterval(() => {
      const left = 1 - (performance.now() - app.rcOpenAt) / 9000;
      $('rc-timer').style.width = `${Math.max(0, left) * 100}%`;
      if (app.paused) app.rcOpenAt += 100; // на паузе не истекает
    }, 100);
  }
  function closeRestCheck() { app.rcOpen = false; clearInterval(app.rcTimer); $('rest-check').classList.add('hidden'); }
  function answerRest(ans) {
    if (!app.rcOpen || app.phase !== 'stop') return;
    const e = app.activeSec - app.phaseStart;
    const sinceCool = app.activeSec - app.coolStart;
    closeRestCheck();
    if (ans === 'no') {
      // горячее, чем думала модель: остываешь медленнее
      profile.recover = clamp(profile.recover * 1.2, 5, 600); profile.coolConf = 0;
      app.coolFrom = scaleToPct(pctToScale(app.valley) + 1); app.coolStart = app.activeSec; app.pct = app.coolFrom;
      app.phaseTarget = e + clamp(M.coolTimeTo(app.coolFrom, app.coolFloor, app.valley, profile.recover), 8, 45);
      saveProfile(); toast('Ок, ждём ещё — запомню, что ты остываешь дольше', 2600);
      render(); return;
    }
    if (ans === 'yes') M.learnCool(profile, app.coolFrom, app.valley, sinceCool, 0.35);
    else profile.recover = clamp(profile.recover * 0.8, 5, 600);
    profile.coolConf = Math.min(20, profile.coolConf + 1);
    app.rcDone = true; saveProfile();
    if (profile.coolConf === 3) toast('Понял, как ты остываешь — дальше паузы по модели, без вопросов', 3200);
    startReadyBuffer();
  }
  function startReadyBuffer() {
    app.readyBuffer = true;
    app.phaseTarget = app.activeSec - app.phaseStart + randF(1.5, 3);
    setCmd('Приготовься…', 'Старт через пару секунд.');
    vibrate(25); render();
  }
  function pressReady() {
    const g = app.game;
    if (!g || app.paused || app.phase !== 'stop' || app.readyBuffer) return;
    const rest = Math.max(1, app.activeSec - app.phaseStart);
    if (app.valley != null && !app.rcDone) {
      // сам сказал «Готов»: значит остыл до впадины за это время
      M.learnCool(profile, app.coolFrom, app.valley, app.activeSec - app.coolStart, app.rcOpen ? 0.35 : 0.25);
      profile.coolConf = Math.min(20, profile.coolConf + 1); saveProfile();
    } else if (app.restWasEdge && app.valley == null) g.pressReady(rest); // калибровка: как раньше
    closeRestCheck();
    flushPractice();
    if (app.isCal && g.edge >= app.calTarget) { endSession(true); return; }
    startReadyBuffer();
  }

  function milestone() {
    if (app.isCal || app.milestone || !app.game) return;
    if (app.game.edge >= edgeTarget()) {
      app.milestone = true;
      toast(`Ориентир ${edgeTarget()} подходов выполнен — продолжай или завершай`, 4200);
      speak('Ориентир выполнен');
    }
  }

  /* =================== 9. ОЩУЩЕНИЯ =================== */
  function logFeel(mPct, fPct) {
    profile.feelLog.push({ m: round1(mPct), f: round1(fPct) });
    if (profile.feelLog.length > 80) profile.feelLog.splice(0, profile.feelLog.length - 80);
    app.feelMarks.push({ t: app.activeSec, m: mPct, f: fPct });
    if (app.cycle) app.cycle.feels++;
    saveProfile();
  }
  // Игрок сказал «я на f%» — это данные для формулы
  function applyFeltReading(fPct, weight, source) {
    const g = app.game;
    if (!g) return;
    fPct = clamp(fPct, 0, 105);
    const isCheck = source === 'check';
    if ((app.phase === 'go' || app.phase === 'dozhim') && g.inGo) {
      const e = app.activeSec - app.phaseStart;
      const before = shownPct(e);
      if (isCheck) logFeel(before, fPct); else if (app.cycle) app.cycle.feels++;
      if (e < 2) { app.cycleStartPct = fPct; g.cycleStartPct = fPct; app.pct = fPct; render(); return; }
      // ниже старта подхода → остыл сильнее, двигаем старт; иначе — уточняем скорость (T)
      if (fPct < app.cycleStartPct + 3 && g.rebaseStart(e, fPct)) app.cycleStartPct = g.cycleStartPct;
      else g.applyFelt(e, fPct, weight, isCheck || g.feltInCycle === 0);
      app.pct = modelPct(e);
      if (app.stage === 'warm' && fPct >= settings.warmCeiling) {
        toast('Ты уже у потолка разогрева — стоп', 2400);
        cutCycle(); return;
      }
      if (app.stage === 'warm' && app.cycle && app.cycle.target != null && fPct >= app.cycle.target - 3) {
        toast(`Ступень ${sc(app.cycle.target)} есть — стоп`, 2400);
        cutCycle(); return;
      }
      if (app.phase === 'go') replan();
      const diff = Math.round(fPct - before);
      if (isCheck) toast(diff === 0 ? 'В точку с моделью' : `Модель ${sc(before)} · ты ${sc(fPct)} → ${diff > 0 ? 'укоротил' : 'продлил'} подход`, 2600);
    } else if (app.phase === 'stop') {
      app.pct = fPct; app.coolFrom = fPct; app.coolStart = app.activeSec; // остывание идёт от нового уровня
    } else {
      app.pct = fPct;
    }
    render();
  }

  let fpTimer = null;
  function showFeelPrompt() {
    app.fpShown = true; app.fpOpenAt = performance.now();
    $('feel-prompt').classList.remove('hidden');
    cue('check'); speak('Где ты сейчас?');
    clearInterval(fpTimer);
    fpTimer = setInterval(() => {
      const left = 1 - (performance.now() - app.fpOpenAt) / 7000;
      $('fp-timer').style.width = `${Math.max(0, left) * 100}%`;
      if (left <= 0 || app.paused) hideFeelPrompt();
    }, 100);
  }
  function hideFeelPrompt() { clearInterval(fpTimer); $('feel-prompt').classList.add('hidden'); }

  /* =================== 10. ЦИКЛ 100 мс =================== */
  let loopId = null;
  function startLoop() {
    clearInterval(loopId);
    app.lastTick = performance.now();
    loopId = setInterval(stepLoop, 100);
  }
  function stopLoop() { clearInterval(loopId); loopId = null; }

  function stepLoop() {
    const now = performance.now();
    let dt = (now - app.lastTick) / 1000; app.lastTick = now;
    if (!(dt > 0)) return; if (dt > 0.5) dt = 0.5;
    if (app.screen !== 'game' || app.paused || app.stealth || !app.game) return;
    app.activeSec += dt;
    const e = app.activeSec - app.phaseStart;

    if (!app.reminderFired && settings.reminderMin > 0 && app.activeSec >= settings.reminderMin * 60) {
      app.reminderFired = true; cue('reminder');
      toast(`Прошло ${settings.reminderMin} мин — прислушайся к телу`, 5000);
      speak(`Прошло ${settings.reminderMin} минут`);
    }

    if (app.phase === 'go' || app.phase === 'dozhim') {
      app.pct = shownPct(e); // в разогреве показ не выше потолка: подход режется раньше
      if (app.cycle) app.cycle.peak = Math.max(app.cycle.peak, app.pct);

      if (app.stage === 'edge' && !app.isCal && settings.difficulty === 'hard' && settings.fullPaceControl && app.phase === 'go') {
        if (app.burstLeft > 0) {
          app.burstLeft -= dt;
          if (app.burstLeft <= 0) { app.bpm = app.baseBpm; scheduleBeat(); }
        } else if ((app.burstTimer -= dt) <= 0 && (app.phaseTarget ?? 999) - e > 8) {
          app.burstLeft = randF(5, 7); app.burstTimer = randF(12, 18);
          app.bpm = clamp(app.baseBpm + randF(20, 32), 110, 175);
          setCmd('Ускорение! Держи контроль', 'Короткий рывок темпа — не переходи грань.');
          speak('Темп выше'); scheduleBeat();
        }
      }
      if (app.fpAt !== null && !app.fpShown && e >= app.fpAt && app.phase === 'go') showFeelPrompt();
      if (app.dryTry && app.phase === 'go' && !app.dryArmed && app.pct >= dryLimit() - 10) armDry();
      if (app.phase === 'go' && app.dozhimAt !== null && e >= app.dozhimAt) { beginDozhim(); return; }
      if (app.stage === 'warm' && app.phase === 'go' && !app.preCut && app.phaseTarget !== null && app.cycle && app.cycle.target != null
        && e >= app.phaseTarget - 7 && e > 6 && app.pct < app.cycle.target - 6 && $('feel-prompt').classList.contains('hidden')) {
        app.preCut = true; showFeelPrompt(); // модель режет раньше цели — спросим, где ты на самом деле
      }
      const holdCut = app.stage === 'warm' && app.preCut && !$('feel-prompt').classList.contains('hidden');
      if (app.phaseTarget !== null && e >= app.phaseTarget && !holdCut) { cutCycle(); return; }
    } else if (app.phase === 'stop') {
      app.pct = M.coolPct(app.coolFrom, app.coolFloor, app.activeSec - app.coolStart, profile.recover);
      if (app.phaseTarget !== null && e >= app.phaseTarget) {
        if (needRestCheck()) {
          if (!app.rcOpen) openRestCheck();
          else if (performance.now() - app.rcOpenAt > 9000) { closeRestCheck(); afterStop(); return; } // молчит — едем по модели
        } else { closeRestCheck(); afterStop(); return; }
      }
    } else if (app.phase === 'dry') {
      app.pct = Math.max(85, app.pct - 0.5 * dt);
      $('hold-bar').style.width = `${clamp(e / app.phaseTarget, 0, 1) * 100}%`;
      if (e >= app.phaseTarget) { beginDryRelax(); return; }
    } else if (app.phase === 'dryrelax') {
      app.pct = Math.max(60, app.pct - 2.5 * dt);
      if (e >= app.phaseTarget) { askDry(); return; }
    }

    const sec = Math.floor(app.activeSec);
    if (sec !== app.lastSample) {
      app.lastSample = sec;
      app.timeline.push({ t: app.activeSec, p: round1(app.pct), ph: app.phase === 'stop' ? 's' : app.stage === 'warm' ? 'w' : app.stage === 'cal' ? 'c' : 'e' });
    }
    render();
  }

  /* =================== 11. ОТРИСОВКА =================== */
  function render() {
    const g = app.game;
    if (!g || app.screen !== 'game') return;
    const e = Math.max(0, app.activeSec - app.phaseStart);
    const p = app.pct;
    $('g-time').textContent = mmss(app.activeSec);
    $('g-stage').textContent = app.isCal ? `Калибровка ${g.edge}/${app.calTarget}`
            : app.stage === 'warm' ? `Разогрев ${Math.min(app.warmDone + 1, app.warmPeaks.length)}/${app.warmPeaks.length}`
        : `Края ${g.edge}/${edgeTarget()}`;
    $('btn-pause').textContent = app.paused ? 'Дальше' : 'Пауза';
    $('btn-dry').classList.toggle('on', settings.goalDry);
    $('btn-dry').textContent = settings.goalDry ? `Сухой ${sc(dryLimit())}` : 'Сухой';
    $('dry-lim-val').textContent = sc(dryLimit());

    const arc = $('g-arc');
    arc.setAttribute('d', arcPath(0, Math.max(0.5, Math.min(PMAX, p))));
    arc.setAttribute('stroke', zoneColor(p));
    $('g-pct').innerHTML = `${sc(p)}<small>/10</small>`;
    $('g-scale').textContent = `${scaleWord(p)}${app.isCal || (app.phase === 'go' && g.feltInCycle === 0) ? ' · оценка' : ''}`;

    let timer = '';
    if ((app.phase === 'go' || app.phase === 'dozhim') && app.phaseTarget !== null) timer = `до стопа ${Math.ceil(app.phaseTarget - e)}с`;
    else if (app.phase === 'go' && app.isCal) timer = `замер ${mmss(e)}`;
    else if (app.phase === 'go' && app.dryTry) timer = `сам · ${mmss(e)}`;
    else if (app.phase === 'stop') timer = app.rcOpen ? `отдых ${mmss(e)} · жду ответ` : app.phaseTarget !== null ? `отдых ${Math.max(0, Math.ceil(app.phaseTarget - e))}с` : `отдых ${mmss(e)}`;
    else if (app.phase === 'dry') timer = `держи ${Math.max(0, Math.ceil(app.phaseTarget - e))}с`;
    else if (app.phase === 'dryrelax') timer = `отпусти ${Math.max(0, Math.ceil(app.phaseTarget - e))}с`;
    if (app.phase === 'go' && settings.fullPaceControl && !app.isCal) timer += ` · ${Math.round(app.bpm)} уд/мин`;
    $('g-timer').textContent = timer;

    const badge = app.phase === 'stop' ? (app.readyBuffer ? 'ПРИГОТОВЬСЯ' : 'ОТДЫХ')
      : app.phase === 'dozhim' ? 'ДОЖИМ' : app.phase === 'dry' ? 'ДЕРЖИ ЗАМОК' : app.phase === 'dryrelax' ? 'ОТПУСТИ' : app.phase === 'dryask' ? 'СУХОЙ'
        : app.isCal ? 'КАЛИБРОВКА' : app.stage === 'warm' ? 'РАЗОГРЕВ' : app.dryTry ? 'ПОПЫТКА СУХОГО' : 'ПОДХОД К КРАЮ';
    $('g-badge').textContent = app.paused ? 'ПАУЗА' : badge;
    setStateClass();

    $('dock-go').classList.toggle('hidden', app.phase !== 'go' || app.dryTry);
    $('dock-drytry').classList.toggle('hidden', app.phase !== 'go' || !app.dryTry);
    $('btn-squeeze-sub').textContent = app.dryArmed ? 'толчок / «вот-вот» — сразу сюда' : `порог ~${sc(dryLimit())}, пока рано`;
    // дыхание: вдох 4 — выдох 6 в паузах
    const showBr = (app.phase === 'stop' && !app.readyBuffer) || app.phase === 'dryrelax';
    const br = $('breath');
    if (showBr && br.classList.contains('hidden')) { app.brStart = performance.now(); br.classList.remove('hidden'); }
    else if (!showBr) br.classList.add('hidden');
    if (showBr) {
      const t = ((performance.now() - app.brStart) / 1000) % 10, inh = t < 4, ball = $('br-ball');
      if (inh !== ball.classList.contains('in')) ball.className = `br-ball ${inh ? 'in' : 'out'}`;
      $('br-word').textContent = inh ? `Вдох · ${Math.ceil(4 - t)}` : `Выдох · ${Math.ceil(10 - t)}`;
      $('br-hint').textContent = inh ? 'носом, живот вперёд, таз мягкий' : 'медленно ртом, плечи и челюсть мягкие';
    }
    $('dock-dozhim').classList.toggle('hidden', app.phase !== 'dozhim');
    $('dock-stop').classList.toggle('hidden', app.phase !== 'stop');
    $('dock-dry').classList.toggle('hidden', app.phase !== 'dry');
    const marked = g.nearElapsed !== null;
    $('btn-near').disabled = app.paused || marked;
    $('btn-near').classList.toggle('marked', marked);
    $('btn-near').firstChild.nodeValue = app.stage === 'warm' && app.cycle && app.cycle.target != null ? `Я НА ${Math.round(pctToScale(app.cycle.target))}` : 'БЛИЗКО';
    $('btn-near-sub').textContent = marked ? `отмечено на ${mmss(g.nearElapsed)}` : app.stage === 'warm' ? 'дошёл до ступени — стоп' : 'это 8 из 10';
    $('btn-ready').disabled = app.readyBuffer;
    $('btn-ready-sub').textContent = app.readyBuffer ? 'старт через пару секунд' : app.restWasEdge ? 'остыл — запомню время' : 'дальше';
    $('stop-helper').classList.toggle('hidden', !app.restWasEdge || app.rcOpen);
    if (app.phase === 'stop' && app.valley != null && !app.readyBuffer && profile.coolConf >= 3) $('stop-helper').textContent = 'Паузу считаю сам — знаю, как ты остываешь. Можно «Готов» раньше.';
    else $('stop-helper').textContent = 'Ушли подёргивания, дыхание ровное — жми «Готов»';
    if (app.phase !== 'stop' && app.rcOpen) closeRestCheck();

    if (dragV === null) {
      $('adj-range').value = pctToScale(p).toFixed(1);
      $('adj-val').textContent = pctToScale(p).toFixed(1);
    }
    const shifted = app.phase === 'go' && Math.abs(g.liveShift) > 0.01;
    $('btn-adj-reset').classList.toggle('hidden', !shifted);
    $('g-caption').textContent = app.phase === 'dozhim' ? 'Дожим: держи грань пару секунд. Край — сразу «На краю».'
      : app.dryTry && app.dryArmed ? 'Медленные движения, ровное дыхание. Ждёшь первый толчок — и сразу «ЖМУ».'
      : app.phase === 'dry' ? 'Сжатие на максимум. Волна пройдёт за несколько секунд.' : caption(p);
  }

  function updateVisibility() {
    ['start', 'game', 'result'].forEach((s) => $(`screen-${s}`).classList.toggle('hidden', app.stealth || app.screen !== s));
    $('screen-stealth').classList.toggle('hidden', !app.stealth);
    document.title = app.stealth ? 'Системный монитор' : app.screen === 'game' ? 'Таймер фокуса • Активно' : 'Таймер фокуса • Сессия';
    setStateClass();
  }

  /* =================== 12. СТАРТОВЫЙ ЭКРАН =================== */
  function renderStart() {
    const fit = M.fitModel(profile);
    const anchors = M.coldAnchors(profile);
    const isCal = settings.runMode === 'calibration';
    const chipCal = $('chip-cal');
    chipCal.className = `chip ${anchors >= 3 ? 'ok' : 'warn'}`;
    chipCal.querySelector('span').textContent = anchors >= 3 ? `Модель знает тебя · ${anchors} ${plural(anchors, 'замер', 'замера', 'замеров')}` : `Калибровка: ${anchors}/3 замеров`;
    const fs = M.feelStats(profile.feelLog);
    $('chip-feel').querySelector('span').textContent = fs ? `Чувство шкалы ${scErr(fs.mae)} балла` : 'Чувство шкалы: нет сверок';

    document.querySelectorAll('[data-runmode]').forEach((b) => b.classList.toggle('on', b.dataset.runmode === settings.runMode));
    $('mode-note').textContent = isCal
      ? '4 цикла до настоящего края без таймера. Жми «На краю» честно — это якоря для формулы. Холодный старт — самый ценный.'
      : anchors < 3 ? 'Модель ещё не знает тебя: разогрев будет осторожным. Лучше сначала пройди калибровку.'
        : 'Разогрев ступенями до потолка, затем подходы к краю. Длину каждого считает формула.';
    document.querySelectorAll('[data-warmth]').forEach((b) => b.classList.toggle('on', Number(b.dataset.warmth) === settings.warmth));

    const btn = $('btn-start');
    btn.classList.toggle('cal', isCal);
    btn.textContent = isCal ? 'Начать калибровку' : 'Начать сессию';

    $('plan-card').classList.toggle('hidden', isCal);
    if (!isCal) {
      const peaks = M.warmPeaks(stepsCount(settings.warmth), settings.warmCeiling);
      const pv = M.previewPlan(profile, { level: settings.difficulty, warmth: settings.warmth, peaks, edges: edgeTarget() });
      const box = $('plan-steps'); box.textContent = '';
      pv.steps.forEach((s) => {
        const d = document.createElement('div');
        d.className = `st ${s.isEdge ? 'e' : 'w'}`;
        d.style.height = `${Math.max(8, (pctToScale(s.isEdge ? s.peak : s.target) / 10) * 100)}%`;
        d.title = `${s.isEdge ? 'Край' : 'Разогрев'} · до ${sc(s.peak)} · ${fmtSec(s.dur)}`;
        box.appendChild(d);
      });
      const nw = pv.steps.filter((s) => !s.isEdge);
      const ne = pv.steps.filter((s) => s.isEdge);
      $('plan-time').textContent = `≈ ${Math.max(1, Math.round(pv.totalSec / 60))} мин`;
      $('plan-left').textContent = nw.length ? nw.map((s) => `${Math.round(pctToScale(s.target))}↘${Math.round(pctToScale(M.valleyPct(s.target, false)))}`).join(' → ') + ' → край' : 'сразу к краю';
      $('plan-right').textContent = `${ne.length} × ${sc(LEVELS[settings.difficulty].edgePeak)}↘5–6`;
      const warmPeakMax = nw.length ? Math.max(...nw.map((s) => s.peak)) : 0;
      $('plan-note').textContent = nw.length && warmPeakMax < settings.warmCeiling - 8
        ? `Модель пока осторожна и может остановить ступень раньше — тогда спросит, где ты. Дошёл до цели сам — жми «Я на 7».`
        : `До края с нуля ≈ ${fmtSec(Math.exp(fit.mu))}. Подход режется по формуле, твои ощущения её поправляют.`;
    }
    $('st-practice').textContent = practiceHM(stats.totalPracticeSec);
    $('st-edges').textContent = String(stats.totalEdges);
    $('st-streak').textContent = String(profile.cleanStreak);
  }

  function renderSettings() {
    document.querySelectorAll('[data-difficulty]').forEach((b) => b.classList.toggle('on', b.dataset.difficulty === settings.difficulty));
    const L = LEVELS[settings.difficulty];
    $('diff-note').textContent = `Ведёт к ${sc(L.edgePeak)} из 10${L.dozhimSec ? `, в конце дожим ${L.dozhimSec}с` : ''}. Ориентир — ${L.edges} подходов.` +
      (settings.difficulty === 'hard' ? ' Есть рывки темпа.' : '');
    const ce = $('chips-edges'); ce.textContent = '';
    ['auto', 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].forEach((v) => {
      const b = document.createElement('button');
      b.textContent = v === 'auto' ? 'авто' : String(v);
      b.classList.toggle('on', v === 'auto' ? settings.edgeTargetOverride === null : settings.edgeTargetOverride === v);
      b.onclick = () => { settings.edgeTargetOverride = v === 'auto' ? null : v; commit(); };
      ce.appendChild(b);
    });
    $('edges-label').textContent = settings.edgeTargetOverride === null ? `авто (${L.edges})` : String(settings.edgeTargetOverride);
    $('range-ceil').value = settings.warmCeiling;
    $('ceil-label').textContent = `${sc(settings.warmCeiling)} / 10`;
    const cs = $('chips-steps'); cs.textContent = '';
    ['auto', 0, 1, 2, 3, 4].forEach((v) => {
      const b = document.createElement('button');
      b.textContent = v === 'auto' ? 'авто' : String(v);
      b.classList.toggle('on', settings.warmSteps === v);
      b.onclick = () => { settings.warmSteps = v; commit(); };
      cs.appendChild(b);
    });
    $('steps-label').textContent = settings.warmSteps === 'auto' ? `авто (${stepsCount(settings.warmth)})` : String(settings.warmSteps);
    const sw = (id, v) => $(id).setAttribute('aria-pressed', String(v));
    sw('sw-train', settings.scaleTraining); sw('sw-pace', settings.fullPaceControl); sw('sw-dry', settings.goalDry);
    sw('sw-sound', settings.soundEnabled); sw('sw-voice', settings.voiceEnabled); sw('sw-vibro', settings.vibrationEnabled && canVibrate);
    $('dry-box').classList.toggle('hidden', !settings.goalDry);
    const dt_ = dryLearned();
    $('range-dry').value = Math.round(dryLimit());
    $('dry-label').textContent = `${sc(dryLimit())} / 10`;
    const adj = settings.dryAdj ? ` · твой сдвиг ${settings.dryAdj > 0 ? '+' : '−'}${(Math.abs(settings.dryAdj) * 0.08).toFixed(1)}` : '';
    $('dry-learn').textContent = (dt_.n ? `по попыткам ${sc(dt_.pct)} (${dt_.n})` : 'пока без попыток') + adj;
    $('btn-dry-reset').classList.toggle('hidden', !settings.dryAdj);
    document.querySelectorAll('[data-dryafter]').forEach((b) => { b.classList.toggle('on', Number(b.dataset.dryafter) === settings.dryAfter); b.onclick = () => { settings.dryAfter = Number(b.dataset.dryafter); commit(); }; });
    $('btn-kegel').textContent = `Тренировка мышцы · 3 мин${stats.kegels ? ` · сделано ${stats.kegels}` : ''}`;
    document.querySelectorAll('[data-rem]').forEach((b) => b.classList.toggle('on', Number(b.dataset.rem) === settings.reminderMin));
    $('sw-vibro').disabled = !canVibrate;
    $('vibro-sub').textContent = canVibrate ? '' : 'не поддерживается этим браузером (iPhone)';
    $('sw-voice').disabled = !canSpeak;
    $('voice-sub').textContent = canSpeak ? (ruVoice ? `голос: ${ruVoice.name}` : 'русский голос устройства') : 'не поддерживается браузером';
  }

  function renderProfile() {
    const fit = M.fitModel(profile);
    $('pf-mean').textContent = fmtSec(Math.exp(fit.mu));
    $('pf-sigma').textContent = `±${Math.round((Math.exp(fit.sigma) - 1) * 100)}%`;
    $('pf-recover').textContent = fmtSec(profile.recover);
    $('pf-k').textContent = profile.curveK.toFixed(1);
    $('pf-anchors').textContent = String(M.coldAnchors(profile));
    const fs = M.feelStats(profile.feelLog);
    $('pf-feel').textContent = fs ? scErr(fs.mae) : '—';
    $('pf-feel-note').textContent = fs
      ? `По ${fs.n} сверкам ты ${Math.abs(fs.bias) < 3 ? 'оцениваешь себя почти как модель' : fs.bias > 0 ? `обычно чувствуешь себя на ${Math.round(fs.bias)}% выше модели` : `обычно чувствуешь себя на ${Math.round(-fs.bias)}% ниже модели`}. ${profile.curveK >= 1.5 ? 'Накал у тебя резко ускоряется у края — «Близко» жми чуть раньше, чем кажется.' : 'Накал растёт довольно ровно — край предсказуемый.'}`
      : 'Сверок пока нет. Включи «Сверку шкалы» в настройках — так учишься понимать свою шкалу.';
    const h = $('pf-hist'); h.textContent = '';
    const rows = stats.history.slice(-10).reverse();
    if (!rows.length) { h.innerHTML = '<div><span>Пока пусто</span><span></span></div>'; return; }
    rows.forEach((r) => {
      const d = document.createElement('div');
      const dt = new Date(r.date);
      d.innerHTML = `<span>${dt.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' })} · ${r.mode === 'cal' ? 'калибровка' : 'сессия'}${r.fails ? ' · срыв' : ''}</span><span>${mmss(r.dur)} · ${r.edges} кр.${r.mae != null ? ` · ${scErr(r.mae)}` : ''}</span>`;
      h.appendChild(d);
    });
  }

  function commit() { saveSettings(); renderStart(); renderSettings(); }

  /* =================== 13. ЗАПУСК / ФИНИШ =================== */
  function launch() {
    unlockAudio();
    const isCal = settings.runMode === 'calibration';
    app.isCal = isCal;
    const lvl = isCal ? 'easy' : settings.difficulty;
    app.game = new M.Game(profile, lvl, settings.warmth, saveProfile);
    Object.assign(app, { activeSec: 0, lastSavedSec: 0, phaseStart: 0, paused: false, stealth: false, dryCatches: 0, dryTry: false, dryArmed: false, dryCleanDone: false,
      reminderFired: false, milestone: false, slowNext: false, cycles: [], timeline: [], feelMarks: [], lastSample: -1,
      warmDone: 0, cycle: null, beat: 0 });
    app.baseBpm = LEVELS[lvl].bpm; app.bpm = app.baseBpm;
    app.warmPeaks = isCal ? [] : M.warmPeaks(stepsCount(settings.warmth), settings.warmCeiling);
    app.pct = startPctByWarmth[settings.warmth];
    app.screen = 'game';
    closeSheets(); updateVisibility(); syncWake();
    if (settings.warmth === 3) {
      app.stage = isCal ? 'cal' : 'warm';
      beginStop(randF(15, 20), 'Сначала остынь', 'Старт почти на краю — сбросим пик перед первым подходом.', false);
      if (isCal) app.phaseTarget = randF(15, 20); // в калибровке тоже даём остыть по таймеру
    } else {
      beginGo();
    }
    startLoop();
  }

  function endSession(clean) {
    stopLoop(); stopMetro(); hush(); hideFeelPrompt();
    const g = app.game;
    if (!g) return;
    if (app.cycle) finishCycle(app.phase === 'stop' ? 'cut' : 'abort');
    flushPractice();
    const { nextLevel, leveledUp } = g.finishSession(!app.isCal);
    const hadFails = g.sessionFails > 0 || !clean;
    if (!hadFails && app.activeSec > stats.bestSessionSec) stats.bestSessionSec = Math.floor(app.activeSec);
    const sessFeels = app.feelMarks;
    const mae = sessFeels.length ? Math.round(sessFeels.reduce((a, x) => a + Math.abs(x.f - x.m), 0) / sessFeels.length) : null;
    stats.history.push({ date: Date.now(), dur: Math.round(app.activeSec), edges: g.edge, dry: app.dryCatches, fails: g.sessionFails, mode: app.isCal ? 'cal' : 'inf', mae });
    stats.history = stats.history.slice(-40);
    saveStats();
    if (!app.isCal && nextLevel !== settings.difficulty) { settings.difficulty = nextLevel; saveSettings(); }

    const fit = M.fitModel(profile);
    $('res-kicker').textContent = hadFails ? 'СОХРАНЕНО · БЫЛ СРЫВ' : app.isCal ? 'КАЛИБРОВКА ЗАВЕРШЕНА' : 'СЕССИЯ СОХРАНЕНА';
    $('res-kicker').style.color = hadFails ? 'var(--amber)' : 'var(--green)';
    $('res-title').textContent = hadFails ? 'Модель стала точнее' : app.isCal ? 'Якоря записаны' : 'Отличный контроль';
    $('res-desc').textContent = hadFails ? 'Срыв учтён — следующие подходы будут короче.'
      : app.isCal ? `Замеров: ${g.edge} из ${app.calTarget}. Теперь разогрев и подходы будут точнее.`
        : 'Все подходы и ощущения записаны в модель.';
    const banner = $('res-banner');
    if (!app.isCal && nextLevel !== g.level) {
      banner.textContent = leveledUp ? `Сложность повышена: «${LEVELS[nextLevel].label}»` : `Сложность смягчена: «${LEVELS[nextLevel].label}»`;
      banner.classList.remove('hidden');
    } else banner.classList.add('hidden');

    const warmCycles = app.cycles.filter((c) => c.stage === 'warm');
    $('res-time').textContent = mmss(app.activeSec);
    $('res-edges').textContent = String(g.edge);
    $('res-peak').textContent = warmCycles.length ? sc(Math.max(...warmCycles.map((c) => c.peak))) : '—';
    $('res-feel').textContent = mae != null ? scErr(mae) : '—';
    $('res-mean').textContent = fmtSec(Math.exp(fit.mu));
    $('res-recover').textContent = fmtSec(profile.recover);
    $('res-k').textContent = profile.curveK.toFixed(1);
    $('res-gamma').textContent = fit.gamma.toFixed(2);
    const fs = M.feelStats(profile.feelLog);
    $('res-feel-note').textContent = mae != null
      ? `В этой сессии ты ошибался в среднем на ${mae}% (всего ±${Math.round(fs.mae)}%). Цель — ±5%.`
      : 'Сверок не было — включи «Сверку шкалы», чтобы учиться читать себя.';
    drawChart(); renderCycles();

    app.screen = 'result'; app.paused = false;
    syncWake(); renderStart(); updateVisibility();
    speak(hadFails ? 'Сессия сохранена' : 'Отлично, сессия сохранена');
  }

  function drawChart() {
    const svg = $('res-chart');
    const W = 340, H = 170, L = 26, B = 18, T = 8;
    const tl = app.timeline;
    const total = Math.max(10, app.activeSec);
    const x = (t) => L + ((W - L - 6) * t) / total;
    const y = (p) => T + (H - T - B) * (1 - clamp(p, 0, 105) / 105);
    let s = '';
    // полосы фаз
    let segStart = 0, cur = tl.length ? tl[0].ph : null;
    const col = { w: 'rgba(251,191,36,.13)', e: 'rgba(244,63,94,.13)', s: 'rgba(96,165,250,.10)', c: 'rgba(96,165,250,.16)' };
    for (let i = 1; i <= tl.length; i++) {
      const ph = i < tl.length ? tl[i].ph : null;
      if (ph !== cur) {
        const x0 = x(tl[segStart].t), x1 = x(i < tl.length ? tl[i].t : total);
        s += `<rect x="${x0.toFixed(1)}" y="${T}" width="${Math.max(0.5, x1 - x0).toFixed(1)}" height="${H - T - B}" fill="${col[cur] || 'none'}"/>`;
        segStart = i; cur = ph;
      }
    }
    [3, 5, 7, 9].forEach((v) => {
      const p = scaleToPct(v);
      s += `<line x1="${L}" x2="${W - 6}" y1="${y(p)}" y2="${y(p)}" stroke="${v === 9 ? 'rgba(244,63,94,.6)' : 'rgba(255,255,255,.06)'}" ${v === 9 ? 'stroke-dasharray="4 3"' : ''}/>`;
      s += `<text x="${L - 4}" y="${y(p) + 3}" text-anchor="end" font-size="9" fill="#5b6377">${v}</text>`;
    });
    if (!app.isCal) s += `<line x1="${L}" x2="${W - 6}" y1="${y(settings.warmCeiling)}" y2="${y(settings.warmCeiling)}" stroke="rgba(251,191,36,.55)" stroke-dasharray="2 3"/>`;
    if (tl.length > 1) {
      const pts = tl.map((d) => `${x(d.t).toFixed(1)},${y(d.p).toFixed(1)}`).join(' ');
      s += `<polyline points="${pts}" fill="none" stroke="#e8edf7" stroke-width="1.8" stroke-linejoin="round"/>`;
    }
    app.feelMarks.forEach((f) => {
      s += `<line x1="${x(f.t)}" x2="${x(f.t)}" y1="${y(f.m)}" y2="${y(f.f)}" stroke="rgba(167,139,250,.6)"/>`;
      s += `<circle cx="${x(f.t)}" cy="${y(f.f)}" r="3.2" fill="#a78bfa"/>`;
    });
    app.cycles.filter((c) => c.kind === 'edge').forEach((c) => { s += `<circle cx="${x(c.end)}" cy="${y(100)}" r="3.5" fill="#f43f5e"/>`; });
    s += `<text x="${L}" y="${H - 4}" font-size="9" fill="#5b6377">0:00</text><text x="${W - 6}" y="${H - 4}" font-size="9" fill="#5b6377" text-anchor="end">${mmss(total)}</text>`;
    svg.innerHTML = s;
  }

  function renderCycles() {
    const box = $('res-cycles'); box.textContent = '';
    if (!app.cycles.length) { box.innerHTML = '<p class="note">Подходов не было.</p>'; return; }
    const KIND = { cut: 'стоп по формуле', edge: 'край (ты)', dry: 'жал на замок', fail: 'срыв', abort: 'прервано' };
    app.cycles.forEach((c, i) => {
      const d = document.createElement('div');
      d.className = 'cyc';
      const cls = c.stage === 'warm' ? 'w' : c.stage === 'cal' ? 'c' : 'e';
      const name = c.stage === 'warm' ? `Разогрев · цель ${sc(c.target)}` : c.stage === 'cal' ? 'Замер калибровки' : c.stage === 'drytry' ? 'Попытка сухого' : 'Подход к краю';
      d.innerHTML = `<div class="n ${cls}">${i + 1}</div><div>${name}<small>${KIND[c.kind] || c.kind}${c.feels ? ` · сверок ${c.feels}` : ''}</small></div><div class="r">${sc(Math.min(100, c.peak))}<small>${fmtSec(c.end - c.startAt)}</small></div>`;
      box.appendChild(d);
    });
  }

  /* =================== 14. ПАУЗА, МАСКИРОВКА =================== */
  function togglePause() {
    if (app.screen !== 'game') return;
    app.paused = !app.paused;
    if (app.paused) { stopMetro(); hush(); hideFeelPrompt(); }
    else { app.lastTick = performance.now(); scheduleBeat(); }
    syncWake(); render();
  }
  function toggleStealth() {
    app.stealth = !app.stealth;
    if (app.stealth) { hush(); hideFeelPrompt(); closeSheets(); if (app.screen === 'game' && !app.paused) { app.paused = true; stopMetro(); } }
    else if (app.screen === 'game') { app.lastTick = performance.now(); render(); }
    syncWake(); updateVisibility();
  }

  /* =================== 15. ШТОРКИ =================== */
  function openSheet(id) { closeSheets(); app.sheet = id; $(id).classList.remove('hidden'); if (id === 'sheet-settings') renderSettings(); else renderProfile(); }
  function closeSheets() { document.querySelectorAll('.sheet').forEach((s) => s.classList.add('hidden')); app.sheet = null; disarm(); }
  document.querySelectorAll('.sheet').forEach((s) => s.addEventListener('click', (e) => { if (e.target === s || e.target.closest('[data-close-sheet]')) closeSheets(); }));

  /* =================== 16. БЭКАП =================== */
  const payload = () => ({ version: 5, exportedAt: new Date().toISOString(), settings, profile, stats });
  $('btn-export').onclick = () => {
    try {
      const url = URL.createObjectURL(new Blob([JSON.stringify(payload(), null, 2)], { type: 'application/json' }));
      const a = Object.assign(document.createElement('a'), { href: url, download: `focus_backup_${new Date().toISOString().slice(0, 10)}.json` });
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1500);
      toast('Бэкап скачан');
    } catch { toast('Скачивание недоступно — скопируй код', 3000, true); }
  };
  $('btn-copy').onclick = async () => {
    const txt = JSON.stringify(payload());
    try { await navigator.clipboard.writeText(txt); toast('Код бэкапа скопирован'); }
    catch { $('paste-box').classList.remove('hidden'); $('paste-area').value = txt; $('paste-area').select(); toast('Выдели и скопируй код из поля', 3000); }
  };
  $('btn-import').onclick = () => { $('input-file').value = ''; $('input-file').click(); };
  $('input-file').onchange = (e) => {
    const f = e.target.files && e.target.files[0]; if (!f) return;
    const r = new FileReader(); r.onload = () => importJson(String(r.result || '')); r.onerror = () => toast('Не удалось прочитать файл', 3000, true); r.readAsText(f);
  };
  $('btn-paste').onclick = () => { const b = $('paste-box'); b.classList.toggle('hidden'); $('paste-err').classList.add('hidden'); if (!b.classList.contains('hidden')) $('paste-area').focus(); };
  $('btn-restore').onclick = () => importJson($('paste-area').value);
  function importJson(text) {
    const err = (m) => { $('paste-err').textContent = m; $('paste-err').classList.remove('hidden'); $('paste-box').classList.remove('hidden'); toast(m, 3000, true); };
    let o; try { o = JSON.parse((text || '').trim()); } catch { return err('Некорректный JSON — скопирован не полностью?'); }
    if (!o || typeof o !== 'object' || !(o.settings || o.profile || o.stats)) return err('Не найдены settings / profile / stats');
    if (o.settings) { settings = sanitizeSettings(o.settings); saveSettings(); }
    if (o.profile) { profile = M.sanitizeProfile(o.profile); saveProfile(); }
    if (o.stats) { stats = sanitizeStats(o.stats); saveStats(); }
    $('paste-box').classList.add('hidden'); $('paste-area').value = '';
    renderStart(); renderSettings(); toast('Данные восстановлены');
  }
  // двухшаговые кнопки
  let armed = null, armT = null;
  function disarm() {
    clearTimeout(armT); armed = null;
    $('btn-reset-settings').textContent = 'Сбросить настройки'; $('btn-wipe').textContent = 'Стереть всё';
    $('btn-reset-settings').classList.remove('armed'); $('btn-wipe').classList.remove('armed');
  }
  function twoStep(id, label, action) {
    $(id).onclick = () => {
      if (armed !== id) { disarm(); armed = id; $(id).classList.add('armed'); $(id).textContent = label; vibrate(20); armT = setTimeout(disarm, 4000); return; }
      disarm(); action();
    };
  }
  twoStep('btn-reset-settings', 'Точно сбросить?', () => { settings = defaultSettings(); saveSettings(); commit(); toast('Настройки сброшены, модель цела'); });
  twoStep('btn-wipe', 'Удалить навсегда?', () => {
    try { Object.keys(localStorage).filter((k) => k.startsWith('edge_')).forEach((k) => localStorage.removeItem(k)); } catch {}
    settings = defaultSettings(); profile = M.newProfile(); stats = defaultStats(); app.game = null;
    commit(); renderProfile(); toast('Все данные стёрты');
  });

  /* =================== 17. СОБЫТИЯ =================== */
  document.querySelectorAll('[data-runmode]').forEach((b) => (b.onclick = () => { settings.runMode = b.dataset.runmode; commit(); }));
  document.querySelectorAll('[data-warmth]').forEach((b) => (b.onclick = () => { settings.warmth = Number(b.dataset.warmth); commit(); }));
  document.querySelectorAll('[data-difficulty]').forEach((b) => (b.onclick = () => { settings.difficulty = b.dataset.difficulty; commit(); }));
  document.querySelectorAll('[data-rem]').forEach((b) => (b.onclick = () => { settings.reminderMin = Number(b.dataset.rem); commit(); }));
  $('range-ceil').oninput = (e) => { settings.warmCeiling = clamp(Number(e.target.value), 65, 92); commit(); };
  $('range-dry').oninput = (e) => { setDryLimit(Number(e.target.value)); renderSettings(); };
  $('btn-dry-reset').onclick = () => { settings.dryAdj = 0; saveSettings(); renderSettings(); };
  $('btn-dry-minus').onclick = () => { setDryLimit(dryLimit() - 1); toast(`Граница сухого ${sc(dryLimit())}`, 1200); };
  $('btn-dry-plus').onclick = () => { setDryLimit(dryLimit() + 1); toast(`Граница сухого ${sc(dryLimit())}`, 1200); };
  $('sw-train').onclick = () => { settings.scaleTraining = !settings.scaleTraining; commit(); };
  $('sw-pace').onclick = () => { settings.fullPaceControl = !settings.fullPaceControl; commit(); };
  $('sw-dry').onclick = () => { settings.goalDry = !settings.goalDry; commit(); };
  $('sw-sound').onclick = () => { unlockAudio(); settings.soundEnabled = !settings.soundEnabled; commit(); if (settings.soundEnabled) cue('ok'); };
  $('sw-voice').onclick = () => { settings.voiceEnabled = !settings.voiceEnabled; commit(); if (settings.voiceEnabled) speak('Голос включён'); };
  $('sw-vibro').onclick = () => { settings.vibrationEnabled = !settings.vibrationEnabled; commit(); vibrate([40, 40, 40]); };
  $('btn-open-settings').onclick = () => openSheet('sheet-settings');
  $('btn-open-profile').onclick = () => openSheet('sheet-profile');
  $('btn-start').onclick = launch;
  $('btn-res-new').onclick = launch;
  $('btn-res-menu').onclick = () => { app.screen = 'start'; renderStart(); updateVisibility(); };

  $('btn-near').onclick = pressNear;
  $('btn-edge').onclick = pressEdge;
  $('btn-dozhim-edge').onclick = pressEdge;
  $('btn-ready').onclick = pressReady;
  $('btn-squeeze').onclick = () => pressSqueeze();
  $('btn-dry-abort').onclick = () => { if (app.phase === 'go' && app.dryTry && !app.paused) { toast('Ок, попытка позже — сейчас отдых', 2200); cutCycle(); } };
  $('btn-dry-edge').onclick = () => pressEdge();
  document.querySelectorAll('[data-dryres]').forEach((b) => { b.onclick = () => answerDry(b.dataset.dryres); });
  $('btn-pause').onclick = togglePause;
  $('btn-dry').onclick = () => {
    settings.goalDry = !settings.goalDry; app.dryCleanDone = false; saveSettings();
    toast(settings.goalDry ? `Сухой: вкл · попытка после ${settings.dryAfter} ${plural(settings.dryAfter, 'края', 'краёв', 'краёв')}, порог ${sc(dryLimit())}` : 'Сухой: выкл', 2400);
    drawMarks(app.cycle ? app.cycle.target : null, app.stage === 'warm' && app.phase !== 'stop' ? settings.warmCeiling : null); render();
  };
  document.querySelectorAll('[data-feel]').forEach((b) => (b.onclick = () => {
    hideFeelPrompt(); applyFeltReading(scaleToPct(Number(b.dataset.feel)), 0.7, 'check');
  }));
  $('fp-skip').onclick = hideFeelPrompt;

  // ручная коррекция: это тоже ощущение, оно идёт в формулу (только эта сессия)
  $('adj-range').oninput = (e) => { dragV = Number(e.target.value); $('adj-val').textContent = dragV.toFixed(1); };
  $('adj-range').addEventListener('pointerdown', () => { dragV = Number($('adj-range').value); });
  $('adj-range').onchange = (e) => { dragV = null; applyFeltReading(scaleToPct(Number(e.target.value)), 1, 'slider'); e.target.blur(); };
  $('rc-yes').onclick = () => answerRest('yes');
  $('rc-no').onclick = () => answerRest('no');
  $('rc-low').onclick = () => answerRest('low');
  $('btn-adj-minus').onclick = () => applyFeltReading(scaleToPct(pctToScale(app.pct) - 0.5), 1, 'btn');
  $('btn-adj-plus').onclick = () => applyFeltReading(scaleToPct(pctToScale(app.pct) + 0.5), 1, 'btn');
  $('btn-adj-reset').onclick = () => {
    if (!app.game || app.phase !== 'go') return;
    app.game.resetLiveShift(); replan();
    app.pct = modelPct(app.activeSec - app.phaseStart); render(); toast('Поправка сброшена — снова чистая модель');
  };

  $('btn-finish').onclick = () => { if (app.game) endSession(true); };
  $('btn-failed').onclick = () => {
    const g = app.game; if (!g) return;
    g.pressFailed(app.activeSec);
    if (app.cycle) finishCycle('fail');
    app.pct = 100; flushPractice();
    app.baseBpm = Math.max(56, app.baseBpm - 10); app.slowNext = false;
    app.paused = true; stopMetro(); hush(); hideFeelPrompt(); syncWake();
    $('modal-fail').classList.remove('hidden');
  };
  $('btn-fail-continue').onclick = () => {
    $('modal-fail').classList.add('hidden');
    app.paused = false; app.lastTick = performance.now(); syncWake();
    beginStop(Math.max(25, app.game.stopSeconds() * 1.3), 'Спокойное восстановление', 'Темп снижен. Отдохни, потом «Готов».', true);
  };
  $('btn-fail-finish').onclick = () => { $('modal-fail').classList.add('hidden'); endSession(false); };

  $('btn-stealth').onclick = toggleStealth;
  $('btn-hide').onclick = toggleStealth;
  $('btn-stealth-return').onclick = (e) => { e.stopPropagation(); if (app.stealth) toggleStealth(); };
  let lastTap = 0;
  $('screen-stealth').addEventListener('click', () => { const n = Date.now(); if (n - lastTap < 360) { lastTap = 0; if (app.stealth) toggleStealth(); } else lastTap = n; });
  (function swipe(node) {
    let y0 = 0, x0 = 0;
    node.addEventListener('touchstart', (e) => { if (e.touches.length === 1) { y0 = e.touches[0].clientY; x0 = e.touches[0].clientX; } }, { passive: true });
    node.addEventListener('touchend', (e) => { const t = e.changedTouches[0]; if (t.clientY - y0 > 50 && Math.abs(t.clientX - x0) < 70 && !app.stealth) toggleStealth(); }, { passive: true });
  })($('g-top'));

  window.addEventListener('keydown', (e) => {
    const tag = document.activeElement && document.activeElement.tagName;
    if (tag === 'TEXTAREA' || (tag === 'INPUT' && document.activeElement.type !== 'range')) return;
    if (!$('modal-fail').classList.contains('hidden') || !$('modal-dry').classList.contains('hidden') || !$('modal-kegel').classList.contains('hidden')) return;
    const k = e.key.toLowerCase();
    if (e.key === 'Escape') { if (app.sheet) closeSheets(); else toggleStealth(); }
    else if (k === 'b' || k === 'и') toggleStealth();
    else if (app.screen === 'game' && !app.stealth) {
      if (e.code === 'Space') { e.preventDefault(); togglePause(); }
      else if (k === 'n' || k === 'т') pressNear();
      else if (k === 'j' || k === 'о' || (e.key === 'Enter' && app.dryTry && app.phase === 'go')) { e.preventDefault(); pressSqueeze(); }
      else if (k === 'e' || k === 'у' || e.key === 'Enter') { e.preventDefault(); if (app.phase === 'stop') pressReady(); else pressEdge(); }
      else if (/^[3-9]$/.test(e.key) && !$('feel-prompt').classList.contains('hidden')) { hideFeelPrompt(); applyFeltReading(scaleToPct(Number(e.key)), 0.7, 'check'); }
    }
  });

  /* =================== 17b. ТРЕНИРОВКА МЫШЦЫ =================== */
  const KEGEL = [];
  for (let i = 0; i < 10; i++) KEGEL.push({ b: `Медленные ${i + 1}/10`, k: 'sq', d: 5 }, { b: `Медленные ${i + 1}/10`, k: 'rel', d: 5 });
  for (let i = 0; i < 20; i++) KEGEL.push({ b: `Быстрые ${i + 1}/20`, k: 'sq', d: 1 }, { b: `Быстрые ${i + 1}/20`, k: 'rel', d: 1 });
  for (let i = 0; i < 3; i++) KEGEL.push({ b: `Сила ${i + 1}/3`, k: 'sq', d: 10 }, { b: `Сила ${i + 1}/3`, k: 'rel', d: 10 });
  const kg = { t: null, i: -1, at: 0 };
  function kegelStop() { clearInterval(kg.t); kg.t = null; kg.i = -1; }
  function kegelOpen() {
    kegelStop(); unlockAudio();
    $('kg-step').textContent = 'Подготовка'; $('kg-word').textContent = 'Готов?'; $('kg-count').textContent = '';
    $('kg-ring').className = 'kg-ring'; $('kg-start').classList.remove('hidden');
    $('kg-hint').textContent = 'Мышца — та, которой останавливаешь мочу. Ягодицы, живот и бёдра не напрягай. После каждого сжатия отпускай полностью.';
    $('modal-kegel').classList.remove('hidden');
  }
  function kegelStep() {
    kg.i++;
    if (kg.i >= KEGEL.length) {
      kegelStop(); stats.kegels++; saveStats();
      $('kg-ring').className = 'kg-ring rel'; $('kg-word').textContent = 'Готово'; $('kg-count').textContent = '';
      $('kg-step').textContent = `Тренировок: ${stats.kegels}`;
      $('kg-hint').textContent = 'Каждый день. Через 4–6 недель мышца будет готова к сухому.';
      cue('ok'); speak('Готово'); return;
    }
    const s = KEGEL[kg.i]; kg.at = performance.now();
    $('kg-step').textContent = s.b;
    $('kg-ring').className = `kg-ring ${s.k}`;
    $('kg-word').textContent = s.k === 'sq' ? 'СОЖМИ' : 'ОТПУСТИ';
    if (s.d > 1) { cue(s.k === 'sq' ? 'go' : 'stop'); speak(s.k === 'sq' ? 'Сожми' : 'Отпусти'); } else tick(s.k === 'sq', false);
  }
  function kegelTick() {
    const s = KEGEL[kg.i]; if (!s) return;
    const left = s.d - (performance.now() - kg.at) / 1000;
    $('kg-count').textContent = s.d > 1 ? String(Math.max(1, Math.ceil(left))) : '';
    if (left <= 0) kegelStep();
  }
  $('btn-kegel').onclick = () => { closeSheets(); kegelOpen(); };
  $('kg-start').onclick = () => { $('kg-start').classList.add('hidden'); kg.i = -1; kegelStep(); kg.t = setInterval(kegelTick, 100); };
  $('kg-close').onclick = () => { kegelStop(); $('modal-kegel').classList.add('hidden'); };

  /* =================== 18. СТАРТ =================== */
  buildGauge(); renderStart(); updateVisibility();
  if (location.hash === '#test') {
    const res = M.selfTest();
    const box = $('test-out'); box.classList.remove('hidden');
    const bad = res.filter((r) => !r.pass).length;
    box.innerHTML = `<div class="card-h">Самотест модели <b class="${bad ? 'test-fail' : 'test-ok'}">${res.length - bad}/${res.length}</b></div>` +
      res.map((r) => `<div class="${r.pass ? 'test-ok' : 'test-fail'}" style="font-size:13px">${r.pass ? '✓' : '✗'} ${r.name}</div>`).join('');
  }
})();

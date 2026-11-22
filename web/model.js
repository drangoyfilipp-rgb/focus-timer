/* =====================================================================
   EdgeModel v5 — чистая математика без DOM (можно тестировать отдельно)
   ln(T) = mu - gamma * ln(1 + goBefore/60) + delta_session + eps
   Кривая накала внутри подхода:  pct(e) = s + (100 - s) * (e / T)^k
   T — прогноз времени до края (100%), s — накал на старте подхода,
   k — форма кривой (учится по нажатиям «Близко» → «На краю»).
===================================================================== */
(function (root) {
  'use strict';

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const round1 = (v) => Math.round(v * 10) / 10;

  const DEFAULT_WARM = [0, 90, 240, 480];
  const MAX_WARM_G = 2400;
  const MAX_WARM_X = Math.log(1 + MAX_WARM_G / 60);
  const NEAR_PCT = 90;          // «Близко» = ~90% пути к краю
  const DEFAULT_K = 1.6;        // накал растёт ускоряясь
  const PRIOR = { mu: Math.log(180), sigma: 0.45, gamma: 0.35, n0: 1.5, ng: 2.5 };

  // edgePeak — куда ведём подход к краю; safeQ — допустимая вероятность «перелёта» за 100%
  const LEVELS = {
    easy:   { label: 'Лёгкая',     edges: 3, edgePeak: 90, safeQ: 0.20, dozhimSec: 0, bpm: 76 },
    normal: { label: 'Нормальная', edges: 5, edgePeak: 95, safeQ: 0.35, dozhimSec: 3, bpm: 94 },
    hard:   { label: 'Сложная',    edges: 8, edgePeak: 98, safeQ: 0.50, dozhimSec: 4, bpm: 112 },
  };
  const WARM_GUARD_PCT = 98;    // разогрев не должен доходить до 98%
  const WARM_GUARD_Q = 0.20;    // ...с вероятностью ≥ 80% (дальше страхуют сверки и «Близко»)

  /* ---------- шкала ---------- */
  const pctToScale = (p) => clamp(1 + 0.08 * p, 1, 10);       // 100% = 9.0 / 10
  const scaleToPct = (v) => clamp((v - 1) / 0.08, 0, 112.5);

  /* ---------- статистика ---------- */
  const pdf = (x) => Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
  function erf(x) {
    const s = x < 0 ? -1 : 1; x = Math.abs(x);
    const t = 1 / (1 + 0.3275911 * x);
    const y = 1 - (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t) * Math.exp(-x * x);
    return s * y;
  }
  const cdf = (x) => 0.5 * (1 + erf(x / Math.SQRT2));
  function invCdf(p) {
    let lo = -6, hi = 6;
    for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (cdf(m) < p) lo = m; else hi = m; }
    return (lo + hi) / 2;
  }
  function mills(a) {
    if (a > 3.5) return a + 1 / (a + 2 / (a + 3 / a));
    return pdf(a) / Math.max(1e-12, 1 - cdf(a));
  }
  function impute(c, mean, sigma, kind) {
    if (kind === 'exact') return { y: c, v: 0 };
    const a = (c - mean) / sigma;
    if (kind === 'right') {
      const lam = mills(a);
      return { y: mean + sigma * lam, v: sigma * sigma * Math.max(0, 1 + a * lam - lam * lam) };
    }
    const lam = mills(-a);
    return { y: mean - sigma * lam, v: sigma * sigma * Math.max(0, 1 - a * lam - lam * lam) };
  }

  /* ---------- кривая накала ---------- */
  function pctAt(e, T, s, k) {
    if (!(e > 0) || !(T > 0)) return s;
    return s + (100 - s) * Math.pow(clamp(e / T, 0, 1.4), k);
  }
  function fracFor(p, s, k) {
    if (p <= s) return 0;
    return Math.pow(clamp((p - s) / (100 - s), 0, 1), 1 / k);
  }
  // Какое T следует из «чувствую p% на e-й секунде»
  function impliedT(e, p, s, k) {
    const pp = clamp(p, s + 2, 110);
    const f = Math.pow((pp - s) / (100 - s), 1 / k);
    return e / Math.max(0.05, f);
  }
  // Длительность подхода: дойти до target по медиане, но не перейти guard с вероятностью > q
  function planDuration(o) {
    const { targetPct, guardPct, s, tMed, tSafe, k } = o;
    const minSec = o.minSec ?? 6;
    const byTarget = tMed * fracFor(targetPct, s, k);
    const byGuard = tSafe * fracFor(guardPct, s, k);
    return Math.max(minSec, Math.min(byTarget, byGuard));
  }
  // Форма кривой из пары «Близко» → «На краю»
  function kFromNear(nearElapsed, edgeElapsed, s) {
    if (!(nearElapsed > 2) || !(edgeElapsed > nearElapsed) || s >= 80) return null;
    const fn = nearElapsed / edgeElapsed;
    if (fn < 0.3 || fn > 0.99) return null;
    const k = Math.log((NEAR_PCT - s) / (100 - s)) / Math.log(fn);
    return Number.isFinite(k) ? clamp(k, 1, 3) : null;
  }
  // Остывание в паузе: экспонента, не зависит от того, сколько отдыхаешь
  function coolPct(from, floor, elapsed, recoverSec) {
    const tau = Math.max(6, recoverSec / 2.5);
    if (from <= floor) return from;
    return floor + (from - floor) * Math.exp(-elapsed / tau);
  }
  // «Лестница»: после пика отпускаем до впадины. Разогрев: пик − 3 балла (7→4, 8→5).
  // Края: впадина 5 → 6, растёт с каждым подходом (O'Reilly: 7↘3, 8↘4, 9↘5).
  function valleyPct(peakPct, isEdge, edgeIdx = 0) {
    const v = isEdge ? Math.min(6, 5 + 0.25 * edgeIdx) : Math.max(3.5, pctToScale(peakPct) - 3);
    return scaleToPct(v);
  }
  // Сколько секунд отдыха нужно, чтобы остыть с from до target
  function coolTimeTo(from, floor, target, recoverSec) {
    const tau = Math.max(6, recoverSec / 2.5);
    if (from <= target) return 0;
    const t = Math.max(floor + 1.5, target);
    return tau * Math.log((from - floor) / (t - floor));
  }
  // Учим скорость остывания: за elapsed сек остыл с from до target → новое recover
  function learnCool(p, from, target, elapsed, w = 0.35) {
    if (!(elapsed > 2) || !(from > target + 2)) return;
    const t = Math.max(21.5, target);
    if (from <= t) return;
    const tau = elapsed / Math.log((from - 20) / (t - 20));
    p.recover = clamp(p.recover * (1 - w) + clamp(tau * 2.5, 5, 600) * w, 5, 600);
  }
  // Порог «сухого»: где ты жмёшь. clean — в точку, leak — поздно (−3%), none — рано (+2%)
  function dryThreshold(log, fallback = 106) {
    const pts = (log || []).slice(-8).map((x) => (x.r === 'clean' ? x.p : x.r === 'leak' ? x.p - 3 : x.p + 2));
    if (!pts.length) return { pct: fallback, n: 0 };
    const w = pts.map((_, i) => 1 + i * 0.25); // свежие весят больше
    const pct = pts.reduce((s, v, i) => s + v * w[i], 0) / w.reduce((s, v) => s + v, 0);
    return { pct: clamp((pct * pts.length + fallback * 1.5) / (pts.length + 1.5), 95, 112), n: pts.length };
  }
  // Ступени разогрева: равномерно к потолку, шаг 12% (≈ 1 балл)
  function warmPeaks(nSteps, ceiling) {
    const out = [];
    const top = pctToScale(ceiling);
    for (let i = 0; i < nSteps; i++) out.push(scaleToPct(top - (nSteps - 1 - i))); // шаг ровно 1 балл: 7 → 8
    return out.filter((p) => p >= 35);
  }

  /* ---------- профиль ---------- */
  function newProfile() {
    return { obs: [], warmOffset: [...DEFAULT_WARM], recover: 40, coolConf: 0, curveK: DEFAULT_K,
      fails: 0, sessions: 0, cleanStreak: 0, feelLog: [], dryLog: [] };
  }
  const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
  function sanitizeProfile(raw) {
    const d = newProfile();
    if (!raw || typeof raw !== 'object') return d;
    const obs = Array.isArray(raw.obs) ? raw.obs.filter((o) => o && typeof o === 'object' &&
        Number(o.t) > 0 && Number.isFinite(Number(o.goBefore)) && Number.isFinite(Number(o.s)) &&
        (o.kind === 'exact' || o.kind === 'right' || o.kind === 'left'))
      .map((o) => ({ t: Number(o.t), goBefore: Math.max(0, Number(o.goBefore)), s: Math.max(1, Math.floor(Number(o.s))),
        kind: o.kind, probe: Boolean(o.probe), estimated: Boolean(o.estimated) })) : [];
    const warmOffset = Array.isArray(raw.warmOffset) && raw.warmOffset.length === 4 &&
      raw.warmOffset.every((n) => Number.isFinite(Number(n)) && Number(n) >= 0) ? raw.warmOffset.map(Number) : [...DEFAULT_WARM];
    const feelLog = Array.isArray(raw.feelLog) ? raw.feelLog
      .filter((x) => x && Number.isFinite(Number(x.m)) && Number.isFinite(Number(x.f)))
      .map((x) => ({ m: clamp(Number(x.m), 0, 115), f: clamp(Number(x.f), 0, 115) })).slice(-80) : [];
    return {
      obs, warmOffset, feelLog,
      recover: clamp(num(raw.recover, 40), 5, 600),
      coolConf: clamp(Math.floor(num(raw.coolConf, 0)), 0, 20),
      dryLog: Array.isArray(raw.dryLog) ? raw.dryLog.filter((x) => x && Number.isFinite(Number(x.p)) && ['clean', 'leak', 'none'].includes(x.r))
        .map((x) => ({ p: clamp(Number(x.p), 80, 115), r: x.r })).slice(-30) : [],
      curveK: clamp(num(raw.curveK, DEFAULT_K), 1, 3),
      fails: Math.max(0, Math.floor(num(raw.fails, 0))),
      sessions: Math.max(0, Math.floor(num(raw.sessions, 0))),
      cleanStreak: Math.max(0, Math.floor(num(raw.cleanStreak, 0))),
    };
  }
  function pruneObs(obs, maxTotal = 150, minCold = 40) {
    if (obs.length <= maxTotal) return;
    const coldIdx = [];
    obs.forEach((o, i) => { if (!o.estimated && !o.probe) coldIdx.push(i); });
    const keep = new Set(coldIdx.slice(-minCold));
    for (let i = obs.length - 1; i >= 0 && keep.size < maxTotal; i--) keep.add(i);
    const kept = obs.filter((_, i) => keep.has(i));
    obs.length = 0; obs.push(...kept);
  }
  const coldAnchors = (p) => p.obs.filter((o) => !o.estimated && !o.probe && o.kind === 'exact').length;

  function fitModel(p, excludeSession) {
    const valid = p.obs.filter((o) => (excludeSession === undefined || o.s !== excludeSession) && !o.probe && o.t > 0);
    if (!valid.length) return { mu: PRIOR.mu, sigma: PRIOR.sigma, gamma: PRIOR.gamma, n: 0 };
    const coldCount = valid.filter((o) => !o.estimated).length;
    const onlyCold = coldCount >= 6;
    let maxMu = 0, maxAny = 0;
    for (const o of valid) {
      if (o.s > maxAny) maxAny = o.s;
      if ((!onlyCold || !o.estimated) && o.s > maxMu) maxMu = o.s;
    }
    const decay = 0.96;
    let mu = PRIOR.mu, sigma = PRIOR.sigma, gamma = PRIOR.gamma;
    for (let iter = 0; iter < 12; iter++) {
      let wMuSum = 0;
      const bySession = new Map();
      for (const o of valid) {
        const x = Math.log(1 + o.goBefore / 60);
        const { y, v } = impute(Math.log(clamp(o.t, 3, 3600)), mu - gamma * x, sigma, o.kind);
        const wMu = onlyCold && o.estimated ? 0 : Math.pow(decay, Math.max(0, maxMu - o.s)) * (o.estimated ? 0.25 : 1);
        const wG = Math.pow(decay, Math.max(0, maxAny - o.s)) * (o.estimated ? 0.3 : 1);
        if (wMu > 0) wMuSum += wMu;
        if (!bySession.has(o.s)) bySession.set(o.s, []);
        bySession.get(o.s).push({ x, y, v, wMu, wG });
      }
      let numG = PRIOR.ng * PRIOR.gamma, denG = PRIOR.ng;
      for (const pts of bySession.values()) {
        if (pts.length < 2) continue;
        let sw = 0, swx = 0, swy = 0;
        for (const d of pts) { sw += d.wG; swx += d.wG * d.x; swy += d.wG * d.y; }
        if (sw <= 1e-9) continue;
        const mx = swx / sw, my = swy / sw;
        for (const d of pts) { numG += d.wG * (d.x - mx) * -(d.y - my); denG += d.wG * (d.x - mx) ** 2; }
      }
      gamma = clamp(numG / denG, 0.05, 1.2);
      let numMu = PRIOR.n0 * PRIOR.mu;
      for (const pts of bySession.values()) for (const d of pts) if (d.wMu > 0) numMu += d.wMu * (d.y + gamma * d.x);
      mu = numMu / (PRIOR.n0 + wMuSum);
      let sse = PRIOR.n0 * PRIOR.sigma ** 2 + PRIOR.n0 * (mu - PRIOR.mu) ** 2 + PRIOR.ng * (gamma - PRIOR.gamma) ** 2;
      for (const pts of bySession.values()) for (const d of pts) {
        if (d.wMu <= 0) continue;
        const r = d.y - (mu - gamma * d.x);
        sse += d.wMu * (r * r + d.v);
      }
      sigma = Math.max(0.15, Math.sqrt(sse / (PRIOR.n0 + wMuSum)));
    }
    return { mu, sigma, gamma, n: valid.length };
  }

  function learnWarmOffset(p, warmth, effectiveT, kind, fit) {
    if (warmth === 0 || fit.gamma < 0.05 || !Number.isFinite(effectiveT)) return;
    const lr = 0.2 * Math.min(1, coldAnchors(p) / 6);
    if (lr < 0.04) return;
    const old = p.warmOffset[warmth];
    const xOld = Math.log(1 + Math.max(0, old) / 60);
    const xEst = clamp((fit.mu - Math.log(clamp(effectiveT, 3, 3600))) / fit.gamma, 0, MAX_WARM_X);
    if (kind === 'right' && xEst > xOld) return;
    if (kind === 'left' && xEst < xOld) return;
    const xNew = clamp(xOld + lr * clamp(xEst - xOld, -0.6, 0.6), 0, MAX_WARM_X);
    p.warmOffset[warmth] = 60 * (Math.exp(xNew) - 1);
    p.warmOffset[0] = 0;
    for (let i = 1; i < 4; i++) p.warmOffset[i] = Math.max(p.warmOffset[i], p.warmOffset[i - 1] + 30);
  }

  // Точность чувства шкалы: средняя ошибка и сдвиг (ощущение − модель), в %
  function feelStats(log, last = 30) {
    const xs = (log || []).slice(-last);
    if (!xs.length) return null;
    let mae = 0, bias = 0;
    for (const x of xs) { mae += Math.abs(x.f - x.m); bias += x.f - x.m; }
    return { n: xs.length, mae: mae / xs.length, bias: bias / xs.length };
  }

  /* ---------- игра ---------- */
  class Game {
    constructor(p, level, warmth = 0, onSave = () => {}) {
      this.p = p; this.level = level; this.onSave = onSave;
      this.edge = 0; this.inGo = false; this.goStart = 0; this.sessionFails = 0;
      this.sessionResiduals = []; this.liveShift = 0; this.feltInCycle = 0; this.feltTotal = 0;
      this.nearElapsed = null; this.cycleStartPct = 0;
      const last = p.obs.length ? p.obs[p.obs.length - 1].s : 0;
      this.sessionId = Math.max(p.sessions + 1, last + 1);
      this.warmth = warmth;
      this.goTotal = p.warmOffset[warmth];
      this.rawGoTotal = p.warmOffset[warmth];
      this.probe = warmth > 0;
      this.sigmaBoost = 1 + 0.25 * warmth;
      this.baseFit = fitModel(p, this.sessionId);
    }
    dist() {
      const { mu, sigma, gamma } = this.baseFit;
      const m = this.sessionResiduals.length;
      const raw = m ? this.sessionResiduals.reduce((a, b) => a + b, 0) / (m + 1.5) : 0;
      const delta = clamp(raw, -1.5 * sigma, 1.5 * sigma);
      const muEdge = mu - gamma * Math.log(1 + Math.max(0, this.goTotal) / 60) + delta;
      const sigmaObs = Math.max(0.15, sigma * Math.sqrt(0.65 + 0.35 / (1 + m)));
      const sigmaPred = Math.max(0.12, (sigmaObs * this.sigmaBoost) / Math.sqrt(1 + 0.5 * this.feltTotal));
      return { muEdge, sigmaObs, sigmaPred };
    }
    tMed() { return Math.exp(this.dist().muEdge + this.liveShift); }
    tQuant(q) { const d = this.dist(); return Math.exp(d.muEdge + this.liveShift + invCdf(q) * d.sigmaPred); }

    startGo(nowSec, startPct) {
      this.goStart = nowSec; this.inGo = true; this.liveShift = 0; this.feltInCycle = 0;
      this.nearElapsed = null; this.cycleStartPct = startPct;
    }
    // Ощущение игрока во время подхода → сдвиг прогноза T (только текущая сессия)
    applyFelt(elapsed, feltPct, weight, countInfo = true) {
      if (!this.inGo || !(elapsed > 1.5)) return false;
      const k = this.p.curveK;
      const T = impliedT(elapsed, feltPct, this.cycleStartPct, k);
      const shift = Math.log(T) - this.dist().muEdge;
      this.liveShift = clamp(this.liveShift * (1 - weight) + shift * weight, -1.3, 1.3);
      this.feltInCycle++;
      if (countInfo) this.feltTotal++; // сужает неопределённость только «настоящая» сверка
      return true;
    }
    // Ощущение НИЖЕ стартового уровня: значит, остыл сильнее, чем думала модель —
    // двигаем старт подхода, а не растягиваем T до бесконечности
    rebaseStart(elapsed, feltPct) {
      if (!this.inGo) return false;
      const u = Math.pow(clamp(elapsed / this.tMed(), 0, 1), this.p.curveK);
      if (u >= 0.9) return false;
      const s = (feltPct - 100 * u) / (1 - u);
      if (!(s >= 0) || s >= this.cycleStartPct) return false;
      this.cycleStartPct = s;
      return true;
    }
    resetLiveShift() { this.liveShift = 0; }
    markNear(nowSec) {
      if (!this.inGo || this.nearElapsed !== null) return false;
      this.nearElapsed = Math.max(0, nowSec - this.goStart);
      return true;
    }

    record(rawSec, kind) {
      if (!Number.isFinite(rawSec)) return;
      this.inGo = false;
      const t = clamp(rawSec, 3, 3600);
      const goBeforeObs = this.rawGoTotal;
      const isProbe = this.probe;
      const estimated = this.warmth > 0;
      const { mu, gamma } = this.baseFit;

      if (isProbe && kind === 'exact' && gamma >= 0.05) {
        const xC = clamp((mu - Math.log(t)) / gamma, 0, MAX_WARM_X);
        const leftover = Math.log(t) - (mu - gamma * xC);
        if (Math.abs(leftover) > 1e-6) this.sessionResiduals.push(leftover);
        learnWarmOffset(this.p, this.warmth, t, kind, this.baseFit);
        this.p.obs.push({ t, goBefore: goBeforeObs, s: this.sessionId, kind, probe: true, estimated: true });
        pruneObs(this.p.obs);
        this.goTotal = 60 * (Math.exp(xC) - 1) + t;
        this.rawGoTotal += t;
        this.sigmaBoost = 1; this.probe = false;
        this.onSave(); return;
      }

      const predBase = this.baseFit.mu - this.baseFit.gamma * Math.log(1 + Math.max(0, this.goTotal) / 60);
      const { muEdge, sigmaObs } = this.dist();
      let resid;
      if (kind === 'right' && this.feltInCycle > 0) {
        // отсечка без края, но игрок сообщал ощущения — они точнее импутации
        resid = muEdge + this.liveShift - predBase;
      } else {
        resid = impute(Math.log(t), muEdge, sigmaObs, kind).y - predBase;
      }
      this.sessionResiduals.push(resid);
      this.p.obs.push({ t, goBefore: goBeforeObs, s: this.sessionId, kind, probe: isProbe, estimated });
      pruneObs(this.p.obs);
      this.goTotal += t; this.rawGoTotal += t;
      if (isProbe) {
        learnWarmOffset(this.p, this.warmth, Math.exp(predBase + resid), kind, this.baseFit);
        this.sigmaBoost = 1; this.probe = false;
      }
      this.onSave();
    }
    pressEdge(nowSec) {
      if (!this.inGo) return;
      const elapsed = nowSec - this.goStart;
      const k = kFromNear(this.nearElapsed, elapsed, this.cycleStartPct);
      if (k !== null) this.p.curveK = round1(clamp(0.75 * this.p.curveK + 0.25 * k, 1, 3));
      this.record(elapsed, 'exact');
      return elapsed;
    }
    cutSilently(nowSec) { if (this.inGo) this.record(nowSec - this.goStart, 'right'); }
    pressFailed(nowSec) {
      this.p.fails++; this.sessionFails++;
      if (this.inGo) this.record(nowSec - this.goStart, 'left'); else this.onSave();
    }
    pressReady(restSec) {
      if (!Number.isFinite(restSec)) return;
      this.p.recover = this.p.recover * 0.7 + clamp(restSec, 5, 600) * 0.3;
      this.onSave();
    }
    stopSeconds() {
      const hard = this.level === 'hard' ? 0.75 : 1;
      return Math.max(10, this.p.recover * hard * (1 + 0.08 * this.edge));
    }
    finishSession(applyAuto = true) {
      this.inGo = false;
      this.p.sessions = Math.max(this.p.sessions + 1, this.sessionId);
      let nextLevel = this.level, leveledUp = false;
      if (this.sessionFails === 0) {
        this.p.cleanStreak++;
        if (applyAuto && this.p.sessions >= 3 && this.p.cleanStreak >= 2 && this.level !== 'hard') {
          nextLevel = this.level === 'easy' ? 'normal' : 'hard'; leveledUp = true; this.p.cleanStreak = 0;
        }
      } else {
        this.p.cleanStreak = 0;
        if (applyAuto) nextLevel = this.level === 'hard' ? 'normal' : 'easy';
      }
      this.onSave();
      return { nextLevel, leveledUp };
    }
  }

  // Прогноз плана сессии (для превью на старте)
  function previewPlan(p, opts) {
    const fit = fitModel(p);
    const k = p.curveK;
    const lvl = LEVELS[opts.level];
    let goTotal = p.warmOffset[opts.warmth];
    let s = [5, 30, 55, 85][opts.warmth];
    let total = 0;
    const steps = [];
    const run = (target, guard, q, isEdge) => {
      const T = Math.exp(fit.mu - fit.gamma * Math.log(1 + goTotal / 60));
      const Tq = T * Math.exp(invCdf(q) * fit.sigma);
      const dur = planDuration({ targetPct: target, guardPct: guard, s, tMed: T, tSafe: Tq, k });
      const peak = Math.min(100, pctAt(dur, T, s, k));
      steps.push({ isEdge, target, peak: Math.round(peak), dur });
      goTotal += dur; total += dur;
      const need = coolTimeTo(peak, 20, valleyPct(peak, isEdge, steps.filter((x) => x.isEdge).length - 1), p.recover);
      const rest = isEdge ? clamp(Math.max(p.recover, need), 10, 150) : clamp(need, 8, 90);
      total += rest;
      s = coolPct(peak, 20, rest, p.recover);
    };
    if (opts.warmth === 3) { total += 18; s = coolPct(85, 20, 18, p.recover); }
    for (const t of opts.peaks) if (s < t - 3) run(t, WARM_GUARD_PCT, WARM_GUARD_Q, false);
    for (let i = 0; i < opts.edges; i++) run(lvl.edgePeak, 100, lvl.safeQ, true);
    return { steps, totalSec: total, fit };
  }

  const api = { clamp, round1, LEVELS, PRIOR, NEAR_PCT, DEFAULT_K, WARM_GUARD_PCT, WARM_GUARD_Q,
    pctToScale, scaleToPct, cdf, invCdf, impute, pctAt, fracFor, impliedT, planDuration, kFromNear,
    coolPct, coolTimeTo, valleyPct, learnCool, dryThreshold, warmPeaks, newProfile, sanitizeProfile, pruneObs, fitModel, learnWarmOffset,
    coldAnchors, feelStats, Game, previewPlan };

  /* ---------- самотесты (открой файл с #test) ---------- */
  api.selfTest = function () {
    const res = [];
    const ok = (name, cond) => res.push({ name, pass: Boolean(cond) });
    const near = (a, b, eps) => Math.abs(a - b) <= eps;
    ok('invCdf(0.5)=0', near(invCdf(0.5), 0, 1e-4));
    ok('invCdf(0.1)≈-1.2816', near(invCdf(0.1), -1.2816, 2e-3));
    ok('cdf(invCdf(p))=p', near(cdf(invCdf(0.83)), 0.83, 1e-4));
    ok('pctAt(T)=100', near(pctAt(100, 100, 10, 1.6), 100, 1e-9));
    ok('fracFor обратна pctAt', near(pctAt(80 * fracFor(70, 20, 1.7), 80, 20, 1.7), 70, 1e-6));
    ok('impliedT обратна pctAt', near(pctAt(40, impliedT(40, 65, 10, 1.6), 10, 1.6), 65, 1e-6));
    const dWarm = planDuration({ targetPct: 85, guardPct: 98, s: 5, tMed: 180, tSafe: 180 * Math.exp(invCdf(WARM_GUARD_Q) * 0.3), k: 1.6 });
    ok('разогрев: медиана < 98%', pctAt(dWarm, 180, 5, 1.6) < 98);
    ok('разогрев: пессимистичный T тоже < 98%', pctAt(dWarm, 180 * Math.exp(invCdf(WARM_GUARD_Q) * 0.3), 5, 1.6) <= 98.01);
    ok('kFromNear: k=1.6 восстанавливается', near(kFromNear(100 * Math.pow(0.9, 1 / 1.6), 100, 0), 1.6, 0.01));
    ok('kFromNear: слишком рано → null', kFromNear(10, 100, 0) === null);
    ok('остывание не ниже пола', coolPct(90, 20, 9999, 40) >= 20 && coolPct(90, 20, 9999, 40) < 20.01);
    ok('лестница: 7→4, 8→5', Math.abs(pctToScale(valleyPct(75, false)) - 4) < 1e-9 && Math.abs(pctToScale(valleyPct(87.5, false)) - 5) < 1e-9);
    ok('время остывания до впадины сходится', Math.abs(coolPct(75, 20, coolTimeTo(75, 20, 37.5, 40), 40) - 37.5) < 0.01);
    { const p = { recover: 40 }; learnCool(p, 100, 37.5, coolTimeTo(100, 20, 37.5, 80), 1);
      ok('learnCool восстанавливает скорость остывания', Math.abs(p.recover - 80) < 0.5); }
    ok('порог сухого: протечки сдвигают раньше', dryThreshold([{ p: 106, r: 'leak' }, { p: 106, r: 'leak' }]).pct < 106);
    ok('порог сухого: без данных = 9.5', Math.abs(pctToScale(dryThreshold([]).pct) - 9.48) < 0.01);
    ok('остывание монотонно', coolPct(90, 20, 10, 40) > coolPct(90, 20, 20, 40));
    ok('ступени ≤ потолка', warmPeaks(3, 85).every((x) => x <= 85) && warmPeaks(3, 85).length === 3);
    // модель учится: 8 точных холодных замеров по ~120 c → mu ≈ ln(120)
    const p = newProfile();
    for (let s = 1; s <= 8; s++) p.obs.push({ t: 120 * (s % 2 ? 1.05 : 0.95), goBefore: 0, s, kind: 'exact', probe: false, estimated: false });
    const f = fitModel(p);
    ok('fitModel: медиана ~120с', near(Math.exp(f.mu), 120, 12));
    // ощущение «выше модели» укорачивает прогноз
    const g = new Game(sanitizeProfile(p), 'normal', 0);
    g.startGo(0, 5);
    const T0 = g.tMed();
    g.applyFelt(30, 60, 1);
    ok('ощущение выше → T короче', g.tMed() < T0);
    ok('ощущение точно воспроизводится (w=1)', near(pctAt(30, g.tMed(), 5, g.p.curveK), 60, 0.5));
    g.resetLiveShift();
    ok('сброс поправки', near(g.tMed(), T0, 1e-9));
    g.startGo(0, 40);
    ok('ощущение ниже старта двигает старт, а не T', g.rebaseStart(10, 30) && g.cycleStartPct < 30 && near(g.tMed(), T0, 1e-9));
    ok('после сдвига старта шкала = ощущению', near(pctAt(10, g.tMed(), g.cycleStartPct, g.p.curveK), 30, 1e-6));
    const g2 = new Game(sanitizeProfile(p), 'normal', 0); g2.startGo(0, 5);
    const sp0 = g2.dist().sigmaPred; g2.applyFelt(20, 40, 1, false);
    ok('кнопки ± не сужают неопределённость', near(g2.dist().sigmaPred, sp0, 1e-12));
    const sp = sanitizeProfile({ obs: [{ t: 'x' }], warmOffset: [1, 2], recover: 99999 });
    ok('санитайзер чинит мусор', sp.obs.length === 0 && sp.warmOffset.length === 4 && sp.recover === 600);
    return res;
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.EdgeModel = api;
})(typeof window !== 'undefined' ? window : globalThis);

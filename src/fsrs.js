// Direct 1:1 port of Sources/OcclusionCore/Scheduling/FSRS.swift, StudyQueue.swift, and Models.swift

export const DEFAULT_WEIGHTS = [
  0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722, 0.1666, 0.796,
  1.4835, 0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1542
];

export const Rating = {
  AGAIN: 1,
  HARD: 2,
  GOOD: 3,
  EASY: 4
};

const STABILITY_MIN = 0.001;
const SECONDS_PER_DAY = 86400;

export function cardAnchor(card) {
  if (!card.rects || card.rects.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
  let best = card.rects[0];
  for (let i = 1; i < card.rects.length; i++) {
    const r = card.rects[i];
    if (r.y < best.y || (r.y === best.y && r.x < best.x)) best = r;
  }
  return best;
}

export function compareCardDocumentOrder(a, b) {
  if (a.pageIndex !== b.pageIndex) return a.pageIndex - b.pageIndex;
  const ra = cardAnchor(a);
  const rb = cardAnchor(b);
  if (Math.abs(ra.y - rb.y) > 0.0001) return ra.y - rb.y;
  if (Math.abs(ra.x - rb.x) > 0.0001) return ra.x - rb.x;
  return (a.createdAt || 0) - (b.createdAt || 0);
}

export function formatInterval(seconds) {
  if (seconds < 60) return '<1m';
  const m = seconds / 60;
  if (m < 60) return `${Math.round(m)}m`;
  const h = m / 60;
  if (h < 24) return `${Math.round(h)}h`;
  const d = h / 24;
  if (d < 30) return `${Math.round(d)}d`;
  if (d < 365) return `${Math.round(d / 30)}mo`;
  return `${(d / 365).toFixed(1)}y`;
}

export function startOfNextDayMs(nowMs) {
  const d = new Date(nowMs);
  d.setHours(24, 0, 0, 0);
  return d.getTime();
}

function uuidToBytes(uuidStr) {
  const hex = String(uuidStr || '').replace(/-/g, '').padEnd(32, '0').slice(0, 32);
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16) || 0;
  }
  return bytes;
}

const MASK64 = (1n << 64n) - 1n;

function fuzzFraction(cardId, reps) {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const bytes = uuidToBytes(cardId);
  for (const b of bytes) {
    hash ^= BigInt(b);
    hash = (hash * prime) & MASK64;
  }
  let r = BigInt.asUintN(64, BigInt(reps));
  for (let i = 0; i < 8; i++) {
    hash ^= r & 0xffn;
    hash = (hash * prime) & MASK64;
    r >>= 8n;
  }
  hash = (hash + 0x9e3779b97f4a7c15n) & MASK64;
  hash = ((hash ^ (hash >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
  hash = ((hash ^ (hash >> 27n)) * 0x94d049bb133111ebn) & MASK64;
  hash = hash ^ (hash >> 31n);
  return Number(hash >> 11n) / Number(1n << 53n);
}

export class FSRSScheduler {
  constructor(params = {}) {
    this.weights = params.weights || DEFAULT_WEIGHTS;
    this.desiredRetention = params.desiredRetention ?? 0.9;
    this.learningSteps = params.learningSteps || [60, 600];
    this.relearningSteps = params.relearningSteps || [600];
    this.maximumIntervalDays = params.maximumIntervalDays ?? 36500;
    this.enableFuzz = params.enableFuzz ?? true;
  }

  w(i) {
    return i < this.weights.length ? this.weights[i] : DEFAULT_WEIGHTS[i];
  }

  get decay() {
    return -Math.max(this.w(20), 1e-6);
  }

  get factor() {
    return Math.pow(0.9, 1.0 / this.decay) - 1.0;
  }

  clampDifficulty(d) {
    return Math.min(10.0, Math.max(1.0, d));
  }

  initialStability(rating) {
    return Math.max(STABILITY_MIN, this.w(rating - 1));
  }

  initialDifficulty(rating) {
    const raw = this.w(4) - Math.exp(this.w(5) * (rating - 1)) + 1.0;
    return this.clampDifficulty(raw);
  }

  nextDifficulty(d, rating) {
    const deltaD = -this.w(6) * (rating - 3);
    const damped = d + (deltaD * (10.0 - d)) / 9.0;
    const target = this.initialDifficulty(Rating.EASY);
    const meanReverted = this.w(7) * target + (1.0 - this.w(7)) * damped;
    return this.clampDifficulty(meanReverted);
  }

  shortTermStability(s, rating) {
    const safeS = Math.max(STABILITY_MIN, s);
    let increase = Math.exp(this.w(17) * (rating - 3 + this.w(18))) * Math.pow(safeS, -this.w(19));
    if (rating === Rating.GOOD || rating === Rating.EASY) {
      increase = Math.max(increase, 1.0);
    }
    return Math.max(STABILITY_MIN, safeS * increase);
  }

  retrievability(elapsedDays, stability) {
    if (stability <= 0) return 0.0;
    const t = Math.max(0.0, elapsedDays);
    return Math.pow(1.0 + this.factor * (t / stability), this.decay);
  }

  nextRecallStability(d, s, r, rating) {
    const hardPenalty = rating === Rating.HARD ? this.w(15) : 1.0;
    const easyBonus = rating === Rating.EASY ? this.w(16) : 1.0;
    const mult =
      Math.exp(this.w(8)) *
        (11.0 - d) *
        Math.pow(s, -this.w(9)) *
        (Math.exp(this.w(10) * (1.0 - r)) - 1.0) *
        hardPenalty *
        easyBonus +
      1.0;
    return Math.max(STABILITY_MIN, s * mult);
  }

  nextForgetStability(d, s, r) {
    const raw =
      this.w(11) *
      Math.pow(d, -this.w(12)) *
      (Math.pow(s + 1.0, this.w(13)) - 1.0) *
      Math.exp(this.w(14) * (1.0 - r));
    const cap = s / Math.exp(this.w(17) * this.w(18));
    return Math.max(STABILITY_MIN, Math.min(raw, cap));
  }

  nextStability(d, s, r, rating) {
    return rating === Rating.AGAIN
      ? this.nextForgetStability(d, s, r)
      : this.nextRecallStability(d, s, r, rating);
  }

  applyFuzz(intervalDays, maxDays, cardId, reps) {
    const delta =
      1.0 +
      0.15 * Math.max(Math.min(intervalDays, 7.0) - 2.5, 0.0) +
      0.10 * Math.max(Math.min(intervalDays, 20.0) - 7.0, 0.0) +
      0.05 * Math.max(intervalDays - 20.0, 0.0);
    const minIvl = Math.max(2.0, Math.round(intervalDays - delta));
    const maxIvl = Math.min(Math.round(intervalDays + delta), Math.max(2.0, Math.round(maxDays)));
    if (maxIvl <= minIvl) return Math.min(minIvl, maxDays);
    const u = fuzzFraction(cardId, reps);
    const fuzzed = minIvl + Math.floor(u * (maxIvl - minIvl + 1.0));
    return Math.min(Math.max(fuzzed, minIvl), maxIvl);
  }

  nextIntervalDays(s, cardId, reps) {
    const retention = Math.min(Math.max(this.desiredRetention, 0.01), 0.99);
    const maxDays = Math.max(1.0, this.maximumIntervalDays);
    const rawDays = (s / this.factor) * (Math.pow(retention, 1.0 / this.decay) - 1.0);
    const clamped = Math.min(Math.max(Math.round(rawDays), 1.0), maxDays);
    if (!this.enableFuzz || clamped < 2.5) return clamped;
    return this.applyFuzz(clamped, maxDays, cardId, reps);
  }

  hardStepInterval(steps, step) {
    if (step === 0) {
      if (steps.length === 1) return steps[0] * 1.5;
      return (steps[0] + steps[1]) / 2.0;
    }
    return steps[step];
  }

  scheduleStep(steps, currentStep, isNew, targetPhase, rating, stability, cardId, reps) {
    if (!steps.length) {
      return {
        phase: 'review',
        step: 0,
        interval: this.nextIntervalDays(stability, cardId, reps) * SECONDS_PER_DAY
      };
    }
    const clampedStep = Math.min(Math.max(currentStep, 0), steps.length - 1);
    if (rating === Rating.AGAIN) {
      return { phase: targetPhase, step: 0, interval: steps[0] };
    }
    if (rating === Rating.HARD) {
      const idx = isNew ? 0 : clampedStep;
      return { phase: targetPhase, step: idx, interval: this.hardStepInterval(steps, idx) };
    }
    if (rating === Rating.GOOD) {
      const nextIdx = (isNew ? 0 : clampedStep) + 1;
      if (nextIdx >= steps.length) {
        return {
          phase: 'review',
          step: 0,
          interval: this.nextIntervalDays(stability, cardId, reps) * SECONDS_PER_DAY
        };
      }
      return { phase: targetPhase, step: nextIdx, interval: steps[nextIdx] };
    }
    return {
      phase: 'review',
      step: 0,
      interval: this.nextIntervalDays(stability, cardId, reps) * SECONDS_PER_DAY
    };
  }

  schedule(state, cardId, rating, nowMs = Date.now()) {
    const phaseBefore = state?.phase || 'new';
    const nextReps = (state?.reps || 0) + 1;
    let nextLapses = state?.lapses || 0;

    let newStability;
    let newDifficulty;
    let nextPhase;
    let nextStep;
    let intervalSeconds;

    if (phaseBefore === 'new') {
      newStability = this.initialStability(rating);
      newDifficulty = this.initialDifficulty(rating);
      const res = this.scheduleStep(
        this.learningSteps,
        0,
        true,
        'learning',
        rating,
        newStability,
        cardId,
        nextReps
      );
      nextPhase = res.phase;
      nextStep = res.step;
      intervalSeconds = res.interval;
    } else if (phaseBefore === 'learning' || phaseBefore === 'relearning') {
      const steps = phaseBefore === 'relearning' ? this.relearningSteps : this.learningSteps;
      const targetPhase = phaseBefore === 'relearning' ? 'relearning' : 'learning';
      if ((state.stability || 0) <= 0) {
        newStability = this.initialStability(rating);
        newDifficulty =
          (state.difficulty || 0) > 0
            ? this.nextDifficulty(this.clampDifficulty(state.difficulty), rating)
            : this.initialDifficulty(rating);
      } else {
        const currentD = this.clampDifficulty(state.difficulty > 0 ? state.difficulty : 5.0);
        const currentS = Math.max(STABILITY_MIN, state.stability);
        const elapsedDays = state.lastReview
          ? Math.max(0.0, (nowMs - state.lastReview) / 1000 / SECONDS_PER_DAY)
          : 0.0;
        if (elapsedDays < 1.0) {
          newStability = this.shortTermStability(currentS, rating);
        } else {
          const r = this.retrievability(elapsedDays, currentS);
          newStability = this.nextStability(currentD, currentS, r, rating);
        }
        newDifficulty = this.nextDifficulty(currentD, rating);
      }
      const res = this.scheduleStep(
        steps,
        state.step || 0,
        false,
        targetPhase,
        rating,
        newStability,
        cardId,
        nextReps
      );
      nextPhase = res.phase;
      nextStep = res.step;
      intervalSeconds = res.interval;
    } else {
      const currentS = Math.max(STABILITY_MIN, state.stability);
      const currentD = this.clampDifficulty(state.difficulty > 0 ? state.difficulty : 5.0);
      const elapsedDays = state.lastReview
        ? Math.max(0.0, (nowMs - state.lastReview) / 1000 / SECONDS_PER_DAY)
        : 0.0;
      if (elapsedDays < 1.0) {
        newStability = this.shortTermStability(currentS, rating);
      } else {
        const r = this.retrievability(elapsedDays, currentS);
        newStability = this.nextStability(currentD, currentS, r, rating);
      }
      newDifficulty = this.nextDifficulty(currentD, rating);
      if (rating === Rating.AGAIN) {
        nextLapses += 1;
        if (this.relearningSteps.length > 0) {
          nextPhase = 'relearning';
          nextStep = 0;
          intervalSeconds = this.relearningSteps[0];
        } else {
          nextPhase = 'review';
          nextStep = 0;
          intervalSeconds = this.nextIntervalDays(newStability, cardId, nextReps) * SECONDS_PER_DAY;
        }
      } else {
        nextPhase = 'review';
        nextStep = 0;
        intervalSeconds = this.nextIntervalDays(newStability, cardId, nextReps) * SECONDS_PER_DAY;
      }
    }

    const dueMs = nowMs + intervalSeconds * 1000;
    return {
      state: {
        cardId,
        phase: nextPhase,
        stability: newStability,
        difficulty: newDifficulty,
        due: dueMs,
        lastReview: nowMs,
        step: nextStep,
        reps: nextReps,
        lapses: nextLapses
      },
      log: {
        id: (globalThis.crypto?.randomUUID?.() || `${nowMs}-${Math.random()}`).toUpperCase(),
        cardId,
        rating,
        reviewedAt: nowMs,
        phaseBefore,
        scheduledInterval: intervalSeconds,
        stabilityAfter: newStability,
        difficultyAfter: newDifficulty
      }
    };
  }

  previewIntervals(state, cardId, nowMs = Date.now()) {
    const out = {};
    for (const r of [Rating.AGAIN, Rating.HARD, Rating.GOOD, Rating.EASY]) {
      const res = this.schedule(state, cardId, r, nowMs);
      out[r] = (res.state.due - nowMs) / 1000;
    }
    return out;
  }
}

export function isInSession(state, nextDayMs) {
  if (!state || state.phase === 'new') return true;
  return state.due < nextDayMs;
}

export function computeDeckCounts(cards, reviewStates, nowMs = Date.now()) {
  const nextDay = startOfNextDayMs(nowMs);
  let newCount = 0;
  let learningCount = 0;
  let dueCount = 0;
  let totalCards = 0;
  const pages = new Set();
  for (const card of cards) {
    totalCards++;
    pages.add(card.pageIndex);
    if (card.isSuspended) continue;
    const st = reviewStates[card.id];
    const phase = st?.phase || 'new';
    if (phase === 'new') newCount++;
    else if (phase === 'learning' || phase === 'relearning') {
      if (st.due < nextDay) learningCount++;
    } else if (phase === 'review') {
      if (st.due < nextDay) dueCount++;
    }
  }
  return { newCount, learningCount, dueCount, totalCards, pagesWithCards: pages.size };
}

export class StudyQueue {
  constructor(cards, reviewStates, scheduler, learnAheadSec = 20 * 60) {
    this.scheduler = scheduler;
    this.learnAheadMs = learnAheadSec * 1000;
    this.states = { ...reviewStates };
    this.answeredCount = 0;
    const nowMs = Date.now();
    const nextDay = startOfNextDayMs(nowMs);
    const seen = new Set();
    this.sessionCards = [];
    for (const c of cards) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      if (!c.isSuspended && isInSession(this.states[c.id], nextDay)) {
        this.sessionCards.push(c);
      }
    }
    this.currentCardId = this.selectNextCardId(nowMs);
  }

  get current() {
    if (this.currentCardId) {
      const found = this.sessionCards.find((c) => c.id === this.currentCardId);
      if (found) return found;
    }
    this.currentCardId = this.selectNextCardId(Date.now());
    return this.sessionCards.find((c) => c.id === this.currentCardId) || null;
  }

  get currentState() {
    const c = this.current;
    return c ? this.states[c.id] || null : null;
  }

  get counts() {
    const nextDay = startOfNextDayMs(Date.now());
    let newCount = 0;
    let learningCount = 0;
    let reviewCount = 0;
    for (const card of this.sessionCards) {
      const st = this.states[card.id];
      const phase = st?.phase || 'new';
      if (phase === 'new') newCount++;
      else if (phase === 'learning' || phase === 'relearning') {
        if (st.due < nextDay) learningCount++;
      } else if (phase === 'review') {
        if (st.due < nextDay) reviewCount++;
      }
    }
    return { new: newCount, learning: learningCount, review: reviewCount };
  }

  get isFinished() {
    return this.current === null;
  }

  previewIntervals() {
    const c = this.current;
    if (!c) return {};
    return this.scheduler.previewIntervals(this.states[c.id], c.id, Date.now());
  }

  answer(rating) {
    const card = this.current;
    if (!card) return null;
    const nowMs = Date.now();
    const previousState = this.states[card.id] ? { ...this.states[card.id] } : null;
    const { state, log } = this.scheduler.schedule(previousState, card.id, rating, nowMs);
    this.states[card.id] = state;
    this.answeredCount++;
    const nextDay = startOfNextDayMs(nowMs);
    if (!isInSession(state, nextDay)) {
      this.sessionCards = this.sessionCards.filter((c) => c.id !== card.id);
    }
    this.currentCardId = this.selectNextCardId(nowMs);
    return { card, previousState, state, log };
  }

  restoreReview(card, previousState, orderedIds) {
    if (previousState) this.states[card.id] = previousState;
    else delete this.states[card.id];
    if (!this.sessionCards.some((c) => c.id === card.id)) {
      const rank = new Map(orderedIds.map((id, i) => [id, i]));
      this.sessionCards.push(card);
      this.sessionCards.sort((a, b) => (rank.get(a.id) ?? 1e9) - (rank.get(b.id) ?? 1e9));
    }
    if (this.answeredCount > 0) this.answeredCount--;
    this.currentCardId = card.id;
  }

  remove(cardId) {
    this.sessionCards = this.sessionCards.filter((c) => c.id !== cardId);
    delete this.states[cardId];
    if (this.currentCardId === cardId) {
      this.currentCardId = this.selectNextCardId(Date.now());
    }
  }

  selectNextCardId(nowMs) {
    const nextDay = startOfNextDayMs(nowMs);
    const dueLearning = this.earliestLearningCard(nowMs);
    if (dueLearning) return dueLearning.id;

    const dueReview = this.sessionCards.find((c) => {
      const st = this.states[c.id];
      return st && st.phase === 'review' && st.due < nextDay;
    });
    if (dueReview) return dueReview.id;

    const newCard = this.sessionCards.find((c) => (this.states[c.id]?.phase || 'new') === 'new');
    if (newCard) return newCard.id;

    const aheadLearning = this.earliestLearningCard(nowMs + this.learnAheadMs);
    if (aheadLearning) return aheadLearning.id;

    return null;
  }

  earliestLearningCard(cutoffMs) {
    let best = null;
    let bestDue = Infinity;
    for (const c of this.sessionCards) {
      const st = this.states[c.id];
      if (!st || (st.phase !== 'learning' && st.phase !== 'relearning')) continue;
      if (st.due <= cutoffMs && st.due < bestDue) {
        best = c;
        bestDue = st.due;
      }
    }
    return best;
  }
}

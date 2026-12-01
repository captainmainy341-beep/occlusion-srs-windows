import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FSRSScheduler,
  StudyQueue,
  Rating,
  formatInterval,
  computeDeckCounts,
  compareCardDocumentOrder
} from '../src/fsrs.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, '..');

// 1. Verify bundled library data & PDFs
const libPath = path.join(root, 'bundled-data', 'library.json');
assert.ok(fs.existsSync(libPath), 'bundled-data/library.json must exist');
const lib = JSON.parse(fs.readFileSync(libPath, 'utf8'));

assert.equal(lib.decks.length, 2, 'Expected 2 bundled decks');
assert.ok(lib.cards.length >= 455, `Expected >=455 cards, got ${lib.cards.length}`);
assert.equal(Object.keys(lib.reviewStates).length, 0, 'Fresh start must have 0 reviewStates');
assert.equal(lib.reviewLogs.length, 0, 'Fresh start must have 0 reviewLogs');

for (const deck of lib.decks) {
  const pdfPath = path.join(root, 'bundled-data', deck.pdfRelativePath);
  assert.ok(fs.existsSync(pdfPath), `Missing PDF for deck ${deck.id}: ${pdfPath}`);
  assert.ok(fs.statSync(pdfPath).size > 10000, `PDF too small: ${pdfPath}`);
}

for (const card of lib.cards) {
  assert.ok(Array.isArray(card.rects) && card.rects.length > 0, `Card ${card.id} missing rects`);
  for (const r of card.rects) {
    assert.ok(r.x >= 0 && r.x <= 1 && r.y >= 0 && r.y <= 1, `Rect out of bounds on card ${card.id}`);
    assert.ok(r.width > 0 && r.height > 0, `Rect zero size on card ${card.id}`);
  }
}

// 2. Verify FSRS-6 scheduler behavior
const scheduler = new FSRSScheduler();
const now = Date.UTC(2026, 11, 1, 12, 0, 0);
const cardId = lib.cards[0].id;

const previews = scheduler.previewIntervals(null, cardId, now);
assert.equal(formatInterval(previews[Rating.AGAIN]), '1m');
assert.equal(formatInterval(previews[Rating.HARD]), '6m');
assert.equal(formatInterval(previews[Rating.GOOD]), '10m');
assert.ok(previews[Rating.EASY] >= 86400, 'Easy on new card should schedule >= 1 day');

const { state: s1 } = scheduler.schedule(null, cardId, Rating.GOOD, now);
assert.equal(s1.phase, 'learning');
assert.equal(s1.step, 1);

const { state: s2 } = scheduler.schedule(s1, cardId, Rating.GOOD, now + 600_000);
assert.equal(s2.phase, 'review');
assert.ok(s2.stability > 0 && s2.difficulty >= 1 && s2.difficulty <= 10);

// 3. Verify StudyQueue & counts
const ordered = [...lib.cards].sort(compareCardDocumentOrder);
const counts = computeDeckCounts(ordered, lib.reviewStates, now);
assert.equal(counts.totalCards, lib.cards.length);
assert.ok(counts.newCount > 0);

const queue = new StudyQueue(ordered, lib.reviewStates, scheduler);
assert.ok(queue.current !== null);
const firstId = queue.current.id;
const ans = queue.answer(Rating.EASY);
assert.equal(ans.card.id, firstId);
assert.equal(queue.answeredCount, 1);
assert.notEqual(queue.current?.id, firstId);

console.log(`PASS: ${lib.decks.length} decks, ${lib.cards.length} cards, FSRS-6 & StudyQueue verified.`);

import {
  FSRSScheduler,
  StudyQueue,
  Rating,
  compareCardDocumentOrder,
  computeDeckCounts,
  formatInterval
} from './fsrs.js';

const api = window.occlusionAPI;
const appEl = document.getElementById('app');
const toastEl = document.getElementById('toast');

let pdfjsLib = null;
const pdfDocCache = new Map(); // deckId -> PDFDocumentProxy

const state = {
  library: null,
  view: 'library', // 'library' | 'review' | 'editor'
  selectedFilter: 'all', // 'all' | 'unfiled' | folderId
  theme: 'dark',
  // Review state
  review: null,
  // Editor state
  editor: null
};

let toastTimer = null;
function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.add('hidden'), 2600);
}

function applyTheme(theme) {
  state.theme = theme;
  const resolved =
    theme === 'system'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light'
      : theme;
  document.documentElement.dataset.theme = resolved;
}

async function ensurePdfJs() {
  if (pdfjsLib) return pdfjsLib;
  pdfjsLib = await import(api.pdfjsUrl);
  pdfjsLib.GlobalWorkerOptions.workerSrc = api.pdfWorkerUrl;
  return pdfjsLib;
}

async function loadPdfDocument(deck) {
  if (pdfDocCache.has(deck.id)) return pdfDocCache.get(deck.id);
  const lib = await ensurePdfJs();
  const bytes = await api.getPdfBytes(deck.pdfRelativePath);
  const task = lib.getDocument({ data: bytes });
  const doc = await task.promise;
  pdfDocCache.set(deck.id, doc);
  return doc;
}

async function saveLibrary() {
  await api.saveLibrary(state.library);
}

function getFolderName(folderId) {
  if (!folderId) return 'Unfiled';
  const f = state.library.folders.find((x) => x.id === folderId);
  return f ? f.name : 'Unfiled';
}

function getDeckCards(deckId) {
  return state.library.cards
    .filter((c) => c.deckId === deckId)
    .sort(compareCardDocumentOrder);
}

function getPageMode(deckId, pageIndex) {
  return state.library.pageModes[`${deckId}:${pageIndex}`] || 'hideAllGuessOne';
}

function setPageMode(deckId, pageIndex, mode) {
  state.library.pageModes[`${deckId}:${pageIndex}`] = mode;
}

function getScopeCardsAndTitle(scope) {
  const decks = state.library.decks;
  let targetDecks = decks;
  let title = 'All Decks';
  if (scope.type === 'deck') {
    targetDecks = decks.filter((d) => d.id === scope.id);
    title = targetDecks[0]?.title || 'Deck';
  } else if (scope.type === 'folder') {
    targetDecks = decks.filter((d) => d.folderId === scope.id);
    title = getFolderName(scope.id);
  } else if (scope.type === 'unfiled') {
    targetDecks = decks.filter((d) => !d.folderId);
    title = 'Unfiled';
  }
  const ordered = [];
  for (const d of targetDecks) {
    ordered.push(...getDeckCards(d.id));
  }
  return { cards: ordered, title };
}

// ============================================================
// LIBRARY VIEW
// ============================================================

function renderLibrary() {
  const lib = state.library;
  const folders = lib.folders;
  const decks = lib.decks;

  let visibleDecks = decks;
  let heading = 'All Decks';
  let scope = { type: 'all' };
  if (state.selectedFilter === 'unfiled') {
    visibleDecks = decks.filter((d) => !d.folderId);
    heading = 'Unfiled';
    scope = { type: 'unfiled' };
  } else if (state.selectedFilter !== 'all') {
    visibleDecks = decks.filter((d) => d.folderId === state.selectedFilter);
    heading = getFolderName(state.selectedFilter);
    scope = { type: 'folder', id: state.selectedFilter };
  }

  const allCards = lib.cards;
  const totalCounts = computeDeckCounts(
    visibleDecks.flatMap((d) => getDeckCards(d.id)),
    lib.reviewStates
  );

  appEl.innerHTML = `
    <div class="library-shell">
      <aside class="sidebar">
        <div class="brand">
          <div>
            <div class="brand-title">Occlusion SRS</div>
            <div class="brand-sub">Windows Desktop · FSRS-6</div>
          </div>
          <button id="btn-theme" title="Toggle Light/Dark theme">${
            document.documentElement.dataset.theme === 'dark' ? '☀️' : '🌙'
          }</button>
        </div>

        <div class="nav-section">Library</div>
        <button class="nav-item ${state.selectedFilter === 'all' ? 'selected' : ''}" data-filter="all">
          <span>All Decks</span>
          <span>${decks.length}</span>
        </button>
        <button class="nav-item ${state.selectedFilter === 'unfiled' ? 'selected' : ''}" data-filter="unfiled">
          <span>Unfiled</span>
          <span>${decks.filter((d) => !d.folderId).length}</span>
        </button>

        ${
          folders.length
            ? `<div class="nav-section">Folders</div>` +
              folders
                .map(
                  (f) => `
                <button class="nav-item ${state.selectedFilter === f.id ? 'selected' : ''}" data-filter="${f.id}">
                  <span>📁 ${escapeHtml(f.name)}</span>
                  <span>${decks.filter((d) => d.folderId === f.id).length}</span>
                </button>`
                )
                .join('')
            : ''
        }

        <div class="sidebar-footer">
          <button id="btn-import-pdf" class="primary" style="justify-content:center;">+ Import PDF Deck</button>
          <button id="btn-export-backup" style="justify-content:center;">Export Backup JSON</button>
          <button id="btn-import-backup" style="justify-content:center;">Restore Backup JSON</button>
          <button id="btn-reset-progress" class="danger" style="justify-content:center;">Reset All Progress</button>
        </div>
      </aside>

      <main class="library-main">
        <div class="library-header">
          <div>
            <h1>${escapeHtml(heading)}</h1>
            <p>${totalCounts.totalCards} cards across ${visibleDecks.length} deck${
    visibleDecks.length === 1 ? '' : 's'
  } · ${totalCounts.newCount} new, ${totalCounts.learningCount} learning, ${totalCounts.dueCount} due</p>
          </div>
          <div class="topbar-group">
            <button id="btn-study-scope" class="primary" ${
              totalCounts.newCount + totalCounts.learningCount + totalCounts.dueCount === 0
                ? 'disabled'
                : ''
            }>Study ${escapeHtml(heading)}</button>
          </div>
        </div>

        <div class="deck-grid">
          ${visibleDecks
            .map((deck) => {
              const cards = getDeckCards(deck.id);
              const c = computeDeckCounts(cards, lib.reviewStates);
              const studyable = c.newCount + c.learningCount + c.dueCount;
              return `
                <div class="deck-card">
                  <div class="deck-top">
                    <div class="deck-title">${escapeHtml(deck.title)}</div>
                    <span class="folder-tag">${escapeHtml(getFolderName(deck.folderId))}</span>
                  </div>
                  <div class="deck-meta">${deck.pageCount} pages · ${c.totalCards} cards (${
                c.pagesWithCards
              } pages with occlusions)</div>
                  <div class="counts-row">
                    <span class="pill new">New: ${c.newCount}</span>
                    <span class="pill learning">Learning: ${c.learningCount}</span>
                    <span class="pill due">Due: ${c.dueCount}</span>
                  </div>
                  <div class="deck-actions">
                    <button class="primary btn-study-deck" data-deck="${deck.id}" ${
                studyable === 0 ? 'disabled' : ''
              }>Study Now</button>
                    <button class="btn-edit-deck" data-deck="${deck.id}">Edit Occlusions</button>
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
      </main>
    </div>
  `;

  appEl.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedFilter = btn.dataset.filter;
      render();
    });
  });

  appEl.querySelector('#btn-theme').addEventListener('click', async () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    state.library.settings = { ...(state.library.settings || {}), theme: next };
    await saveLibrary();
    render();
  });

  appEl.querySelector('#btn-study-scope').addEventListener('click', () => startReview(scope));

  appEl.querySelectorAll('.btn-study-deck').forEach((btn) => {
    btn.addEventListener('click', () => startReview({ type: 'deck', id: btn.dataset.deck }));
  });

  appEl.querySelectorAll('.btn-edit-deck').forEach((btn) => {
    btn.addEventListener('click', () => openEditor(btn.dataset.deck, 0));
  });

  appEl.querySelector('#btn-import-pdf').addEventListener('click', async () => {
    try {
      const imported = await api.importPdf();
      if (!imported) return;
      const libPdf = await ensurePdfJs();
      const doc = await libPdf.getDocument({ data: imported.bytes }).promise;
      pdfDocCache.set(imported.deckId, doc);
      const newDeck = {
        id: imported.deckId,
        folderId:
          state.selectedFilter !== 'all' && state.selectedFilter !== 'unfiled'
            ? state.selectedFilter
            : null,
        title: imported.title,
        sourceKind: 'pdf',
        sourceFilename: imported.sourceFilename,
        pdfRelativePath: imported.pdfRelativePath,
        pageCount: doc.numPages,
        createdAt: Date.now()
      };
      state.library.decks.push(newDeck);
      await saveLibrary();
      showToast(`Imported "${newDeck.title}" (${newDeck.pageCount} pages)`);
      render();
    } catch (err) {
      showToast(`Import failed: ${err.message}`);
    }
  });

  appEl.querySelector('#btn-export-backup').addEventListener('click', async () => {
    const res = await api.exportBackup(state.library);
    if (!res.canceled) showToast('Backup exported!');
  });

  appEl.querySelector('#btn-import-backup').addEventListener('click', async () => {
    try {
      const restored = await api.importBackup();
      if (!restored) return;
      state.library = restored;
      pdfDocCache.clear();
      showToast('Backup restored!');
      render();
    } catch (err) {
      showToast(`Restore failed: ${err.message}`);
    }
  });

  appEl.querySelector('#btn-reset-progress').addEventListener('click', async () => {
    if (!confirm('Reset all FSRS study progress so every card starts fresh as New?')) return;
    state.library.reviewStates = {};
    state.library.reviewLogs = [];
    await saveLibrary();
    showToast('All study progress reset to New.');
    render();
  });
}

// ============================================================
// REVIEW VIEW
// ============================================================

function startReview(scope) {
  const { cards, title } = getScopeCardsAndTitle(scope);
  const scheduler = new FSRSScheduler({
    desiredRetention: state.library.settings?.desiredRetention ?? 0.9
  });
  const queue = new StudyQueue(cards, state.library.reviewStates, scheduler);
  state.review = {
    scope,
    title,
    orderedIds: cards.map((c) => c.id),
    queue,
    isRevealed: false,
    isPeeking: false,
    zoom: 1.0,
    undoStack: []
  };
  state.view = 'review';
  render();
}

async function renderReview() {
  const rev = state.review;
  const card = rev.queue.current;
  const counts = rev.queue.counts;

  if (!card) {
    appEl.innerHTML = `
      <div class="topbar">
        <div class="topbar-group">
          <button id="btn-back">← Library</button>
          <span class="topbar-title">Studying: ${escapeHtml(rev.title)}</span>
        </div>
      </div>
      <div class="center-card">
        <h2>Session Complete!</h2>
        <p>You reviewed ${rev.queue.answeredCount} card${
      rev.queue.answeredCount === 1 ? '' : 's'
    } in this session. All due cards are finished for today.</p>
        <button id="btn-done-back" class="primary">Back to Library</button>
      </div>
    `;
    appEl.querySelector('#btn-back').addEventListener('click', exitToLibrary);
    appEl.querySelector('#btn-done-back').addEventListener('click', exitToLibrary);
    return;
  }

  const deck = state.library.decks.find((d) => d.id === card.deckId);
  const previews = rev.isRevealed ? rev.queue.previewIntervals() : null;

  appEl.innerHTML = `
    <div class="topbar">
      <div class="topbar-group">
        <button id="btn-back">← Library</button>
        <span class="topbar-title">${escapeHtml(deck?.title || rev.title)} · Page ${
    card.pageIndex + 1
  } / ${deck?.pageCount || '?'}</span>
      </div>
      <div class="topbar-group">
        <button id="btn-undo" ${rev.undoStack.length === 0 ? 'disabled' : ''} title="Undo (Ctrl+Z)">Undo</button>
        <button id="btn-peek" class="${rev.isPeeking ? 'active-pill' : ''}" title="Peek all boxes (B)">Peek <span class="kbd">B</span></button>
        <button id="btn-suspend" title="Suspend card (=)">Suspend <span class="kbd">=</span></button>
        <button id="btn-edit-card" title="Edit page occlusions (E)">Edit <span class="kbd">E</span></button>
        <button id="btn-zoom-out">−</button>
        <button id="btn-zoom-reset">${Math.round(rev.zoom * 100)}%</button>
        <button id="btn-zoom-in">+</button>
      </div>
    </div>

    <div class="progress-strip">
      <div class="counts-row">
        <span class="pill new">New: ${counts.new}</span>
        <span class="pill learning">Learning: ${counts.learning}</span>
        <span class="pill due">Review: ${counts.review}</span>
      </div>
      <div>Answered: <strong>${rev.queue.answeredCount}</strong>${
    card.label ? ` · ${escapeHtml(card.label)}` : ''
  }</div>
    </div>

    <div class="viewport" id="review-viewport">
      <div class="page-stage" id="review-stage">
        <canvas id="review-canvas"></canvas>
        <div class="overlay-layer" id="review-overlay"></div>
      </div>
    </div>

    <div class="review-bar">
      ${
        !rev.isRevealed
          ? `<button id="btn-show-answer" class="primary show-answer-btn">Show Answer <span class="kbd">Space</span></button>`
          : `
            <button class="rating-btn again" data-rating="${Rating.AGAIN}">
              <span class="r-label">Again <span class="kbd">1</span></span>
              <span class="r-ivl">${formatInterval(previews[Rating.AGAIN])}</span>
            </button>
            <button class="rating-btn hard" data-rating="${Rating.HARD}">
              <span class="r-label">Hard <span class="kbd">2</span></span>
              <span class="r-ivl">${formatInterval(previews[Rating.HARD])}</span>
            </button>
            <button class="rating-btn good" data-rating="${Rating.GOOD}">
              <span class="r-label">Good <span class="kbd">3</span></span>
              <span class="r-ivl">${formatInterval(previews[Rating.GOOD])}</span>
            </button>
            <button class="rating-btn easy" data-rating="${Rating.EASY}">
              <span class="r-label">Easy <span class="kbd">4</span></span>
              <span class="r-ivl">${formatInterval(previews[Rating.EASY])}</span>
            </button>
          `
      }
    </div>
  `;

  appEl.querySelector('#btn-back').addEventListener('click', exitToLibrary);
  appEl.querySelector('#btn-undo').addEventListener('click', undoReview);
  appEl.querySelector('#btn-peek').addEventListener('click', () => {
    rev.isPeeking = !rev.isPeeking;
    renderReviewBoxesOnly();
    appEl.querySelector('#btn-peek').classList.toggle('active-pill', rev.isPeeking);
  });
  appEl.querySelector('#btn-suspend').addEventListener('click', suspendCurrentCard);
  appEl.querySelector('#btn-edit-card').addEventListener('click', () => {
    openEditor(card.deckId, card.pageIndex, card.id, rev.scope);
  });
  appEl.querySelector('#btn-zoom-out').addEventListener('click', () => {
    rev.zoom = Math.max(0.5, +(rev.zoom - 0.15).toFixed(2));
    renderReview();
  });
  appEl.querySelector('#btn-zoom-reset').addEventListener('click', () => {
    rev.zoom = 1.0;
    renderReview();
  });
  appEl.querySelector('#btn-zoom-in').addEventListener('click', () => {
    rev.zoom = Math.min(2.5, +(rev.zoom + 0.15).toFixed(2));
    renderReview();
  });

  if (!rev.isRevealed) {
    appEl.querySelector('#btn-show-answer').addEventListener('click', revealAnswer);
  } else {
    appEl.querySelectorAll('.rating-btn').forEach((btn) => {
      btn.addEventListener('click', () => rateCurrentCard(Number(btn.dataset.rating)));
    });
  }

  await renderPdfPageToStage(deck, card.pageIndex, 'review-canvas', 'review-stage', rev.zoom);
  renderReviewBoxesOnly();
  scrollToCardBox(card, 'review-viewport', 'review-stage');
}

function renderReviewBoxesOnly() {
  const rev = state.review;
  const card = rev?.queue.current;
  const overlay = document.getElementById('review-overlay');
  if (!card || !overlay) return;

  const pageCards = state.library.cards.filter(
    (c) => c.deckId === card.deckId && c.pageIndex === card.pageIndex && !c.isSuspended
  );
  const mode = getPageMode(card.deckId, card.pageIndex);

  overlay.innerHTML = '';
  for (const c of pageCards) {
    const isTested = c.id === card.id;
    if (!isTested && mode === 'hideOneShowRest') continue;
    for (const r of c.rects) {
      const box = document.createElement('div');
      box.className = 'occ-box';
      if (isTested) {
        box.classList.add(rev.isRevealed ? 'revealed' : 'active');
      } else {
        box.classList.add('other');
      }
      if (rev.isPeeking && !(isTested && rev.isRevealed)) {
        box.classList.add('peeking');
      }
      box.style.left = `${r.x * 100}%`;
      box.style.top = `${r.y * 100}%`;
      box.style.width = `${r.width * 100}%`;
      box.style.height = `${r.height * 100}%`;
      overlay.appendChild(box);
    }
  }
}

function scrollToCardBox(card, viewportId, stageId) {
  const viewport = document.getElementById(viewportId);
  const stage = document.getElementById(stageId);
  if (!viewport || !stage || !card.rects?.length) return;
  const r = card.rects[0];
  const centerY = (r.y + r.height / 2) * stage.clientHeight;
  viewport.scrollTo({
    top: Math.max(0, centerY - viewport.clientHeight * 0.42),
    behavior: 'smooth'
  });
}

function revealAnswer() {
  if (!state.review || state.review.isRevealed) return;
  state.review.isRevealed = true;
  renderReview();
}

async function rateCurrentCard(rating) {
  const rev = state.review;
  if (!rev || !rev.isRevealed) return;
  const res = rev.queue.answer(rating);
  if (!res) return;
  rev.undoStack.push({
    type: 'review',
    card: res.card,
    previousState: res.previousState,
    logId: res.log.id
  });
  state.library.reviewStates[res.card.id] = res.state;
  state.library.reviewLogs.push(res.log);
  rev.isRevealed = false;
  rev.isPeeking = false;
  await saveLibrary();
  renderReview();
}

async function undoReview() {
  const rev = state.review;
  if (!rev || !rev.undoStack.length) return;
  const entry = rev.undoStack.pop();
  if (entry.type === 'review') {
    rev.queue.restoreReview(entry.card, entry.previousState, rev.orderedIds);
    if (entry.previousState) state.library.reviewStates[entry.card.id] = entry.previousState;
    else delete state.library.reviewStates[entry.card.id];
    state.library.reviewLogs = state.library.reviewLogs.filter((l) => l.id !== entry.logId);
  }
  rev.isRevealed = false;
  rev.isPeeking = false;
  await saveLibrary();
  showToast('Undid last review');
  renderReview();
}

async function suspendCurrentCard() {
  const rev = state.review;
  const card = rev?.queue.current;
  if (!card) return;
  const target = state.library.cards.find((c) => c.id === card.id);
  if (target) target.isSuspended = true;
  rev.queue.remove(card.id);
  rev.isRevealed = false;
  rev.isPeeking = false;
  await saveLibrary();
  showToast('Card suspended');
  renderReview();
}

function exitToLibrary() {
  state.view = 'library';
  state.review = null;
  state.editor = null;
  render();
}

// ============================================================
// OCCLUSION EDITOR VIEW
// ============================================================

function openEditor(deckId, pageIndex = 0, selectedCardId = null, returnToReviewScope = null) {
  state.editor = {
    deckId,
    pageIndex,
    selectedCardId,
    returnToReviewScope,
    zoom: 1.0
  };
  state.view = 'editor';
  render();
}

async function renderEditor() {
  const ed = state.editor;
  const deck = state.library.decks.find((d) => d.id === ed.deckId);
  if (!deck) return exitToLibrary();

  const pageCards = state.library.cards
    .filter((c) => c.deckId === deck.id && c.pageIndex === ed.pageIndex)
    .sort(compareCardDocumentOrder);
  const mode = getPageMode(deck.id, ed.pageIndex);

  appEl.innerHTML = `
    <div class="topbar">
      <div class="topbar-group">
        <button id="ed-back">← ${ed.returnToReviewScope ? 'Back to Review' : 'Library'}</button>
        <span class="topbar-title">Edit: ${escapeHtml(deck.title)}</span>
      </div>
      <div class="topbar-group">
        <button id="ed-prev" ${ed.pageIndex <= 0 ? 'disabled' : ''}>◀ Prev</button>
        <span style="font-size:13px;">Page
          <input id="ed-page-input" type="number" min="1" max="${deck.pageCount}" value="${
    ed.pageIndex + 1
  }" style="width:54px;text-align:center;padding:3px 4px;border-radius:6px;border:1px solid var(--border);background:var(--surface-2);color:var(--text);" />
          / ${deck.pageCount}
        </span>
        <button id="ed-next" ${ed.pageIndex >= deck.pageCount - 1 ? 'disabled' : ''}>Next ▶</button>
        <button id="ed-mode">${
          mode === 'hideAllGuessOne' ? 'Mode: Hide All, Guess One' : 'Mode: Hide One, Show Rest'
        }</button>
        <button id="ed-zoom-out">−</button>
        <button id="ed-zoom-in">+</button>
        <button id="ed-study" class="primary">Study Deck</button>
      </div>
    </div>

    <div class="editor-body">
      <div class="viewport" id="editor-viewport">
        <div class="page-stage" id="editor-stage" style="cursor:crosshair;">
          <canvas id="editor-canvas"></canvas>
          <div class="overlay-layer" id="editor-overlay"></div>
        </div>
      </div>

      <aside class="editor-inspector">
        <div style="font-weight:650;font-size:14px;">Page ${ed.pageIndex + 1} Cards (${
    pageCards.length
  })</div>
        <div style="font-size:12px;color:var(--muted);">Drag on the page to draw a new occlusion box. Click a box to move, resize, or delete.</div>

        <div id="ed-card-list" style="display:flex;flex-direction:column;gap:8px;">
          ${
            pageCards.length === 0
              ? `<div style="font-size:12.5px;color:var(--muted);padding:12px 0;">No cards on this page yet.</div>`
              : pageCards
                  .map(
                    (c, idx) => `
                  <div class="card-list-item ${ed.selectedCardId === c.id ? 'selected' : ''}" data-card-id="${
                      c.id
                    }">
                    <div style="display:flex;justify-content:space-between;align-items:center;">
                      <strong style="font-size:12.5px;">Card #${idx + 1} ${
                      c.isSuspended ? '(Suspended)' : ''
                    }</strong>
                      <div style="display:flex;gap:4px;">
                        <button class="btn-toggle-susp" data-id="${c.id}" style="padding:3px 7px;font-size:11px;">${
                      c.isSuspended ? 'Unsuspend' : 'Suspend'
                    }</button>
                        <button class="danger btn-del-card" data-id="${c.id}" style="padding:3px 7px;font-size:11px;">Delete</button>
                      </div>
                    </div>
                    <input class="inspector-input ed-label-input" data-id="${
                      c.id
                    }" placeholder="Optional label..." value="${escapeHtml(c.label || '')}" />
                  </div>
                `
                  )
                  .join('')
          }
        </div>
      </aside>
    </div>
  `;

  appEl.querySelector('#ed-back').addEventListener('click', () => {
    if (ed.returnToReviewScope) startReview(ed.returnToReviewScope);
    else exitToLibrary();
  });
  appEl.querySelector('#ed-prev').addEventListener('click', () => {
    ed.pageIndex = Math.max(0, ed.pageIndex - 1);
    ed.selectedCardId = null;
    renderEditor();
  });
  appEl.querySelector('#ed-next').addEventListener('click', () => {
    ed.pageIndex = Math.min(deck.pageCount - 1, ed.pageIndex + 1);
    ed.selectedCardId = null;
    renderEditor();
  });
  appEl.querySelector('#ed-page-input').addEventListener('change', (e) => {
    const p = Math.min(deck.pageCount, Math.max(1, parseInt(e.target.value, 10) || 1));
    ed.pageIndex = p - 1;
    ed.selectedCardId = null;
    renderEditor();
  });
  appEl.querySelector('#ed-mode').addEventListener('click', async () => {
    const next = mode === 'hideAllGuessOne' ? 'hideOneShowRest' : 'hideAllGuessOne';
    setPageMode(deck.id, ed.pageIndex, next);
    await saveLibrary();
    renderEditor();
  });
  appEl.querySelector('#ed-zoom-out').addEventListener('click', () => {
    ed.zoom = Math.max(0.5, +(ed.zoom - 0.15).toFixed(2));
    renderEditor();
  });
  appEl.querySelector('#ed-zoom-in').addEventListener('click', () => {
    ed.zoom = Math.min(2.5, +(ed.zoom + 0.15).toFixed(2));
    renderEditor();
  });
  appEl.querySelector('#ed-study').addEventListener('click', () => {
    startReview({ type: 'deck', id: deck.id });
  });

  appEl.querySelectorAll('.card-list-item').forEach((el) => {
    el.addEventListener('click', (e) => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'BUTTON') return;
      ed.selectedCardId = el.dataset.cardId;
      renderEditorBoxes();
      appEl.querySelectorAll('.card-list-item').forEach((x) => {
        x.classList.toggle('selected', x.dataset.cardId === ed.selectedCardId);
      });
    });
  });

  appEl.querySelectorAll('.ed-label-input').forEach((inp) => {
    inp.addEventListener('change', async () => {
      const card = state.library.cards.find((c) => c.id === inp.dataset.id);
      if (!card) return;
      card.label = inp.value;
      card.modifiedAt = Date.now();
      await saveLibrary();
    });
  });

  appEl.querySelectorAll('.btn-toggle-susp').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const card = state.library.cards.find((c) => c.id === btn.dataset.id);
      if (!card) return;
      card.isSuspended = !card.isSuspended;
      card.modifiedAt = Date.now();
      await saveLibrary();
      renderEditor();
    });
  });

  appEl.querySelectorAll('.btn-del-card').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.id;
      state.library.cards = state.library.cards.filter((c) => c.id !== id);
      delete state.library.reviewStates[id];
      if (ed.selectedCardId === id) ed.selectedCardId = null;
      await saveLibrary();
      renderEditor();
    });
  });

  await renderPdfPageToStage(deck, ed.pageIndex, 'editor-canvas', 'editor-stage', ed.zoom);
  renderEditorBoxes();
  bindEditorDrawing();
}

function renderEditorBoxes() {
  const ed = state.editor;
  const overlay = document.getElementById('editor-overlay');
  if (!ed || !overlay) return;
  const pageCards = state.library.cards.filter(
    (c) => c.deckId === ed.deckId && c.pageIndex === ed.pageIndex
  );

  overlay.innerHTML = '';
  for (const card of pageCards) {
    card.rects.forEach((r, rIdx) => {
      const box = document.createElement('div');
      box.className = 'occ-box editor-box';
      if (card.id === ed.selectedCardId) box.classList.add('selected');
      if (card.isSuspended) box.classList.add('suspended');
      box.style.left = `${r.x * 100}%`;
      box.style.top = `${r.y * 100}%`;
      box.style.width = `${r.width * 100}%`;
      box.style.height = `${r.height * 100}%`;

      box.addEventListener('mousedown', (ev) => {
        if (ev.target.classList.contains('resize-handle')) return;
        ev.stopPropagation();
        ed.selectedCardId = card.id;
        const stageRect = overlay.getBoundingClientRect();
        const startX = ev.clientX;
        const startY = ev.clientY;
        const origX = r.x;
        const origY = r.y;

        const onMove = (m) => {
          const dx = (m.clientX - startX) / stageRect.width;
          const dy = (m.clientY - startY) / stageRect.height;
          r.x = Math.min(Math.max(origX + dx, 0), 1 - r.width);
          r.y = Math.min(Math.max(origY + dy, 0), 1 - r.height);
          box.style.left = `${r.x * 100}%`;
          box.style.top = `${r.y * 100}%`;
        };
        const onUp = async () => {
          window.removeEventListener('mousemove', onMove);
          window.removeEventListener('mouseup', onUp);
          card.modifiedAt = Date.now();
          await saveLibrary();
          renderEditor();
        };
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
      });

      const handle = document.createElement('div');
      handle.className = 'resize-handle';
      handle.addEventListener('mousedown', (ev) => {
        ev.stopPropagation();
        ed.selectedCardId = card.id;
        const stageRect = overlay.getBoundingClientRect();
        const startX = ev.clientX;
        const startY = ev.clientY;
        const origW = r.width;
        const origH = r.height;

        const onMove = (m) => {
          const dx = (m.clientX - startX) / stageRect.width;
          const dy = (m.clientY - startY) / stageRect.height;
          r.width = Math.min(Math.max(origW + dx, 0.01), 1 - r.x);
          r.height = Math.min(Math.max(origH + dy, 0.01), 1 - r.y);
          box.style.width = `${r.width * 100}%`;
          box.style.height = `${r.height * 100}%`;
        };
        const onUp = async () => {
          window.removeEventListener('mousemove', onMove);
          window.removeEventListener('mouseup', onUp);
          card.modifiedAt = Date.now();
          await saveLibrary();
          renderEditor();
        };
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
      });

      box.appendChild(handle);
      overlay.appendChild(box);
    });
  }
}

function bindEditorDrawing() {
  const ed = state.editor;
  const overlay = document.getElementById('editor-overlay');
  if (!ed || !overlay) return;

  overlay.onmousedown = (ev) => {
    if (ev.target !== overlay) return;
    const stageRect = overlay.getBoundingClientRect();
    const x0 = (ev.clientX - stageRect.left) / stageRect.width;
    const y0 = (ev.clientY - stageRect.top) / stageRect.height;

    const preview = document.createElement('div');
    preview.className = 'draw-preview';
    overlay.appendChild(preview);

    let rect = { x: x0, y: y0, width: 0, height: 0 };

    const onMove = (m) => {
      const x1 = Math.min(Math.max((m.clientX - stageRect.left) / stageRect.width, 0), 1);
      const y1 = Math.min(Math.max((m.clientY - stageRect.top) / stageRect.height, 0), 1);
      rect = {
        x: Math.min(x0, x1),
        y: Math.min(y0, y1),
        width: Math.abs(x1 - x0),
        height: Math.abs(y1 - y0)
      };
      preview.style.left = `${rect.x * 100}%`;
      preview.style.top = `${rect.y * 100}%`;
      preview.style.width = `${rect.width * 100}%`;
      preview.style.height = `${rect.height * 100}%`;
    };

    const onUp = async () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      preview.remove();
      if (rect.width < 0.008 || rect.height < 0.008) return;
      const now = Date.now();
      const newCard = {
        id: crypto.randomUUID().toUpperCase(),
        deckId: ed.deckId,
        pageIndex: ed.pageIndex,
        rects: [rect],
        label: '',
        isSuspended: false,
        createdAt: now,
        modifiedAt: now
      };
      state.library.cards.push(newCard);
      ed.selectedCardId = newCard.id;
      await saveLibrary();
      renderEditor();
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };
}

// ============================================================
// PDF RENDERING
// ============================================================

async function renderPdfPageToStage(deck, pageIndex, canvasId, stageId, zoom) {
  const doc = await loadPdfDocument(deck);
  const safePageNum = Math.min(Math.max(pageIndex + 1, 1), doc.numPages);
  const page = await doc.getPage(safePageNum);

  const canvas = document.getElementById(canvasId);
  const stage = document.getElementById(stageId);
  if (!canvas || !stage) return;

  const unscaled = page.getViewport({ scale: 1.0 });
  const targetWidth = Math.min(Math.max(window.innerWidth - 360, 620), 960) * zoom;
  const cssScale = targetWidth / unscaled.width;
  const viewport = page.getViewport({ scale: cssScale });

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.floor(viewport.width * dpr);
  canvas.height = Math.floor(viewport.height * dpr);
  canvas.style.width = `${viewport.width}px`;
  canvas.style.height = `${viewport.height}px`;
  stage.style.width = `${viewport.width}px`;
  stage.style.height = `${viewport.height}px`;

  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  await page.render({ canvasContext: ctx, viewport }).promise;
}

// ============================================================
// KEYBOARD SHORTCUTS
// ============================================================

window.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;

  if (state.view === 'review' && state.review) {
    if (e.code === 'Space' || e.key === 'Enter') {
      if (!state.review.isRevealed) {
        e.preventDefault();
        revealAnswer();
      }
    } else if (state.review.isRevealed && ['1', '2', '3', '4'].includes(e.key)) {
      e.preventDefault();
      rateCurrentCard(Number(e.key));
    } else if (e.key.toLowerCase() === 'b') {
      e.preventDefault();
      state.review.isPeeking = !state.review.isPeeking;
      renderReviewBoxesOnly();
      const btn = document.getElementById('btn-peek');
      if (btn) btn.classList.toggle('active-pill', state.review.isPeeking);
    } else if (e.key === '=') {
      e.preventDefault();
      suspendCurrentCard();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      undoReview();
    } else if (e.key.toLowerCase() === 'e' && state.review.queue.current) {
      e.preventDefault();
      const c = state.review.queue.current;
      openEditor(c.deckId, c.pageIndex, c.id, state.review.scope);
    }
  } else if (state.view === 'editor' && state.editor) {
    if ((e.key === 'Delete' || e.key === 'Backspace') && state.editor.selectedCardId) {
      e.preventDefault();
      const id = state.editor.selectedCardId;
      state.library.cards = state.library.cards.filter((c) => c.id !== id);
      delete state.library.reviewStates[id];
      state.editor.selectedCardId = null;
      saveLibrary().then(() => renderEditor());
    }
  }
});

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function render() {
  if (state.view === 'library') renderLibrary();
  else if (state.view === 'review') renderReview();
  else if (state.view === 'editor') renderEditor();
}

async function init() {
  state.library = await api.loadLibrary();
  applyTheme(state.library.settings?.theme || 'system');
  render();
}

init().catch((err) => {
  appEl.innerHTML = `<div class="center-card"><h2>Failed to load library</h2><p>${escapeHtml(
    err.message
  )}</p></div>`;
});

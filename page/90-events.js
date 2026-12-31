// Event handling and start-up.

// Render, keeping the file's header where it is while it is on screen. A collapse removes the rows under the viewport,
// so keeping them as the anchor would carry the pane deep into the next files.
function renderKeepingHeader(f) {
  const head = (el) => el && el.querySelector(':scope > .fhead');
  const pane = main.getBoundingClientRect(), old = head(sectionEl(f));
  const top = old && old.getBoundingClientRect().top;
  const onScreen = top != null && top >= pane.top - 1 && top < pane.bottom;
  const wasShown = shown === f.path;
  render();
  const now = onScreen && head(sectionEl(f));
  if (!now) return;
  // The render may have pushed the file off screen before the header is put back, which drops it as the file shown.
  const keep = () => { main.scrollTop += now.getBoundingClientRect().top - top; if (wasShown) reshow(f); };
  keep(); syncViewport(); keep(); syncViewport(); keep();
}
// Change the file filters with `change`, keeping the reader on the file at the top of the pane, or on the nearest
// shown file before it when the filters hide it. Filter changes in a row keep returning to the file from before the
// first one; any other click, key, wheel or touch ends the run.
let filterReturn = null;
function refilter(change) {
  const back = filterReturn || state.view;
  change();
  render();
  if (state.view !== back) scrollToFile(shownAtOrBefore(back));
  filterReturn = back;
}
function setFilter(filter) { if (filter !== state.filter) refilter(() => { state.filter = filter; }); }
// Turn a category's button on, or off when it is on.
function toggleCategory(category) { refilter(() => { state.category = state.category === category ? null : category; }); }
for (const type of ['pointerdown', 'keydown', 'wheel', 'touchmove']) {
  document.addEventListener(type, (e) => { if (!(e.target.closest && e.target.closest('[data-filter],[data-category]'))) filterReturn = null; }, true);
}
// GitHub gets each change in the background, one after the other, so that a quick undo arrives last. A failure leaves
// GitHub as it was, and the mark in local storage still wins.
let viewedSends = Promise.resolve();
function toggleReviewed(f) {
  const v = !isReviewed(f);
  setReviewed(f, v); state.openOverride.delete(f.path); renderKeepingHeader(f);
  if (API) viewedSends = viewedSends.then(() => api('viewed', { path: f.path, viewed: v, head: PR.head })).catch(() => {});
}
// GitHub's viewed state decides only for files without a mark in local storage. A failure leaves those files unreviewed.
async function loadViewed() {
  if (!API) return;
  try { (await api('viewed')).viewed.forEach(path => viewedOnGitHub.add(path)); } catch { return; }
  render();
}
function toggleSection(f) { state.openOverride.set(f.path, !sectionOpen(f)); renderKeepingHeader(f); }

document.addEventListener('click', (e) => {
  // A click anywhere but on the open editor menu or its button closes the menu, and does what it would do anyway.
  if (EDITOR.menu !== null && !e.target.closest('.editor-pick')) { EDITOR.menu = null; render(); }
  if (state.mergeMenu && !e.target.closest('.merge-pick')) { state.mergeMenu = false; renderSide(); }
  if (TERM.menu && !e.target.closest('.claude-pick')) { TERM.menu = false; renderSide(); }
  const reviewer = e.target.closest(REVIEWER_ATTRS);
  if (reviewer) { e.preventDefault(); reviewersClick(reviewer); return; }
  const merge = e.target.closest(MERGE_ATTRS);
  if (merge) { e.preventDefault(); mergeClick(merge); return; }
  const term = e.target.closest(TERM_ATTRS);
  if (term) { e.preventDefault(); termClick(term); return; }
  const claude = e.target.closest(CLAUDE_ATTRS);
  if (claude) { e.preventDefault(); claudeClick(claude); return; }
  if (e.target.closest('textarea, .form, .thread .cbody')) { const b = e.target.closest(COMMENT_ATTRS); if (b) commentClick(b, e); return; }
  // The number cell that shows a code row's line is its comment button.
  const cell = API && e.target.closest('table.diff td.n.key');
  const at = cell && rowAt(cell.parentElement.id);
  if (at) { e.preventDefault(); openCompose(at.file.path, at.side, at.line, e.shiftKey); return; }
  const t = e.target.closest('[data-go],[data-path],[data-toggle],[data-filter],[data-category],[data-noiseonly],[data-generated],[data-folder],[data-review],[data-fold],[data-open-editor],[data-editor-menu],[data-editor],[data-editor-dismiss],[data-copy-url],[data-copy-path],' + COMMENT_ATTRS);
  if (!t) return;
  if (t.matches(COMMENT_ATTRS)) { e.stopPropagation(); commentClick(t, e); return; }
  const d = t.dataset;
  if (d.review !== undefined) { e.preventDefault(); toggleReviewed(BY_PATH[d.review]); return; }
  if (d.toggle !== undefined) { toggleSection(BY_PATH[d.toggle]); return; }
  if (d.openEditor !== undefined) { openInEditor(BY_PATH[d.openEditor]); return; }
  if (d.editorMenu !== undefined) { EDITOR.menu = EDITOR.menu === d.editorMenu ? null : d.editorMenu; render(); return; }
  // Choosing an editor in a file's menu keeps it as the choice for every file, and opens this file in it.
  if (d.editor !== undefined) { const f = BY_PATH[EDITOR.menu]; lsSet('dr:editor', d.editor); EDITOR.menu = null; render(); openInEditor(f); return; }
  if (d.editorDismiss !== undefined) { e.preventDefault(); EDITOR.error = ''; render(); return; }
  if (d.copyUrl !== undefined) { copyText(PR.url, '#side .copy'); return; }
  if (d.copyPath !== undefined) { copyText(d.copyPath, `[data-copy-path="${CSS.escape(d.copyPath)}"]`); return; }
  if (d.go) { scrollToFile('overview'); return; }
  if (d.path) {
    e.preventDefault();
    if (t.closest('#side .tree')) { state.cursor = 'f:' + d.path; document.querySelector('#side .list').focus({ preventScroll: true }); }
    const f = BY_PATH[d.path];
    const key = f && d.line ? rowKey(f, d.side === 'old' ? 'LEFT' : 'RIGHT', +d.line) : null;
    if (!key && t.closest('#side') && goFirstHit(d.path)) return;
    go(d.path, key);
    return;
  }
  if (d.filter) { e.preventDefault(); setFilter(d.filter); return; }
  if (d.category !== undefined) { toggleCategory(d.category); return; }
  if (d.generated !== undefined) { e.preventDefault(); state.showGenerated = d.generated === '1'; lsSet('dr:generated', state.showGenerated ? '1' : '0'); render(); return; }
  if (d.noiseonly !== undefined) { e.preventDefault(); state.showNoiseOnly = d.noiseonly === '1'; lsSet('dr:noise-only', state.showNoiseOnly ? '1' : '0'); render(); return; }
  if (d.folder !== undefined) { state.cursor = 'd:' + d.folder; document.querySelector('#side .list').focus({ preventScroll: true }); toggleFolder(d.folder); return; }
  if (d.fold) { toggleFold(d.fold); render(); return; }
});

document.addEventListener('input', (e) => {
  const box = e.target, d = box.dataset;
  if (d.composeText !== undefined && state.compose) { state.compose.text = box.value; return; }
  if (d.replyText !== undefined) { state.replyOpen.set(d.replyText, box.value); fitLine(box); return; }
  if (d.reviewText !== undefined) { state.reviewText = box.value; const b = document.querySelector('[data-submit="REQUEST_CHANGES"]'); if (b) updateRequestChanges(b); return; }
  if (d.convText !== undefined) { state.convText = box.value; return; }
  if (d.mergeText !== undefined) { state.mergeText[d.mergeText] = box.value; return; }
  if (d.reviewerSearch !== undefined) { searchPeople(box.value); return; }
  if (!box.classList.contains('search')) return;
  state.q = box.value.trim(); state.hit = null;
  render();
});
document.addEventListener('input', () => { if (SHELL) SHELL.draft(hasDraft()); });
// An image pasted into a comment box goes to GitHub, and its link into the box. A paste that holds text as well, such
// as cells copied from a spreadsheet, pastes the text.
document.addEventListener('paste', (e) => {
  const box = e.target, data = e.clipboardData;
  if (!API || !box.matches || !box.matches(COMMENT_BOXES) || !data || data.types.includes('text/plain')) return;
  const images = [...data.files].filter(f => f.type.startsWith('image/'));
  if (!images.length) return;
  e.preventDefault();
  attachImages(box, images);
});

// Cmd+F searches the rows for the first line of the selected text, as an editor's find does.
function openSearch() {
  const text = String(window.getSelection()).split('\n').map(l => l.trim()).find(Boolean);
  const box = document.querySelector('#side .search');
  if (box && (text || state.fileSearch)) { if (text) box.value = text; state.fileSearch = false; box.dispatchEvent(new Event('input', { bubbles: true })); }
  focusSearch();
}
// Shift+Cmd+F searches the file paths, and keeps the query.
function openFileSearch() {
  if (!state.fileSearch) { state.fileSearch = true; state.hit = null; render(); }
  focusSearch();
}
// Ending the search also takes it back to the rows. The files the file search hid come back around the active file,
// which stays put.
function closeSearch() {
  const box = document.querySelector('#side .search');
  if (!box || !(box.value || state.fileSearch)) return;
  state.q = ''; state.hit = null; state.fileSearch = false;
  const f = BY_PATH[state.view];
  if (f) renderKeepingHeader(f); else render();
}

// The hit after (or before) the one Enter last went to. When that one is gone, as when a fold hid its row, the
// first hit of its file or of the files after it (the last hit of its file or of the files before it).
function nextHit(all, dir) {
  const at = hitPosition(all);
  if (at >= 0) return all[(at + dir + all.length) % all.length];
  const order = new Map(visibleFiles().map((f, i) => [f.path, i]));
  const from = state.hit && order.has(state.hit.path) ? order.get(state.hit.path) : -1;
  if (dir > 0) return all.find(h => order.get(h.path) >= from) || all[0];
  return [...all].reverse().find(h => from < 0 || order.get(h.path) <= from) || all[all.length - 1];
}
function stepHit(dir) {
  const all = allHits();
  if (all.length) goHit(nextHit(all, dir));
}
// Go to a search hit and make it the one Enter goes on from. A file search hit shows its file and leaves a closed
// section closed.
function goHit(hit) {
  state.hit = hit;
  if (hit.key == null) scrollToFile(hit.path); else { go(hit.path, hit.key, true); popHit(); }
  updateSearchMeta();
}
// While searching, a file shown from the tree opens at its first hit; false when the file has none. A file without
// a hit, and every file in file search, becomes the current hit itself, so Enter goes on from it.
function goFirstHit(path) {
  const key = firstHitKey(BY_PATH[path]);
  if (key) goHit({ path, key });
  else if (state.q) { state.hit = { path, key: null }; updateSearchMeta(); }
  return !!key;
}

// Option+Down (Option+Up) goes to the shown file after (before) the active one; from the overview, Down goes to the first.
function stepFile(dir) {
  const files = visibleFiles(), f = files[files.indexOf(BY_PATH[state.view]) + dir];
  if (f) passFile(f);
}

document.addEventListener('keydown', (e) => {
  if (e.metaKey && !e.altKey && !e.ctrlKey && e.key.toLowerCase() === 'f') { e.preventDefault(); e.shiftKey ? openFileSearch() : openSearch(); return; }
  if (API && e.metaKey && !e.altKey && !e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === 'r') { e.preventDefault(); rebuild(); return; }
  // The terminal takes every other key while it has focus; xterm.js types through a hidden textarea.
  if (e.target.closest && e.target.closest('.xterm')) return;
  if (e.target.tagName === 'TEXTAREA') { textareaKey(e); return; }
  if (e.target.closest && e.target.closest('#side .form.reviewers') && reviewersKey(e)) return;
  if (e.key === 'Escape' && EDITOR.menu !== null) { EDITOR.menu = null; render(); return; }
  if (e.key === 'Escape' && state.mergeMenu) { state.mergeMenu = false; renderSide(); return; }
  if (e.key === 'Escape' && TERM.menu) { TERM.menu = false; renderSide(); return; }
  if (e.key === 'Escape') { closeSearch(); if (document.activeElement) document.activeElement.blur(); return; }
  if (e.target.classList && e.target.classList.contains('list') && !e.metaKey && !e.ctrlKey && !e.altKey) {
    if (treeKey(e)) { e.preventDefault(); return; }
  }
  if (e.target.classList && e.target.classList.contains('search')) {
    if (e.key === 'Enter') { e.preventDefault(); stepHit(e.shiftKey ? -1 : 1); focusSearch(); }
    return;
  }
  if (e.target.tagName === 'INPUT' || e.metaKey || e.ctrlKey) return;
  if (e.altKey && !e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); stepFile(e.key === 'ArrowUp' ? -1 : 1); return; }
  if (e.key === 'o') scrollToFile('overview');
  // The collapse can pull the previous file up into the active place, so keep this one active.
  if (e.key === 'r') { const f = BY_PATH[state.view]; if (f && !isReviewed(f)) { toggleReviewed(f); reshow(f); } }
});

// #path or #path:line, the line being one of the file as shown
function hashTarget() {
  const h = decodeURIComponent(location.hash.slice(1));
  const m = h.match(/^(.*?)(?::(\d+))?$/);
  const f = h && BY_PATH[m[1]];
  return f ? { path: m[1], key: m[2] ? rowKey(f, 'RIGHT', +m[2]) : null } : null;
}
window.addEventListener('hashchange', () => {
  const t = hashTarget();
  if (!t) { if (!location.hash.slice(1) && state.view !== 'overview') scrollToFile('overview'); return; }
  if (state.view !== t.path || t.key) go(t.path, t.key);
});

(function sideResize() {
  const w = lsGet('dr:side-width'); if (w) document.documentElement.style.setProperty('--side', w + 'px');
  let dragging = null;
  document.addEventListener('mousedown', (e) => { const g = e.target.closest('#side .grip'); if (!g) return; dragging = g; g.classList.add('dragging'); e.preventDefault(); });
  document.addEventListener('mousemove', (e) => { if (!dragging) return; const w = Math.max(260, Math.min(e.clientX, window.innerWidth * 0.7)); document.documentElement.style.setProperty('--side', w + 'px'); });
  document.addEventListener('mouseup', () => { if (!dragging) return; dragging.classList.remove('dragging'); dragging = null; lsSet('dr:side-width', parseInt(getComputedStyle(document.getElementById('side')).width)); });
  new ResizeObserver(fitMeta).observe(document.getElementById('side'));
})();

// Pressing a row's comment button and dragging to another row of the same file and side opens a comment on the
// lines in between. The rows light up as the pointer moves; a release on the starting row leaves the click to open
// a one-line comment.
(function commentDrag() {
  let drag = null;
  const rowUnder = (el) => { const tr = el.closest && el.closest('table.diff tr[id]'); return tr && rowAt(tr.id); };
  document.addEventListener('mousedown', (e) => {
    if (!API || e.button !== 0 || e.shiftKey) return;
    const cell = e.target.closest('table.diff td.n.key');
    const at = cell && rowAt(cell.parentElement.id);
    if (!at) return;
    e.preventDefault();
    drag = { start: at, end: at };
    document.body.classList.add('comment-drag');
  });
  // A release outside the window never reaches the page, so a move without the button down ends the drag.
  document.addEventListener('mousemove', (e) => {
    if (!drag) return;
    if (!(e.buttons & 1)) { finish(); return; }
    const at = rowUnder(e.target);
    if (!at || at.file !== drag.start.file || at.side !== drag.start.side || at.line === drag.end.line) return;
    drag.end = at;
    const lo = Math.min(drag.start.line, at.line), hi = Math.max(drag.start.line, at.line);
    const trs = [...sectionEl(at.file).querySelectorAll('table.diff tr[id]')];
    const sel = trs.map(tr => { const r = rowAt(tr.id); return !!r && r.side === at.side && r.line >= lo && r.line <= hi; });
    const between = markBetween(trs, sel);
    trs.forEach((tr, i) => { tr.classList.toggle('sel', sel[i]); tr.classList.toggle('between', between[i]); });
  });
  document.addEventListener('mouseup', () => { if (drag) finish(); });
  function finish() {
    const { start, end } = drag;
    drag = null;
    document.body.classList.remove('comment-drag');
    if (start.line === end.line) return;
    openCompose(start.file.path, start.side, start.line, false);
    openCompose(start.file.path, start.side, end.line, true);
  }
})();

(function init() {
  state.showNoiseOnly = lsGet('dr:noise-only') === '1';
  state.showGenerated = lsGet('dr:generated') === '1';
  if (!FILES.some(kindVisible)) state.filter = 'all';
  document.body.classList.toggle('commentable', !!API);
  render();
  // A hash without a line puts the reader back on its file and leaves a reviewed file closed.
  const t = hashTarget();
  if (t && t.key == null) { if (unhide(BY_PATH[t.path])) render(); scrollToFile(t.path); }
  else if (t) go(t.path, t.key);
  loadComments().then(loadMerge);
  loadViewed();
  loadClaude();
  loadEditors();
  // A reload rebuilds the forms, so it waits while a comment box has focus.
  const refresh = () => {
    const typing = document.activeElement && document.activeElement.tagName === 'TEXTAREA';
    if (C.loaded && !state.busy && !typing && Date.now() - C.loadedAt > 30000) loadComments().then(loadMerge);
  };
  window.addEventListener('focus', refresh);
  document.addEventListener('tab-shown', refresh);
  document.addEventListener('claude-open', loadClaude);
})();

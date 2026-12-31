// The sidebar: the PR header, the controls, the search box and the file tree.

function countFiles(node) { let n = node.files.length; for (const c of node.dirs.values()) n += countFiles(c); return n; }
const noHit = (f) => state.q && !found(f);
const allNoHit = (node) => node.files.every(noHit) && [...node.dirs.values()].every(allNoHit);
// Background gradients paint the guide lines, so a row can span the full sidebar width.
function guides(depth) {
  if (!depth) return '';
  const img = [], pos = [], size = [];
  for (let k = 0; k < depth; k++) { img.push('linear-gradient(var(--border), var(--border))'); pos.push(`${17 + k * 19}px 0`); size.push('1px 100%'); }
  return `background-image:${img.join(',')};background-position:${pos.join(',')};background-size:${size.join(',')}`;
}
// Outline folder, speech-bubble, copy and tick icons drawn inline, so the page needs no icon font.
const FOLDER_CLOSED = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M5 4h4l3 3h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const BUBBLE = '<svg viewBox="0 0 24 24" width="11" height="11" aria-hidden="true"><path d="M20 15a2 2 0 0 1-2 2H8l-4 4V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const FOLDER_OPEN = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M5 19l2.757-7.351A1 1 0 0 1 8.693 11H21a1 1 0 0 1 .986 1.164l-.996 5.211A2 2 0 0 1 19.026 19H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h4l3 3h7a2 2 0 0 1 2 2v2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const COPY = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M5 15a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
const TICK = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="m5 12 5 5 9-10" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function leafHtml(f, depth) {
  const k = changeKind(f);
  const oldDir = f.old_path ? f.old_path.slice(0, f.old_path.lastIndexOf('/') + 1) : '';
  const hitCount = state.q ? viewHits(f).length : 0, threads = threadCount(f);
  return `<div class="row leaf ${state.view === f.path ? 'active' : ''} ${state.cursor === 'f:' + f.path ? 'cursor' : ''} ${isReviewed(f) ? 'reviewed' : ''} ${noHit(f) ? 'nohit' : ''}" style="--d:${depth};${guides(depth)}" data-path="${esc(f.path)}" title="${esc(f.base)}">
      <span class="ico"></span>
      <span class="pill st-${k} ${f.kind === 'test' ? 'test' : ''}">${k === 'R' ? `<s title="${esc(f.old_path.split('/').pop())}">${esc(f.old_path.split('/').pop())}</s>` : ''}<span class="nm">${esc(f.base)}</span></span>
      ${k === 'V' ? `<span class="from" title="${esc(oldDir)}">← ${esc(oldDir)}</span>` : ''}
      ${hitCount ? `<span class="count hits">${hitCount}</span>` : ''}
      ${threads ? `<span class="count bubble">${BUBBLE}${threads}</span>` : ''}
      <span class="spacer"></span><span class="check" data-review="${esc(f.path)}">✓</span></div>`;
}
function renderTreeNode(node, depth, out) {
  for (const d of [...node.dirs.values()].sort(byLabel)) {
    const closed = state.closed.has(d.full);
    out.push(`<div class="row dir ${state.cursor === 'd:' + d.full ? 'cursor' : ''} ${allNoHit(d) ? 'nohit' : ''}" style="--d:${depth};${guides(depth)}" data-folder="${esc(d.full)}" title="${esc(d.label)}/">
      <span class="ico folder">${closed ? FOLDER_CLOSED : FOLDER_OPEN}</span><span class="pill"><span class="nm">${esc(d.label)}/</span></span>${closed ? `<span class="cnt">${countFiles(d)}</span>` : ''}</div>`);
    if (!closed) renderTreeNode(d, depth + 1, out);
  }
  for (const f of [...node.files].sort(byBase)) out.push(leafHtml(f, depth));
}
function renderTree() {
  const files = FILES.filter(fileShown);
  const root = buildTree(files);
  const counts = {}; for (const f of files) { const k = changeKind(f); counts[k] = (counts[k] || 0) + 1; }
  const out = [`<div class="tree"><div class="legend">${['A', 'M', 'D', 'R', 'V'].filter(k => counts[k]).map(k => `<span class="pill st-${k}">${KIND_LABEL[k]}</span><span class="n">${counts[k]}</span>`).join('')}</div>`];
  renderTreeNode(root, 0, out);
  out.push('</div>');
  return out.join('');
}
function hiddenNotice(n, what, toggle, showing) {
  if (!n) return '';
  const files = `${n} ${what.replace('file', n > 1 ? 'files' : 'file')}`;
  return `<div class="notice">${showing ? `Showing ${files}` : `${files} hidden`} · <a href="#" ${toggle}="${showing ? '0' : '1'}">${showing ? 'hide' : 'show'}</a></div>`;
}
function renderList() {
  const inCategory = state.category == null ? '' : ` in ${esc(state.category || OTHER)}`;
  if (!FILES.some(kindAndCategoryVisible)) return `<div class="notice">No ${state.filter} files${inCategory} · <a href="#" data-filter="all">show all</a></div>`;
  const noiseOnlyCount = FILES.filter(f => kindAndCategoryVisible(f) && f.noise_only).length;
  const generatedCount = FILES.filter(f => kindAndCategoryVisible(f) && f.generated).length;
  return hiddenNotice(noiseOnlyCount, 'file with only noise', 'data-noiseonly', state.showNoiseOnly) +
    hiddenNotice(generatedCount, 'generated file', 'data-generated', state.showGenerated) + renderTree();
}
function updateSearchMeta() {
  const el = document.getElementById('searchmeta'); if (!el) return;
  if (!state.q) { el.textContent = ''; return; }
  const all = allHits(), at = hitPosition(all);
  const where = at >= 0 ? ` · ${at + 1} / ${all.length}` : state.fileSearch ? '' : ` · ${plural(all.length, 'line')}`;
  el.textContent = plural(visibleFiles().filter(found).length, 'file') + where;
}
function focusSearch() { const i = document.querySelector('#side .search'); if (i) { i.focus({ preventScroll: true }); i.setSelectionRange(i.value.length, i.value.length); } }

// The status GitHub reports now, once the comments load; until then the one the page was built with.
function statusChip() {
  const status = C.status || PR_STATUS;
  if (!status) return '';
  return `<span class="status st-${status}"><span class="pr-icon st-${status}" aria-hidden="true"></span>${status[0].toUpperCase() + status.slice(1)}</span>`;
}
// The button names the viewer's verdict on the head commit, and stays primary while the viewer has a review to give.
const VERDICT = { APPROVED: ['Approved', 'approved'], CHANGES_REQUESTED: ['Changes requested', 'changes'] };
function reviewButton() {
  const n = pendingCount(), [label, cls] = VERDICT[headVerdict()] || ['Ready to review', ''];
  const look = state.reviewPanel ? 'on' : cls && !n ? cls : 'primary';
  return `<button data-review-panel class="review ${look}">${label}${n ? `<span class="count">${n}</span>` : ''}</button>`;
}
// The buttons at the end of the head, once the comments name the viewer: the Reviewers button while the pull request
// is open or a draft; then on the viewer's own pull request the merge button, and the Review button only while a
// pending review waits to go out; on someone else's, the Review button.
function headButtons() {
  if (!C.viewer) return '';
  const own = isOwn(), buttons = reviewersButton() + (own ? mergeButton() : '') + (!own || C.pending ? reviewButton() : '');
  return buttons ? `<span class="acts">${buttons}</span>` : '';
}
// A section of the sidebar: a band under the head with a hairline below it, such as the rebuild notice, the kind
// filters, the category buttons or the search box. A section with nothing to show stays in the sidebar, empty and
// without its hairline, so it opens and closes over a moment when what it shows comes or goes (animateSections).
const sectionHtml = (key, inner) => `<div class="sect" data-sect="${key}">${inner}</div>`;
// Each section's height and content, by its key.
function sectionsOf(side) {
  const sections = new Map();
  for (const el of side.querySelectorAll('[data-sect]')) sections.set(el.dataset.sect, { h: el.offsetHeight, html: el.innerHTML });
  return sections;
}
// Animate the height of each section that changed since before, which holds the sections of that moment. A section
// that closed shows what it showed while it shrinks, then empties.
function animateSections(side, before) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const changes = [];
  for (const el of side.querySelectorAll('[data-sect]')) {
    const old = before.get(el.dataset.sect), h = el.offsetHeight;
    if (old && Math.abs(old.h - h) > 1) changes.push({ el, old, h });
  }
  for (const { el, old, h } of changes) {
    if (h || !old.html) { animateHeight(el, old.h, h); continue; }
    el.innerHTML = old.html;
    el.classList.add('leaving');
    animateHeight(el, old.h, 0, () => { el.classList.remove('leaving'); el.innerHTML = ''; });
  }
}
// The parts of the sidebar that scroll on their own, and keep their place when the sidebar renders again.
const SIDE_SCROLLS = ['.scroll', '.panels', '.checks'];
// The controls of the sidebar that keep the focus, and a field's selection, when the sidebar renders again, besides
// the Reviewers panel's buttons (reviewerFocus).
const SIDE_FOCUS = ['.search', '.list', '[data-reviewer-search]', '[data-reviewers-panel]'];
function renderSide() {
  // The box keeps the spaces the reader typed around the query, which the search ignores.
  const box = document.querySelector('#side .search');
  const typed = box && box.value.trim() === state.q ? box.value : state.q;
  const reviewed = FILES.filter(isReviewed).length;
  // The count of the files and of their added and removed lines.
  const counts = (files) => {
    const sum = (key) => fmt(files.reduce((n, f) => n + f.stats[key], 0));
    const split = files.length ? `<span class="split"><span class="a">+${sum('additions')}</span><span class="d">−${sum('deletions')}</span></span>` : '';
    return `<span class="count" title="${plural(files.length, 'file')}">${fmt(files.length)}</span>${split}`;
  };
  const filterButton = (filter, label) => {
    const extra = filter === 'all' ? '' : counts(FILES.filter(f => ofKind(f, filter)));
    return `<button data-filter="${filter}" class="${state.filter === filter ? 'on' : ''}">${label}${extra}</button>`;
  };
  // A category's button counts its files of the kind the kind buttons show. A click turns it on, and a second one off.
  const categoryButton = (name, label, description) => {
    const files = FILES.filter(f => kindVisible(f) && categoryOf(f) === name);
    return `<button data-category="${esc(name)}" class="${state.category === name ? 'on' : ''}" aria-pressed="${state.category === name}"${description ? ` title="${esc(description)}"` : ''}><span class="nm">${esc(label)}</span>${counts(files)}</button>`;
  };
  const categoryButtons = CATEGORIES.list.map(c => categoryButton(c.name, c.name, c.description)).join('') + (hasOther() ? categoryButton('', OTHER, '') : '');
  const title = `#${PR.number} ${esc(PR.title)}`;
  const h = `<div class="head"><h1 data-go="overview" title="${title}">${title}</h1>
    <div class="meta">${statusChip()}<span class="links"><span class="file-counts">${plural(FILES.length, 'file')} · ${reviewed} reviewed</span><span class="gh"><a href="${PR.url}" target="_blank">GitHub</a><button class="ghost copy" data-copy-url aria-label="Copy link">${COPY}</button></span></span>${API ? headButtons() : ''}</div></div>
    <div class="panels">${sectionHtml('rebuild', rebuildNotice())}
    ${commentNotices()}${mergeNotice()}${EDITOR.error ? `<div class="notice err">Open in editor: ${esc(EDITOR.error)} · <a href="#" data-editor-dismiss>dismiss</a></div>` : ''}${state.reviewersPanel && asksReviewers() ? reviewersPanelHtml() : ''}${state.reviewPanel ? reviewPanelHtml() : ''}${state.mergePanel && isOwn() ? mergePanelHtml() : ''}</div>
    <div class="scroll">${sectionHtml('filters', `<div class="controls">${filterButton('all', 'All')}${filterButton('implementation', 'Implementation')}${filterButton('test', 'Tests')}${filterButton('docs', 'Docs')}</div>`)}
    ${sectionHtml('categories', categoryButtons ? `<div class="controls">${categoryButtons}</div>` : '')}
    ${sectionHtml('search', `<div class="searchbar">
      <input type="search" class="search" placeholder="⌘F to search or ⇧⌘F to search files" value="${esc(typed)}" spellcheck="false" title="Enter: next ${state.fileSearch ? 'file' : 'hit'} · Shift+Enter: previous">
      ${state.fileSearch ? '<span class="count mode">Files</span>' : ''}<span class="meta" id="searchmeta"></span></div>`)}
    <div class="list" tabindex="0">${renderList()}</div></div>${termSlotHtml()}${claudeFootHtml()}<div class="grip"></div>`;
  const scrolls = SIDE_SCROLLS.map((sel) => document.querySelector(`#side ${sel}`)?.scrollTop || 0);
  const ae = document.activeElement;
  const focused = ae && (SIDE_FOCUS.find(sel => ae.matches(sel)) || reviewerFocus(ae));
  const selection = focused && ae.tagName === 'INPUT' ? [ae.selectionStart, ae.selectionEnd, ae.selectionDirection] : null;
  const side = document.getElementById('side'), typing = focused ? null : focusedBox(side);
  const inTerminal = !!TERM.el && TERM.el.contains(ae);
  keepBoxHeights(side);
  const sections = sectionsOf(side);
  side.innerHTML = h;
  animateSections(side, sections);
  fillBoxes(side);
  mountTerminal();
  if (inTerminal && TERM.term) TERM.term.focus();
  if (SHELL) SHELL.draft(hasDraft());
  SIDE_SCROLLS.forEach((sel, i) => { const el = side.querySelector(sel); if (el) el.scrollTop = scrolls[i]; });
  const keep = focused && document.querySelector(`#side ${focused}`);
  if (keep) { keep.focus({ preventScroll: true }); if (selection) keep.setSelectionRange(...selection); }
  refocusBox(side, typing);
  revealActive();
  updateSearchMeta();
  fitMeta();
}
// The head's meta line keeps everything that fits on one line: it gives up the copy button first, then the file
// counts, and keeps the copy button once the file counts are gone if it fits then. Next its buttons hide their labels,
// again with the copy button if it fits. When the line wraps even then, the copy button, the file counts and the
// labels stay hidden.
function fitMeta() {
  const meta = document.querySelector('#side .head .meta'); if (!meta) return;
  const mid = (el) => { const r = el.getBoundingClientRect(); return r.top + r.height / 2; };
  const wraps = () => Math.abs(mid(meta.firstElementChild) - mid(meta.lastElementChild)) > 1;
  const hide = (...classes) => { meta.classList.remove('no-copy', 'no-counts', 'icons-only'); meta.classList.add(...classes); };
  const steps = [[], ['no-copy'], ['no-counts'], ['no-copy', 'no-counts'], ['no-counts', 'icons-only'], ['no-copy', 'no-counts', 'icons-only']];
  steps.some((classes) => { hide(...classes); return !wraps(); });
}
// Copy the text, and show a tick for a moment on the button the selector finds once the text is copied.
function copyText(text, selector) {
  navigator.clipboard.writeText(text).then(() => {
    const button = document.querySelector(selector); if (!button) return;
    button.innerHTML = TICK; button.classList.add('copied');
    setTimeout(() => { button.innerHTML = COPY; button.classList.remove('copied'); }, 1500);
  });
}
function revealActive() {
  const active = document.querySelector('#side .row.active');
  if (!active) return;
  if (!inTreeView(active)) active.scrollIntoView({ block: 'center' });
}
// Whether the whole of a tree row shows in the scrolling part of the sidebar, below the search box while the box
// floats over the tree.
function inTreeView(row) {
  const side = document.getElementById('side'), view = side.querySelector('.scroll').getBoundingClientRect();
  const top = Math.max(view.top, side.querySelector('[data-sect="search"]').getBoundingClientRect().bottom);
  const r = row.getBoundingClientRect();
  return r.top >= top && r.bottom <= view.bottom;
}
// Mark the file under the top of the main pane in the tree and the URL, without rebuilding the sidebar.
function setActive(path) {
  if (state.view === path) return;
  state.view = path;
  if (!state.cursor || state.cursor.startsWith('f:')) state.cursor = path === 'overview' ? null : 'f:' + path;
  for (const el of document.querySelectorAll('#side .row.cursor')) el.classList.remove('cursor');
  const cur = state.cursor && document.querySelector(`#side .leaf[data-path="${CSS.escape(state.cursor.slice(2))}"]`);
  if (cur) cur.classList.add('cursor');
  for (const el of document.querySelectorAll('#side .row.active')) el.classList.remove('active');
  const row = path !== 'overview' && document.querySelector(`#side .leaf[data-path="${CSS.escape(path)}"]`);
  if (row) row.classList.add('active');
  revealActive();
  history.replaceState(null, '', path === 'overview' ? '#' : `#${encodeURIComponent(path)}`);
}

// ---------- keyboard navigation in the tree
function treeRows() { return [...document.querySelectorAll('#side .tree .row')]; }
function cursorKey(el) { return el.dataset.folder !== undefined ? 'd:' + el.dataset.folder : 'f:' + el.dataset.path; }
function setCursor(el) {
  state.cursor = cursorKey(el);
  for (const x of document.querySelectorAll('#side .row.cursor')) x.classList.remove('cursor');
  el.classList.add('cursor');
  if (!inTreeView(el)) el.scrollIntoView({ block: 'nearest' });
  const f = el.dataset.path && BY_PATH[el.dataset.path];
  if (f) passFile(f);
}
// Show a file the reader steps onto. While searching, it opens at its first hit, or at its top when it has none; a
// closed section stays closed.
function passFile(f) { if (!((state.fileSearch || sectionOpen(f)) && goFirstHit(f.path))) scrollToFile(f.path); }
function toggleFolder(folder) {
  state.closed.has(folder) ? state.closed.delete(folder) : state.closed.add(folder);
  renderSide();
}
// Handle an arrow, Enter or space key in the focused tree; true when it was one. While searching, Enter steps
// through the hits from the current one, as it does in the search box, unless the cursor is on a folder, on a
// closed file, or on a file without a hit. The cursor is on no row when it followed the hit into a closed folder.
function treeKey(e) {
  const rows = treeRows(); if (!rows.length) return false;
  let i = rows.findIndex(r => cursorKey(r) === state.cursor);
  if (i < 0) i = rows.findIndex(r => r.dataset.path === state.view);
  const cur = rows[i];
  if (e.key === 'ArrowDown') { if (i < rows.length - 1) setCursor(rows[i + 1]); return true; }
  if (e.key === 'ArrowUp') { if (i !== 0) setCursor(rows[i < 0 ? 0 : i - 1]); return true; }
  const f = cur && BY_PATH[cur.dataset.path];
  if (e.key === 'Enter' && state.hit && (!cur || (f && sectionOpen(f) && viewHits(f).length))) { stepHit(e.shiftKey ? -1 : 1); return true; }
  if (!cur) return false;
  const folder = cur.dataset.folder;
  if (e.key === 'ArrowRight') {
    if (folder !== undefined && state.closed.has(folder)) toggleFolder(folder);
    else if (folder !== undefined && rows[i + 1]) setCursor(rows[i + 1]);
    return true;
  }
  if (e.key === 'ArrowLeft') {
    if (folder !== undefined && !state.closed.has(folder)) { toggleFolder(folder); return true; }
    const depth = +cur.style.getPropertyValue('--d');
    for (let j = i - 1; j >= 0; j--) if (rows[j].dataset.folder !== undefined && +rows[j].style.getPropertyValue('--d') < depth) { setCursor(rows[j]); break; }
    return true;
  }
  if (e.key === 'Enter' || e.key === ' ') {
    if (folder !== undefined) toggleFolder(folder);
    else if (!goFirstHit(cur.dataset.path)) go(cur.dataset.path);
    return true;
  }
  return false;
}

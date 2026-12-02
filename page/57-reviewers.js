// The Reviewers button and panel of an open or draft pull request: the users and teams GitHub asks for a review, each
// with a ✕ that takes the request back, and a search over the people the viewer can ask.

// R holds the people of GitHub's answer to the latest load of /reviewers, the viewer first, then the suggested ones.
// `started` counts the loads; `loadError` holds why the latest load failed, and `error` why GitHub refused the last
// request.
const R = { loaded: false, started: 0, timer: 0, loadError: '', error: '', people: [] };
// The most people the panel lists at once; the search narrows the rest.
const PEOPLE_SHOWN = 8;
// How long after the reader's last key the panel asks GitHub for the people the search matches.
const SEARCH_WAIT = 250;

const asksReviewers = () => !!C.viewer && ['open', 'draft'].includes(prStatus());

function reviewersButton() {
  if (!asksReviewers()) return '';
  const n = C.requested.length;
  return `<button data-reviewers-panel class="${state.reviewersPanel ? 'on' : ''}">${iconHtml('person-plus')}Reviewers${n ? `<span class="count">${n}</span>` : ''}</button>`;
}

// Load the people the search matches. Only the answer to the latest load counts.
async function loadPeople() {
  clearTimeout(R.timer); R.timer = 0;
  const load = ++R.started;
  let d = null, error = '';
  try { d = await api(`reviewers?q=${encodeURIComponent(state.reviewerQuery.trim())}`); } catch (e) { error = e.message; }
  if (load < R.started) return;
  if (d) Object.assign(R, d, { loaded: true, loadError: '' }); else R.loadError = error;
  renderSide();
}
// Show the people the search matches among the ones loaded, then ask GitHub once the reader stops typing.
function searchPeople(text) {
  state.reviewerQuery = text;
  renderSide();
  clearTimeout(R.timer);
  R.timer = setTimeout(loadPeople, SEARCH_WAIT);
}
// The people loaded whose login or name holds the search, without the users GitHub asks already. None while the
// latest load failed, since the panel then shows its error instead.
function matchingPeople() {
  if (R.loadError) return [];
  const q = state.reviewerQuery.trim().toLowerCase();
  const asked = C.requested.filter(r => !r.team).map(r => r.name);
  return R.people.filter(p => !asked.includes(p.login) && [p.login, p.name].some(s => s.toLowerCase().includes(q)));
}
function peopleHtml() {
  if (R.loadError) return `<div class="hint err">${esc(R.loadError)}</div>`;
  if (!R.loaded) return '<div class="hint">Loading people…</div>';
  const found = matchingPeople();
  if (!found.length) return `<div class="hint">${state.reviewerQuery.trim() ? 'No one matches' : 'No one else to ask'}</div>`;
  const rows = found.slice(0, PEOPLE_SHOWN).map(p => {
    const note = p.login === C.viewer ? 'you' : p.suggested ? 'suggested' : '';
    return `<button data-reviewer-add="${esc(p.login)}" ${state.busy ? 'disabled' : ''}>${iconHtml('person-plus')}${esc(p.login)}${p.name ? `<span class="hint">${esc(p.name)}</span>` : ''}${note ? `<span class="spacer"></span><span class="hint">${note}</span>` : ''}</button>`;
  }).join('');
  const more = found.length - PEOPLE_SHOWN;
  return `<div class="menu people">${rows}</div>${more > 0 ? `<div class="hint">${more} more · search to narrow</div>` : ''}`;
}
function reviewersPanelHtml() {
  const requested = C.requested.map(r => `<div class="line">${esc(r.name)}<span class="spacer"></span>
    <button class="ghost" data-reviewer-remove="${esc(r.name)}" ${r.team ? 'data-reviewer-team' : ''} aria-label="Take back the request to ${esc(r.name)}" ${state.busy ? 'disabled' : ''}>✕</button></div>`).join('');
  return `<div class="form card reviewers">${requested ? `<div class="kind">Requested</div>${requested}` : '<div class="hint">GitHub asks no one for a review.</div>'}
    <input type="search" data-reviewer-search placeholder="Search people" value="${esc(state.reviewerQuery)}" spellcheck="false" autocomplete="off">
    <div class="found">${peopleHtml()}</div>${R.error ? `<div class="hint err">${esc(R.error)}</div>` : ''}</div>`;
}
// Send a reviewer action to GitHub. When GitHub takes it, the page shows the requests as requested holds them at once,
// and loads the comments, which list them. False when GitHub refused it, with the reason in R.error.
async function reviewerSend(action, body, requested) {
  state.busy = true; R.error = ''; render();
  let sent = true;
  try { await api(action, body); } catch (e) { R.error = e.message; sent = false; }
  state.busy = false;
  if (sent) {
    C.requested = requested(C.requested);
    // A load of the comments that started before the change would bring the old requests back.
    LOADS.applied = LOADS.started + 1;
    loadComments();
  }
  render();
  return sent;
}
function focusPeopleSearch() {
  state.focus = '[data-reviewer-search]';
  restoreFocus();
}
// Ask login for a review. The search empties, and the people with it, unless the reader typed in it while the request
// was on its way. The search takes the focus at once, since the sidebar's render drops a clicked person's button.
async function addReviewer(login) {
  const typed = state.reviewerQuery;
  focusPeopleSearch();
  if (await reviewerSend('request_review', { login }, requested => [...requested, { name: login, team: false }]) && state.reviewerQuery === typed) {
    state.reviewerQuery = '';
    Object.assign(R, { loaded: false, people: [] });
    renderSide();
    loadPeople();
  }
}
// Take back the request to name. The search takes the focus at once, since the sidebar's render drops the ✕.
function removeReviewer(name, team) {
  focusPeopleSearch();
  reviewerSend('remove_review_request', { name, team }, requested => requested.filter(r => r.name !== name || r.team !== team));
}
// The person button or the ✕ that has the focus, as a selector that finds it again; null for another element.
function reviewerFocus(el) {
  const d = el.dataset || {};
  if (d.reviewerAdd !== undefined) return `[data-reviewer-add="${CSS.escape(d.reviewerAdd)}"]`;
  if (d.reviewerRemove !== undefined) return `[data-reviewer-remove="${CSS.escape(d.reviewerRemove)}"]`;
  return null;
}
function closeReviewers() {
  clearTimeout(R.timer); R.timer = 0;
  state.reviewersPanel = false; state.focus = '[data-reviewers-panel]';
  renderSide(); restoreFocus();
}

// ---------- actions
const REVIEWER_ATTRS = '[data-reviewers-panel],[data-reviewer-add],[data-reviewer-remove]';
function reviewersClick(t) {
  const d = t.dataset;
  if (d.reviewersPanel !== undefined) {
    if (state.reviewersPanel) { closeReviewers(); return; }
    state.reviewersPanel = true;
    Object.assign(R, { loaded: false, people: [], loadError: '', error: '' });
    state.reviewerQuery = ''; state.focus = '[data-reviewer-search]';
    loadPeople();
    renderSide(); restoreFocus();
    return;
  }
  if (d.reviewerAdd !== undefined) addReviewer(d.reviewerAdd);
  else if (d.reviewerRemove !== undefined) removeReviewer(d.reviewerRemove, d.reviewerTeam !== undefined);
}
// A key in the panel: Escape closes it and gives the focus back to the Reviewers button, and Enter in a search with
// text asks the first person it matches. True when the panel took the key.
function reviewersKey(e) {
  if (e.key === 'Escape') { e.preventDefault(); closeReviewers(); return true; }
  if (e.key !== 'Enter' || !e.target.matches('[data-reviewer-search]')) return false;
  e.preventDefault();
  const first = state.reviewerQuery.trim() && !state.busy && matchingPeople()[0];
  if (first) addReviewer(first.login);
  return true;
}

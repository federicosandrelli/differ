// The Reviewers button and panel of an open or draft pull request: a search over the people the viewer can ask, with
// the users and teams GitHub asks for a review on top, ticked. A click on a person asks them, and a click on a ticked
// one takes the request back.

// R holds the people of GitHub's answer to the latest load of /reviewers, the viewer first, then the suggested ones.
// `started` counts the loads; `loadError` holds why the latest load failed, and `error` why GitHub refused the last
// request. `sending` holds the name of the user or team with a change on its way to GitHub.
const R = { loaded: false, started: 0, timer: 0, loadError: '', error: '', sending: '', people: [] };
// The most people the panel lists at once, besides the ones GitHub asks; the search narrows the rest.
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
const searchHolds = (...texts) => texts.some(s => s.toLowerCase().includes(state.reviewerQuery.trim().toLowerCase()));
const personOf = login => R.people.find(p => p.login === login);
const isRequested = (name, team) => C.requested.some(r => r.name === name && r.team === team);
// The users and teams GitHub asks for a review, in GitHub's order, that match the search by login, team name, or the
// name of a loaded person.
function matchingRequests() {
  return C.requested.filter(r => searchHolds(r.name, (!r.team && personOf(r.name)?.name) || ''));
}
// The people loaded whose login or name holds the search, without the users GitHub asks already. None while the
// latest load failed, since the panel then shows its error instead.
function matchingPeople() {
  if (R.loadError) return [];
  return R.people.filter(p => !isRequested(p.login, false) && searchHolds(p.login, p.name));
}
// A person or team in the panel's menu. Its icon is a spinner while its change is on its way to GitHub, then a tick
// while GitHub asks them for a review.
function reviewerHtml(name, team) {
  const asked = isRequested(name, team), p = team ? null : personOf(name);
  const icon = R.sending === name ? '<span class="spinner" aria-hidden="true"></span>' : asked ? iconHtml('check', 'ok') : iconHtml('person-plus');
  const note = name === C.viewer ? 'you' : p?.suggested ? 'suggested' : '';
  return `<button data-reviewer="${esc(name)}" ${team ? 'data-reviewer-team' : ''} aria-pressed="${asked}" ${state.busy ? 'disabled' : ''}>${icon}${esc(name)}${p?.name ? `<span class="hint">${esc(p.name)}</span>` : ''}${note ? `<span class="spacer"></span><span class="hint">${note}</span>` : ''}</button>`;
}
function peopleHtml() {
  const asked = matchingRequests().map(r => reviewerHtml(r.name, r.team));
  const found = matchingPeople();
  const rows = [...asked, ...found.slice(0, PEOPLE_SHOWN).map(p => reviewerHtml(p.login, false))].join('');
  const more = found.length - PEOPLE_SHOWN;
  const hint = R.loadError ? `<div class="hint err">${esc(R.loadError)}</div>`
    : !R.loaded ? '<div class="hint">Loading people…</div>'
    : more > 0 ? `<div class="hint">${more} more · search to narrow</div>`
    : rows ? '' : `<div class="hint">${state.reviewerQuery.trim() ? 'No one matches' : 'No one to ask'}</div>`;
  return `${rows ? `<div class="menu people">${rows}</div>` : ''}${hint}`;
}
function reviewersPanelHtml() {
  return `<div class="form card reviewers">
    <input type="search" data-reviewer-search placeholder="Search people" value="${esc(state.reviewerQuery)}" spellcheck="false" autocomplete="off">
    <div class="found">${peopleHtml()}</div>${R.error ? `<div class="hint err">${esc(R.error)}</div>` : ''}</div>`;
}
// Send a reviewer action for the user or team `name` to GitHub. When GitHub takes it, the page shows the requests as
// requested holds them at once, and loads the comments, which list them. On a refusal, R.error holds the reason.
async function reviewerSend(action, body, name, requested) {
  state.busy = true; R.error = ''; R.sending = name; render();
  let sent = true;
  try { await api(action, body); } catch (e) { R.error = e.message; sent = false; }
  state.busy = false; R.sending = '';
  if (sent) {
    C.requested = requested(C.requested);
    // A load of the comments that started before the change would bring the old requests back.
    LOADS.applied = LOADS.started + 1;
    loadComments();
  }
  render();
}
// Ask the user or team `name` for a review, or take the request back when GitHub asks them already. The search takes
// the focus at once, since the button stays disabled while the change is on its way.
function toggleReviewer(name, team) {
  if (state.busy) return;
  state.focus = '[data-reviewer-search]';
  restoreFocus();
  if (isRequested(name, team)) {
    reviewerSend('remove_review_request', { name, team }, name, requested => requested.filter(r => r.name !== name || r.team !== team));
  } else if (!team) {
    reviewerSend('request_review', { login: name }, name, requested => [...requested.filter(r => r.name !== name || r.team), { name, team: false }]);
  }
}
// The person button that has the focus, as a selector that finds it again; null for another element.
function reviewerFocus(el) {
  const d = el.dataset || {};
  return d.reviewer === undefined ? null : `[data-reviewer="${CSS.escape(d.reviewer)}"]`;
}
function closeReviewers() {
  clearTimeout(R.timer); R.timer = 0;
  state.reviewersPanel = false; state.focus = '[data-reviewers-panel]';
  renderSide(); restoreFocus();
}

// ---------- actions
const REVIEWER_ATTRS = '[data-reviewers-panel],[data-reviewer]';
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
  if (d.reviewer !== undefined) toggleReviewer(d.reviewer, d.reviewerTeam !== undefined);
}
// A key in the panel: Escape closes it and gives the focus back to the Reviewers button, and Enter in a search with
// text asks the first person it matches who is not yet asked. True when the panel took the key.
function reviewersKey(e) {
  if (e.key === 'Escape') { e.preventDefault(); closeReviewers(); return true; }
  if (e.key !== 'Enter' || !e.target.matches('[data-reviewer-search]')) return false;
  e.preventDefault();
  const first = state.reviewerQuery.trim() && !state.busy && matchingPeople()[0];
  if (first) toggleReviewer(first.login, false);
  return true;
}

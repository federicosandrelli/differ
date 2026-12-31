// The comments the reader sends to the Claude Code session that works on the pull request instead of to GitHub, the
// threads they show as, the sidebar footer's button that says whether the session listens for them and shows its
// terminal (page/53-terminal.js), and where the session stands, for the shell's tab.

// CL holds the server's answer to /claude, with `descriptions`, the descriptions Claude gave the files by path,
// `categories`, the categories Claude sorted the files into, each with its `name`, `description` and `paths`,
// `session`, where the embedded session stands, and `error`, why the reader's last action on it failed, until the
// next one. `started` and `applied` count the loads and the reader's
// actions as LOADS does for the comments, so a load that answers after a later load or action changes nothing.
const CL = { loaded: false, listening: false, comments: [], descriptions: {}, categories: [], session: null, error: '', timer: 0, started: 0, applied: 0, unheardSince: 0 };
const CLAUDE_POLL_MS = 5000;
// The poll while the session starts, Claude works or Claude asks a question, so the dot and the terminal's header follow
// them, and for CLAUDE_UNHEARD_MS while the session runs without listening, as it does until Claude arms its Monitor in
// its first turn.
const CLAUDE_BUSY_POLL_MS = 1000;
const CLAUDE_UNHEARD_MS = 30000;
const GITHUB_REPLY_RETRY_MS = 3000;
const CLAUDE_KEY = 'dr:claude';
// The words of the tag the reader's last message shows while it waits for Claude's reply: queued until Claude reads
// the thread, then working while Claude works on it (workingOn), else read.
const claudeTag = (c) => c.state === 'read' ? (c.id === workingOn() ? 'Claude working' : 'read by Claude')
  : c.state === 'waiting' || c.state === 'sent' ? 'queued for Claude' : '';

const claudeOn = () => !!API && lsGet(CLAUDE_KEY) !== 'off';
// The key of the thread of the comment with that id, in the threads and in `state.replyOpen`.
const claudeKey = (id) => `claude:${id}`;

async function loadClaude() {
  clearTimeout(CL.timer); CL.timer = 0;
  if (!claudeOn()) return;
  const load = ++CL.started;
  let d = null;
  try { d = await api(`claude?head=${PR.head}`); } catch { /* the next load tries again */ }
  if (d) showClaude(load, d);
  pollClaude();
}
// Load the comments for Claude again in CLAUDE_POLL_MS, or later while the page is hidden, in place of the load
// planned before.
function pollClaude() {
  clearTimeout(CL.timer);
  const s = CL.session, unheard = !!s?.running && !CL.listening;
  if (!unheard) CL.unheardSince = 0; else if (!CL.unheardSince) CL.unheardSince = Date.now();
  const arming = unheard && Date.now() - CL.unheardSince < CLAUDE_UNHEARD_MS;
  const busy = s && (s.starting || s.installing || arming || s.working || s.asking);
  const ms = busy ? CLAUDE_BUSY_POLL_MS : CLAUDE_POLL_MS;
  CL.timer = setTimeout(() => { if (document.visibilityState === 'visible') loadClaude(); else pollClaude(); }, ms);
}
// Show the server's answer: the threads when the comments changed, the files when their descriptions or their
// categories changed, the session started or stopped taking quick prompts, or the comment that shows Claude working
// changed (workingOn), else the footer when the session came or went, else the terminal's header when the session
// moved. A reply being written in a thread that is gone goes with it. GitHub's comments load again once Claude
// replied on GitHub, the merge state once Claude's work ends, and a held prompt goes into the session once it takes
// it.
function applyClaude(d) {
  const threads = JSON.stringify(d.comments) !== JSON.stringify(CL.comments), footer = d.listening !== CL.listening;
  const descriptions = JSON.stringify(d.descriptions) !== JSON.stringify(CL.descriptions);
  const categories = JSON.stringify(d.categories) !== JSON.stringify(CL.categories);
  const session = JSON.stringify(d.session) !== JSON.stringify(CL.session);
  const worked = CL.session?.working && !d.session?.working, ready = quickReady(), marks = workingOn();
  const posted = (comments) => comments.flatMap(c => c.messages.filter(m => m.github)).length;
  const replied = CL.loaded && posted(d.comments) > posted(CL.comments);
  const ids = new Set(d.comments.map(c => claudeKey(c.id)));
  for (const key of state.replyOpen.keys()) if (key.startsWith(claudeKey('')) && !ids.has(key)) state.replyOpen.delete(key);
  Object.assign(CL, d, { loaded: true });
  tellShellClaude();
  if (threads) threadsChanged();
  if (categories) categoriesChanged();
  if (threads || descriptions || categories || ready !== quickReady() || marks !== workingOn()) render(); else if (footer || session) renderSide();
  if (replied) loadGithubReplies();
  if (worked) watchMerge();
  pasteHeldPrompt();
}
// Load GitHub's comments, and once more a moment later when they still lack a reply Claude posted on GitHub, since a
// read just after a write can miss it.
async function loadGithubReplies() {
  await loadComments();
  const ids = new Set(C.threads.flatMap(t => t.comments.map(x => x.id)));
  const missing = CL.comments.some(c => c.messages.some(m => typeof m.github === 'string' && !ids.has(m.github)));
  if (missing) setTimeout(loadComments, GITHUB_REPLY_RETRY_MS);
}
// The id of the comment for Claude that Claude works on, or an empty string: the one it read last and has yet to reply
// to, while Claude works and has worked since it read it (`working_since`, a time in the same format as `read_at`).
function workingOn() {
  const s = CL.session;
  if (!s?.working) return '';
  const last = CL.comments.filter(c => c.state === 'read')
    .reduce((l, c) => !l || (c.read_at || '') > (l.read_at || '') ? c : l, null);
  return last && (last.read_at || '') >= (s.working_since || '') ? last.id : '';
}
// Show the server's answer to the load or action with that number, unless the answer to a later one shows already.
function showClaude(load, d) {
  if (load < CL.applied) return;
  CL.applied = load;
  applyClaude(d);
}
// Send an action on the comments for Claude, with the page's head commit, and show the server's answer. Throws when
// the server refuses the action.
async function postClaude(action, body) {
  const load = ++CL.started;
  showClaude(load, await api(action, { ...body, head: PR.head }));
}
// A hidden window loads nothing, so a window that shows again loads at once, for the dot on the tab.
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') loadClaude(); });
// The setting changed in the settings of the shell, which share this page's storage.
window.addEventListener('storage', (e) => {
  if (e.key !== CLAUDE_KEY) return;
  loadClaude(); threadsChanged(); categoriesChanged(); render(); tellShellClaude();
});

// The lines of code a comment box sits on, as the file shows them.
function claudeCode(f, c) {
  if (c.side === 'RIGHT' || f.content_side === 'old') return contentLines(f).slice(c.startLine - 1, c.line);
  return f.hunks.flatMap(h => h.lines.filter(([tag, o]) => tag === '-' && o >= c.startLine && o <= c.line).map(l => l[3]));
}
async function sendToClaude(c) {
  const body = { path: c.path, line: c.line, start_line: c.startLine !== c.line ? c.startLine : null, side: c.side,
    commit: PR.head, code: claudeCode(BY_PATH[c.path], c), body: c.text };
  state.compose = null; CL.error = '';
  await sendClaude('claude', body, () => { c.claude = true; restoreCompose(c); });
}
// Send the reader's reply in the thread of the comment with that id. When it fails, its text goes back to its box.
async function followUp(id) {
  const key = claudeKey(id), text = state.replyOpen.get(key) || '';
  if (!text.trim()) return;
  state.replyOpen.delete(key);
  await sendClaude('claude_follow_up', { id, body: text }, () => restoreReply(key, text));
}
// Send the text of a GitHub review thread's box to Claude, as the reader's message in the thread. When it fails, its
// text goes back to its box.
async function sendOnThread(id) {
  const text = state.replyOpen.get(id) || '';
  if (!text.trim()) return;
  state.replyOpen.delete(id);
  await sendClaude('claude_on_thread', { thread: id, body: text }, () => restoreReply(id, text));
}
// Send the reader's text to Claude and show the server's answer. When the server refuses it, undo puts the text back.
async function sendClaude(action, body, undo) {
  state.busy = true; render();
  try {
    await postClaude(action, body);
  } catch (e) {
    CL.error = `Send to Claude: ${e.message}`;
    undo();
  } finally { state.busy = false; }
  render();
}

// The categories Claude sorted the files into that hold a file of the diff, in Claude's order, and the name of each
// such file's category by its path; both empty while comments can't go to Claude. `version` counts their changes.
const CATEGORIES = { list: [], byPath: new Map(), version: 0 };
// The label of the button for the files without a category.
const OTHER = 'Other';
// The name of the file's category; '' for a file without one.
const categoryOf = (f) => CATEGORIES.byPath.get(f.path) || '';
// Whether the Other button shows: Claude sorted some files of the diff into categories and left others out.
const hasOther = () => CATEGORIES.list.length > 0 && FILES.some(f => !categoryOf(f));
// Read the categories from the server's answer again. The category button that is on goes off when its category is
// gone.
function categoriesChanged() {
  const sorted = claudeOn() ? CL.categories : [], inDiff = (p) => Object.hasOwn(BY_PATH, p);
  CATEGORIES.byPath = new Map(sorted.flatMap(c => c.paths.filter(inDiff).map(p => [p, c.name])));
  CATEGORIES.list = sorted.filter(c => c.paths.some(inDiff));
  CATEGORIES.version++;
  const on = state.category;
  if (on != null && !(on ? CATEGORIES.list.some(c => c.name === on) : hasOther())) state.category = null;
}

// ---------- HTML
// The comments for Claude as threads, shaped like GitHub's. One on lines of its own sits on the lines the server placed
// it on in the head commit the page shows, else is outdated. One in a GitHub review thread shows inside that thread,
// so it is a thread of its own only once the loaded GitHub threads lack its thread (`gone`).
function claudeThreads() {
  if (!claudeOn()) return [];
  const github = new Set(C.threads.map(t => t.id));
  return CL.comments.flatMap(c => !c.thread ? [{ id: claudeKey(c.id), claude: c, path: c.path, resolved: false, outdated: c.placed.line == null,
    line: c.placed.line, start_line: c.placed.start_line, side: c.side, original_line: c.line, original_start_line: c.start_line, comments: [] }]
    : C.loaded && !github.has(c.thread) ? [{ id: claudeKey(c.id), claude: c, gone: true, resolved: false, outdated: false, line: null, comments: [] }] : []);
}
// A message of a comment for Claude, the reader's or Claude's, with the tags it carries and the links that end its
// head.
function claudeMessageHtml(m, ctx, tags, links = '') {
  const who = m.author === 'claude' ? `${iconHtml('bot')}<b>Claude</b>` : `<b>${esc(C.viewer || 'you')}</b>`;
  return `<div class="comment"><div class="chead">${who}<span class="hint">${ago(m.at)}</span>
    ${tags}${links}</div><div class="cbody">${renderMarkdown(m.body, ctx)}</div></div>`;
}
// The tag the reader's last message to Claude in the comment carries while it waits for Claude, by message index.
function claudeTags(c) {
  const last = c.messages.map(m => m.author).lastIndexOf('reader');
  return (i) => i === last && claudeTag(c) ? `<span class="tag claude">${claudeTag(c)}</span>` : '';
}
// The comment for Claude in the GitHub review thread with that id, or undefined.
const claudeOnThread = (id) => claudeOn() ? CL.comments.find(c => c.thread === id) : undefined;
// The GitHub review thread's comments and, between them by time, the messages of its comment for Claude, each marked
// local in the place of the GitHub link, since they stay in differ. A reply Claude posted on GitHub keeps its place
// among the messages, and shows as the GitHub comment it became once that loads: the one with its id, or, when GitHub
// gave none, the viewer's first one with its text.
function threadMessagesHtml(f, t) {
  const ctx = { file: f, thread: t }, c = claudeOnThread(t.id);
  if (!c) return t.comments.map(x => commentHtml(x, ctx)).join('');
  const byId = new Map(t.comments.map(x => [x.id, x])), taken = new Set();
  const copies = c.messages.map(m => {
    const x = m.github === true ? t.comments.find(x => !taken.has(x.id) && x.author === C.viewer && x.body === m.body) : byId.get(m.github);
    if (x) taken.add(x.id);
    return x;
  });
  const tags = claudeTags(c), local = '<span class="spacer"></span><span class="kind local" title="Only you see this: it stays in differ">local</span>';
  const items = [
    ...t.comments.filter(x => !taken.has(x.id)).map(x => ({ at: x.created, html: commentHtml(x, ctx) })),
    ...c.messages.map((m, i) => ({ at: m.at, html: copies[i] ? commentHtml(copies[i], ctx, true)
      : claudeMessageHtml(m, ctx, tags(i), m.github ? '' : local) })),
  ];
  return items.sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).map(x => x.html).join('');
}
function claudeThreadHtml(f, t) {
  const c = t.claude, ctx = { file: f, thread: t }, tags = claudeTags(c);
  const del = `<span class="spacer"></span><a href="#" data-claude-delete="${esc(c.id)}">delete</a>`;
  const messages = c.messages.map((m, i) => claudeMessageHtml(m, ctx, tags(i), i === 0 ? del : '')).join('');
  const reply = replyHtml(t, 'Reply to Claude', btn(`data-claude-follow="${esc(c.id)}"`, 'Send to Claude', false, uploading(state.replyOpen.get(t.id) || '')));
  return `<div class="thread card" data-thread="${esc(t.id)}">${threadHead(t)}${messages}${reply}</div>`;
}
// The description Claude gave the file; empty when it has none, or while comments can't go to Claude.
const claudeDescription = (f) => claudeOn() && Object.hasOwn(CL.descriptions, f.path) ? CL.descriptions[f.path] : '';
const CLAUDE_CHEVRON = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
// The description under its title, whose chevron folds it to the title alone.
function claudeDescriptionHtml(f, body, open) {
  const chev = `<button class="chev ghost${open ? ' open' : ''}" data-claude-fold="${esc(f.path)}" aria-label="${open ? 'Hide' : 'Show'} Claude's description" aria-expanded="${open}">${CLAUDE_CHEVRON}</button>`;
  return `<div class="chead">${chev}${iconHtml('bot')}<b>Claude</b></div>${open ? `<div class="cbody">${renderMarkdown(body, { file: f })}</div>` : ''}`;
}
// The comments for Claude on files this diff leaves out, for the overview, under the path each one is on, with the
// GitHub review thread each one in such a thread sits in, then those in GitHub review threads that are gone.
function claudeOrphansHtml() {
  const threads = THREADS.orphans.filter(t => t.claude ? !t.gone : claudeOnThread(t.id)), gone = THREADS.orphans.filter(t => t.gone);
  return (threads.length ? `<h2>Comments for Claude on files outside this diff</h2>${threads.map(t => `<p class="hint mono">${esc(t.path)}${t.line == null || threadHead(t) ? '' : `:${t.line}`}</p>${t.claude ? claudeThreadHtml(null, t) : threadHtml(null, t)}`).join('')}` : '')
    + (gone.length ? `<h2>Comments for Claude in GitHub threads that are gone</h2>${gone.map(t => claudeThreadHtml(null, t)).join('')}` : '');
}
// Where the session stands, as the class of its dot: `ask` while Claude waits for the reader's answer to a question,
// `work` while Claude works, `on` while a session listens, `wait` while the session starts, Claude Code installs or
// the session runs without listening yet, and empty otherwise.
function claudeState() {
  const s = CL.session || {};
  return s.asking ? 'ask' : s.working ? 'work' : CL.listening ? 'on' : s.starting || s.installing || s.running ? 'wait' : '';
}
const claudeDot = () => `<span class="dot ${claudeState()}"></span>`;
// Tell the shell where the session stands, for the dot on the page's tab.
function tellShellClaude() {
  if (!SHELL) return;
  const state = claudeOn() ? claudeState() : '';
  SHELL.claude(state, state ? claudeStanding() : '');
}
// What Claude does: "working on" its task, or "working" without one.
const claudeWork = (s) => `working${s.task ? ` on ${s.task}` : ''}`;
// Where the session stands, in words.
function claudeStanding() {
  const s = CL.session || {}, waiting = CL.comments.filter(c => c.state === 'waiting').length;
  return s.asking ? 'Claude is waiting for your answer' : s.working ? `Claude is ${claudeWork(s)}` : CL.listening ? 'Claude is listening'
    : s.installing ? `${s.setup === 'old' ? 'Updating' : 'Installing'} Claude Code` : s.starting ? 'Claude is starting' : s.running ? 'Claude runs, but does not listen yet'
    : `${s.error || 'No Claude session'}${s.setup ? ' Show the terminal to set it up.' : ''}${waiting ? ` · ${plural(waiting, 'comment')} waiting` : ''}`;
}
// The footer's buttons: the bot button, with the session's dot, shows and hides the terminal; the burger next to it
// opens the quick prompts; the arrow before them moves the terminal between the sidebar and its own column, and comes
// on the left so the bot keeps its place when it shows.
function claudeFootHtml() {
  if (!claudeOn()) return '';
  const dock = TERM.open ? `<button class="ghost" data-term-dock title="${TERM.dock === 'side' ? 'Move the terminal to its own column' : 'Move the terminal into this pane'}">${TERM.dock === 'side' ? ARROW_RIGHT : ARROW_LEFT}</button>` : '';
  const bot = `<button class="ghost session${TERM.open ? ' on' : ''}" data-term-toggle title="${esc(claudeStanding())} · ${TERM.open ? 'hide' : 'show'} the terminal">${iconHtml('bot')}${claudeDot()}</button>`;
  const more = `<button class="ghost claude-more" data-term-menu aria-label="Quick prompts" aria-haspopup="menu" aria-expanded="${TERM.menu}">${BURGER}</button>`;
  return `<div class="foot claude"><span class="claude-pick">${dock}<span class="seg">${bot}${more}</span>${quickMenuHtml()}</span>
    ${CL.error ? `<div class="hint err">${esc(CL.error)}</div>` : ''}</div>`;
}

// ---------- actions
const CLAUDE_ATTRS = '[data-claude-delete],[data-claude-follow],[data-claude-thread],[data-claude-fold]';
async function claudeClick(t) {
  const d = t.dataset;
  CL.error = '';
  if (d.claudeFold !== undefined) {
    const folded = state.descriptionFolded;
    if (!folded.delete(d.claudeFold)) folded.add(d.claudeFold);
    renderKeepingHeader(BY_PATH[d.claudeFold]);
    return;
  }
  if (d.claudeFollow !== undefined) { await followUp(d.claudeFollow); return; }
  if (d.claudeThread !== undefined) { await sendOnThread(d.claudeThread); return; }
  if (d.claudeDelete !== undefined) {
    try { await postClaude('claude_delete', { id: d.claudeDelete }); } catch (e) { CL.error = e.message; renderSide(); }
  }
}

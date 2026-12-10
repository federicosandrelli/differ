"""The start page's sections: the pull requests that need the viewer, then the rest of the viewer's own and other
people's, then the ones opened today and missing from every section. GitHub's last answer, sorted into sections, is
kept in board.json in the cache."""

from __future__ import annotations

import html
import itertools
import json
import re
import threading
import time
from datetime import UTC, date, datetime
from typing import Literal, NamedTuple, TypedDict

import build
import followed
import github
import recent
import records
import render
from github import PullRef

PATH = build.CACHE / "board.json"
REFRESH_SECONDS = 30
FOLLOWED_QUERY = "is:pr is:open archived:false draft:false -author:@me sort:updated-desc"
MERGED_QUERY = "is:pr is:merged -author:@me sort:updated-desc"
FAILED = ("FAILURE", "ERROR")
RUNNING = ("PENDING", "EXPECTED")
LINEAR_LINKBACK = "<!-- linear-linkback -->"
LINEAR_ISSUE = re.compile(r"https://linear\.app/[\w-]+/issue/([A-Za-z0-9]+-\d+)")
NONE_HTML = '<span class="hint none">None</span>'


class Column(NamedTuple):
    """A column of the start page: its label, the keys of its sections, most urgent first, whether its rows are
    quiet, whether it is folded: drawn under the row, closed until the reader opens it, and whether the reader can
    show only the viewer's rows or only other people's (`AuthorFilter`)."""

    label: str
    sections: tuple[str, ...]
    quiet: bool = False
    folded: bool = False
    by_author: bool = False


AuthorFilter = Literal["all", "you", "others"]
AUTHORS: dict[AuthorFilter, str] = {"all": "All", "you": "By you", "others": "By others"}


class Group(NamedTuple):
    """A group of the start page: its columns, in a row set apart from the one above by space."""

    columns: tuple[Column, ...]


GROUPS = (
    Group(
        (
            Column("In review", ("action", "ci", "review")),
            Column("You are reviewing", ("reviewing", "reviewed")),
        ),
    ),
    Group(
        (
            Column("Drafts", ("draft",)),
            Column("Waiting for a reviewer", ("unreviewed",)),
            Column("Being reviewed", ("others",)),
            Column("Merged today", ("merged", "merged_others"), quiet=True, folded=True, by_author=True),
        ),
    ),
)
CHEVRON_SVG = (
    '<svg class="chev" viewBox="0 0 16 16" width="18" height="18" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5" '
    'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>'
)
GEAR_SVG = (
    '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-widt'
    'h="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.6'
    "5 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 "
    "1-4 0v-.09a1.65 1.65 0 0 0-1.08-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0"
    " .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 "
    "2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 "
    "1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0"
    ' 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>'
)
lock = threading.Lock()
refreshing = threading.Lock()


Tone = Literal["", "bad", "warn", "ok", "accent"]


class Reason(TypedDict):
    """One reason a pull request is in its section: its words, the icon `kind` names, and the colour `tone` names
    (empty for the default colour)."""

    text: str
    kind: render.ReasonKind
    tone: Tone


def reason(text: str, kind: render.ReasonKind, tone: Tone = "") -> Reason:
    return Reason(text=text, kind=kind, tone=tone)


class Row(TypedDict):
    """A pull request as a section lists it: its reasons, in the order `own` and `other` give them, the time its
    age counts from, in seconds since the epoch, its added and removed lines, and the link to its Linear issue, empty
    without one."""

    owner: str
    repo: str
    number: int
    title: str
    status: str
    author: str
    reasons: list[Reason]
    at: float
    additions: int
    deletions: int
    linear: str


class Board(TypedDict):
    """What board.json holds: the viewer's login, when GitHub last answered, the followed repositories it was
    asked about, the rows of each section, newest first, and the keys of the full sections (see `full`)."""

    viewer: str
    fetched: float
    repos: list[str]
    sections: dict[str, list[Row]]
    full: list[str]


def queries(repos: list[str], merged_since: date) -> list[str]:
    """The searches the sections read, in this order: the viewer's open pull requests, the viewer's pull requests
    merged on or after the date, the pull requests that ask for the viewer's review, the ones the viewer takes part
    in, the ones the viewer reviewed, and, when there are followed repositories, their open pull requests and the ones
    other people merged there on or after the date."""
    found = [
        "is:pr is:open archived:false author:@me sort:updated-desc",
        f"is:pr is:merged author:@me merged:>={merged_since.isoformat()} sort:updated-desc",
        "is:pr is:open archived:false review-requested:@me sort:updated-desc",
        "is:pr is:open archived:false involves:@me -author:@me sort:updated-desc",
        "is:pr is:open archived:false reviewed-by:@me -author:@me sort:updated-desc",
    ]
    if repos:
        scope = "".join(f" repo:{repo}" for repo in repos)
        found.append(FOLLOWED_QUERY + scope)
        found.append(f"{MERGED_QUERY} merged:>={merged_since.isoformat()}{scope}")
    return found


def nodes(node: dict | None, key: str) -> list[dict]:
    return [n for n in ((node or {}).get(key) or {}).get("nodes") or [] if n]


def login(node: dict | None) -> str:
    return ((node or {}).get("author") or {}).get("login") or ""


def is_bot(node: dict) -> bool:
    author = node.get("author") or {}
    return author.get("__typename") == "Bot" or (author.get("login") or "").endswith("[bot]")


def ci_state(pr: dict) -> str:
    """The state of the checks on the head commit, or an empty string when it has none."""
    commits = nodes(pr, "commits")
    return ((commits[-1].get("commit") or {}).get("statusCheckRollup") or {}).get("state") or "" if commits else ""


def reviews(pr: dict) -> list[dict]:
    return [r for r in nodes(pr, "reviews") if r.get("state") != "PENDING" and r.get("submittedAt")]


class Said(NamedTuple):
    """A comment, a reply in a review thread or the text of a review: when, as GitHub's ISO time, who said it, by
    login, and whether a bot did."""

    at: str
    login: str
    bot: bool


def submitted(thread: dict) -> list[dict]:
    """The comments of a review thread that people other than their author can see: the comments of a pending
    review are left out."""
    return [c for c in nodes(thread, "comments") if c.get("state") != "PENDING"]


def thread_comments(pr: dict) -> list[dict]:
    """The submitted comments of the review threads, resolved or open."""
    return [c for t in nodes(pr, "reviewThreads") for c in submitted(t)]


def has_text(review: dict) -> bool:
    """Whether a review is a comment or a change request with a text of its own."""
    return review["state"] in ("COMMENTED", "CHANGES_REQUESTED") and bool(review.get("body"))


def conversations(pr: dict) -> list[list[Said]]:
    """The pull request's conversations: the top-level one, with the comments and the reviews with a text of their
    own (`has_text`), then each open review thread."""

    def said(node: dict, at: str) -> Said:
        return Said(at, login(node), is_bot(node))

    top = [said(c, c["createdAt"]) for c in nodes(pr, "comments")]
    top += [said(r, r["submittedAt"]) for r in reviews(pr) if has_text(r)]
    threads = [
        [said(c, c["createdAt"]) for c in submitted(t)] for t in nodes(pr, "reviewThreads") if not t.get("isResolved")
    ]
    return [top, *threads]


def unanswered(conversation: list[Said], viewer: str) -> list[Said]:
    """What people other than the viewer said in a conversation after the viewer's last word in it, all of it when
    the viewer said nothing there. Bots are left out."""
    last = max((s.at for s in conversation if s.login == viewer), default="")
    return [s for s in conversation if s.at > last and s.login != viewer and not s.bot]


def new_comments(pr: dict, viewer: str) -> list[str]:
    """The authors of what is unanswered in the pull request's conversations (`unanswered`), one per comment, oldest
    first."""
    return [s.login for s in sorted(s for c in conversations(pr) for s in unanswered(c, viewer))]


def requested(pr: dict) -> list[str]:
    """The users and teams asked to review, by login or team slug."""
    asked = ((n.get("requestedReviewer") or {}) for n in nodes(pr, "reviewRequests"))
    return [r.get("login") or r.get("slug") or "" for r in asked if r.get("login") or r.get("slug")]


def names(logins: list[str]) -> str:
    """The logins, each once; a deleted account, which GitHub gives without a login, as "ghost", as GitHub does."""
    return ", ".join(dict.fromkeys(name or "ghost" for name in logins))


def own(pr: dict, viewer: str) -> tuple[str, list[Reason]]:
    """The section of one of the viewer's open pull requests, and the reasons its row shows."""
    ci = ci_state(pr)
    conflicts = pr.get("mergeable") == "CONFLICTING"
    said = new_comments(pr, viewer)
    reasons = []
    if said:
        text = f"{len(said)} comment{'' if len(said) == 1 else 's'} from {names(said)}"
        reasons.append(reason(text, "comment", "warn"))
    if ci in FAILED:
        reasons.append(reason("CI failed", "x-circle", "bad"))
    if conflicts:
        reasons.append(reason("Conflicts", "warning", "warn"))
    if pr.get("reviewDecision") == "APPROVED" and ci in ("SUCCESS", "") and not conflicts and not said:
        reasons.append(reason("Approved and green", "check-circle", "ok"))
    if pr.get("isDraft"):
        return "draft", reasons
    if reasons:
        return "action", reasons
    if ci in RUNNING:
        return "ci", [reason("Checks running", "clock")]
    if pr.get("reviewDecision") == "CHANGES_REQUESTED":
        return "review", [reason("Changes requested", "pencil")]
    if asked := requested(pr):
        return "review", [reason(f"Review requested from {names(asked)}", "person")]
    return "action", [reason("No reviewer yet", "person-plus")]


def other(
    pr: dict, viewer: str, asked_of_viewer: bool, reviewed_by_viewer: bool, followed_repo: bool
) -> tuple[str, list[Reason]] | None:
    """The section of someone else's open pull request, and the reasons its row shows; None when it belongs in
    none. `reviewed_by_viewer` says GitHub found a review of the viewer's, which may be older than the
    reviews the pull request holds."""
    if asked_of_viewer or viewer in requested(pr):
        return "reviewing", [reason("Your review requested", "eye", "accent")]
    mine = [r for r in reviews(pr) if login(r) == viewer]
    verdicts = [r["state"] for r in mine if r["state"] in ("APPROVED", "CHANGES_REQUESTED")]
    if verdicts:
        approved = verdicts[-1] == "APPROVED"
        return "reviewed", [reason("You approved", "check") if approved else reason("You requested changes", "pencil")]
    if mine or any(login(c) == viewer for c in nodes(pr, "comments") + thread_comments(pr)):
        return "reviewed", [reason("You commented", "comment")]
    if reviewed_by_viewer:
        return "reviewed", [reason("You reviewed", "comment")]
    if not followed_repo or pr.get("isDraft"):
        return None
    people = [r for r in reviews(pr) if not is_bot(r) and login(r) != login(pr)]
    approvers = [login(r) for r in people if r["state"] == "APPROVED"]
    if approvers:
        return "others", [reason(f"Approved by {names(approvers)}", "check")]
    if people:
        return "others", [reason(f"Reviewed by {names([login(r) for r in people])}", "comment")]
    if asked := requested(pr):
        return "others", [reason(f"Review requested from {names(asked)}", "person")]
    return "unreviewed", []


def seconds(iso: str | None) -> float:
    return datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp() if iso else 0.0


def linear_issue(pr: dict) -> str:
    """The link to the Linear issue that Linear's linkback comment names, among the first comments; empty without
    one."""
    for comment in nodes(pr, "linear"):
        body = comment.get("body") or ""
        if LINEAR_LINKBACK in body and (m := LINEAR_ISSUE.search(body)):
            return m[0]
    return ""


def row(pr: dict, reasons: list[Reason]) -> Row:
    owner, repo = pr["repository"]["nameWithOwner"].lower().split("/", 1)
    status = github.status_of(pr.get("state") or "", bool(pr.get("isDraft"))) or ""
    at = pr.get("mergedAt") if status == "merged" else pr.get("updatedAt")
    return Row(
        owner=owner,
        repo=repo,
        number=pr["number"],
        title=pr.get("title") or "",
        status=status,
        author=login(pr),
        reasons=reasons,
        at=seconds(at),
        additions=pr.get("additions") or 0,
        deletions=pr.get("deletions") or 0,
        linear=linear_issue(pr),
    )


def classify(viewer: str, found: list[list[dict]], repos: list[str]) -> dict[str, list[Row]]:
    """The rows of each section from the answers to `queries`, in its order, each section newest first. A pull
    request shows in one section only. A merged pull request goes to `merged` when it is the viewer's and to
    `merged_others` otherwise, whichever search found it, even when another search found it open: GitHub's search can
    still find a pull request as open for a while after it merges. A closed pull request that did not merge shows in
    none."""
    sections: dict[str, list[Row]] = {
        key: [] for group in GROUPS for column in group.columns for key in column.sections
    }
    open_mine, _, asked, involved, reviewed, *rest = found
    followed_open = rest[0] if rest else []
    merges = {pr["url"]: pr for pr in itertools.chain(*found) if pr.get("state") == "MERGED"}
    for pr in merges.values():
        sections["merged" if login(pr) == viewer else "merged_others"].append(row(pr, []))
    for pr in open_mine:
        if pr.get("state") == "OPEN" and pr["url"] not in merges:
            key, reasons = own(pr, viewer)
            sections[key].append(row(pr, reasons))
    asked_urls, reviewed_urls = {pr["url"] for pr in asked}, {pr["url"] for pr in reviewed}
    followed_repos = set(repos)
    seen: set[str] = set()
    for pr in itertools.chain(asked, involved, reviewed, followed_open):
        if pr["url"] in seen or pr["url"] in merges or login(pr) == viewer or pr.get("state") != "OPEN":
            continue
        seen.add(pr["url"])
        repo = pr["repository"]["nameWithOwner"].lower()
        if placed := other(pr, viewer, pr["url"] in asked_urls, pr["url"] in reviewed_urls, repo in followed_repos):
            key, reasons = placed
            sections[key].append(row(pr, reasons))
    for rows in sections.values():
        rows.sort(key=lambda r: r["at"], reverse=True)
    return sections


def full(found: list[list[dict]]) -> list[str]:
    """The keys of the sections that may lack rows: those fed by a search that found as many pull requests as
    `github.search_prs` reads. `found` holds the answers to `queries`, in its order."""
    open_mine, merged, asked, involved, reviewed, *rest = found
    followed_open, merged_others = rest or ([], [])
    fed = (
        (open_mine, ("draft", "action", "ci", "review")),
        (merged, ("merged",)),
        (asked, ("reviewing",)),
        (involved, ("reviewing", "reviewed", "unreviewed", "others")),
        (reviewed, ("reviewing", "reviewed")),
        (followed_open, ("unreviewed", "others")),
        (merged_others, ("merged_others",)),
    )
    return sorted({key for answer, keys in fed if len(answer) >= github.SEARCH_LIMIT for key in keys})


def load() -> Board:
    """The saved board; an empty one when board.json is missing, broken, or from a version with rows that lack a
    field of `Row`."""
    try:
        data = json.loads(PATH.read_text())
        if not isinstance(data["sections"], dict) or not all(
            isinstance(r, dict) and Row.__required_keys__ <= r.keys()
            for rows in data["sections"].values()
            for r in rows
        ):
            raise KeyError("row")
        return Board(
            viewer=data["viewer"],
            fetched=data["fetched"],
            repos=data["repos"],
            sections=data["sections"],
            full=data.get("full", []),
        )
    except (OSError, ValueError, KeyError, TypeError):
        return Board(viewer="", fetched=0.0, repos=[], sections={}, full=[])


def save(board: Board) -> None:
    """Replace board.json in one step (`records.write_json`)."""
    with lock:
        records.write_json(PATH, board)


def refresh(force: bool = False) -> bool:
    """Ask GitHub again and save the sections, unless GitHub answered less than REFRESH_SECONDS ago about the same
    followed repositories and `force` is off. The merged sections hold the pull requests merged today, by GitHub's
    date (UTC). When GitHub can't answer, the saved sections stay and the refresh returns False; otherwise it returns
    True. A refresh that starts while another runs waits for it, and then finds its answer fresh, unless `force` is
    on."""
    with refreshing:
        repos = followed.load()
        saved = load()
        if not force and saved["repos"] == repos and time.time() - saved["fetched"] < REFRESH_SECONDS:
            return True
        answer = github.search_prs(queries(repos, datetime.now(UTC).date()))
        if answer is None:
            return False
        viewer, found = answer
        save(
            Board(
                viewer=viewer,
                fetched=time.time(),
                repos=repos,
                sections=classify(viewer, found, repos),
                full=full(found),
            )
        )
        return True


def ago(ts: float) -> str:
    s = max(0, int(time.time() - ts))
    for unit, n in (("d", 86400), ("h", 3600), ("m", 60)):
        if s >= n:
            return f"{s // n}{unit} ago"
    return "just now"


def ref_of(r: Row) -> PullRef:
    return PullRef(r["owner"], r["repo"], r["number"])


def row_html(r: Row, viewer: str) -> str:
    ref = ref_of(r)
    by = f"<span>{html.escape(r['author'])}</span>" if r["author"] and r["author"] != viewer else ""
    return (
        f'<a class="item" href="{html.escape(ref.path)}"><span class="t">{render.pr_icon(r["status"])}{html.escape(r["title"])}'
        f'</span><span class="w">{html.escape(ago(r["at"]))}</span>'
        f'<span class="m"><span class="ref">{html.escape(str(ref))}</span>{by}</span></a>'
    )


def today_start() -> float:
    """Midnight today, local time, in seconds since the epoch."""
    return datetime.now().replace(hour=0, minute=0, second=0, microsecond=0).timestamp()


def opened_rows(shown: set[PullRef]) -> list[Row]:
    """The pull requests opened today, newest first, less the ones the sections show."""
    since = today_start()
    return [
        Row(
            owner=p["owner"],
            repo=p["repo"],
            number=p["number"],
            title=p["title"],
            status=p["status"],
            author=p["author"],
            reasons=[],
            at=p["opened"],
            additions=0,
            deletions=0,
            linear="",
        )
        for p in recent.load()["pages"]
        if p["opened"] >= since and recent.ref_of(p) not in shown
    ]


def count_html(rows: int, full: bool) -> str:
    """A count of rows, with a plus when `full` says a search may have found more than it read."""
    return f'<span class="count">{rows}{"+" if full else ""}</span>'


def reasons_html(reasons: list[Reason]) -> str:
    """The reasons as reason pills in their tones, each with its icon and its words, and its words as its title for
    when they are cut off. Empty without reasons."""
    pills = "".join(
        f'<span class="reason{" tone-" + r["tone"] if r["tone"] else ""}" title="{html.escape(r["text"])}">'
        f"{render.reason_icon(r['kind'])}<span>{html.escape(r['text'])}</span></span>"
        for r in reasons
    )
    return f'<span class="reasons">{pills}</span>' if pills else ""


def links_html(r: Row) -> str:
    """The link of a pull request to its Linear issue, as an icon. Empty without one."""
    if not (m := LINEAR_ISSUE.match(r["linear"])):
        return ""
    return (
        f'<span class="links"><a class="linear" href="{html.escape(r["linear"])}" target="_blank" rel="noopener" '
        f'title="{html.escape(m[1])} in Linear" aria-label="{html.escape(m[1])} in Linear">'
        f"{render.reason_icon('linear')}</a></span>"
    )


def split_html(r: Row) -> str:
    """The pull request's added and removed lines as a split."""
    return (
        f'<span class="split"><span class="a">+{r["additions"]:,}</span>'
        f'<span class="d">−{r["deletions"]:,}</span></span>'
    )


def card_html(r: Row, viewer: str, quiet: bool) -> str:
    """A pull request as a card of two lines: its title, a link that covers the card, with its age on the right; then
    its status icon and, for the viewer's own, `owner/repo#number`, or, for someone else's, the author's login and the
    repository's name, then its added and removed lines and its links, with the reasons on the right. A quiet card
    sits on the canvas, the others on the panel."""
    ref, icon = ref_of(r), render.pr_icon(r["status"])
    if r["author"] == viewer:
        who = f'<span class="ref">{html.escape(str(ref))}</span>'
    else:
        who = f'<span class="by">{html.escape(r["author"] or "ghost")}</span><span class="ref">{html.escape(r["repo"])}</span>'
    return (
        f'<div class="card{"" if quiet else " panel"} pr">'
        f'<span class="line"><a class="t cover" href="{html.escape(ref.path)}">{html.escape(r["title"])}</a>'
        f'<span class="age">{html.escape(ago(r["at"]))}</span></span>'
        f'<span class="line"><span class="m">{icon}{who}{split_html(r)}{links_html(r)}</span>'
        f"{reasons_html(r['reasons'])}</span></div>"
    )


def list_html(key: str, label: str, rows: list[Row], viewer: str, quiet: bool) -> str:
    """A list of cards keyed by `key` and named `label`, or None without rows."""
    cards = "".join(card_html(r, viewer, quiet) for r in rows)
    return f'<section class="sub" data-key="{key}" data-label="{html.escape(label)}">{cards or NONE_HTML}</section>'


def footer_html(board: Board) -> str:
    """The start page's footer: the viewer's login, left out until GitHub has answered, then a button that opens the
    Settings."""
    known = (
        f'<span>Signed in as <span class="login">{html.escape(board["viewer"])}</span></span>'
        if board["viewer"]
        else ""
    )
    return f'<footer class="start hint">{known}<button class="ghost" data-settings>Settings <kbd>⌘,</kbd></button></footer>'


def author_of(r: Row, viewer: str) -> AuthorFilter:
    return "you" if r["author"] == viewer else "others"


def authors_html(rows: list[tuple[str, Row]], board: Board, by: AuthorFilter) -> str:
    """A button per `AuthorFilter`, marked `data-by`, the one `by` names pressed. Each button but All holds the count
    of the rows by its author, with a plus when a full section holds some of them. `rows` pairs each row with its
    section's key."""
    buttons = []
    for key, label in AUTHORS.items():
        pressed = ' class="on" aria-pressed="true"' if key == by else ' aria-pressed="false"'
        mine = [k for k, r in rows if author_of(r, board["viewer"]) == key]
        count = "" if key == "all" else count_html(len(mine), any(k in board["full"] for k in mine))
        buttons.append(f'<button{pressed} data-by="{key}">{label}{count}</button>')
    return f'<div class="authors" role="group" aria-label="Author">{"".join(buttons)}</div>'


def column_html(column: Column, board: Board, by: AuthorFilter = "all") -> str:
    """A column: its label and the count of the rows of its sections, with a plus when one of them is full, then the
    rows of its sections as one list keyed by its first section, the most urgent section first, each section in the
    board's order. A column that picks its rows by author shows the buttons that pick them above its list, and only
    the viewer's rows when `by` is "you", or only other people's when it is "others"; a full section then adds its
    plus only while it has rows shown. A folded column is a `details` keyed by its first section, closed, with a
    chevron in its summary."""
    pairs = [(key, r) for key in column.sections for r in board["sections"].get(key) or []]
    keys: list[str] | tuple[str, ...] = column.sections
    authors = ""
    if column.by_author:
        authors = authors_html(pairs, board, by)
        if by != "all":
            pairs = [(key, r) for key, r in pairs if author_of(r, board["viewer"]) == by]
            keys = [key for key, _ in pairs]
    rows = [r for _, r in pairs]
    full = any(key in board["full"] for key in keys)
    head = f"<h3>{html.escape(column.label)}{count_html(len(rows), full)}</h3>"
    body = authors + list_html(column.sections[0], column.label, rows, board["viewer"], column.quiet)
    classes = f'class="column{" quiet" if column.quiet else ""}"'
    if column.folded:
        return (
            f'<details class="folded" data-key="{column.sections[0]}"><summary>{CHEVRON_SVG}{head}</summary>'
            f"<div {classes}>{body}</div></details>"
        )
    return f"<div {classes}>{head}{body}</div>"


def name_of(r: Row) -> str:
    return f"{r['owner']}/{r['repo']}"


def updated_html(board: Board) -> str:
    """A notice that names how long ago GitHub last answered, with an update link marked `data-update` and its
    shortcut, inside a box marked `data-updated`."""
    return (
        f'<div class="updated" data-updated><div class="notice">Updated {html.escape(ago(board["fetched"]))}'
        ' · <a href="#" data-update>update</a> (⌘R)</div></div>'
    )


def repos_html(board: Board, on: list[str]) -> str:
    """The strip above the groups: a toggle per followed repository, pressed when `on` names it, with the count of
    its cards outside the folded columns, and a plus when a full section outside them has some of these cards, then
    a gear that opens the followed repositories in the Settings. A toggle shows the repository's name, or `owner/repo`
    when another followed repository has the same name. Without followed repositories, a hint and a button to follow
    one."""
    if not board["repos"]:
        return (
            '<div class="repos" role="group" aria-label="Repositories"><span class="hint">Other people\'s pull '
            "requests come from the repositories you follow.</span>"
            '<button class="ghost" data-settings="repositories">Follow a repository</button></div>'
        )
    counted = [key for group in GROUPS for c in group.columns if not c.folded for key in c.sections]
    short = [name.split("/", 1)[1] for name in board["repos"]]
    toggles = []
    for name, repo in zip(board["repos"], short, strict=True):
        cards = [(key, r) for key in counted for r in board["sections"].get(key) or [] if name_of(r) == name]
        label, title = (name, "") if short.count(repo) > 1 else (repo, f' title="{html.escape(name)}"')
        pressed = ' class="on" aria-pressed="true"' if name in on else ' aria-pressed="false"'
        toggles.append(
            f'<button{pressed} data-repo="{html.escape(name)}"{title}>{html.escape(label)}'
            f"{count_html(len(cards), any(key in board['full'] for key, _ in cards))}</button>"
        )
    return (
        '<div class="repos" role="group" aria-label="Repositories"><span class="hint">Repositories</span>'
        f'{"".join(toggles)}<button class="ghost" data-settings="repositories" title="Followed repositories" '
        f'aria-label="Followed repositories">{GEAR_SVG}</button></div>'
    )


def sections_html(on: list[str] | None = None, by: AuthorFilter = "all") -> str:
    """The start page's board, once GitHub has answered: the strip of followed repositories, then each group, its
    columns in a row, with its folded columns under the row; then the pull requests opened today and missing from
    every section, then the footer. The board shows the rows of the followed repositories that `on` names, or every row
    when `on` names no followed repository, and a column that picks its rows by author shows the ones `by` names. A
    full section adds a plus to its column's count while the board shows only some repositories when it still has
    rows."""
    board = load()
    chosen = [name for name in board["repos"] if name in (on or [])]

    def kept(rows: list[Row]) -> list[Row]:
        return [r for r in rows if not chosen or name_of(r) in chosen]

    sections = {key: kept(rows) for key, rows in board["sections"].items()}
    shown = {ref_of(r) for rows in board["sections"].values() for r in rows}
    filtered: Board = {
        **board,
        "sections": sections,
        "full": [key for key in board["full"] if not chosen or sections.get(key)],
    }
    strip, groups = "", []
    if board["sections"]:
        strip = f'<div class="strip">{repos_html(board, chosen)}{updated_html(board)}</div>'
        for group in GROUPS:
            row = [c for c in group.columns if not c.folded]
            parts = "".join(column_html(c, filtered, by) for c in row)
            folded = "".join(column_html(c, filtered, by) for c in group.columns if c.folded)
            groups.append(
                f'<section class="group"><div class="columns" style="--n: {len(row)}">{parts}</div>{folded}</section>'
            )
    if opened := kept(opened_rows(shown)):
        groups.append(
            f'<section class="group opened"><h2>Recently opened<span class="count">{len(opened)}</span></h2>'
            f'<div class="card"><div class="list" data-label="Recently opened">'
            f"{''.join(row_html(r, board['viewer']) for r in opened)}</div></div></section>"
        )
    return strip + ("".join(groups) or '<div class="empty">No pull requests yet.</div>') + footer_html(board)

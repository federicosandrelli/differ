"""The comments the reader sends to the Claude Code session that works on a pull request, instead of to GitHub, and
the session that listens for them.

A pull request's comments live in its `records.COMMENTS` record, oldest first, the descriptions Claude gives its
files in its `records.DESCRIPTIONS` record, and the categories Claude sorts its files into in its `records.CATEGORIES`
record, until `session.sweep` expires the pull request. Each comment is a thread on its lines: the reader's messages
and Claude's replies, oldest first. Claude can start a thread too (`start_thread`). A comment can also sit in a GitHub
review thread (`on_thread`) instead of on lines of its own: its messages stay in differ, and only a reply of Claude's
can go to GitHub, with `reply_on_github`. A session listens over a WebSocket, one session per pull request. While one
listens, a new comment, or the reader's reply in a thread, goes to it at once as a text frame, and when one connects,
every thread without Claude's reply to the reader's last message goes to it."""

from __future__ import annotations

import functools
import hashlib
import json
import os
import re
import sys
import threading
import uuid
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal, TypedDict

import build
import classify
import commands
import comments as github_comments
import fields
import records
from github import PullRef

Side = Literal["LEFT", "RIGHT"]
Author = Literal["reader", "claude"]
# Where the reader's last message stands. waiting: no session has it yet; sent: a listening session has it; read:
# Claude read the thread since, and has yet to reply; answered: Claude replied to it, or Claude started the thread and
# the reader has not written in it.
State = Literal["waiting", "sent", "read", "answered"]
# Sends one text frame to a listening session. Raises OSError once the session has gone.
Send = Callable[[str], None]
# The statuses that end a pull request.
ENDED = ("merged", "closed")
SHA = re.compile(r"[0-9a-f]{40}")
# The skills differ ships, one Markdown file each, such as differ-comments.md, which tells a session how to listen and
# reply, and the folder of the user's Claude Code skills, where install_skills writes each as <name>/SKILL.md.
SHIPPED_SKILLS = Path(__file__).parent / "skills"
SKILLS = Path(os.environ.get("DIFFER_SKILLS") or Path.home() / ".claude" / "skills")

lock = threading.Lock()
listeners: dict[PullRef, Send] = {}


class Category(TypedDict):
    """A group Claude sorts files of a pull request into: its name, what its files have in common, and their paths."""

    name: str
    description: str
    paths: list[str]


class Busy(Exception):
    """Another session listens on the pull request."""


class NoComment(fields.Invalid):
    """The pull request has no Claude comment with that id."""


class OnLines(fields.Invalid):
    """The comment sits on lines of its own, not in a GitHub review thread."""


class Started(fields.Invalid):
    """Claude already started a thread on the same lines of the same commit."""


def read(ref: PullRef) -> list[dict]:
    """The pull request's comments; empty when it has none, or when the file is broken."""
    return [with_messages(c) for c in records.COMMENTS.read(ref, list) if isinstance(c, dict)]


def with_messages(c: dict) -> dict:
    """The comment with its messages, converted in place. A comment kept before threads had messages holds the
    reader's body and Claude's reply instead."""
    if "messages" in c:
        return c
    old = {k: c.pop(k, "") for k in ("body", "reply", "answered")}
    c["messages"] = [message("reader", old["body"], c.pop("created", ""))]
    if old["reply"]:
        c["messages"].append(message("claude", old["reply"], old["answered"]))
    return c


def write(ref: PullRef, comments: list[dict]) -> None:
    """Replace the pull request's comments. Call it with the lock held."""
    records.COMMENTS.write(ref, comments)


def descriptions(ref: PullRef) -> dict[str, str]:
    """The descriptions Claude gave the pull request's files, by path; empty when it has none, or when the file is
    broken."""
    return {k: v for k, v in records.DESCRIPTIONS.read(ref, dict).items() if isinstance(v, str)}


def describe(ref: PullRef, path: str, body: str) -> None:
    """Keep Claude's description of the file at path, in place of the one before. A blank body drops it."""
    with lock:
        described = descriptions(ref)
        if body.strip():
            described[path] = body
        else:
            described.pop(path, None)
        records.DESCRIPTIONS.write(ref, described)


def categories(ref: PullRef) -> list[Category]:
    """The categories Claude sorted the pull request's files into, in Claude's order; empty when it has none, or when
    the file is broken."""
    return [c for c in records.CATEGORIES.read(ref, list) if is_category(c)]


def is_category(c: object) -> bool:
    return (
        isinstance(c, dict)
        and isinstance(c.get("name"), str)
        and isinstance(c.get("description"), str)
        and isinstance(paths := c.get("paths"), list)
        and all(isinstance(path, str) for path in paths)
    )


def categorize(ref: PullRef, sorted_into: list[Category]) -> None:
    """Keep the categories Claude sorted the pull request's files into, in place of those before."""
    records.CATEGORIES.write(ref, sorted_into)


def now() -> str:
    return datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def message(author: Author, body: str, at: str) -> dict:
    return {"author": author, "body": body, "at": at}


def on_github_thread(c: dict) -> bool:
    """Whether the comment sits in a GitHub review thread, whose id is its `thread`, instead of on lines of its own."""
    return bool(c.get("thread"))


def answer(ref: PullRef, listening: bool, comments: list[dict], head: str) -> dict:
    """Whether a session listens on the pull request, its comments, each on lines of its own with the lines it sits
    on in the head commit (`placed`), the descriptions Claude gave its files, and the categories Claude sorted its
    files into."""
    return {
        "listening": listening,
        "comments": [c if on_github_thread(c) else {**c, "placed": place(ref, c, head)} for c in comments],
        "descriptions": descriptions(ref),
        "categories": categories(ref),
    }


def fetch(ref: PullRef, head: str) -> dict:
    with lock:
        listening, comments = ref in listeners, read(ref)
    return answer(ref, listening, comments, head)


def place(ref: PullRef, c: dict, head: str) -> dict:
    """The lines a comment sits on in the head commit, both None when the comment is outdated there. A comment on
    the new file follows its lines from the commit it was written on, and is outdated once one of them changes, or
    when the clone lacks what git needs to tell; a comment on the old file is outdated on any other commit."""
    if c["commit"] == head:
        return {"line": c["line"], "start_line": c["start_line"]}
    outdated = {"line": None, "start_line": None}
    if c["side"] == "LEFT" or not (SHA.fullmatch(c["commit"]) and SHA.fullmatch(head)):
        return outdated
    hunks = changes(build.mirror_of(ref), c["commit"], head, c["path"])
    lines = None if hunks is None else moved(hunks, c["start_line"] or c["line"], c["line"])
    if lines is None:
        return outdated
    first, last = lines
    return {"line": last, "start_line": None if c["start_line"] is None else first}


@functools.lru_cache(maxsize=256)
def changes(mirror: Path, old: str, new: str, path: str) -> list[classify.Hunk] | None:
    """The hunks that change the file at path from one commit to another, without unchanged lines, and empty when the
    file is the same on both; None when git can't compare them. Git reads only what the clone holds, and fetches
    nothing it lacks."""
    try:
        patch = build.git(
            mirror,
            "--no-lazy-fetch",
            "--literal-pathspecs",
            "diff-tree",
            "-p",
            "--no-renames",
            "-U0",
            old,
            new,
            "--",
            path,
        )
    except commands.CommandError:
        return None
    files = classify.parse_patch(patch.decode(errors="replace"))
    return files[0].hunks if files else []


def moved(hunks: list[classify.Hunk], first: int, last: int) -> tuple[int, int] | None:
    """Where lines first to last of the old file sit in the new one, given the hunks of a diff without unchanged
    lines; None when a hunk changes one of them or adds a line between two of them."""
    shift = 0
    for h in hunks:
        removed = h.removed()
        added = sum(1 for line in h.lines if line[0] == "+")
        # A hunk that only adds lines puts them after its old_start.
        lo, hi = (removed[0], removed[-1]) if removed else (h.old_start + 1, h.old_start)
        if hi < first:
            shift += added - len(removed)
        elif lo <= last:
            return None
    return first + shift, last + shift


def frame(ref: PullRef, c: dict, replay: bool) -> str:
    """The text frame that tells the session a thread waits for it: the thread's id, and `seen`, the number of its
    messages. The event is `comment` for a new thread, and `follow_up` once the reader replied in it. `replay` marks a
    thread the session may have had before it connected again. The frame leaves out the thread itself, since Claude
    Code's Monitor tool cuts an event after 500 characters."""
    event = "comment" if len(c["messages"]) == 1 else "follow_up"
    return json.dumps({"event": event, "pr": str(ref), "id": c["id"], "seen": len(c["messages"]), "replay": replay})


def thread(ref: PullRef, comment_id: str) -> dict:
    """The comment's thread, which Claude reads: where it sits, the code it is on, every message, oldest first, and
    `seen`, the number of those messages. A comment in a GitHub review thread gives that thread instead of where it
    sits, as GitHub has it now (`github`), or None once GitHub has the thread no more. A thread that waits for Claude
    is `read` from then on, until Claude replies or the reader writes again, or the listener goes, with `read_at`, the
    time Claude last read it. Raises NoComment for an unknown id, and CommandError when GitHub can't answer."""
    with lock:
        c = find(read(ref), comment_id)
    github = github_comments.review_thread(c["thread"]) if on_github_thread(c) else None
    with lock:
        comments = read(ref)
        c = find(comments, comment_id)
        if c["state"] in ("waiting", "sent", "read"):
            c["state"], c["read_at"] = "read", now()
            write(ref, comments)
    if on_github_thread(c):
        return {"id": c["id"], "github": github, "messages": c["messages"], "seen": len(c["messages"])}
    keys = ("id", "path", "line", "start_line", "side", "commit", "code", "messages")
    return {**{k: c[k] for k in keys}, "seen": len(c["messages"])}


def deliver(ref: PullRef, comments: list[dict], sending: list[dict], replay: bool) -> None:
    """Send the comments of `sending`, which are among `comments`, the pull request's comments, to the session that
    listens on the pull request, if one does, and mark each waiting one it took sent. A session that has gone stops
    listening, and the threads it read wait again (`unlisten`). Call it with the lock held."""
    for c in sending:
        if not (send := listeners.get(ref)):
            return
        try:
            send(frame(ref, c, replay))
        except OSError:
            unlisten(ref, comments)
            return
        if c["state"] == "waiting":
            c["state"] = "sent"


def add(
    ref: PullRef,
    *,
    path: str,
    line: int,
    start_line: int | None,
    side: Side,
    commit: str,
    code: list[str],
    body: str,
) -> dict:
    """Keep the reader's new comment, with an id never used before, and send it to the session if one listens.
    Answers whether a session listens, and the comments, placed on the commit the new one was written on."""
    with lock:
        comments = read(ref)
        c = new_thread("reader", path, line, start_line, side, commit, code, body)
        comments.append(c)
        deliver(ref, comments, [c], replay=False)
        write(ref, comments)
        listening = ref in listeners
    return answer(ref, listening, comments, commit)


def start_thread(
    ref: PullRef, *, path: str, line: int, start_line: int | None, side: Side, commit: str, code: list[str], body: str
) -> dict:
    """Keep a thread Claude starts on lines of the pull request, with an id never used before. Nothing waits for
    Claude in it, so it is `answered` and goes to no session; the reader's reply in it goes as a `follow_up`. Answers
    the thread as kept. Raises Started when Claude already started a thread on the same lines of the same commit, so
    that describing the files again adds no second thread."""
    with lock:
        comments = read(ref)
        where = {"path": path, "line": line, "start_line": start_line, "side": side, "commit": commit}
        for c in comments:
            if c["messages"][0]["author"] == "claude" and all(c.get(k) == v for k, v in where.items()):
                raise Started(f"you started thread {c['id']} on these lines already")
        c = new_thread("claude", path, line, start_line, side, commit, code, body)
        comments.append(c)
        write(ref, comments)
        return c


def new_thread(
    author: Author,
    path: str,
    line: int,
    start_line: int | None,
    side: Side,
    commit: str,
    code: list[str],
    body: str,
) -> dict:
    """A new comment whose thread holds the author's first message, with an id never used before: `waiting` for
    Claude when the reader wrote it, `answered` when Claude did."""
    return {
        "id": uuid.uuid4().hex[:12],
        "path": path,
        "line": line,
        "start_line": start_line,
        "side": side,
        "commit": commit,
        "code": code,
        "state": "waiting" if author == "reader" else "answered",
        "messages": [message(author, body, now())],
    }


def on_thread(ref: PullRef, thread_id: str, body: str, head: str) -> dict:
    """Add the reader's message to the comment in the GitHub review thread with that id, made with an id never used
    before when the thread has none yet, and send it to the session if one listens, else keep it waiting. Answers
    whether a session listens, and the comments, placed on the head commit."""
    with lock:
        comments = read(ref)
        c = next((c for c in comments if c.get("thread") == thread_id), None)
        if c is None:
            c = {"id": uuid.uuid4().hex[:12], "thread": thread_id, "state": "waiting", "messages": []}
            comments.append(c)
        listening = wait_for_claude(ref, comments, c, body)
    return answer(ref, listening, comments, head)


def wait_for_claude(ref: PullRef, comments: list[dict], c: dict, body: str) -> bool:
    """Add the reader's message to the end of the thread of `c`, one of the pull request's `comments`, make it wait
    for Claude, send it to the session if one listens, and keep the comments. Answers whether a session listens. Call
    it with the lock held."""
    c["messages"].append(message("reader", body, now()))
    c["state"] = "waiting"
    deliver(ref, comments, [c], replay=False)
    write(ref, comments)
    return ref in listeners


def find(comments: list[dict], comment_id: str) -> dict:
    for c in comments:
        if c.get("id") == comment_id:
            return c
    raise NoComment(f"no Claude comment {comment_id}")


def reply(ref: PullRef, comment_id: str, body: str, seen: int, github: str | Literal[True] | None = None) -> dict:
    """Add Claude's reply to the end of a comment's thread. `seen` is the number of the thread's messages that
    Claude read before it replied. `github` marks a reply that went out on GitHub: the id of the GitHub comment it
    became, or True when GitHub's answer lacked the id. The state becomes `answered` unless the reader wrote after
    those messages. Answers the comment as kept."""
    with lock:
        comments = read(ref)
        c = find(comments, comment_id)
        unread = c["messages"][seen:]
        c["messages"].append({**message("claude", body, now()), **({"github": github} if github else {})})
        if not any(m["author"] == "reader" for m in unread):
            c["state"] = "answered"
        write(ref, comments)
        return c


def reply_on_github(ref: PullRef, comment_id: str, body: str, seen: int) -> dict:
    """Post Claude's reply in the GitHub review thread the comment sits in, with the reader's GitHub account, and add
    it to the end of the comment's thread as `reply` does. Raises NoComment for an unknown id, also when the reader
    deleted the comment while the reply went out, OnLines for a comment on lines of its own, and CommandError when
    GitHub refuses the reply. Answers the comment as kept."""
    with lock:
        c = find(read(ref), comment_id)
    if not on_github_thread(c):
        raise OnLines("this thread is in differ only: reply with reply_in_thread")
    posted = github_comments.reply(c["thread"], body)
    try:
        return reply(ref, comment_id, body, seen, github=posted["comment"] or True)
    except NoComment:
        raise NoComment(f"the reply went out on GitHub, but differ has thread {comment_id} no more") from None


def follow_up(ref: PullRef, comment_id: str, body: str, head: str) -> dict:
    """Add the reader's reply to the end of a comment's thread, and send the thread to the session if one listens,
    else keep it waiting. Answers whether a session listens, and the comments, placed on the head commit."""
    with lock:
        comments = read(ref)
        listening = wait_for_claude(ref, comments, find(comments, comment_id), body)
    return answer(ref, listening, comments, head)


def delete(ref: PullRef, comment_id: str, head: str) -> dict:
    """Drop a comment. Answers whether a session listens, and the comments left, placed on the head commit."""
    with lock:
        comments = read(ref)
        comments.remove(find(comments, comment_id))
        write(ref, comments)
        listening = ref in listeners
    return answer(ref, listening, comments, head)


def expire(ref: PullRef) -> None:
    """Delete all of the pull request's comments, file descriptions and categories."""
    with lock:
        records.COMMENTS.delete(ref)
        records.DESCRIPTIONS.delete(ref)
        records.CATEGORIES.delete(ref)


def skill_marker(text: str) -> str:
    """The line that ends an installed copy of the skill, and names the shipped text it was copied from."""
    return f"<!-- differ skill {hashlib.sha256(text.encode()).hexdigest()[:12]} -->"


def install_skills() -> None:
    """Write each shipped skill into the user's Claude Code skills, unless the copy there was installed from the text
    that ships now. A copy from an older or a newer differ is replaced; one the user edited stays until the shipped
    text changes. A failure to write goes to stderr."""
    for shipped in sorted(SHIPPED_SKILLS.glob("*.md")):
        text = shipped.read_text()
        marker = skill_marker(text)
        path = SKILLS / shipped.stem / "SKILL.md"
        try:
            if path.exists() and path.read_bytes().rstrip().endswith(marker.encode()):
                continue
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(f"{text.rstrip()}\n\n{marker}\n")
        except OSError as e:
            sys.stderr.write(f"Could not install the {shipped.stem} skill in {path.parent}: {e}\n")


def attach(ref: PullRef, send: Send) -> None:
    """Make the session that send reaches the listener of the pull request, and send it every comment without
    Claude's reply to the reader's last message. Raises Busy while another session listens."""
    with lock:
        if ref in listeners:
            raise Busy(f"Another Claude session listens for differ comments on {ref}.")
        listeners[ref] = send
        comments = read(ref)
        if unanswered := [c for c in comments if c["state"] != "answered"]:
            deliver(ref, comments, unanswered, replay=True)
            write(ref, comments)


def detach(ref: PullRef, send: Send) -> None:
    """Stop the session that send reaches from listening; a later session that listens now stays."""
    with lock:
        if listeners.get(ref) is send:
            comments = read(ref)
            unlisten(ref, comments)
            write(ref, comments)


def unlisten(ref: PullRef, comments: list[dict]) -> None:
    """Stop the listener of the pull request, and have the comments it read and has yet to reply to wait for Claude
    again, since no session works on them any more. The caller writes the comments. Call it with the lock held."""
    listeners.pop(ref, None)
    for c in comments:
        if c["state"] == "read":
            c["state"] = "waiting"

#!/usr/bin/env python3
"""Read and write the review comments of one GitHub pull request, and the files the viewer marked viewed, through
`gh api graphql`.

Usage: comments.py <owner>/<repo>#<number>   prints the comments as JSON

Inline comments are grouped in review threads. A new comment is posted at once as a review of its own, which is what
GitHub's "Add single comment" button does.
"""

from __future__ import annotations

import json
import sys
from dataclasses import asdict, dataclass
from typing import Literal

import github
from github import PullRef, graphql

Side = Literal["LEFT", "RIGHT"]
Event = Literal["APPROVE", "REQUEST_CHANGES", "COMMENT"]
VerdictState = Literal["APPROVED", "CHANGES_REQUESTED"]


class ReviewRefused(Exception):
    """GitHub would take the review, but the page must not send it."""


@dataclass(frozen=True)
class Verdict:
    state: VerdictState
    commit: str


@dataclass(frozen=True)
class Target:
    """What a write to the pull request needs: its node id and head commit, the id of the viewer's pending review
    if there is one, and the viewer's verdict."""

    pr_id: str
    head: str
    pending: str | None
    verdict: Verdict | None


THREAD_FIELDS = """
  id isResolved isOutdated path line startLine diffSide startDiffSide originalLine originalStartLine
  resolvedBy { login }
  comments(first: 100) { nodes { id author { login } body bodyHTML createdAt url state replyTo { id } pullRequestReview { id state } } }
"""

# The approvals, change requests and dismissed reviews, newest last, that _verdict reads.
VERDICTS = "verdicts: reviews(last: 100, states: [APPROVED, CHANGES_REQUESTED, DISMISSED]) { nodes { author { login } state commit { oid } } }"

# The viewer's pending review, which GitHub shows only to its author. It is asked for by state, so it is found
# however many reviews the pull request has.
PENDING = "pending: reviews(first: 10, states: [PENDING]) { nodes { id author { login } } }"

# The users and teams GitHub asks for a review now. GitHub drops a user from the list once they review.
REQUESTS = (
    "reviewRequests(first: 100) { nodes { requestedReviewer { ... on User { login } ... on Team { combinedSlug } } } }"
)

# The pull request's lists that fetch reads in full, a page of up to 100 items at a time, from $after on.
PAGE = "%s(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { %s } }"
LISTS = {
    "reviewThreads": PAGE % ("reviewThreads", THREAD_FIELDS),
    "reviews": PAGE % ("reviews", "id author { login } state body bodyHTML createdAt submittedAt url"),
    "comments": PAGE % ("comments", "id author { login } body bodyHTML createdAt url"),
}
FILES = PAGE % ("files", "path viewerViewedState")

READ = """
query($owner: String!, $repo: String!, $number: Int!, $after: String) {
  viewer { login }
  repository(owner: $owner, name: $repo) { pullRequest(number: $number) {
    id headRefOid bodyHTML state isDraft
    %s
    %s
    %s
    %s
  } }
}
""" % ("\n    ".join(LISTS.values()), PENDING, VERDICTS, REQUESTS)

MORE = """
query($owner: String!, $repo: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $repo) { pullRequest(number: $number) { %s } }
}
"""


def _author(node: dict | None) -> str:
    return ((node or {}).get("author") or {}).get("login", "")


def _thread(t: dict, pending_review: str | None) -> dict | None:
    """The thread as the page shows it, or None when it has no comments left: a thread outlives its comments, and
    for a while after a pending review is deleted its comments still come back as pending."""
    comments = [
        {
            "id": c["id"],
            "author": _author(c),
            "body": c["body"],
            "html": c.get("bodyHTML") or "",
            "created": c["createdAt"],
            "url": c["url"],
            "pending": c["state"] == "PENDING",
            "reply": bool(c.get("replyTo")),
        }
        for c in t["comments"]["nodes"]
        if c["state"] != "PENDING" or (c.get("pullRequestReview") or {}).get("id") == pending_review
    ]
    if not comments:
        return None
    return {
        "id": t["id"],
        "path": t["path"],
        "resolved": t["isResolved"],
        "outdated": t["isOutdated"],
        "resolved_by": (t.get("resolvedBy") or {}).get("login", ""),
        "line": t["line"],
        "start_line": t["startLine"],
        "side": t["diffSide"],
        "start_side": t["startDiffSide"],
        "original_line": t["originalLine"],
        "original_start_line": t["originalStartLine"],
        "comments": comments,
    }


def _requested(reviewer: dict | None) -> dict | None:
    """A user or a team GitHub asks for a review, by its login or its org/slug. None for a reviewer of another kind,
    such as a bot or a mannequin."""
    reviewer = reviewer or {}
    if login := reviewer.get("login"):
        return {"name": login, "team": False}
    if slug := reviewer.get("combinedSlug"):
        return {"name": slug, "team": True}
    return None


def _verdict(reviews: list[dict], viewer: str) -> Verdict | None:
    """The viewer's verdict on the pull request: the state of their latest approval or change request and the commit
    it reviewed. None when they gave neither, or when GitHub dismissed the latest one. Takes the approvals, change
    requests and dismissed reviews, oldest first."""
    latest = next((r for r in reversed(reviews) if _author(r) == viewer), None)
    if not latest or latest["state"] == "DISMISSED":
        return None
    return Verdict(latest["state"], (latest["commit"] or {}).get("oid", ""))


def _all(ref: PullRef, pr: dict, name: str) -> list[dict]:
    """Every item of one of the LISTS: its first page, read with the pull request, then the pages after it."""
    nodes, page = list(pr[name]["nodes"]), pr[name]["pageInfo"]
    while page["hasNextPage"]:
        more = graphql(MORE % LISTS[name], **asdict(ref), after=page["endCursor"])["repository"]["pullRequest"][name]
        nodes.extend(more["nodes"])
        page = more["pageInfo"]
    return nodes


def fetch(ref: PullRef) -> dict:
    """Every review thread, review and conversation comment of the pull request, plus the viewer's pending review
    and verdict, the users and teams GitHub asks for a review, and the pull request's status now: a merge or a close
    does not move the head, so the page, built per head, learns them here."""
    data = graphql(READ, **asdict(ref), after=None)
    pr = data["repository"]["pullRequest"]
    threads = _all(ref, pr, "reviewThreads")
    reviews = _all(ref, pr, "reviews")
    comments = _all(ref, pr, "comments")
    viewer = data["viewer"]["login"]
    pending_id = _pending_id(pr, viewer)
    reviews = [
        {
            "id": r["id"],
            "author": _author(r),
            "state": r["state"],
            "body": r["body"] or "",
            "html": r.get("bodyHTML") or "",
            "created": r["submittedAt"] or r["createdAt"],
            "url": r["url"],
        }
        for r in reviews
        if r["state"] != "PENDING"
    ]
    comments = [
        {
            "id": c["id"],
            "author": _author(c),
            "body": c["body"],
            "html": c.get("bodyHTML") or "",
            "created": c["createdAt"],
            "url": c["url"],
        }
        for c in comments
    ]
    return {
        "viewer": viewer,
        "pr_id": pr["id"],
        "head": pr["headRefOid"],
        "body_html": pr.get("bodyHTML") or "",
        "status": github.status_of(pr["state"], pr["isDraft"]) or "",
        "pending": {"id": pending_id} if pending_id else None,
        "verdict": asdict(verdict) if (verdict := _verdict(pr["verdicts"]["nodes"], viewer)) else None,
        "requested": [r for n in pr["reviewRequests"]["nodes"] if (r := _requested(n.get("requestedReviewer")))],
        "threads": [th for t in threads if (th := _thread(t, pending_id))],
        "reviews": reviews,
        "comments": comments,
    }


def _target(ref: PullRef) -> Target:
    data = graphql(
        """
query($owner: String!, $repo: String!, $number: Int!) {
  viewer { login }
  repository(owner: $owner, name: $repo) { pullRequest(number: $number) {
    id headRefOid
    %s
    %s
  } }
}"""
        % (PENDING, VERDICTS),
        **asdict(ref),
    )
    pr = data["repository"]["pullRequest"]
    viewer = data["viewer"]["login"]
    return Target(pr["id"], pr["headRefOid"], _pending_id(pr, viewer), _verdict(pr["verdicts"]["nodes"], viewer))


def _pending_id(pr: dict, viewer: str) -> str | None:
    return next((r["id"] for r in pr["pending"]["nodes"] if _author(r) == viewer), None)


def _first_comment_id(node: dict | None) -> str:
    """The id of the first comment of a review or thread GitHub answered a mutation with, or "" when the answer has
    none."""
    nodes = ((node or {}).get("comments") or {}).get("nodes") or []
    return ((nodes[0] or {}).get("id") or "") if nodes else ""


def add_thread(
    ref: PullRef,
    *,
    path: str,
    body: str,
    line: int,
    side: Side,
    start_line: int | None = None,
    start_side: Side | None = None,
) -> dict:
    """Comment on a line or a range of lines. The answer holds the new comment's id as `comment`, or "" when GitHub's
    answer lacks it."""
    target = _target(ref)
    thread = {"path": path, "body": body, "line": line, "side": side}
    if start_line is not None and start_line != line:
        thread.update(startLine=start_line, startSide=start_side or side)
    data = graphql(
        """
mutation($pr: ID!, $oid: GitObjectID!, $threads: [DraftPullRequestReviewThread]) {
  addPullRequestReview(input: {pullRequestId: $pr, commitOID: $oid, event: COMMENT, threads: $threads}) {
    pullRequestReview { id comments(first: 1) { nodes { id } } }
  }
}""",
        pr=target.pr_id,
        oid=target.head,
        threads=[thread],
    )
    return {"comment": _first_comment_id((data.get("addPullRequestReview") or {}).get("pullRequestReview"))}


def review_thread(thread_id: str) -> dict | None:
    """The review thread with that id as GitHub has it now, without pending comments: its lines, as `_thread` gives
    them, and its comments, oldest first, each with its author, body, time and link. None when GitHub has no such
    thread, or none with a submitted comment left."""
    try:
        data = graphql(
            "query($id: ID!) { node(id: $id) { ... on PullRequestReviewThread { %s } } }" % THREAD_FIELDS, id=thread_id
        )
    except github.NotFound:
        return None
    if not (node := data.get("node")) or not (t := _thread(node, None)):
        return None
    keys = ("path", "resolved", "outdated", "line", "start_line", "side", "original_line", "original_start_line")
    comments = [{"author": c["author"], "body": c["body"], "at": c["created"], "url": c["url"]} for c in t["comments"]]
    return {**{k: t[k] for k in keys}, "comments": comments}


def reply(thread_id: str, body: str) -> dict:
    """Reply in a thread, posted at once. The answer holds the new comment's id as `comment`, or "" when GitHub's
    answer lacks it."""
    data = graphql(
        """
mutation($thread: ID!, $body: String!) {
  addPullRequestReviewThreadReply(input: {pullRequestReviewThreadId: $thread, body: $body}) { comment { id } }
}""",
        thread=thread_id,
        body=body,
    )
    comment = (data.get("addPullRequestReviewThreadReply") or {}).get("comment") or {}
    return {"comment": comment.get("id") or ""}


def resolve(thread_id: str, resolved: bool) -> dict:
    name = "resolveReviewThread" if resolved else "unresolveReviewThread"
    graphql("mutation($id: ID!) { %s(input: {threadId: $id}) { thread { id isResolved } } }" % name, id=thread_id)
    return {"resolved": resolved}


def delete_comment(comment_id: str) -> dict:
    graphql(
        "mutation($id: ID!) { deletePullRequestReviewComment(input: {id: $id}) { pullRequestReview { id } } }",
        id=comment_id,
    )
    return {"deleted": comment_id}


# The verdict each review event gives, and why the event is refused when the viewer gave that verdict on the head
# commit already.
REPEATS: dict[Event, tuple[VerdictState, str]] = {
    "APPROVE": ("APPROVED", "You approved this commit already."),
    "REQUEST_CHANGES": ("CHANGES_REQUESTED", "You requested changes on this commit already."),
}


def submit(ref: PullRef, *, event: Event, body: str = "") -> dict:
    """Submit the pending review, or a review without inline comments."""
    if event == "REQUEST_CHANGES" and not body.strip():
        raise ReviewRefused("Requesting changes needs a summary.")
    target = _target(ref)
    repeat = REPEATS.get(event)
    if repeat and target.verdict == Verdict(repeat[0], target.head):
        raise ReviewRefused(repeat[1])
    if target.pending:
        graphql(
            """
mutation($review: ID!, $event: PullRequestReviewEvent!, $body: String) {
  submitPullRequestReview(input: {pullRequestReviewId: $review, event: $event, body: $body}) { pullRequestReview { id state } }
}""",
            review=target.pending,
            event=event,
            body=body,
        )
    else:
        if event == "COMMENT" and not body.strip():
            raise ReviewRefused("A review without inline comments needs a summary.")
        graphql(
            """
mutation($pr: ID!, $oid: GitObjectID!, $event: PullRequestReviewEvent!, $body: String) {
  addPullRequestReview(input: {pullRequestId: $pr, commitOID: $oid, event: $event, body: $body}) { pullRequestReview { id state } }
}""",
            pr=target.pr_id,
            oid=target.head,
            event=event,
            body=body,
        )
    return {"submitted": event}


def discard(ref: PullRef) -> dict:
    pending = _target(ref).pending
    if pending:
        graphql(
            "mutation($id: ID!) { deletePullRequestReview(input: {pullRequestReviewId: $id}) { pullRequestReview { id } } }",
            id=pending,
        )
    return {"discarded": bool(pending)}


def add_conversation_comment(ref: PullRef, *, body: str) -> dict:
    pr_id = _target(ref).pr_id
    graphql(
        "mutation($pr: ID!, $body: String!) { addComment(input: {subjectId: $pr, body: $body}) { commentEdge { node { id } } } }",
        pr=pr_id,
        body=body,
    )
    return {"posted": True}


def viewed(ref: PullRef) -> list[str]:
    """The paths of the files the viewer marked viewed. GitHub drops the mark on a file that a later commit changes."""
    files, after = [], None
    while True:
        page = graphql(MORE % FILES, **asdict(ref), after=after)["repository"]["pullRequest"]["files"]
        files.extend(page["nodes"])
        if not page["pageInfo"]["hasNextPage"]:
            return [f["path"] for f in files if f["viewerViewedState"] == "VIEWED"]
        after = page["pageInfo"]["endCursor"]


def mark_viewed(ref: PullRef, *, path: str, viewed: bool, head: str) -> dict:
    """Mark a file of the pull request viewed, or not viewed, for the viewer, as GitHub's Viewed checkbox does.
    GitHub keeps the mark for the file at the pull request's head, so this refuses once the head is no longer
    `head`."""
    target = _target(ref)
    if target.head != head:
        raise ReviewRefused("The pull request has new commits.")
    name = "markFileAsViewed" if viewed else "unmarkFileAsViewed"
    graphql(
        "mutation($pr: ID!, $path: String!) { %s(input: {pullRequestId: $pr, path: $path}) { clientMutationId } }"
        % name,
        pr=target.pr_id,
        path=path,
    )
    return {"viewed": viewed}


def main() -> None:
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    print(json.dumps(fetch(PullRef.parse(sys.argv[1])), indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()

"""The reviewers of one GitHub pull request: the people the viewer can ask for a review, and the requests that ask
them or take a request back."""

from __future__ import annotations

from dataclasses import asdict

import github
from github import PullRef, graphql

PEOPLE = """
query($owner: String!, $repo: String!, $number: Int!, $text: String!) {
  viewer { login }
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) { author { login } suggestedReviewers { reviewer { login } } }
    assignableUsers(first: 100, query: $text) { nodes { login name } }
  }
}"""


def people(ref: PullRef, text: str) -> list[dict]:
    """Up to 100 of the people GitHub lets the viewer ask for a review of the pull request, whose login or name
    matches text (all of them for an empty text): the repository's assignable users without the pull request's
    author, whom GitHub refuses. Each has its login, its name (empty when the user set none) and whether
    GitHub suggests them. The viewer comes first, then the suggested people, then the others, each group by login."""
    data = graphql(PEOPLE, **asdict(ref), text=text)
    viewer, repo = data["viewer"]["login"], data["repository"]
    pr = repo["pullRequest"]
    author = (pr.get("author") or {}).get("login", "")
    suggested = {(s.get("reviewer") or {}).get("login") for s in pr["suggestedReviewers"]}
    found = [
        {"login": n["login"], "name": n.get("name") or "", "suggested": n["login"] in suggested}
        for n in repo["assignableUsers"]["nodes"]
        if n["login"] != author
    ]
    return sorted(found, key=lambda p: (p["login"] != viewer, not p["suggested"], p["login"].lower()))


def _requested_reviewers(ref: PullRef, method: str, *fields: str) -> None:
    flags = [arg for field in fields for arg in ("-f", field)]
    github.gh("api", "-X", method, f"repos/{ref.slug}/pulls/{ref.number}/requested_reviewers", *flags)


def request(ref: PullRef, login: str) -> dict:
    """Ask the user with this login for a review of the pull request, beside the reviewers it has. GitHub refuses the
    pull request's author, a user without access to the repository, and a viewer who can't request reviews in it."""
    _requested_reviewers(ref, "POST", f"reviewers[]={login}")
    return {"requested": login}


def remove(ref: PullRef, name: str, team: bool) -> dict:
    """Take back the pull request's request for a review from the user with the login `name`, or from the team named
    `name` as `org/slug` when team holds. GitHub requires the list of users, so a team's goes with an empty one."""
    if team:
        _requested_reviewers(ref, "DELETE", "reviewers[]", f"team_reviewers[]={name.split('/', 1)[1]}")
    else:
        _requested_reviewers(ref, "DELETE", f"reviewers[]={name}")
    return {"removed": name}

from typing import Any

import pytest

import reviewers
from github import PullRef

REF = PullRef("acme", "widgets", 1)


def test_people_lists_the_viewer_then_the_suggested_people_then_the_others_without_the_author(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    asked: list[dict] = []

    def fake_graphql(query: str, **variables: Any) -> dict:
        asked.append(variables)
        users = [("cat", "Cat Ng"), ("ann", "Ann Lee"), ("zed", None), ("Bob", "Bob Roe"), ("tess", "Tess"), ("al", "")]
        return {
            "viewer": {"login": "tess"},
            "repository": {
                "pullRequest": {
                    "author": {"login": "ann"},
                    "suggestedReviewers": [{"reviewer": {"login": "zed"}}, {"reviewer": {"login": "Bob"}}],
                },
                "assignableUsers": {"nodes": [{"login": login, "name": name} for login, name in users]},
            },
        }

    monkeypatch.setattr(reviewers, "graphql", fake_graphql)
    found = reviewers.people(REF, "a")
    assert asked == [{"owner": "acme", "repo": "widgets", "number": 1, "text": "a"}]
    assert [(p["login"], p["name"], p["suggested"]) for p in found] == [
        ("tess", "Tess", False),
        ("Bob", "Bob Roe", True),
        ("zed", "", True),
        ("al", "", False),
        ("cat", "Cat Ng", False),
    ]


@pytest.fixture
def ran(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, ...]]:
    calls: list[tuple[str, ...]] = []
    monkeypatch.setattr(reviewers.github, "gh", lambda *args, **kwargs: calls.append(args) or "")
    return calls


ENDPOINT = "repos/acme/widgets/pulls/1/requested_reviewers"


def test_request_asks_the_login_beside_the_reviewers_already_asked(ran: list[tuple[str, ...]]) -> None:
    assert reviewers.request(REF, "bob") == {"requested": "bob"}
    assert ran == [("api", "-X", "POST", ENDPOINT, "-f", "reviewers[]=bob")]


def test_remove_takes_back_a_users_request_by_login_and_a_teams_by_slug(ran: list[tuple[str, ...]]) -> None:
    assert reviewers.remove(REF, "bob", team=False) == {"removed": "bob"}
    assert reviewers.remove(REF, "acme/back-end", team=True) == {"removed": "acme/back-end"}
    assert ran == [
        ("api", "-X", "DELETE", ENDPOINT, "-f", "reviewers[]=bob"),
        ("api", "-X", "DELETE", ENDPOINT, "-f", "reviewers[]", "-f", "team_reviewers[]=back-end"),
    ]

---
name: differ-comments
description: Receive the line comments a reader sends from differ, a pull request viewer, to this session, and answer them in their threads. Use when the user asks to "listen for differ comments", when a differ comment or follow-up arrives on the monitor (a JSON frame with "event": "comment" or "follow_up"), or when the user asks to re-arm or check the differ listener.
---

# differ comments

differ shows a pull request on one page, and the reader comments on its lines. A comment can go to GitHub, or to
this session with the **Send to Claude** button. Each comment starts a thread on its lines, and the reader can reply
in the thread to carry on the conversation. The reader can also write to this session with **Send to Claude** inside
a GitHub review thread; those messages stay in differ, and only the reader sees them. Claude's session in differ can
start a thread too, and the reader can reply in it the same way. Comments and replies reach this session through a
WebSocket that the Monitor tool holds open. You answer each one with a reply, which differ adds to the end of the
thread, and you change the code when the reader asks for a change.

## Connect

1. Find the WebSocket URL, `ws://127.0.0.1:<port>/api/<owner>/<repo>/<number>/listen`, in the user's request, and
   use its port everywhere below. Without a URL, read the pull request of the current branch with
   `gh pr view --json url` (`https://github.com/<owner>/<repo>/pull/<number>`), and try port 8766, where the differ
   desktop app serves, then 8765, where `server.py` serves by default. The desktop app takes another port when 8766
   is taken; then ask the user for the port. differ's own session for the pull request listens while its terminal
   has started it; differ then refuses this session with a close frame, and the user closes that terminal's tab or
   asks this session to listen instead.
2. Arm the monitor:

   ```
   Monitor({
     ws: { url: "ws://127.0.0.1:<port>/api/<owner>/<repo>/<number>/listen" },
     description: "differ comments on <owner>/<repo>#<number>",
     timeout_ms: 3600000
   })
   ```

3. End the turn with one line: you listen for differ comments on `<owner>/<repo>#<number>`.

Threads that wait for your reply arrive as soon as the monitor connects: those that the reader wrote in while no
session listened, and those you had not answered yet.

## Handle a comment or a follow-up

A new comment arrives as one text frame with `"event": "comment"`, and the reader's reply in a thread as one with
`"event": "follow_up"`. A frame names the thread only:

```json
{"event": "follow_up", "pr": "acme/widgets#12", "id": "5f0c2a9e41b7", "seen": 3, "replay": false}
```

- `id` names the thread. It stays the same for every reply in it.
- `seen` is the number of messages the thread had when differ sent the frame.
- `replay` is true when differ sends the thread again because this session connected again.

Read the thread itself with `curl`, since the Monitor cuts a long frame:

```bash
curl -sS "http://127.0.0.1:<port>/api/<owner>/<repo>/<number>/claude_thread?id=5f0c2a9e41b7"
```

```json
{"id": "5f0c2a9e41b7", "path": "src/app.py", "line": 11, "start_line": null, "side": "RIGHT", "commit": "<sha>",
 "code": ["    print(\"hello\")"],
 "messages": [{"author": "reader", "body": "Use a logger here", "at": "2026-11-03T09:12:40Z"},
              {"author": "claude", "body": "Replaced the print with `log.info`.", "at": "2026-11-03T09:13:05Z"},
              {"author": "reader", "body": "Make it debug, not info", "at": "2026-11-03T09:20:11Z"}],
 "seen": 3}
```

- `line` is the last line of the comment, and `start_line` the first when it covers several lines.
- `side` is `RIGHT` for a line of the file at `commit`, and `LEFT` for a line of the old file, before the pull request.
- `code` holds the lines the comment covers, as they were when the thread started.
- `messages` holds every message of the thread, oldest first, with `author` `reader` for the reader and `claude` for
  you.
- `seen` is the number of messages in `messages`. Send it back with your reply.

A thread the reader wrote in from a GitHub review thread has `github` in place of `path`, `line`, `start_line`,
`side`, `commit` and `code`: the GitHub thread as it is now, with its `path`, its lines and its `comments`, each with
`author`, `body`, `at` and `url`, which everyone on the pull request sees. `messages` then holds only the reader's
messages to you and your replies.

An answer with `"error"` and the status 404 means the reader deleted the thread. Skip its frame.

Several frames with one `id` can wait for you, when the reader replies before you answer. The thread you read holds
every message of them all. Skip a frame when you already read its thread with a `seen` at least as high as the frame's,
and you answered that thread or still work on it. Handle every other frame, replayed or not. For each thread you
handle:

1. Read the whole thread in `messages`. Answer each message of the reader that none of your replies answers yet, in
   the light of what was said before. A reply of yours can come after a message of the reader that it does not
   answer, when the reader wrote while you worked. When every message of the reader already has your answer, skip the thread
   without a reply.
2. Read the file around the line. The branch may have new commits since `commit`, so find the code by its text. In a
   thread with `github`, read the file at `github.path` around its lines. When `github` is null, GitHub has that
   thread no more; answer from the messages.
3. When the reader asks for a change, make it. Follow this repository's own rules for commits and pushes.
4. Reply once, also when nothing needs a change. The reply is one or two plain sentences: what you changed, or the
   answer. differ shows Markdown.

Send the reply with `curl`. differ refuses a POST without its own Origin header and a JSON body. Write the body as
JSON, with quotes, backslashes and new lines escaped. Copy `seen` from the thread you read, so that differ knows which
of the reader's messages your reply answers:

```bash
curl -sS -X POST "http://127.0.0.1:<port>/api/<owner>/<repo>/<number>/claude_reply" \
  -H "Origin: http://127.0.0.1:<port>" -H "Content-Type: application/json" \
  --data-binary @- <<'EOF'
{"id": "5f0c2a9e41b7", "seen": 3, "body": "Logged it at debug."}
EOF
```

In a thread with `github`, when the reader asks you to reply on GitHub, add `"github": true` to the body. differ
then posts the reply in the GitHub thread with the reader's GitHub account, so write it to the thread's people, not
to the reader. A reply you posted on GitHub shows in `github.comments` under the reader's login.

differ adds the reply to the end of the thread. The answer is the thread as JSON, with `"state": "answered"`, or
another state when the reader wrote again after the thread you read; that newer message comes to you as its own
frame. An answer with `"error"` says what to fix.

## When the monitor ends

- **It expired.** Arm it again at once. differ keeps the comments while no session listens, so nothing is lost.
- **Close code 4000.** Another session listens on this pull request. Tell the user in one line and stop.
- **The connection was refused.** differ is not running. Say so once, and arm the monitor again only when the user
  asks.
- **Any other close.** Arm it again after 5 seconds, at most three times; then tell the user.

## Rules

- Answer every comment in differ. Reply on GitHub only in a thread with `github`, and only when the reader asks you
  to.
- Reply once per thread you handle. Every reply you send adds a message to the thread.
- Never delete a thread. The reader deletes threads in differ.

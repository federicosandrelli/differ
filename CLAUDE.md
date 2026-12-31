# Project preferences

## Tests

Don't write tests for things you can see on the page, such as an icon, a label or a colour. Check them by eye in the
preview instead. Write tests for behaviour you can't see at a glance.

## Design system

Every change to the page must follow the design system. Before you style anything, look at how the page already
styles the same kind of thing (pills, counts, notices, buttons), and reuse it.

- Name a token, never a value: a colour token from `palette()` in `render.py`, or a custom property from `:root` in
  `shell/base.css`, such as `--dim` for content the reader can see but should skip. If none fits, add one there and
  list it in `CONTEXT.md`.
- Tooltips: give the element a `title`. Never draw a tooltip of your own.

## Immediate feedback

Every user action must change the page within 150 ms. The page never waits for a backend call to complete before
it reacts.

An action that needs backend work has an in-progress state, such as the `sending` tag on a comment. The page shows
the in-progress state as soon as the user acts. When the backend work ends, the page moves from the in-progress
state to one of three states:

- the completed state, when the backend work succeeds;
- the initial state, when the user or the backend cancels the action;
- a failed state that tells the user what went wrong.

## File types and languages

Never branch on a path's suffix, or on a file name that names a file type (such as `Makefile`), to choose
behaviour. Add a field to `FileTypeSupport` in `file_types.py` or a method to `LanguageSupport` in `languages.py`
instead, and fill it for every member. Pyright fails when a `match` in `support()` misses a member.

## Git

Never merge the base branch into a branch. To bring a branch up to date, or to resolve conflicts with the base
branch, rebase it onto the latest base branch (`git fetch origin main`, then `git rebase origin/main`), and push
with `git push --force-with-lease`. This rule also applies when the desktop app's Auto-fix asks for a merge.

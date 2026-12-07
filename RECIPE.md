# Spaces Fold

Herdr's Spaces list, with one addition: a repo's worktrees can be folded away under its main checkout. A repo with many worktrees takes one row instead of ten. Click the chevron on a repo's row to fold or unfold its worktrees, or the chevron in the Spaces header to fold or unfold all of them.

![Spaces Fold](preview.png)

## What you see

The same list as the shipped `spaces` mod (Herdr 0.1.18): a 31px header reading "Spaces" with a `+` on the right, then one 30px row per space (colored avatar, name, then the repo, branch and ahead/behind where unusual), with each worktree space as an indented 28px row under its main checkout's row, marked with a branch icon.

Added:

- **Row chevron.** At the right end of a main checkout's row, when that repo has worktree spaces listed under it. 11px `chevron-down` when open. When folded, it is `chevron-right` with the number of hidden worktrees before it in 11px dim text (`3 ›`). 20px tall, 3px side padding, 4px corners, dim; on hover it gets the hover background and foreground text. Tooltip: "Hide worktrees", or "Show 3 worktrees" when folded.
- **Header chevron.** A 26px square button between "Spaces" and `+`, only when at least one repo has worktrees listed. 13px `chevron-down` while any repo is open, `chevron-right` when all are folded. Tooltip "Hide all worktrees" / "Show all worktrees". Hidden in the narrow rail (sidebar under 160px), like the "Spaces" label.

## How it behaves

- Clicking a row chevron folds or unfolds that repo's worktrees. It does not select the space and does not start a drag.
- Clicking the header chevron folds every repo if any is open, otherwise unfolds every repo.
- A folded repo still shows the worktree you are in, so the selected space never disappears from the list. It hides again once you switch away.
- What is folded is remembered per repo (by its git common dir, with the machine) in the mod's `localStorage` key `worktrees.folded`, so it survives restarts. Repos that no longer have worktrees listed are dropped from it on the next fold click.
- Everything else (click to switch, right-click menu, drag to reorder, machine groups, git refresh, the narrow rail) is unchanged from the shipped mod.

## Projects

- **Header button.** A 26px folder-plus button in the Spaces header, before `+`. It opens a dialog for the project's name and icon, then a checklist of the top level spaces.
- **Dividers.** A 1px line (foreground at 22%, 8px in from each side, 7px above and below) before each project and between a project's last row and the loose spaces after it. None at the top of the list.
- **Project row.** 32px, the list's heading: an 18px icon where a space's avatar is (a neutral tile with a folder or the emoji when there is no image), the name in 13px semibold, the chevron at the right. Folded, it also shows its spaces' most urgent state (a spinner, a done dot, a red `!`) and its space count; empty, it says "empty". Its spaces are indented 12px more, their worktrees under them as before.
- Click folds the project. Right-click opens the checklist, with Rename and Delete project (its spaces stay). Dropping a space on the row adds it. Dropping a top level space on a row outside the project takes it out, on a row of another project moves it there.
- A space is in one project at most. Worktrees follow their main checkout's space.
- A project's spaces are kept together in Herdr's real space order (`space.move`), where its first space is.
- Dragging a project's row moves the whole project, with its spaces and worktrees, past other projects or loose spaces. An accent line shows where it lands. A press without a drag still folds it. Projects with no spaces stay at the top and reorder among themselves.
- Projects live in the shared value `space.projects` as `[{ id, name, icon, spaces, shut }]`. Shared, not `localStorage`, because the dialogs are separate copies of the mod.
- **Icon.** With no `icon`, the mod looks in its spaces' folders for `favicon*`, `icon*`, `apple-touch-icon*` or `logo*` (svg or png), favicons first, and copies the best one to `data/spaces-fold/icons/`. `icon` can be an emoji or an image file's path. No `.ico`, no fetching from a site.

## Revive

- A lost terminal (core crash, reboot) gets a new shell at the same address, and its command is not run again. Herdr has no flag for "this shell had a bot", so the mod keeps one: `localStorage` key `bots`, address to `{ pid, fg, argv, key, cwd, sid }`, written while a terminal runs an agent.
- A terminal is a lost bot when it has a record, now runs a shell, and its `pid` is not the recorded one. The same `pid` means someone quit the bot, and the record goes.
- First run only: shells whose `status_ms` all fall within 3 seconds of the latest one (two or more) are taken as bots lost together, so a crash from before the mod was installed can be revived.
- `sid` is the Claude Code session id, read from `~/.claude/sessions/<foreground pid>.json` every 30 seconds.
- **Button.** A red 11px revive icon and a count on a top level space's row (its own bots and its worktrees') and on a project's row. A click runs `hc send <address> <command>` for each. A right-click dismisses them: their records are dropped and the shells stay as they are.
- **Command.** Claude Code: its flags, then `--resume <sid>`. Without a `sid`: `-c`, or a bare `--resume` (the picker) when another bot shares the folder. Other agents: the recorded command again.

## Busy bots show through folds

- A space is busy when one of its agents is `working` or `blocked`, or its `status_ms` is under 10 minutes old (`RECENT`). Checked every 2 seconds.
- A busy space's row shows in a folded project, and a busy worktree's row under a folded repo, like the space you are in.

## Built from

- A clone of the shipped `spaces` mod (`herdr-app do mod.clone '{"name":"spaces","as":"spaces-fold"}'`), `mods/spaces-fold/main.js` and `mod.json`.
- In `ordered()`: each main checkout row gets `kids` (the count of its worktree rows). The full list is still used for `space.move` ordering; only the returned list drops worktree rows of folded repos (`r.tree && this.shut.has(r.g.repo) && !r.w.active`). `this.repos` keeps the repos that have worktrees listed.
- `fold(repos, shut, cx)`: adds or removes repos from `this.shut`, prunes stale ones, writes `localStorage`, `cx.notify()`.
- Row chevron: `on_mouse_down("left")` and `on_mouse_up("left")` both call `cx.stop_propagation()`, because the row selects and drags on mouse down/up, not on click.
- Icons: the shipped `mods/workspace-chrome/chevron-down.svg`, `chevron-right.svg`, `folder-plus.svg` and `check.svg`, and the mod's own `revive.svg` (Lucide `rotate-ccw`).
- Like the shipped mod, it runs `git` (via `exec`) in each space's folder and `hc machine ls`. Beyond that: `hc send` on Revive, a read of `~/.claude/sessions/`, and `sh`, `cp` and `sips` to find and copy a project's icon. No network.

## Watch out

- Shipped layouts are read-only, so the mod only shows in a layout you own. Clone `main` (`herdr-app do layout.clone '{"name":"main","as":"my-main"}'`) or use your own layout, and set the `spaces` block's `content.mod` to `"spaces-fold"`.
- This is a copy of the shipped mod at 0.1.18 and does not get Herdr's later fixes to `spaces`. To update, clone the new shipped `spaces` and reapply the changes above.
- A click handler on the chevron alone is not enough: without stopping propagation on mouse down and up, the row underneath also selects the space.

## Done when

- A repo with worktree spaces shows a chevron on its row; a repo without them does not.
- Clicking it hides that repo's worktree rows and shows their count; clicking again brings them back. The selected space does not change.
- The header chevron folds and unfolds all repos at once.
- While in a worktree of a folded repo, that worktree's row stays visible.
- Folds are still there after restarting Herdr.
- A project can be made, filled, folded, renamed and deleted, and shows an icon.
- After a reboot, rows with lost bots show a count, and a click brings the bots back.
- A folded project still shows a space whose bot is working.
- `herdr-app check mods/spaces-fold` passes and `herdr-app status` shows no errors.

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

## Built from

- A clone of the shipped `spaces` mod (`herdr-app do mod.clone '{"name":"spaces","as":"spaces-fold"}'`), `mods/spaces-fold/main.js` and `mod.json`.
- In `ordered()`: each main checkout row gets `kids` (the count of its worktree rows). The full list is still used for `space.move` ordering; only the returned list drops worktree rows of folded repos (`r.tree && this.shut.has(r.g.repo) && !r.w.active`). `this.repos` keeps the repos that have worktrees listed.
- `fold(repos, shut, cx)`: adds or removes repos from `this.shut`, prunes stale ones, writes `localStorage`, `cx.notify()`.
- Row chevron: `on_mouse_down("left")` and `on_mouse_up("left")` both call `cx.stop_propagation()`, because the row selects and drags on mouse down/up, not on click.
- Icons: the shipped `mods/workspace-chrome/chevron-down.svg` and `chevron-right.svg`.
- Like the shipped mod, it runs `git` (via `exec`) in each space's folder and `hc machine ls`. No network, no files outside its own data.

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
- `herdr-app check mods/spaces-fold` passes and `herdr-app status` shows no errors.

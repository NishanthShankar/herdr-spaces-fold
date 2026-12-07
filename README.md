# Spaces Fold for Herdr

Fold a repo's worktrees away in [Herdr](https://herdr.dev)'s Spaces sidebar. Click the chevron on a repo's row to fold its worktrees into a count, or the chevron in the Spaces header to fold them all. The worktree you are in always stays visible, and folds are remembered across restarts.

![Spaces Fold](preview.png)

It also adds:

- **Projects.** Named groups of spaces, even from different repos. Create one with the folder button in the Spaces header, then tick its spaces or drag them onto it. Drag a project by its name to reorder it. A project folds like a repo does, and shows the favicon found in its spaces' repos (or an emoji or image you set).
- **Revive.** When bots are lost to a crash, a reboot or a dead battery, their repo and project rows show a red count. One click resumes each bot in its own terminal, a right-click dismisses the count.
- **Busy bots stay visible.** A space or worktree whose bot is working, waiting on you, or changed state in the last 10 minutes shows through a folded repo or project.

## Install

Ask your agent to add `github.com/NishanthShankar/herdr-spaces-fold` to Herdr, or by hand:

```sh
git clone https://github.com/NishanthShankar/herdr-spaces-fold
cp -R herdr-spaces-fold/mods/spaces-fold ~/.config/herdr-app/mods/
```

Then use it in a layout you own. Herdr's shipped layouts are read-only, so clone `main` first:

```sh
herdr-app do layout.clone '{"name":"main","as":"my-main"}'
```

In `~/.config/herdr-app/layouts/my-main.json`, change the `spaces` block's `"mod": "spaces"` to `"mod": "spaces-fold"`.

## Notes

- It is a copy of Herdr's shipped `spaces` mod (0.1.18) with folding added, so it won't get Herdr's later changes to that mod. See `RECIPE.md` for exactly what changed.
- Like the shipped mod, it runs `git` in your spaces' folders and `hc machine ls`. It also runs `hc send` when you click Revive, reads `~/.claude/sessions/<pid>.json` to know which Claude Code conversation a bot is in, and copies a project's icon into `~/.config/herdr-app/data/spaces-fold/icons`. Nothing goes over the network.
- Revive resumes Claude Code bots with `claude --resume <id>` (or `claude -c` when the id is not known yet). Other agents get the command they were started with.

## License

Apache 2.0, the same as Herdr, whose `spaces` mod this is based on. See `LICENSE` and `NOTICE`.

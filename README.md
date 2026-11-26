# Spaces Fold for Herdr

Fold a repo's worktrees away in [Herdr](https://herdr.dev)'s Spaces sidebar. Click the chevron on a repo's row to fold its worktrees into a count, or the chevron in the Spaces header to fold them all. The worktree you are in always stays visible, and folds are remembered across restarts.

![Spaces Fold](preview.png)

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
- Like the shipped mod, it runs `git` in your spaces' folders and `hc machine ls`. Nothing goes over the network.

## License

Apache 2.0, the same as Herdr, whose `spaces` mod this is based on. See `LICENSE` and `NOTICE`.

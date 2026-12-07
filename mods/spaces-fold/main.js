// Workspace spaces: stable colored avatars, worktrees under their checkout,
// grouped by machine when more than one is known. After a space's name, the repo
// its first terminal is in now, only where unusual: branch, ahead/behind. Agent state lives in the agents list, not here. Click to
// switch, right-click for its menu, drag to reorder.
//
// spaces-fold: a copy of Herdr's shipped `spaces` mod (0.1.18) that can fold a
// repo's worktrees away under its main checkout. Chevron on the row folds one repo,
// the chevron in the header folds them all; the worktree you are in stays shown.
// Also: projects (named groups of spaces, with an icon), a revive button for bots
// whose terminal was lost, and spaces with a bot busy lately show through a fold.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle, InputState, Input } from "gpui-base";
import { spaces, machines, panes, terminals, run, openOverlay, exec, hc, home, readTextFile, theme, shared, setShared, watchFolder, window, layout, props, closeOverlay, appHome } from "herdr";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

// Where a space is now: its first terminal's live folder, else where it was made.
// `ps`: panes(), read once by the caller (each read copies every pane).
function place(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}
const rowHeight = ({ tree }) => (tree ? 28 : 30);
const RAIL_CELL = 32;
// A space's name and its git tail never shrink below this, so a short one ("api")
// stays readable instead of turning into an ellipsis next to a long branch.
const SIDE_MIN = 48;
const railCell = (el) => h_flex().flex_none().justify_center().child(el);
const where = (s, ps) => JSON.stringify([s.machine ?? null, place(s, ps)]);
const base = (path) => path.replace(/\/+$/, "").split("/").pop();
// A repo's name from its git folder: the folder holding .git, a bare repo's own
// name, or the folder holding a hidden bare repo (<project>/.bare).
const repoName = (common) => {
  if (common.endsWith("/.git")) return base(common.slice(0, -5));
  const own = base(common);
  return own === ".bare" ? base(common.slice(0, -own.length - 1)) : own.replace(/\.git$/, "");
};
// Changes made outside Herdr (an editor's save, a commit in another app): looked
// for this often, in repos the list shows, while the window is in front.
const FALLBACK = 60000;
// Places looked at together (two git runs each). All at once, a few hundred spaces
// run out of the app's open files (256 when started from the Dock on macOS) or
// past a machine core's 16 running execs, and those spaces wait for FALLBACK.
const AT_ONCE = 6;

// Both runs, finished: a place isn't done while one of its runs still holds a slot.
async function both(a, b) {
  const done = await Promise.allSettled([a, b]);
  const failed = done.find((d) => d.status === "rejected");
  if (failed) throw failed.reason;
  return done.map((d) => d.value);
}

// Revive: a bot whose terminal was lost (a crash, a reboot, a dead battery) comes back as a
// plain shell at the same address. What to type there to get the bot back.
const quote = (a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`);
function reviveCommand(bot, alone) {
  const argv = bot.argv?.length ? bot.argv : ["claude"];
  if ((bot.key ?? "claude") !== "claude") return argv.map(quote).join(" ");
  // Its flags stay (each with its value); what it was told to resume or do goes.
  const keep = [];
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i], value = argv[i + 1] !== undefined && !argv[i + 1].startsWith("-");
    if (!a.startsWith("-")) continue;
    if (/^(-c|--continue|-r|--resume|--session-id)(=|$)/.test(a)) { if (value) i++; continue; }
    keep.push(a);
    if (value && !a.includes("=")) keep.push(argv[++i]);
  }
  // Its own conversation when known. Else the folder's latest, unless another bot
  // shares the folder: then Claude's picker, so two don't resume the same one.
  const how = bot.sid ? ["--resume", bot.sid] : alone ? ["-c"] : ["--resume"];
  return [argv[0], ...keep, ...how].map(quote).join(" ");
}
// How long after a bot's last change of state its space still shows through a folded
// project or folded worktrees.
const RECENT = 10 * 60000;
// A terminal's space as spaces() names it (another machine's ids carry its name).
const spaceOf = (t) => {
  const id = t.labels?.["herdr.space"];
  return id ? (t.address.includes("/") ? `${t.address.split("/")[0]}/${id}` : id) : null;
};

// Projects: named groups of spaces (their worktrees come along), kept in the shared
// value "space.projects" as [{ id, name, spaces: [space ids], shut }]. A space is in one at most.
const projects = () => {
  const list = shared("space.projects");
  return Array.isArray(list) ? list.filter((p) => p && typeof p.id === "string" && Array.isArray(p.spaces)) : [];
};
function saveProjects(list) {
  // Closed spaces go. An away machine's spaces just aren't listed now, so they stay.
  const live = new Set(spaces().map((s) => s.id));
  setShared("space.projects", list.map((p) => ({ ...p, spaces: live.size ? p.spaces.filter((id) => id.includes("/") || live.has(id)) : p.spaces })));
}
const dropLine = (edge, t) => div().absolute().left(0).right(0).h(2).bg(t.accent)
  .when(edge === "top", (el) => el.top(0)).when(edge === "bottom", (el) => el.bottom(0));
const projectOf = (space) => projects().find((p) => p.spaces.includes(space))?.id ?? null;
// Puts a space in project `id`, out of any other (null: out of all).
function assign(space, id) {
  saveProjects(projects().map((p) => ({ ...p, spaces: p.id === id ? [...new Set([...p.spaces, space])] : p.spaces.filter((s) => s !== space) })));
}
// The space order with project `from` dropped on group `to` (a project, or a loose space with
// its worktrees): before it when dragged up, after it when dragged down. `rows` is every space
// in order as {id, key, machine}. Each machine's spaces only trade places among themselves.
function moveGroup(rows, from, to, empty) {
  const queues = new Map();
  for (const m of new Set(rows.map((r) => r.machine))) {
    const mine = rows.filter((r) => r.machine === m);
    const moving = mine.filter((r) => r.key === from);
    const rest = mine.filter((r) => r.key !== from);
    const first = rest.findIndex((r) => r.key === to);
    if (moving.length && first !== -1) {
      const up = mine.findIndex((r) => r.key === to) < mine.findIndex((r) => r.key === from);
      rest.splice(up ? first : rest.findLastIndex((r) => r.key === to) + 1, 0, ...moving);
      queues.set(m, rest);
    } else queues.set(m, empty && m === null ? [...moving, ...rest] : mine); // empty projects head the list
  }
  return rows.map((r) => queues.get(r.machine).shift().id);
}
// A project's icon: what its `icon` says (an emoji, or an image file's path), else the
// favicon found in its spaces' repos. Images are copied to where the app can draw them from.
const ICONS = "data/spaces-fold/icons";
const isPath = (icon) => /^[~/]/.test(icon ?? "");
// Prints a folder's candidate icons: tracked files in a repo, else a shallow look.
const FIND_ICONS = `{ git ls-files 2>/dev/null || find . -maxdepth 5 -type f \\( -name '*.svg' -o -name '*.png' \\) -not -path '*/node_modules/*' -not -path '*/.*' | sed 's|^\\./||'; } | grep -iE '(^|/)(favicon|icon|apple-touch-icon|logo)[^/]*\\.(svg|png)$' | grep -vE 'node_modules|\\.iconset/|@2x' | head -300`;
const iconRank = (path) => {
  const name = path.split("/").pop().toLowerCase();
  const kind = /^favicon.*\.svg$/.test(name) ? 0 : name === "icon.svg" ? 1 : /^favicon.*\.png$/.test(name) ? 2 : /^apple-touch-icon/.test(name) ? 3 : /^icon.*\.png$/.test(name) ? 4 : name === "logo.svg" ? 5 : 6;
  return kind * 1000 + path.length;
};
const projectDialog = (project) => openOverlay({ mod: "spaces-fold", kind: "dialog", width: 340, props: { project } });

// What a stored color name looks like on an avatar (the same in every mod
// that draws space avatars): one strong color per hue, light and dark alike.
const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };

// Keep the whole leading emoji in the avatar (same rule in spaces and picker).
// Newer pictographs such as 🖥 may be drawn as emoji without VS16. A trailing
// selector, modifier or joiner can signal that we matched only part of a glyph.
const EMOJI = /^(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|(?:\p{Emoji_Presentation}|(?=[\u{1F000}-\u{1FFFF}])\p{Extended_Pictographic}|\p{Extended_Pictographic}(?=\uFE0F)|\p{Emoji_Modifier_Base}(?=\p{Emoji_Modifier}))\uFE0F?[\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)(?![\p{Grapheme_Extend}\p{Emoji_Modifier}\u200D])/u;
function spaceAvatar(name) {
  return EMOJI.exec(name)?.[0] ?? ([...name][0]?.toUpperCase() ?? "?");
}

// A space speaks up only when something in it needs you.
export function glyph(status) {
  return status === "blocked" || status === "done" ? "●" : "·";
}

export function tone(t, status) {
  return t[status] ?? t.unknown;
}

export default class Spaces extends View {
  init(_props, cx) {
    // Opened as a project's dialog (its name, or its spaces): no list to keep up.
    const pj = props()?.project;
    if (pj) {
      if (pj.mode !== "name") return;
      this.text = projects().find((p) => p.id === pj.id)?.name ?? "";
      this.input = InputState.new({ value: this.text });
      if (this.text) this.input.set_selected_range({ start: 0, end: this.text.length });
      this.input.on("change", (_e, cx) => { this.text = this.input.value(); cx.notify(); });
      this.input.on("submit", () => this.nameProject());
      this.iconText = projects().find((p) => p.id === pj.id)?.icon ?? "";
      this.iconInput = InputState.new({ value: this.iconText });
      this.iconInput.on("change", (_e, cx) => { this.iconText = this.iconInput.value(); cx.notify(); });
      this.iconInput.on("submit", () => this.nameProject());
      this.input.focus();
      cx.timer.after(600, () => this.input.focus());
      this.handle = cx.focus_handle();
      return;
    }
    this.heads = new Map(); // space -> the top row it is listed under (itself, or its main checkout)
    this.headList = []; // top rows' spaces, for a project's checklist
    // project -> { key: what it was found for, file: the drawable copy or null }
    try { this.icons = JSON.parse(localStorage.getItem("project.icons") ?? "{}"); } catch { this.icons = {}; }
    if (!this.icons || typeof this.icons !== "object" || Array.isArray(this.icons)) this.icons = {};
    this.iconBusy = new Set();
    this.git = {}; // where() -> { name, branch, ahead, behind, repo, linked }, null: not a repo
    this.checked = {}; // where() -> when it was last looked at
    this.unsure = new Set(); // where()s git couldn't answer for (a machine away)
    this.pending = new Set(); // where()s to look at next
    this.busy = {}; // pane -> an agent working or a program in front of its shell
    this.ready = {}; // machine -> its layout was readable at the last look
    this.at = {}; // space -> its where() at the last look
    this.watching = new Map(); // local repos' pending folder watches
    // Spaces made while this runs wait (at most a moment) for their git, so a
    // worktree appears under its repo instead of jumping there.
    this.shown = new Set(spaces().map((s) => s.id));
    this.born = {};
    this.pressed = null;
    this.over = null;
    this.grab = null; // the project being dragged, as {key, moved}
    this.wanted = null; // the space order a dropped project asked for, until Herdr has it
    this.full = []; // every space in order, with the group it moves with
    this.scroll = ScrollHandle.new(); // the list's position: the active space is brought into view through it
    this.activeAt = -1; // the active space's place among the list's children (headers and rows), -1 when not drawn
    this.machines = [];
    try {
      this.reconnecting = JSON.parse(localStorage.getItem("machines.reconnecting") ?? "{}");
      if (!this.reconnecting || typeof this.reconnecting !== "object" || Array.isArray(this.reconnecting)) this.reconnecting = {};
      for (const state of Object.values(this.reconnecting)) state.busy = false;
    } catch { this.reconnecting = {}; }
    try { this.folded = new Set(JSON.parse(localStorage.getItem("machines.folded") ?? "[]")); } catch { this.folded = new Set(); }
    // Repos whose worktrees are folded away under their main checkout (by g.repo).
    try { this.shut = new Set(JSON.parse(localStorage.getItem("worktrees.folded") ?? "[]")); } catch { this.shut = new Set(); }
    this.repos = []; // repos that have worktrees listed, for fold all
    // Revive: address -> { pid, argv, key, cwd, sid } for every terminal seen running a bot.
    try { this.bots = JSON.parse(localStorage.getItem("bots") ?? "null"); } catch { this.bots = null; }
    if (this.bots && (typeof this.bots !== "object" || Array.isArray(this.bots))) this.bots = null;
    this.dead = new Map(); // space -> its lost bots' terminals
    this.recent = new Set(); // spaces with a bot busy now or within RECENT: these show through a fold
    this.reviving = {}; // address -> when it was sent its command
    this.asked = {}; // address -> when its conversation id was last read
    this.trackBots(cx);
    cx.timer.every(2000, (cx) => { this.trackBots(cx); this.projectIcons(cx); });
    this.refreshMachines(cx);
    cx.timer.every(15000, cx => this.refreshMachines(cx));
    // Refresh only when the refs could have changed (see `due`).
    cx.timer.every(250, (cx) => this.checkNew(cx));
  }

  // Remembers which terminals run a bot, and finds the ones that lost theirs. A lost
  // terminal gets a new shell (another pid) at its address; a bot someone quit leaves
  // the shell it was started from, so that one is forgotten.
  trackBots(cx) {
    const ts = terminals();
    if (!ts.length) return;
    const now = Date.now();
    const before = JSON.stringify(this.bots);
    if (!this.bots) {
      // First run: the shells whose status all went at one moment lost a bot together.
      this.bots = {};
      const lost = ts.filter((t) => t.state === "live" && t.program?.shell && !t.reported && t.status_ms && spaceOf(t));
      const last = Math.max(0, ...lost.map((t) => t.status_ms));
      const together = lost.filter((t) => last - t.status_ms < 3000);
      if (together.length > 1) for (const t of together) this.bots[t.address] = { pid: 0, key: "claude", cwd: t.cwd };
    }
    const dead = new Map();
    const recent = new Set();
    const seen = new Set();
    for (const t of ts) {
      if (t.state !== "live" || !spaceOf(t)) continue;
      seen.add(t.address);
      const bot = this.bots[t.address];
      // Working or waiting on you now, or its state changed (it finished, it started) a moment ago.
      if (t.program?.agent && (t.status === "working" || t.status === "blocked" || now - (t.status_ms ?? 0) < RECENT)) recent.add(spaceOf(t));
      if (t.program?.agent) {
        const fg = t.foreground?.pid ?? null;
        const next = { pid: t.pid, fg, argv: t.foreground?.argv ?? bot?.argv ?? null, key: t.program.key, cwd: t.cwd, sid: bot && bot.fg === fg ? bot.sid ?? null : null };
        this.bots[t.address] = next;
        delete this.reviving[t.address];
        // Claude Code writes each running session's id by pid: read now and then (it changes on /clear).
        if (next.key === "claude" && fg && !t.address.includes("/") && now - (this.asked[t.address] ?? 0) > 30000) {
          this.asked[t.address] = now;
          cx.spawn(async () => {
            try {
              const sid = JSON.parse(await readTextFile(`${home()}/.claude/sessions/${fg}.json`) ?? "null")?.sessionId;
              const cur = this.bots[t.address];
              if (sid && cur?.fg === fg && cur.sid !== sid) {
                cur.sid = sid;
                localStorage.setItem("bots", JSON.stringify(this.bots));
              }
            } catch {}
          });
        }
      } else if (bot && t.program?.shell) {
        if (bot.pid === t.pid) delete this.bots[t.address];
        else if (now - (this.reviving[t.address] ?? 0) > 20000) {
          const space = spaceOf(t);
          dead.set(space, [...(dead.get(space) ?? []), t.address]);
        }
      }
    }
    // Closed terminals. An away machine's just aren't listed now.
    for (const a of Object.keys(this.bots)) if (!seen.has(a) && !a.includes("/")) delete this.bots[a];
    if (JSON.stringify(this.bots) !== before) localStorage.setItem("bots", JSON.stringify(this.bots));
    const was = JSON.stringify([[...this.dead], [...this.recent].sort()]);
    this.dead = dead;
    this.recent = recent;
    if (JSON.stringify([[...dead], [...recent].sort()]) !== was) cx.notify();
  }

  // Types each lost bot's command into its shell.
  revive(addresses, cx) {
    const ts = terminals();
    const now = Date.now();
    for (const a of addresses) {
      const bot = this.bots?.[a], t = ts.find((k) => k.address === a);
      if (!bot || !t?.program?.shell) continue;
      const alone = !ts.some((k) => k.address !== a && k.state === "live" && k.cwd === t.cwd && (k.program?.agent || this.bots[k.address]));
      this.reviving[a] = now;
      hc(["send", a, reviveCommand(bot, alone)]).catch(() => {});
    }
    for (const [space, list] of this.dead) this.dead.set(space, list.filter((a) => !addresses.includes(a)));
    cx.notify();
  }

  // Finds each project's icon when what it depends on changes: its `icon`, or its spaces' folders.
  projectIcons(cx) {
    const sp = spaces();
    if (!sp.length) return;
    const ps = panes();
    for (const p of projects()) {
      const folders = p.spaces.map((id) => sp.find((s) => s.id === id)).filter((s) => s && !s.machine).map((s) => place(s, ps)).filter(Boolean);
      const key = JSON.stringify(p.icon ? [p.icon] : ["auto2", ...folders]);
      if (this.icons[p.id]?.key === key || this.iconBusy.has(p.id)) continue;
      this.iconBusy.add(p.id);
      cx.spawn(async (cx) => {
        let file = null;
        try {
          let src = null;
          if (isPath(p.icon)) src = p.icon.replace(/^~(?=\/)/, home());
          else if (!p.icon) {
            // The best one across its spaces: a real favicon in a later space beats a logo in the first.
            let best = Infinity;
            for (const folder of [...new Set(folders)]) {
              const r = await exec("sh", ["-c", FIND_ICONS], { cwd: folder });
              const found = r.stdout.split("\n").filter(Boolean).sort((a, b) => iconRank(a) - iconRank(b))[0];
              const rank = found ? Math.floor(iconRank(found) / 1000) : Infinity;
              if (rank < best) { best = rank; src = `${folder}/${found}`; }
            }
          }
          const ext = src && /\.(svg|png|jpe?g|webp|gif)$/i.exec(src)?.[1].toLowerCase();
          if (ext) {
            const to = `${ICONS}/${p.id}-${Date.now().toString(36)}.${ext}`;
            const r = await exec("sh", ["-c", 'mkdir -p "$1" && rm -f "$1/$2"-* && cp "$3" "$4" && case "$4" in *.svg) ;; *) sips -Z 64 "$4" >/dev/null 2>&1 || true ;; esac', "sh", `${appHome()}/${ICONS}`, p.id, src, `${appHome()}/${to}`]);
            if (r.code === 0) file = to;
          }
        } catch {}
        this.icons[p.id] = { key, file };
        this.iconBusy.delete(p.id);
        const live = new Set(projects().map((k) => k.id));
        for (const id of Object.keys(this.icons)) if (!live.has(id)) delete this.icons[id];
        localStorage.setItem("project.icons", JSON.stringify(this.icons));
        cx.notify();
      });
    }
  }

  // The name dialog's Save: a new project (then its spaces), or a new name.
  nameProject() {
    const pj = props().project;
    const name = this.text.trim();
    closeOverlay(props().overlay);
    if (!name) return;
    const icon = this.iconText.trim();
    if (pj.id) { saveProjects(projects().map((p) => (p.id === pj.id ? { ...p, name, icon } : p))); return; }
    const id = `pj${Date.now().toString(36)}`;
    saveProjects([...projects(), { id, name, icon, spaces: pj.add ? [pj.add] : [] }]);
    projectDialog({ mode: "spaces", id, heads: pj.heads ?? [] });
  }

  projectOverlay(t) {
    const pj = props().project;
    const close = () => closeOverlay(props().overlay);
    const button = (id, text, primary, action) => h_flex().id(id).h(32).px(14).items_center().rounded(8)
      .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium().cursor_pointer()
      .hover((s) => s.opacity(0.88)).on_click(action).child(text);
    const title = (text) => h_flex().items_center().child(div().flex_1().truncate().text_size(15).font_semibold().child(text))
      .child(div().text_size(11).text_color(t.dim).child("Esc"));
    if (pj.mode === "name") {
      return v_flex().id("project-name").track_focus(this.handle)
        .on_key_down((e, cx) => { if (e.key === "escape") { close(); cx.stop_propagation(); } })
        .w_full().min_h(0).p(18).bg(t.popover).text_color(t.foreground)
        .child(title(pj.id ? "Rename project" : "New project"))
        .child(div().pt(16).pb(7).text_size(11.5).text_color(t.dim).child("Name"))
        .child(Input.new(this.input).h(36).px(10).rounded(9).border_1().border_color(t.accent).bg(t.background).text_size(12.8).text_color(t.foreground))
        .when(!pj.id, (el) => el.child(div().pt(6).text_size(11.5).text_color(t.dim).child("A project groups spaces, with their worktrees. You pick its spaces next.")))
        .child(div().pt(14).pb(7).text_size(11.5).text_color(t.dim).child("Icon"))
        .child(Input.new(this.iconInput).h(36).px(10).rounded(9).border_1().border_color(t.input).bg(t.background).text_size(12.8).text_color(t.foreground))
        .child(div().pt(6).text_size(11.5).text_color(t.dim).child("Empty: the favicon found in its spaces' repos. Or an emoji, or an image file's path (svg, png)."))
        .child(h_flex().pt(20).gap(8).justify_end()
          .child(button("pj-cancel", "Cancel", false, close))
          .child(button("pj-save", pj.id ? "Save" : "Next", true, () => this.nameProject())));
    }
    const all = projects();
    const p = all.find((k) => k.id === pj.id);
    if (!p) return div();
    const item = (id, text, action) => h_flex().id(id).h(30).px(8).rounded(7).items_center().text_size(12.8).cursor_pointer()
      .hover((s) => s.bg(t.hover)).on_click(action).child(text);
    return v_flex().id("project-spaces").w_full().min_h(0).p(18).bg(t.popover).text_color(t.foreground)
      .child(title(p.name))
      .child(div().pt(14).pb(6).text_size(11.5).text_color(t.dim).child("Spaces in this project"))
      .child(v_flex().id("pj-list").max_h(300).min_h(0).overflow_y_scroll()
        .children((pj.heads ?? []).map((h) => {
          const inside = p.spaces.includes(h.id);
          const other = inside ? null : all.find((k) => k.spaces.includes(h.id));
          return h_flex().id(`pj-space-${h.id}`).h(30).flex_none().px(8).gap(9).rounded(7).items_center().text_size(12.8).cursor_pointer()
            .hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => { assign(h.id, inside ? null : p.id); cx.notify(); })
            .child(h_flex().size(15).flex_none().rounded(4).border_1().border_color(inside ? t.solid : t.input).bg(inside ? t.solid : t.background).items_center().justify_center()
              .when(inside, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(11).text_color(t.solid_foreground))))
            .child(div().flex_1().min_w(0).truncate().child(h.name))
            .when(Boolean(other), (el) => el.child(div().flex_none().max_w(110).truncate().text_size(11).text_color(t.dim).child(`in ${other.name}`)));
        })))
      .child(h_flex().pt(16).gap(8).items_center()
        .child(item("pj-rename", "Rename", () => { close(); projectDialog({ mode: "name", id: p.id }); }))
        .child(item("pj-delete", "Delete project", () => { close(); saveProjects(projects().filter((k) => k.id !== p.id)); }).text_color(t.blocked).tooltip("Its spaces stay, ungrouped"))
        .child(div().flex_1())
        .child(button("pj-done", "Done", true, close)));
  }

  // Forgets lost bots that aren't wanted back: their shells stay as they are.
  dismiss(addresses, cx) {
    for (const a of addresses) delete this.bots[a];
    localStorage.setItem("bots", JSON.stringify(this.bots));
    for (const [space, list] of this.dead) this.dead.set(space, list.filter((a) => !addresses.includes(a)));
    cx.notify();
  }

  checkNew(cx) {
    const now = Date.now();
    const sp = spaces();
    for (const s of sp) if (!this.shown.has(s.id)) this.born[s.id] ??= now;
    const due = this.due(now, sp, panes());
    if (due.size) this.refreshGit(due, cx);
    if (sp.some((s) => !this.shown.has(s.id)) || this.orderingDue(now)) cx.notify();
  }

  // Places whose git could have changed: new ones (a new space, a cd), where a
  // command or an agent's turn just ended (a checkout, a commit, edits), those on
  // a machine that is back, and repos in view whose fallback is due.
  due(now, sp, ps) {
    // Moved there: what it knew of that place may be old.
    const at = {};
    for (const s of sp) at[s.id] = where(s, ps);
    const keys = new Set(Object.values(at).filter((k) => JSON.parse(k)[1]));
    for (const k of Object.keys(this.git)) if (!keys.has(k)) {
      delete this.git[k];
      delete this.checked[k];
      this.unsure.delete(k);
    }
    const repos = new Set(Object.values(this.git).filter(Boolean).map((g) => g.repo));
    for (const [repo, pending] of this.watching) if (!repos.has(JSON.stringify([null, repo]))) {
      this.watching.delete(repo);
      pending.cancel();
    }
    const due = new Set([...keys].filter((k) => !(k in this.git)));
    for (const [id, k] of Object.entries(at)) if (this.at[id] && this.at[id] !== k && keys.has(k)) due.add(k);
    this.at = at;
    const spaceOf = {};
    for (const s of sp) for (const t of s.tabs ?? []) spaceOf[t.id] = s;
    const busy = {};
    for (const p of ps) {
      if (!p.terminal || !spaceOf[p.tab]) continue;
      busy[p.pane] = p.status === "working" || !(p.program?.shell || p.program?.agent);
      if (this.busy[p.pane] && !busy[p.pane]) this.sameRepo(at[spaceOf[p.tab].id], keys).forEach((k) => due.add(k));
    }
    this.busy = busy;
    for (const m of machines()) {
      const ready = m.layout === "ready";
      if (ready && this.ready[m.name] === false) for (const k of keys) if (JSON.parse(k)[0] === m.name) due.add(k);
      this.ready[m.name] = ready;
    }
    if (window().active) {
      for (const k of keys) {
        const asks = this.git[k] || this.unsure.has(k);
        if (asks && !this.folded.has(JSON.parse(k)[0]) && now - (this.checked[k] ?? 0) > FALLBACK) due.add(k);
      }
    }
    return due;
  }

  // `key` and the other places in its repo (a commit there moves their ahead/behind).
  sameRepo(key, keys) {
    const repo = this.git[key]?.repo;
    return [key, ...(repo ? [...keys].filter((k) => this.git[k]?.repo === repo) : [])];
  }

  refreshMachines(cx) {
    cx.spawn(async cx => {
      try { const r = await hc(["machine", "ls", "--json"]); if (r.code === 0) this.machines = (JSON.parse(r.stdout).machines ?? []).filter((m) => !m.temporary); } catch {}
      cx.notify();
    });
  }

  rebuilt(machine) {
    return machine?.state === "unreachable" && /^a different core answers there \("[^"]+"\)$/.test(machine.why ?? "");
  }

  reconnect(machine, cx) {
    const name = machine.name;
    if (this.reconnecting[name]?.busy) return;
    const state = this.reconnecting[name] ??= { machine, removed: false };
    state.busy = true;
    state.error = null;
    localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
    cx.notify();
    cx.spawn(async cx => {
      try {
        const ask = async args => {
          const r = await hc([...args, "--json"]);
          if (r.code !== 0) {
            let error;
            try { error = JSON.parse(r.stdout || r.stderr).error?.message; } catch {}
            throw new Error(error || r.stderr || r.stdout || "Couldn't connect.");
          }
        };
        if (!state.removed) {
          await ask(["machine", "rm", name]);
          state.removed = true;
          localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
        }
        const args = ["machine", "add"];
        if (machine.via) args.push("--via", machine.target);
        else args.push(machine.target);
        args.push("--name", name);
        if (machine.session) args.push("--session", machine.session);
        if (machine.temporary) args.push("--temp");
        await ask(args);
        this.folded.delete(name);
        localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
        delete this.reconnecting[name];
      } catch (e) {
        state.error = String(e.message ?? e);
        state.busy = false;
      }
      localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
      this.refreshMachines(cx);
      cx.notify();
    });
  }

  // One look at a time, each place once however often it was asked for meanwhile.
  refreshGit(keys, cx) {
    for (const k of keys) this.pending.add(k);
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      while (this.pending.size) {
        const keys = [...this.pending];
        this.pending.clear();
        let next = 0;
        await Promise.all(Array.from({ length: Math.min(AT_ONCE, keys.length) }, async () => {
          while (next < keys.length) await this.check(keys[next++], cx);
        }));
      }
      this.refreshing = false;
      cx.notify();
    });
  }

  // One place's git: branch, ahead/behind, its repo.
  async check(key, cx) {
    const [on, cwd] = JSON.parse(key);
    this.checked[key] = Date.now();
    this.unsure.delete(key);
    try {
      // Ref-only reads avoid scanning the worktree or waking its index watch.
      // Two reads: a folder name may itself contain a newline.
      const [r, common] = await both(
        exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel"], { cwd, on }),
        exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on }),
      );
      if (r.code !== 0 || common.code !== 0) {
        // Only git's own "no" is remembered as no repo; anything else is asked again.
        if (!/not a git repository/i.test(r.code !== 0 ? r.stderr : common.stderr)) {
          this.unsure.add(key);
          this.git[key] ??= null;
        } else this.git[key] = null;
        return;
      }
      // The repo's own .git folder names it; a worktree's top differs from it.
      const top = r.stdout.replace(/\n$/, ""), repo = common.stdout.replace(/\n$/, "");
      const [branch, counts] = await both(
        exec("git", ["symbolic-ref", "-q", "HEAD"], { cwd, on }),
        exec("git", ["rev-list", "--left-right", "--count", "HEAD...@{upstream}"], { cwd, on }),
      );
      const name = repoName(repo);
      const [ahead, behind] = counts.code === 0 ? counts.stdout.trim().split(/\s+/).map(Number) : [0, 0];
      const info = { name, branch: branch.code === 0 ? branch.stdout.trim().replace(/^refs\/heads\//, "") : "(detached)", ahead, behind, repo: JSON.stringify([on, repo]), linked: repo !== `${top}/.git` };
      this.git[key] = info;
      if (!on) this.watch(repo, cx);
    } catch {
      // Couldn't ask (the machine is away): keep what it showed, look again later.
      this.git[key] ??= null;
      this.unsure.add(key);
    }
  }

  watch(repo, cx) {
    if (this.watching.has(repo)) return;
    const pending = watchFolder(repo);
    this.watching.set(repo, pending);
    cx.spawn(async (cx) => {
      let current = pending;
      try {
        for (;;) {
          await current;
          if (this.watching.get(repo) !== current) return;
          const mine = JSON.stringify([null, repo]);
          const keys = Object.keys(this.git).filter((k) => this.git[k]?.repo === mine);
          if (!keys.length) break;
          this.refreshGit(keys, cx);
          current = watchFolder(repo);
          this.watching.set(repo, current);
        }
      } catch {}
      if (this.watching.get(repo) === current) this.watching.delete(repo);
    });
  }

  menu(w) {
    // A popup is as tall as its items; height is only the most.
    openOverlay({ mod: "menu", kind: "popup", width: 200, height: 260, props: { tab: "space", target: { id: w.id } } });
  }

  orderingDue(now) {
    return this.ordering && now - this.ordering.at >= 1000
      && this.ordering.machines.every(name => machines().some(m => m.name === name && m.layout === "ready"));
  }

  // Spaces in order, each worktree space moved under its main checkout's.
  ordered() {
    const sp = spaces(), ps = panes();
    const ready = (w) => this.shown.has(w.id) || where(w, ps) in this.git || Date.now() - (this.born[w.id] ??= Date.now()) > 1500;
    for (const w of sp) if (!this.shown.has(w.id) && ready(w)) this.shown.add(w.id);
    const list = sp.map((w, i) => ({ w, i, g: this.git[where(w, ps)] ?? null }));
    const mains = new Set(list.filter((r) => r.g && !r.g.linked).map((r) => r.g.repo));
    const nested = (r) => r.g?.linked && mains.has(r.g.repo);
    const out = [];
    const placed = new Set(); // repos whose worktrees are listed (under the first of its spaces)
    for (const r of list) {
      if (nested(r)) continue;
      const head = { ...r, tree: null, kids: 0, group: [r.w.id] };
      out.push(head);
      if (!r.g || r.g.linked || placed.has(r.g.repo)) continue;
      placed.add(r.g.repo);
      const kids = list.filter((k) => nested(k) && k.g.repo === r.g.repo);
      head.kids = kids.length;
      head.group.push(...kids.map((k) => k.w.id));
      kids.forEach((k, n) => out.push({ ...k, tree: n === kids.length - 1 ? "└─" : "├─" }));
    }
    // A project's spaces sit together, where its first one is, each with its worktrees.
    const of = new Map();
    for (const p of projects()) for (const id of p.spaces) if (!of.has(id)) of.set(id, p.id);
    const blocks = [];
    for (const r of out) r.tree ? blocks.at(-1).push(r) : blocks.push([r]);
    const side = (b) => JSON.stringify([of.get(b[0].w.id) ?? null, b[0].w.machine ?? null]);
    const done = new Set();
    out.length = 0;
    for (const b of blocks) {
      const p = of.get(b[0].w.id);
      if (!p) { out.push(...b); continue; }
      if (done.has(side(b))) continue;
      done.add(side(b));
      for (const k of blocks) if (side(k) === side(b)) out.push(...k.map((r) => ({ ...r, project: p })));
    }
    this.heads = new Map(blocks.flatMap((b) => b[0].group.map((id) => [id, b[0].w.id])));
    if (this.wanted) {
      const at = new Map(this.wanted.ids.map((id, n) => [id, n]));
      // Spaces came or went, or Herdr never took the order: go by what it has.
      if (Date.now() - this.wanted.at > 10000 || at.size !== out.length || !out.every((r) => at.has(r.w.id))) this.wanted = null;
      else out.sort((x, y) => at.get(x.w.id) - at.get(y.w.id));
    }
    this.full = out.map((r) => ({ id: r.w.id, key: this.groupOf(r), machine: r.w.machine ?? null }));
    this.headList = blocks.map((b) => ({ id: b[0].w.id, name: b[0].w.name }));
    // Simulate the batch so later indexes include earlier moves. An attempted
    // write can lose a sync conflict: allow the echo to settle before retrying.
    const order = sp.map(w => w.id);
    const target = out.map(r => r.w.id);
    const key = JSON.stringify([order, target, machines()]);
    if (order.every((id, i) => id === target[i])) {
      this.ordering = null;
      this.wanted = null;
    } else if (this.ordering?.key !== key || this.orderingDue(Date.now())) {
      const moved = new Set();
      this.ordering = { key, at: Date.now(), machines: [] };
      for (let i = 0; i < out.length; i++) {
        const from = order.indexOf(out[i].w.id);
        if (from === i) continue;
        run("space.move", { id: out[i].w.id, index: i + 1 });
        moved.add(out[i].w.machine ?? null);
        order.splice(i, 0, order.splice(from, 1)[0]);
      }
      this.ordering.machines = [...moved];
    }
    this.repos = [...placed].filter((repo) => out.some((r) => r.tree && r.g.repo === repo));
    // A folded repo's worktrees hide, except the one you are in and those with a bot busy lately.
    return out.filter(r => this.shown.has(r.w.id) && !(r.tree && this.shut.has(r.g.repo) && !r.w.active && !this.recent.has(r.w.id)));
  }

  // What a row moves with when projects are dragged: its project, else its top space.
  groupOf(r) {
    if (r.rule) return null;
    const p = r.head?.id ?? r.project;
    return p ? `project:${p}` : this.heads.get(r.w.id) ?? r.w.id;
  }

  // A project is being dragged over group `key`. True when one is.
  dragProject(e, key, cx) {
    if (!this.grab) return false;
    // Let go outside the list: no mouse up came.
    if (e.pressed_button !== "left") { this.grab = null; this.over = null; cx.notify(); return true; }
    if (key !== this.grab.key) this.grab.moved = true;
    if (this.over !== key) { this.over = key; cx.notify(); }
    return true;
  }

  // Ends a project's drag, moving it to where the line is. True when there was one.
  dropProject(cx) {
    const grab = this.grab, to = this.over;
    if (!grab) return false;
    this.grab = null;
    this.over = null;
    cx.notify();
    if (!to || to === grab.key) return true;
    const filled = (key) => this.full.some((r) => r.key === key);
    if (filled(grab.key)) {
      const ids = moveGroup(this.full, grab.key, to, !filled(to));
      this.wanted = { ids, at: Date.now() }; // ordered() shows it and moves the spaces
    } else if (!filled(to)) {
      // Two empty projects: no spaces to go by, only the projects' own order.
      const list = [...projects()];
      const at = (key) => list.findIndex((p) => `project:${p.id}` === key);
      const a = at(grab.key), b = at(to);
      if (a !== -1 && b !== -1) { list.splice(b, 0, list.splice(a, 1)[0]); saveProjects(list); }
    }
    return true;
  }

  // Marks the row that shows where the dragged project would land.
  markDrop(items) {
    if (!this.grab || !this.over || this.over === this.grab.key) return items;
    const keys = items.map((r) => this.groupOf(r));
    const from = keys.indexOf(this.grab.key), to = keys.indexOf(this.over);
    const filled = (key) => this.full.some((r) => r.key === key);
    if (from === -1 || to === -1 || (!filled(this.grab.key) && filled(this.over))) return items;
    const up = to < from;
    // Dropped on an empty project, one with spaces lands below all the empty ones.
    const at = !filled(this.over) && filled(this.grab.key) ? keys.findLastIndex((k) => k && !filled(k)) : up ? to : keys.lastIndexOf(this.over);
    const edge = up && filled(this.over) === filled(this.grab.key) ? "top" : "bottom";
    return items.map((r, n) => (n === at ? { ...r, mark: edge } : r));
  }

  fold(repos, shut, cx) {
    for (const repo of repos) shut ? this.shut.add(repo) : this.shut.delete(repo);
    // Forget repos that no longer have worktrees listed.
    for (const repo of [...this.shut]) if (!this.repos.includes(repo)) this.shut.delete(repo);
    localStorage.setItem("worktrees.folded", JSON.stringify([...this.shut]));
    cx.notify();
  }

  // The rows, under a header per machine once one isn't this computer.
  grouped(t, collapsed) {
    const rows = this.ordered();
    // A line between projects, and between a project and the loose spaces around it.
    const rule = () => div().h(1).flex_none().mx(8).my(7).bg(t.foreground + "38");
    const draw = (r) => (r.rule ? rule() : r.head ? this.projectRow(r, t) : collapsed ? this.compact(r, t) : this.row(r, t));
    // A header before each project's rows; a folded one keeps only the space you are in
    // and the spaces or worktrees with a bot busy lately.
    // Projects with nothing listed anywhere head this computer's rows, to be filled.
    const projected = (mine, m) => {
      if (collapsed) return mine;
      const all = projects();
      const items = all.filter((p) => m === null && !rows.some((r) => r.project === p.id))
        .flatMap((p, n) => [...(n ? [{ rule: true }] : []), { head: p, members: [] }]);
      const seen = new Set();
      let last = items.length ? "empty" : null; // the project the row above belongs to
      for (const r of mine) {
        const p = r.project && all.find((k) => k.id === r.project);
        if (p && !seen.has(p.id)) {
          seen.add(p.id);
          if (items.length) items.push({ rule: true });
          items.push({ head: p, members: mine.filter((k) => k.project === p.id) });
        } else if (!p && last) items.push({ rule: true });
        last = p ? p.id : null;
        if (!p?.shut || r.w.active || this.recent.has(r.w.id)) items.push(r);
      }
      return this.markDrop(items);
    };
    // Where the active space's row lands among the children this returns: the list scrolls by its direct
    // children, and machine headers, login notes and loading rows count too.
    this.activeAt = -1;
    let before = 0;
    const remote = [...new Set([...rows.map(r => r.w.machine).filter(Boolean), ...this.machines.map(m => m.name), ...Object.keys(this.reconnecting)])].sort();
    const loading = m => {
      const layout = machines().find(k => k.name === m)?.layout;
      return layout === "loading" || (!layout && this.machines.some(k => k.name === m && k.state === "connected"))
        || spaces().some(s => (s.machine ?? null) === m && !this.shown.has(s.id));
    };
    const loadingRow = m => h_flex().id(`machine-loading-${m ?? "local"}`).h(28).flex_none().px(collapsed ? 0 : 8).items_center().when(collapsed, el => el.justify_center()).text_size(12).text_color(t.dim).child(collapsed ? "…" : "Loading…");
    if (!remote.length) {
      if (loading(null) && !rows.length) return [loadingRow(null)];
      const items = projected(rows, null);
      this.activeAt = items.findIndex(r => r.w?.active);
      return items.map(draw);
    }
    const machineNames = [null, ...remote];
    return machineNames.flatMap((m) => {
      const mine = projected(rows.filter((r) => (r.w.machine ?? null) === m), m);
      const repair = this.reconnecting[m];
      const machine = this.machines.find(k => k.name === m) ?? repair?.machine;
      const connected = !m || machine?.state === "connected";
      const rebuilt = this.rebuilt(machine) || !!repair;
      const login = machine?.state === "needs_login" ? `hc machine login ${m}` : null;
      const folded = this.folded.has(m);
      const icon = svg(`mods/workspace-chrome/${m ? "server" : "monitor"}.svg`).size(13).flex_none();
      const badge = div().absolute().right(-3).bottom(-2).size(6).rounded(3).border_1().border_color(t.chrome).bg(connected ? t.ansi2 : t.dim);
      const head = h_flex().id(`machine-${m ?? "local"}`).h(26).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().text_size(11).text_color(t.dim)
        .when(collapsed, el => el.mt(4).w(RAIL_CELL).justify_center().rounded(6).tooltip(login ? `${m} needs a login: run ${login}. Click for Copy.` : m ? `${m} · ${connected ? "connected" : (machine?.state ?? "asleep").replace(/_/g, " ")}` : "This computer"))
        .cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => {
          if (collapsed && login) { run("app.settings", { section: "machines" }); return; }
          folded ? this.folded.delete(m) : this.folded.add(m);
          localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
          cx.notify();
        })
        .when(machine?.keeps_running_after_logout === false, el => el.child(div().id(`machine-logout-${m}`)
          .flex_none().text_color(t.blocked).tooltip("Agents stop when you disconnect. Click for the fix.")
          .on_click((_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "machine-add", kind: "dialog", width: 560 }); }).child("⚠")))
        .when(!collapsed, el => el.child(icon))
        .when(collapsed, el => el.child(div().relative().flex_none().child(icon).when(Boolean(m), el => el.child(badge))))
        .when(!collapsed, el => el.child(div().flex_1().truncate().child(m ?? "This computer"))
          .when(!connected && !rebuilt && !login, el => el.child(div().flex_none().child((machine?.state ?? "asleep").replace(/_/g, " "))))
          .when(rebuilt, el => el.child(h_flex().flex_none().gap(3).items_center()
            .child(div().max_w(140).truncate().child(repair?.error || "rebuilt ·"))
            .child(div().id(`machine-connect-${m}`).text_color(repair?.error ? t.blocked : t.muted)
              .hover(s => s.text_color(t.foreground))
              .tooltip(repair?.error || "This machine was rebuilt or replaced. Click to connect to the new one.")
              .on_click((_e, cx) => { cx.stop_propagation(); this.reconnect(machine, cx); })
              .child(repair?.busy ? "Connecting…" : "Connect"))))
          .when(connected, el => el.child(div().id(`machine-add-${m ?? "local"}`).flex_none().px(4).rounded(4).hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => { cx.stop_propagation(); run("space.new", { machine: m ?? "" }); }).child("+")))
          .child(div().size(6).rounded(3).flex_none().bg(connected ? t.ansi2 : t.dim))
          .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11).flex_none()));
      const empty = h_flex().id(`machine-new-${m ?? "local"}`).h(28).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().rounded(7)
        .text_size(12).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => run("space.new", { machine: m ?? "" }))
        .when(collapsed, el => el.w(RAIL_CELL).rounded(6).justify_center().tooltip(`New space on ${m ?? "this computer"}`)
          .child(h_flex().size(18).rounded(5).border_1().border_color(t.dim).items_center().justify_center()
            .child(svg("mods/workspace-chrome/plus.svg").size(10))))
        .when(!collapsed, el => el.child(svg("mods/workspace-chrome/plus.svg").size(12)).child("New space there"));
      if (!collapsed && rebuilt) { before += 1; return [head]; }
      const cell = collapsed ? railCell : (el) => el;
      const guidance = !collapsed && login ? [v_flex().px(8).pb(6).gap(3).flex_none()
        .child(div().text_size(11).text_color(t.blocked).child("needs a login: run"))
        .child(h_flex().gap(5).items_center()
          .child(div().flex_1().min_w(0).truncate().tooltip(login).text_size(11).text_color(t.muted).child(login))
          .child(div().id(`machine-login-copy-${m}`).flex_none().px(5).py(2).rounded(4)
            .text_size(11).text_color(t.foreground).bg(t.raised).cursor_pointer().hover(s => s.bg(t.hover))
            .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(login); this.copiedLogin = login; cx.notify(); })
            .child(this.copiedLogin === login ? "Copied" : "Copy")))] : [];
      const items = [cell(head), ...guidance, ...(folded ? [] : mine.length ? mine.map(draw) : [loading(m) ? loadingRow(m) : cell(empty)])];
      const first = folded ? -1 : mine.findIndex(r => r.w?.active);
      if (first >= 0) this.activeAt = before + 1 + guidance.length + first;
      before += items.length;
      return items;
    });
  }

  // Only what's unusual, after the name: "herdr \u00b7 spike \u21912 \u21931". The repo or
  // branch goes when the name already says it (a worktree is named after its branch),
  // and master/main go: nearly every space is on one. When the row is full, it
  // and the name both start from their text's width and give way in proportion.
  gitTail(g, tree, name, t) {
    const raw = g.branch ?? "detached";
    const fullName = name.toLowerCase();
    const emoji = EMOJI.exec(name)?.[0];
    const label = emoji ? name.slice(emoji.length).trim().toLowerCase() : fullName;
    const same = (a) => {
      const text = a.toLowerCase();
      return text === fullName || text === label;
    };
    const branch = same(raw) || raw === "master" || raw === "main" ? "" : raw;
    const repo = tree || same(g.name) ? "" : g.name;
    const where = [repo, branch].filter(Boolean).join(" \u00b7 ");
    return h_flex()
      .flex_auto()
      .min_w(where ? SIDE_MIN : 0)
      .gap(5)
      .justify_end()
      .items_center()
      .text_size(11.5)
      .text_color(t.dim)
      .when(Boolean(where), (el) => el.child(div().min_w(0).truncate().child(where)))
      .when(g.ahead > 0, (el) => el.child(div().flex_none().text_color(t.ansi2).child(`\u2191${g.ahead}`)))
      .when(g.behind > 0, (el) => el.child(div().flex_none().text_color(t.ansi1).child(`\u2193${g.behind}`)));
  }

  // The revive button: a count of lost bots, one click types each one's command.
  reviveButton(id, lost, t) {
    return h_flex().id(id).flex_none().gap(3).px(4).h(20).rounded(4).items_center()
      .text_size(11).text_color(t.blocked).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(`Click: revive ${lost.length} bot${lost.length === 1 ? "" : "s"} that stopped (resumes ${lost.length === 1 ? "its" : "their"} last conversation). Right-click: dismiss.`)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.dismiss(lost, cx); })
      .on_mouse_up("left", (_e, cx) => { cx.stop_propagation(); if (this.dropProject(cx)) return; this.pressed = null; this.over = null; this.revive(lost, cx); })
      .child(svg("mods/spaces-fold/revive.svg").size(11).flex_none())
      .child(String(lost.length));
  }

  // A project's header: click folds it, dragging moves it, right-click edits it, a space dropped on it joins it.
  projectRow({ head: p, members, mark }, t) {
    const tops = members.filter((r) => !r.tree);
    const lost = tops.flatMap((r) => r.group).flatMap((id) => this.dead.get(id) ?? []);
    const key = `project:${p.id}`;
    const edit = () => projectDialog({ mode: "spaces", id: p.id, heads: this.headList });
    // Its spaces' and their worktrees' most urgent state, said on the row while it is folded.
    const inside = new Set(tops.flatMap((r) => r.group));
    const URGENT = { blocked: 4, done: 3, working: 2 };
    const state = spaces().filter((s) => inside.has(s.id)).reduce((m, s) => ((URGENT[s.status] ?? 0) > (URGENT[m] ?? 0) ? s.status : m), null);
    const pic = this.icons[p.id]?.file;
    const emoji = p.icon && !isPath(p.icon) ? p.icon : null;
    // The row is the list's heading: taller than a space's, its name in bold, its icon where
    // a space's avatar is, the chevron at the right like a repo's.
    return h_flex().id(`project-${p.id}`).relative().h(32).flex_none().px(8).gap(9).items_center().rounded(8)
      .text_size(13).font_semibold().text_color(t.foreground).cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .when(this.pressed !== null && this.over === key, (el) => el.bg(t.selected))
      .when(this.grab?.key === key && this.grab.moved, (el) => el.opacity(0.5))
      .when(Boolean(mark), (el) => el.child(dropLine(mark, t)))
      .tooltip(tops.length ? "Click to fold. Drag to move. Right-click to rename it or pick its spaces. Drop a space here to add it." : "Empty. Right-click to pick its spaces, or drop a space here.")
      .on_mouse_down("left", () => { this.pressed = null; this.over = null; this.grab = { key, moved: false }; })
      .on_mouse_move((e, cx) => {
        if (this.dragProject(e, key, cx)) return;
        if (this.pressed !== null && this.over !== key) { this.over = key; cx.notify(); }
      })
      .on_mouse_up("left", (_e, cx) => {
        const click = this.grab?.key === key && !this.grab.moved;
        const from = this.pressed;
        if (!this.dropProject(cx)) this.over = null;
        this.pressed = null;
        const top = from === null ? null : this.heads.get(from);
        if (top) { this.wanted = null; assign(top, p.id); }
        else if (click) saveProjects(projects().map((k) => (k.id === p.id ? { ...k, shut: !p.shut } : k)));
        cx.stop_propagation();
        cx.notify();
      })
      .on_mouse_down("right", edit)
      .child(pic ? image(pic).size(18).flex_none().rounded(5)
        : h_flex().size(18).flex_none().rounded(5).bg(t.raised).border_1().border_color(t.border).items_center().justify_center()
          .child(emoji ? div().text_size(11).child(emoji) : svg("mods/workspace-chrome/folder.svg").size(11).text_color(t.muted)))
      .child(div().flex_1().min_w(0).truncate().child(p.name))
      .when(p.shut && state === "working", (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
      .when(p.shut && state === "done", (el) => el.child(div().size(7).mx(2).flex_none().rounded(4).bg(t.done)))
      .when(p.shut && state === "blocked", (el) => el.child(div().size(14).flex_none().rounded(4).bg(t.blocked + "26").text_size(10.5).font_bold().text_color(t.blocked).flex().items_center().justify_center().child("!")))
      .when(lost.length > 0, (el) => el.child(this.reviveButton(`project-revive-${p.id}`, lost, t)))
      .when(p.shut || !tops.length, (el) => el.child(div().flex_none().text_size(11).font_normal().text_color(t.dim).child(tops.length ? String(tops.length) : "empty")))
      .child(svg(`mods/workspace-chrome/chevron-${p.shut ? "right" : "down"}.svg`).size(11).flex_none().text_color(t.dim));
  }

  row({ w, i, g, tree, kids, group, project, mark }, t) {
    const lost = (group ?? []).flatMap((id) => this.dead.get(id) ?? []);
    const on = w.active;
    const fromIndex = this.pressed === null ? -1 : spaces().findIndex(s => s.id === this.pressed);
    const colors = shared("space.colors") ?? {};
    const color = colors[w.id] ?? "ansi6";
    const fill = color.startsWith("#") ? color : (MARK[color] ?? t[color]);
    return v_flex()
      .relative()
      .id(`space-${w.id}`)
      .px(8)
      .when(Boolean(project), (el) => el.pl(20))
      .h(rowHeight({ tree }))
      .flex_none()
      .justify_center()
      .rounded(8)
      .when(on, (el) => el.bg(t.selected))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .when(this.pressed === w.id && this.over !== w.id, (el) => el.opacity(0.5))
      .when(this.pressed !== null && this.over === w.id && this.pressed !== w.id, (el) => el.child(
        div().absolute().left(0).right(0).h(2).bg(t.accent)
          .when(fromIndex < i, line => line.bottom(0))
          .when(fromIndex > i, line => line.top(0)),
      ))
      .when(Boolean(mark), (el) => el.child(dropLine(mark, t)))
      .on_mouse_down("left", () => {
        this.grab = null;
        this.pressed = w.id;
        this.over = w.id;
      })
      .on_mouse_move((e, cx) => {
        if (this.dragProject(e, this.groupOf({ w, project }), cx)) return;
        const source = spaces().find(s => s.id === this.pressed);
        const over = source && (source.machine ?? null) === (w.machine ?? null) ? w.id : null;
        if (this.pressed !== null && this.over !== over) {
          this.over = over;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        if (this.dropProject(cx)) return;
        const from = this.pressed;
        const over = this.over;
        this.pressed = null;
        this.over = null;
        if (from !== null && over === w.id && from !== w.id) {
          this.wanted = null;
          const index = spaces().findIndex(s => s.id === w.id);
          if (index !== -1) run("space.move", { id: from, index: index + 1 });
          // Dropped among another project's spaces (or outside any): a top row joins that project.
          const to = projectOf(this.heads.get(w.id) ?? w.id);
          if (this.heads.get(from) === from && projectOf(from) !== to) assign(from, to);
        } else if (from === w.id) {
          run("space.select", { id: w.id });
          // Going to a space with folded worktrees shows them too; only the arrow hides them.
          if (kids > 0 && this.shut.has(g.repo)) this.fold([g.repo], false, cx);
        }
        cx.notify();
      })
      .on_mouse_down("right", () => this.menu(w))
      .child(
        h_flex()
          .gap(9)
          .items_center()
          .when(Boolean(tree), el => el.pl(22).child(svg("mods/workspace-chrome/branch.svg").size(13).flex_none().text_color(t.dim)))
          .when(!tree, el => el.child(h_flex().size(18).flex_none().rounded(5).bg(fill).items_center().justify_center().text_size(10.5).font_bold().text_color("#ffffff").child(spaceAvatar(w.name))))
          .child(div().flex_initial().min_w(SIDE_MIN).truncate().text_color(t.foreground).child(w.name))
          .child(g ? this.gitTail(g, tree, w.name, t) : div().flex_1())
          .when(lost.length > 0, (el) => el.child(this.reviveButton(`space-revive-${w.id}`, lost, t)))
          .when(kids > 0, (el) => {
            const shut = this.shut.has(g.repo);
            return el.child(h_flex().id(`space-fold-${w.id}`).flex_none().gap(3).ml(-4).px(3).h(20).rounded(4).items_center()
              .text_size(11).text_color(t.dim).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
              .tooltip(shut ? `Show ${kids} worktree${kids === 1 ? "" : "s"}` : "Hide worktrees")
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .on_mouse_up("left", (_e, cx) => { cx.stop_propagation(); if (this.dropProject(cx)) return; this.pressed = null; this.over = null; this.fold([g.repo], !shut, cx); })
              .when(shut, (el) => el.child(String(kids)))
              .child(svg(`mods/workspace-chrome/chevron-${shut ? "right" : "down"}.svg`).size(11).flex_none()));
          }),
      );
  }

  compact({ w, i }, t) {
    return railCell(h_flex()
      .id(`space-${w.id}`)
      .relative()
      .w(RAIL_CELL)
      .h(26)
      .rounded(6)
      .justify_center()
      .items_center()
      .when(w.active, (el) => el.bg(t.selected))
      .when(!w.active, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click(() => run("space.select", { id: w.id }))
      .child(div().text_color(w.active ? t.foreground : t.muted).child(String(i + 1)))
      .child(div().absolute().right(5).text_color(tone(t, w.status)).child(glyph(w.status))));
  }

  render() {
    const t = theme();
    if (props()?.project) return this.projectOverlay(t);
    const collapsed = narrow();
    const palette = ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1"];
    const sp = spaces();
    const ids = new Set(sp.map(p => p.id));
    const kept = Object.fromEntries(Object.entries(shared("space.colors") ?? {}).filter(([id]) => ids.has(id)));
    let changed = Object.keys(kept).length !== Object.keys(shared("space.colors") ?? {}).length;
    for (const p of sp) {
      if (kept[p.id] || p.name === "~") continue;
      const uses = c => Object.values(kept).filter(v => v === c).length;
      kept[p.id] = palette.reduce((best, c) => uses(c) < uses(best) ? c : best);
      changed = true;
    }
    if (changed) setShared("space.colors", kept);
    const list = this.grouped(t, collapsed);
    // Bring the active space into view when it, or its place in the list, changes; a row already in view stays put.
    const active = sp.find(p => p.active)?.id;
    if (active !== this.revealed || this.activeAt !== this.revealedAt) {
      this.revealed = active;
      this.revealedAt = this.activeAt;
      if (this.activeAt >= 0) this.scroll.scroll_to_item(this.activeAt);
    }
    return v_flex().size_full().min_h(0).bg(t.chrome).text_size(13)
      .child(h_flex().h(31).pl(16).pr(10).items_center().justify_between().text_size(11.5).text_color(t.dim)
        .when(collapsed, el => el.pl(0).pr(0).justify_center())
        .when(!collapsed, el => el.child("Spaces"))
        .when(!collapsed, el => el.child(div().flex_1()))
        .when(!collapsed && this.repos.length > 0, el => {
          const all = this.repos.every((repo) => this.shut.has(repo));
          return el.child(div().id("space-fold-all").size(26).flex_none().flex().items_center().justify_center().rounded(6)
            .hover(s => s.bg(t.hover).text_color(t.foreground))
            .tooltip(all ? "Show all worktrees" : "Hide all worktrees")
            .on_click((_e, cx) => this.fold(this.repos, !all, cx))
            .child(svg(`mods/workspace-chrome/chevron-${all ? "right" : "down"}.svg`).size(13)));
        })
        .when(!collapsed, el => el.child(div().id("project-new").size(26).flex_none().flex().items_center().justify_center().rounded(6)
          .hover(s => s.bg(t.hover).text_color(t.foreground))
          .tooltip("New project: a group of spaces")
          .on_click(() => projectDialog({ mode: "name", heads: this.headList }))
          .child(svg("mods/workspace-chrome/folder-plus.svg").size(14))))
        .child(div().id("space-new").size(26).flex_none().flex().items_center().justify_center().rounded(6).hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click(() => run("space.new")).child(svg("mods/workspace-chrome/plus.svg").size(14))))
      .child(v_flex().flex_1().min_h(0).px(collapsed ? 0 : 8).pb(14).overflow_y_scrollbar().mode("always").track_scroll(this.scroll)
        // A block above (another mod's) growing, or the window resizing, shrinks this list and can push the active space out.
        .on_size_change((_size, cx) => { if (this.activeAt >= 0) { this.scroll.scroll_to_item(this.activeAt); cx.notify(); } })
        // On a divider or below the rows, a dragged project still lands where the line is.
        .on_mouse_up("left", (_e, cx) => { this.dropProject(cx); this.pressed = null; cx.notify(); })
        .children(list));
  }
}

export const ADMIN_STYLES = `
:root {
  color-scheme: light;
  --bg: #fff;
  --side: #f1f4f4;
  --sub: #f7f9f9;
  --hover: #eff5f4;
  --line: #dfe5e6;
  --line-2: #c5cfd1;
  --ink: #1d282d;
  --muted: #56646b;
  --accent: #0f5f6b;
  --accent-soft: #d9ecec;
  --good: #1f7a4a;
  --warn: #8f5a00;
  --bad: #b3261e;
  --bad-soft: #fcebe9;
  --warn-soft: #fdf3dc;
  --mono: ui-monospace, "Cascadia Mono", Consolas, SFMono-Regular, Menlo, monospace;
}
* { box-sizing: border-box; }
::selection { background: var(--accent-soft); }
[hidden] { display: none !important; }
html { scrollbar-color: var(--line-2) transparent; }
body {
  background: var(--bg);
  color: var(--ink);
  display: grid;
  font: 13px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  grid-template-columns: 152px minmax(0, 1fr);
  margin: 0;
  min-height: 100vh;
}
body > main { min-width: 0; padding: 0 18px 28px; }
h1, h2, h3, p, ul, ol, dl, dd { margin: 0; }
h1 { font-size: 17px; font-weight: 650; letter-spacing: -.01em; line-height: 1.3; }
h2 { font-size: 13px; font-weight: 650; }
a { color: var(--accent); text-decoration: none; }
a:hover { text-decoration: underline; text-underline-offset: 2px; }
code, pre, .mono { font-family: var(--mono); font-size: 12px; }
.muted, small { color: var(--muted); font-size: 12px; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.ic { display: block; flex: none; }

/* Navigation */
.side { background: var(--side); border-right: 1px solid var(--line); display: flex; flex-direction: column; gap: 10px; height: 100vh; padding: 10px 8px; position: sticky; top: 0; }
.brand { align-items: center; color: var(--ink); display: flex; font-size: 14px; font-weight: 700; gap: 8px; padding: 3px 7px; }
.brand:hover { text-decoration: none; }
.side-links { display: grid; gap: 1px; }
.side-links a { align-items: center; border-radius: 5px; color: var(--muted); display: flex; font-weight: 500; gap: 8px; min-height: 28px; padding: 0 8px; }
.side-links a:hover { background: #e4eaea; color: var(--ink); text-decoration: none; }
.side-links a.active { background: var(--accent-soft); color: var(--accent); font-weight: 650; }
.side form { margin-top: auto; }

/* Title row */
.head { align-items: center; display: flex; flex-wrap: wrap; gap: 4px 12px; min-height: 46px; padding: 6px 0; }
.head-meta { align-items: center; color: var(--muted); display: flex; flex-wrap: wrap; font-size: 12px; gap: 2px 14px; }
.head-actions { align-items: center; display: flex; flex-wrap: wrap; gap: 6px; margin-left: auto; }
.bar { align-items: center; display: flex; flex-wrap: wrap; gap: 6px 10px; padding: 0 0 8px; }
.tabs { border-bottom: 1px solid var(--line); display: flex; gap: 2px; margin-bottom: 12px; overflow-x: auto; scrollbar-width: none; }
.tabs a { border-bottom: 2px solid transparent; color: var(--muted); font-weight: 500; padding: 5px 10px 6px; white-space: nowrap; }
.tabs a:hover { color: var(--ink); text-decoration: none; }
.tabs a.active { border-bottom-color: var(--accent); color: var(--ink); font-weight: 650; }
.crumb { color: var(--muted); font-weight: 500; }

/* Controls */
form { margin: 0; }
.btn {
  align-items: center; background: #fff; border: 1px solid var(--line-2); border-radius: 5px; color: var(--ink); cursor: pointer;
  display: inline-flex; font: inherit; font-size: 12px; font-weight: 550; gap: 5px; justify-content: center; min-height: 26px;
  padding: 0 9px; transition: background-color .15s, border-color .15s; white-space: nowrap;
}
.btn:hover { background: var(--hover); border-color: #9fb0b3; text-decoration: none; }
.btn:active { background: var(--accent-soft); }
.btn .ic { margin-left: -3px; }
.btn[aria-label] { min-width: 28px; padding: 0 5px; }
.btn[aria-label] .ic { margin: 0; }
.btn.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
.btn.primary:hover { background: #0b4c56; }
.btn.danger { border-color: #dfb0ac; color: var(--bad); }
.btn.danger:hover { background: var(--bad-soft); border-color: var(--bad); }
.btn.ghost { background: none; border-color: transparent; color: var(--muted); }
.btn.ghost:hover { background: #e4eaea; color: var(--ink); }
.btn:disabled { cursor: default; opacity: .5; }
.btn.busy { opacity: 1; }
.btn.busy::before { animation: spin .8s linear infinite; border: 1.5px solid currentColor; border-radius: 50%; border-right-color: transparent; content: ""; height: 10px; width: 10px; }
.btn.busy .ic { display: none; }
@keyframes spin { to { transform: rotate(1turn); } }
label { color: var(--muted); display: grid; font-size: 12px; font-weight: 550; gap: 3px; }
input, select, textarea { accent-color: var(--accent); background: #fff; border: 1px solid var(--line-2); border-radius: 5px; caret-color: var(--accent); color: var(--ink); font: inherit; font-size: 13px; font-weight: 400; min-height: 28px; padding: 3px 8px; width: 100%; }
input::placeholder, textarea::placeholder { color: #64727a; opacity: 1; }
input:focus-visible, select:focus-visible, textarea:focus-visible { border-color: var(--accent); outline: 2px solid var(--accent-soft); outline-offset: 0; }
textarea { font-family: var(--mono); font-size: 12px; line-height: 1.5; padding: 7px 9px; resize: vertical; }
input[type="checkbox"] { min-height: 0; width: auto; }
.check { align-items: center; display: flex; gap: 6px; }
.stack { display: grid; gap: 10px; }
.stack .btn { justify-self: start; }
.inline { align-items: end; display: flex; flex-wrap: wrap; gap: 6px; }
.inline > label:not(.check) { flex: 1 1 130px; }
.inline > .check { min-height: 28px; }
.inline .btn { min-height: 28px; }
.fields { align-items: start; display: grid; gap: 10px 14px; grid-template-columns: repeat(2, minmax(0, 1fr)); max-width: 860px; }
.fields .wide { grid-column: 1 / -1; }
section > h2 { margin-bottom: 5px; }
.hint { color: var(--muted); font-size: 12px; font-weight: 400; max-width: 72ch; }
.search { max-width: 210px; }
.chips { display: flex; flex-wrap: wrap; gap: 2px; }
.chips a, .chips button { background: none; border: 0; border-radius: 5px; color: var(--muted); cursor: pointer; font: inherit; font-size: 12px; font-weight: 550; min-height: 26px; padding: 4px 8px; }
.chips a:hover, .chips button:hover { background: var(--hover); color: var(--ink); text-decoration: none; }
.chips .active { background: var(--accent-soft); color: var(--accent); }

/* Status: a dot and a word, never colour alone */
.st { align-items: center; display: inline-flex; font-size: 12px; font-weight: 550; gap: 6px; white-space: nowrap; }
.st::before { background: currentColor; border-radius: 50%; content: ""; flex: none; height: 7px; width: 7px; }
.st.good { color: var(--good); }
.st.warn { color: var(--warn); }
.st.bad { color: var(--bad); }
.st.neutral { color: var(--muted); }
.st.neutral::before { background: none; border: 1.5px solid currentColor; }

/* Tables */
.scroll { overflow-x: auto; }
table { border-collapse: collapse; font-variant-numeric: tabular-nums; width: 100%; }
th { border-bottom: 1px solid var(--line-2); color: var(--muted); font-size: 12px; font-weight: 550; padding: 4px 8px; text-align: left; white-space: nowrap; }
td { border-bottom: 1px solid var(--line); height: 31px; padding: 2px 8px; vertical-align: middle; }
tbody tr:hover { background: var(--hover); }
th:first-child, td:first-child { padding-left: 6px; }
.num { text-align: right; white-space: nowrap; }
.tight { white-space: nowrap; width: 1%; }
.clip { max-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.strong { color: var(--ink); font-weight: 650; }
th[data-sort] { cursor: pointer; padding: 0; }
th[data-sort] button { background: none; border: 0; color: inherit; cursor: pointer; font: inherit; min-height: 26px; padding: 0 8px; width: 100%; text-align: inherit; }
th[data-sort] button:hover { color: var(--ink); }
th[aria-sort] button { color: var(--accent); }
th[aria-sort="ascending"] button::after { content: " \\2191"; }
th[aria-sort="descending"] button::after { content: " \\2193"; }
.acts { display: flex; gap: 4px; justify-content: flex-end; }
tr[data-state="stopped"] td:not(:last-child):not(:nth-child(2)) { opacity: .62; }
.visits { align-items: center; display: inline-flex; gap: 7px; }
.visits svg rect { fill: #7ba3a8; }
.wait { color: #93a0a5; }

/* Row menu (popover, so the table never clips it) */
.menu { background: #fff; border: 1px solid var(--line-2); border-radius: 7px; box-shadow: 0 8px 24px -6px rgba(29, 40, 45, .28); color: var(--ink); inset: auto; margin: 0; min-width: 190px; padding: 4px; position: fixed; }
.menu a, .menu .btn { background: none; border: 0; border-radius: 4px; color: var(--ink); display: flex; font-size: 13px; font-weight: 400; justify-content: flex-start; min-height: 26px; padding: 0 8px; align-items: center; width: 100%; }
.menu a:hover, .menu .btn:hover { background: var(--hover); text-decoration: none; }
.menu hr { border: 0; border-top: 1px solid var(--line); margin: 4px 0; }

/* Expandable log rows */
.rows { border-top: 1px solid var(--line-2); }
.row { border-bottom: 1px solid var(--line); }
.row > summary, .row > .line { align-items: center; display: grid; gap: 0 10px; grid-template-columns: 104px 76px 62px minmax(140px, 1fr) minmax(120px, 1fr) minmax(0, 2fr); list-style: none; min-height: 28px; padding: 2px 6px; }
.row > summary::-webkit-details-marker { display: none; }
.row > summary { cursor: pointer; }
.row > summary:hover, .row > .line:hover { background: var(--hover); }
.row[open] > summary { background: var(--hover); }
.row span, .row time, .row strong { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.row strong { font-weight: 550; }
.row pre { margin: 2px 6px 8px; max-height: 320px; }
.rows.short .row > summary, .rows.short .row > .line { grid-template-columns: 100px 58px minmax(0, 1fr) minmax(0, 1.4fr); }

pre.out { background: #1d282d; border-radius: 6px; color: #e8eeef; line-height: 1.5; margin: 0; overflow: auto; overflow-wrap: anywhere; padding: 10px 12px; scrollbar-color: #56646b transparent; white-space: pre-wrap; }
.fill { height: calc(100vh - 150px); min-height: 240px; }
textarea.fill { height: calc(100vh - 215px); }

/* Page sections */
.cols { align-items: start; display: grid; gap: 18px 24px; grid-template-columns: minmax(0, 1.7fr) minmax(280px, 1fr); }
.sec { margin-bottom: 20px; min-width: 0; }
.sec-head { align-items: center; display: flex; gap: 8px; justify-content: space-between; min-height: 28px; padding-bottom: 3px; }
.facts { border-top: 1px solid var(--line-2); display: grid; grid-template-columns: max-content minmax(0, 1fr); }
.facts dt, .facts dd { border-bottom: 1px solid var(--line); min-height: 27px; overflow-wrap: anywhere; padding: 4px 8px 4px 6px; }
.facts dt { color: var(--muted); font-size: 12px; padding-right: 14px; }
.empty { border: 1px dashed var(--line-2); border-radius: 6px; color: var(--muted); padding: 10px 12px; }
.note { background: var(--sub); border: 1px solid var(--line); border-radius: 6px; margin-bottom: 10px; padding: 6px 10px; }
.note.bad { background: var(--bad-soft); border-color: #ecc4c0; color: #8c1d17; }
.note.warn { background: var(--warn-soft); border-color: #ecd9a8; color: #704600; }
.note.good { background: #e8f4ed; border-color: #bfdfcc; color: #17613a; }
.note.row-note { align-items: center; display: flex; flex-wrap: wrap; gap: 8px; justify-content: space-between; }
.danger-zone { border-top: 1px solid var(--line); margin-top: 22px; max-width: 860px; padding-top: 12px; }
details.more > summary { color: var(--accent); cursor: pointer; font-size: 12px; font-weight: 550; padding: 5px 0; width: max-content; }
details.more[open] > summary { margin-bottom: 4px; }
.steps { color: var(--muted); display: grid; gap: 4px; max-width: 80ch; padding-left: 18px; }
.dns { align-items: center; display: flex; flex-wrap: wrap; gap: 4px 8px; }
.dns-status { font-size: 12px; overflow-wrap: anywhere; }
.dns-status.ok { color: var(--good); }
.dns-status.err { color: var(--bad); }
.dns details { flex: 1 1 100%; }
.secret { display: grid; gap: 5px; grid-template-columns: minmax(0, 1fr) auto; }
.masked { -webkit-text-security: disc; }

#toast { background: var(--ink); border-radius: 6px; bottom: 16px; box-shadow: 0 8px 24px -6px rgba(29, 40, 45, .4); color: #fff; left: 50%; max-width: min(620px, calc(100vw - 32px)); max-height: 45vh; overflow: auto; overflow-wrap: anywhere; padding: 8px 14px; position: fixed; transform: translateX(-50%); white-space: pre-wrap; z-index: 50; }
#toast.err { background: #8c1d17; }

/* Login */
body.login { background: var(--side); display: grid; grid-template-columns: 1fr; place-items: center; }
.login main { background: #fff; border: 1px solid var(--line); border-radius: 8px; padding: 20px 22px 22px; width: min(320px, calc(100vw - 32px)); }
.login h1 { align-items: center; display: flex; gap: 8px; margin-bottom: 14px; }
.login .btn { justify-self: stretch; min-height: 32px; }

@media (max-width: 1240px) { .c-lg { display: none; } }
@media (max-width: 1000px) { .c-md { display: none; } .cols { grid-template-columns: minmax(0, 1fr); } }
@media (max-width: 760px) {
  body { display: block; }
  body > main { padding: 0 12px 24px; }
  .side { align-items: center; border-bottom: 1px solid var(--line); border-right: 0; flex-direction: row; gap: 4px; height: auto; overflow-x: auto; padding: 5px 8px; scrollbar-width: none; z-index: 20; }
  .side form { margin: 0 0 0 auto; }
  .side-links { display: flex; }
  .side-links a { min-height: 34px; }
  .side-links .ic, .brand { display: none; }
  .c-sm { display: none; }
  .cols > *, .head > * { min-width: 0; }
  .head-meta, .scroll td:first-child, .kv dd { overflow-wrap: anywhere; }
  .head-actions { margin-left: 0; }
  .fields { grid-template-columns: minmax(0, 1fr); }
  .btn, .chips a, .chips button { min-height: 34px; }
  .btn[aria-label] { min-width: 34px; }
  input, select { font-size: 16px; min-height: 36px; }
  .row > summary, .row > .line, .rows.short .row > summary, .rows.short .row > .line { grid-template-columns: 96px 58px minmax(0, 1fr); padding: 5px 4px; }
  .row .r-cat, .row .r-detail { display: none; }
  .row .r-target { grid-column: 3; }
}
@media (prefers-reduced-motion: reduce) { * { animation-duration: 2s !important; transition: none !important; } }
`;

// Loaded after the monitoring page's own stylesheet: same data and markup,
// the admin's light surface and density.
export const MONITORING_STYLES = `
body.monitor-page .eyebrow, body.monitor-page .lede, .monitor-board::after { display: none; }
body.monitor-page h1 { font-size: 17px; letter-spacing: -.01em; line-height: 1.3; margin: 0; }
body.monitor-page .monitor-head { align-items: center; display: flex; flex-wrap: wrap; justify-content: space-between; margin: 0; min-height: 46px; }
body.monitor-page .monitor-live { background: none; border: 0; gap: 8px; padding: 0; }
.monitor-live > div { align-items: baseline; display: flex; gap: 6px; }
.monitor-live strong { font-weight: 550; }
.monitor-live .live-dot { height: 7px; width: 7px; }
body.monitor-page .monitor-btn { background: #fff; border: 1px solid var(--line-2); border-radius: 5px; color: var(--ink); font-size: 12px; font-weight: 550; min-height: 26px; padding: 0 9px; }
body.monitor-page .monitor-btn:hover { background: var(--hover); transform: none; }
body.monitor-page .monitor-popover { background: #fff; border: 1px solid var(--line-2); border-radius: 8px; box-shadow: 0 12px 36px -8px rgba(29, 40, 45, .35); inset: 0; padding: 14px 18px; }
.monitor-popover h3 { font-size: 13px; }
body.monitor-page .monitor-popover::backdrop { backdrop-filter: none; background: rgba(29, 40, 45, .25); }
body.monitor-page .monitor-board { background: none; border: 0; border-radius: 0; box-shadow: none; color: var(--ink); gap: 10px; padding: 0; }
body.monitor-page .glass { backdrop-filter: none; -webkit-backdrop-filter: none; background: #fff; border: 1px solid var(--line); border-radius: 6px; box-shadow: none; padding: 8px 12px 10px; transition: none; }
@starting-style { body.monitor-page .glass { opacity: 1; transform: none; } }
body.monitor-page .monitor-board h2 { font-size: 13px; font-weight: 650; letter-spacing: 0; margin: 0; }
body.monitor-page .panel-head { align-items: center; flex-wrap: wrap; gap: 4px 10px; margin-bottom: 6px; }
body.monitor-page .monitor-gauges { gap: 10px; grid-column: span 7; grid-template-columns: repeat(3, minmax(0, 1fr)); }
body.monitor-page .monitor-disks { gap: 0; grid-column: span 5; }
body.monitor-page .disk-head { display: none; }
body.monitor-page .monitor-disk-gauges { gap: 10px; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); }
body.monitor-page .gauge-card { align-items: center; column-gap: 12px; grid-template-columns: 58px minmax(0, 1fr); justify-items: start; text-align: left; }
body.monitor-page .gauge { width: 58px; }
body.monitor-page .gauge-ring { background: conic-gradient(var(--tone) calc(var(--p) * 1%), #e3e9ea 0); mask: radial-gradient(farthest-side, transparent calc(74% - 1px), #000 75%); -webkit-mask: radial-gradient(farthest-side, transparent calc(74% - 1px), #000 75%); }
body.monitor-page .gauge-center { position: static; }
body.monitor-page .gauge-center strong { font-size: 14px; letter-spacing: 0; }
body.monitor-page .gauge-center span { color: var(--ink); font-size: 13px; font-weight: 650; left: 70px; letter-spacing: 0; position: absolute; text-transform: none; top: 8px; white-space: nowrap; }
body.monitor-page .gauge-detail { align-self: end; color: var(--muted); font-size: 12px; margin: 0 0 9px; }
body.monitor-page .extra-metrics { gap: 1px !important; }
body.monitor-page .extra-metrics dt, body.monitor-page .extra-metrics small { color: var(--muted); font-size: 12px; font-weight: 400; letter-spacing: 0; text-transform: none; }
body.monitor-page .extra-metrics dd { font-weight: 550; }
body.monitor-page .extra-metrics dt { white-space: nowrap; }
body.monitor-page .mini-bar { background: #e3e9ea; height: 6px; width: 4.5rem; }
body.monitor-page .seg { background: var(--side); border-radius: 5px; padding: 2px; }
body.monitor-page .seg-btn, body.monitor-page .site-chip { border-radius: 4px; color: var(--muted); font-size: 12px; font-weight: 550; padding: 2px 7px; }
body.monitor-page .seg-btn.is-on { background: #fff; box-shadow: 0 1px 2px rgba(29, 40, 45, .18); color: var(--ink); }
body.monitor-page .chip-row { gap: 3px; margin-bottom: 6px; }
body.monitor-page .site-chip { border-color: transparent; opacity: .5; }
body.monitor-page .site-chip.is-on { background: none; border-color: transparent; box-shadow: none; color: var(--ink); opacity: 1; }
body.monitor-page .site-chip:hover { background: var(--hover); }
body.monitor-page .chart-wrap { min-height: 0; }
body.monitor-page .site-dot { flex: none; }
body.monitor-page .db-card .eyebrow, body.monitor-page .db-list-card .eyebrow { color: var(--ink); display: inline; font-size: 13px; font-weight: 650; letter-spacing: 0; margin: 0 2px 0 0; text-transform: none; }
body.monitor-page .db-card h2, body.monitor-page .db-list-card h2 { color: var(--muted); display: inline; font-weight: 500; }
body.monitor-page .hits-svg .axis { stroke: var(--line-2); }
body.monitor-page .hits-svg text { fill: var(--muted); }
body.monitor-page .chart-foot, body.monitor-page .chart-empty { color: var(--muted); font-size: 12px; margin-top: 2px; }
body.monitor-page .user-bars { gap: 3px; margin-top: 6px; }
body.monitor-page .user-bars li { grid-template-columns: 112px 1fr auto; }
body.monitor-page .user-label { font-size: 12px; font-weight: 500; }
body.monitor-page .user-track { background: #e9eeee; height: 7px; }
body.monitor-page .user-bars .is-zero { opacity: 1; }
body.monitor-page .user-bars .is-zero .user-label, body.monitor-page .user-bars .is-zero strong { color: var(--muted); }
body.monitor-page .user-bars .is-hot strong, body.monitor-page .user-bars .is-warm strong, body.monitor-page .user-bars .is-cool strong { color: var(--ink); }
body.monitor-page .monitor-table th { color: var(--muted); font-size: 12px; font-weight: 550; letter-spacing: 0; padding: 3px 8px; text-transform: none; }
body.monitor-page .monitor-table td { border-top: 0; height: 28px; padding: 2px 8px; }
body.monitor-page .monitor-table td:first-child small { color: var(--muted); display: inline; margin-left: 6px; }
body.monitor-page .monitor-table strong { font-weight: 550; }
body.monitor-page .monitor-table td:first-child { gap: 0; }
body.monitor-page .hot-num { color: var(--bad); font-weight: 650; }
body.monitor-page .status-pill { align-items: center; border: 0; color: var(--muted); display: inline-flex; font-size: 12px; font-weight: 550; gap: 6px; }
body.monitor-page .status-pill::before { background: currentColor; border-radius: 50%; content: ""; height: 7px; width: 7px; }
body.monitor-page .status-pill.good { color: var(--good); }
body.monitor-page .status-pill.warn { color: var(--warn); }
body.monitor-page .status-pill.bad { color: var(--bad); }
body.monitor-page .mix-card { align-items: center; column-gap: 16px; display: grid; grid-template-columns: 92px 1fr; }
body.monitor-page .mix-card .panel-head { grid-column: 1 / -1; }
body.monitor-page .mix-wrap { margin: 0; width: 92px; }
body.monitor-page .mix-hole strong { font-size: 15px; letter-spacing: 0; }
body.monitor-page .mix-hole span { color: var(--muted); font-size: 11px; font-weight: 400; letter-spacing: 0; text-transform: none; }
body.monitor-page .platform-list { display: grid; gap: 0; list-style: none; margin: 6px 0 0; padding: 0; }
body.monitor-page .platform-list li { background: none; border: 0; border-top: 1px solid var(--line); border-radius: 0; display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0 12px; padding: 3px 0; }
body.monitor-page .platform-list strong { font-weight: 550; }
body.monitor-page .platform-list small, body.monitor-page .muted { color: var(--muted); }
@media (max-width: 1100px) {
  body.monitor-page .monitor-gauges, body.monitor-page .monitor-disks, body.monitor-page .traffic-card, body.monitor-page .users-card, body.monitor-page .db-card, body.monitor-page .db-list-card { grid-column: 1 / -1; }
}
@media (max-width: 620px) {
  body.monitor-page .monitor-gauges, body.monitor-page .mix-card, body.monitor-page .platform-card { grid-column: 1 / -1; }
  body.monitor-page .monitor-gauges { grid-template-columns: 1fr; }
}
`;

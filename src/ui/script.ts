/** Behaviour shared by every admin screen. Pages work without it, one full load at a time. */
export const PAGE_SCRIPT = String.raw`
(function () {
  var toast = document.getElementById("toast");
  var toastTimer;
  function say(text, isError) {
    clearTimeout(toastTimer);
    toast.textContent = text;
    toast.className = isError ? "err" : "";
    toast.hidden = false;
    toastTimer = setTimeout(function () { toast.hidden = true; }, isError ? 15000 : 4000);
  }
  toast.addEventListener("click", function () { toast.hidden = true; });
  function flash(text) { try { sessionStorage.setItem("flash", text); } catch (e) {} }
  try {
    var pendingFlash = sessionStorage.getItem("flash");
    if (pendingFlash) { sessionStorage.removeItem("flash"); say(pendingFlash); }
  } catch (e) {}

  // Times in the viewer's zone
  function ago(date) {
    var s = Math.max(0, (Date.now() - date) / 1000);
    if (s < 60) return "just now";
    if (s < 3600) return Math.floor(s / 60) + " min ago";
    if (s < 86400) return Math.floor(s / 3600) + " h ago";
    if (s < 86400 * 45) return Math.floor(s / 86400) + " d ago";
    return date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  }
  function paintTimes(root) {
    root.querySelectorAll("time[data-t]").forEach(function (el) {
      var date = new Date(el.getAttribute("datetime"));
      var sameYear = date.getFullYear() === new Date().getFullYear();
      var options = { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" };
      if (!sameYear) options = { day: "numeric", month: "short", year: "numeric" };
      el.textContent = el.dataset.t === "rel" ? ago(date) : date.toLocaleString("en-GB", options);
      el.title = date.toLocaleString("en-GB", { dateStyle: "full", timeStyle: "medium" });
    });
  }
  paintTimes(document);

  // Actions: submit in place, show progress on the button, reload when done
  var pending = 0;
  document.addEventListener("submit", async function (event) {
    var form = event.target;
    if (form.dataset.confirm && !confirm(form.dataset.confirm)) { event.preventDefault(); return; }
    if (!form.hasAttribute("data-async")) return;
    event.preventDefault();
    var menu = form.closest("[popover]");
    if (menu) menu.hidePopover();
    var scope = document.querySelector('[data-site="' + (form.closest("[data-site]") || menu || form).dataset.site + '"]');
    var buttons = scope ? scope.querySelectorAll("button:not([popovertarget])") : form.querySelectorAll("button");
    var wasDisabled = Array.prototype.map.call(buttons, function (b) { return b.disabled; });
    var own = form.querySelector("button");
    buttons.forEach(function (b) { b.disabled = true; });
    own.classList.add("busy");
    if (form.dataset.busy) say(form.dataset.busy);
    pending++;
    try {
      var res = await fetch(form.action, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(new FormData(form)).toString() || "source=admin-ui",
        redirect: "manual"
      });
      if (res.type !== "opaqueredirect" && !res.ok) throw new Error((await res.text()) || "HTTP " + res.status);
      pending--;
      if (form.dataset.done) flash(form.dataset.done);
      location.reload();
    } catch (err) {
      pending--;
      buttons.forEach(function (b, i) { b.disabled = wasDisabled[i]; });
      own.classList.remove("busy");
      say((err && err.message) || String(err), true);
    }
  });

  // Row menus sit in the top layer, next to their button
  document.querySelectorAll(".menu[popover]").forEach(function (menu) {
    menu.addEventListener("toggle", function (event) {
      if (event.newState !== "open") return;
      var button = document.querySelector('[popovertarget="' + menu.id + '"]').getBoundingClientRect();
      var box = menu.getBoundingClientRect();
      var below = button.bottom + 3 + box.height < innerHeight;
      menu.style.top = Math.max(6, below ? button.bottom + 3 : Math.min(button.top - box.height - 3, innerHeight - box.height - 6)) + "px";
      menu.style.left = Math.max(6, Math.min(button.right - box.width, innerWidth - box.width - 6)) + "px";
    });
  });
  addEventListener("scroll", function () {
    document.querySelectorAll(".menu:popover-open").forEach(function (m) { m.hidePopover(); });
  }, { passive: true });

  // Table filter: text plus an optional state chip
  document.querySelectorAll("[data-filter-for]").forEach(function (box) {
    var table = document.getElementById(box.dataset.filterFor);
    var input = box.querySelector("input");
    var chips = box.querySelectorAll("button[data-show]");
    var none = document.getElementById(box.dataset.filterFor + "-none");
    var key = "filter:" + location.pathname;
    var state = { q: "", show: "all" };
    try { state = Object.assign(state, JSON.parse(sessionStorage.getItem(key) || "{}")); } catch (e) {}
    function apply() {
      var q = state.q.trim().toLowerCase();
      var shown = 0;
      Array.prototype.forEach.call(table.tBodies[0].rows, function (row) {
        var hit = (!q || (row.dataset.text || row.textContent).toLowerCase().indexOf(q) >= 0) && (state.show === "all" || row.dataset.group === state.show);
        row.hidden = !hit;
        if (hit) shown++;
      });
      if (none) none.hidden = shown > 0;
      chips.forEach(function (c) { c.classList.toggle("active", c.dataset.show === state.show); c.setAttribute("aria-pressed", c.dataset.show === state.show); });
      try { sessionStorage.setItem(key, JSON.stringify(state)); } catch (e) {}
    }
    if (input) {
      input.value = state.q;
      input.addEventListener("input", function () { state.q = input.value; apply(); });
    }
    chips.forEach(function (c) { c.addEventListener("click", function () { state.show = c.dataset.show; apply(); }); });
    if (state.show !== "all" && !Array.prototype.some.call(chips, function (c) { return c.dataset.show === state.show; })) state.show = "all";
    apply();
  });

  // Sortable columns: cells carry data-v, numbers sort high to low first
  function sortBy(table, index, direction) {
    var body = table.tBodies[0];
    var rows = Array.prototype.slice.call(body.rows);
    function value(row) { var cell = row.cells[index]; return cell.dataset.v !== undefined ? cell.dataset.v : cell.textContent.trim().toLowerCase(); }
    var numeric = table.tHead.rows[0].cells[index].dataset.sort === "num";
    rows.sort(function (a, b) {
      var x = value(a), y = value(b);
      var order = numeric ? (parseFloat(x) || 0) - (parseFloat(y) || 0) : x < y ? -1 : x > y ? 1 : 0;
      return direction === "ascending" ? order : -order;
    });
    rows.forEach(function (row) { body.appendChild(row); });
    Array.prototype.forEach.call(table.tHead.rows[0].cells, function (th, i) {
      if (i === index) th.setAttribute("aria-sort", direction); else th.removeAttribute("aria-sort");
    });
  }
  document.querySelectorAll("th[data-sort]").forEach(function (th) {
    var table = th.closest("table");
    var key = "sort:" + location.pathname;
    th.querySelector("button").addEventListener("click", function () {
      var first = th.dataset.sort === "num" ? "descending" : "ascending";
      var current = th.getAttribute("aria-sort");
      var next = current === first ? (first === "ascending" ? "descending" : "ascending") : first;
      sortBy(table, th.cellIndex, next);
      try { sessionStorage.setItem(key, JSON.stringify([th.cellIndex, next])); } catch (e) {}
    });
  });
  function restoreSort() {
    var table = document.querySelector("table[data-keep-sort]");
    if (!table) return;
    try {
      var saved = JSON.parse(sessionStorage.getItem("sort:" + location.pathname) || "null");
      if (saved) sortBy(table, saved[0], saved[1]);
    } catch (e) {}
  }
  restoreSort();

  // Live state, CPU, memory and visits on site pages
  var liveSites = document.querySelectorAll("[data-site][data-state]");
  async function pollSites() {
    if (document.hidden) return;
    try {
      var res = await fetch("/admin/sites/live.json", { headers: { Accept: "application/json" }, redirect: "error" });
      if (!res.ok) return;
      var live = (await res.json()).sites;
      var changed = false;
      liveSites.forEach(function (el) {
        var site = live[el.dataset.site];
        if (!site) return;
        if (site.state !== el.dataset.state) changed = true;
        [["cpu", site.cpu], ["ram", site.ram]].forEach(function (pair) {
          var cell = el.querySelector('[data-live="' + pair[0] + '"]');
          if (!cell) return;
          cell.textContent = pair[1] || "–";
          cell.dataset.v = pair[0] === "ram" ? site.ramPercent || 0 : parseFloat(pair[1]) || 0;
        });
      });
      var busy = pending > 0 || document.querySelector(":popover-open") || /^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement || {}).tagName || "");
      if (changed && !busy) location.reload();
    } catch (e) {}
  }
  if (liveSites.length) {
    pollSites().then(restoreSort);
    setInterval(pollSites, 15000);
    if (document.querySelector("[data-visits]")) {
      fetch("/admin/sites/visits.json", { headers: { Accept: "application/json" }, redirect: "error" })
        .then(function (res) { return res.json(); })
        .then(function (data) {
          document.querySelectorAll("[data-visits]").forEach(function (cell) {
            var visits = data.sites[cell.dataset.visits];
            if (!visits) return;
            cell.innerHTML = visits.html;
            cell.dataset.v = visits.total;
          });
          restoreSort();
        })
        .catch(function () {});
    }
  }

  // Refresh one part of the page
  document.querySelectorAll("[data-refresh]").forEach(function (button) {
    button.addEventListener("click", async function () {
      var target = document.getElementById(button.dataset.refresh);
      button.disabled = true;
      button.classList.add("busy");
      try {
        var res = await fetch(location.href, { headers: { Accept: "text/html" } });
        var fresh = new DOMParser().parseFromString(await res.text(), "text/html").getElementById(button.dataset.refresh);
        if (!fresh) { location.reload(); return; }
        target.replaceChildren.apply(target, Array.prototype.slice.call(fresh.childNodes));
        paintTimes(target);
        if (target.hasAttribute("data-tail")) target.scrollTop = target.scrollHeight;
      } catch (err) {
        say("Could not refresh: " + ((err && err.message) || err), true);
      } finally {
        button.disabled = false;
        button.classList.remove("busy");
      }
    });
  });
  document.querySelectorAll("[data-tail]").forEach(function (el) { el.scrollTop = el.scrollHeight; });

  // DNS records: the reply is shown next to the button
  function dnsSummary(data) {
    if (data.hostname) {
      var verb = data.action === "unchanged" ? "Already set: " : data.action === "updated" ? "Updated " : "Created ";
      return { ok: true, text: verb + data.hostname + " → " + data.ip + " (TTL " + data.ttl + ")" };
    }
    var applied = data.applied || [], failed = data.failed || [];
    var text = applied.map(function (r) { return r.hostname + " → " + r.ip + " (" + (r.action || "ok") + ")"; }).join(", ");
    if (!failed.length) return { ok: true, text: "Applied " + applied.length + " record(s): " + text };
    return {
      ok: false,
      text: (text ? text + " · " : "") + failed.length + " failed",
      detail: failed.map(function (f) { return f.hostname + ": " + f.error; }).join("\n\n")
    };
  }
  document.querySelectorAll("form.dns").forEach(function (form) {
    var out = form.querySelector(".dns-status");
    var detail = form.querySelector("details");
    function show(kind, text, more) {
      out.className = "dns-status " + kind;
      out.textContent = text;
      detail.hidden = !more;
      detail.querySelector("pre").textContent = more || "";
    }
    form.addEventListener("submit", async function (event) {
      event.preventDefault();
      var button = form.querySelector("button");
      var body = new URLSearchParams(new FormData(form));
      body.set("source", "admin-ui");
      var zone = form.querySelector("select[name=domain]");
      var url = zone ? zone.selectedOptions[0].dataset.endpoint : form.getAttribute("action");
      show("", "Applying…");
      button.disabled = true;
      button.classList.add("busy");
      try {
        var res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: body });
        var raw = await res.text(), data;
        try { data = JSON.parse(raw); } catch (e) { data = { ok: false, error: raw }; }
        if (res.ok && data.ok) {
          var summary = dnsSummary(data);
          show(summary.ok ? "ok" : "err", summary.text, summary.detail);
          var sub = form.querySelector("input[name=subdomain]");
          if (sub && summary.ok) sub.value = "";
        } else {
          var message = String(data.error || "HTTP " + res.status);
          var first = message.split("\n")[0];
          show("err", first.length > 200 ? first.slice(0, 200) + "…" : first, message);
        }
      } catch (err) {
        show("err", (err && err.message) || String(err));
      } finally {
        button.disabled = false;
        button.classList.remove("busy");
        var refresh = document.querySelector('[data-refresh="dns-log"]');
        if (refresh) refresh.click();
      }
    });
  });

  // Saved secrets stay hidden until asked for
  document.querySelectorAll("[data-reveal]").forEach(function (button) {
    button.addEventListener("click", function () {
      var field = document.getElementById(button.dataset.reveal);
      var hidden;
      if (field.tagName === "TEXTAREA") hidden = field.classList.toggle("masked");
      else { field.type = field.type === "password" ? "text" : "password"; hidden = field.type === "password"; }
      button.textContent = hidden ? "Show" : "Hide";
    });
  });
})();
`;

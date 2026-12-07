// Activity is deliberately modeless. Each caller owns only its own job.
(() => {
  const panel = document.getElementById("tv-activity");
  const list = document.getElementById("tv-activity-list");
  const toggle = panel.querySelector("button");
  const heading = toggle.querySelector("span");
  const live = panel.querySelector("[role=status]");
  const entries = new Map();
  let refreshTimer;
  let folded = false;
  let pendingChoice;

  function element(tag, parent, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    parent.appendChild(node);
    return node;
  }
  function duration(ms) {
    if (ms < 1000) return "<1s";
    const seconds = Math.round(ms / 1000);
    if (seconds < 60) return seconds + "s";
    return Math.floor(seconds / 60) + "m " + (seconds % 60) + "s";
  }
  function refresh() {
    const cards = [...entries.values()].filter(e => !e.card.hidden);
    panel.hidden = !cards.length && !pendingChoice;
    panel.classList.toggle("folded", folded);
    list.hidden = folded;
    toggle.setAttribute("aria-expanded", String(!folded));
    const active = cards.filter(e => !e.ended);
    const errors = cards.filter(e => e.failed);
    heading.textContent = folded && pendingChoice ? "Review requested" :
      folded && errors.length ? "Falcon activity · " + errors.length + " failed" :
      folded && active.length === 1 ? active[0].title + (active[0].total ? " · " + active[0].done + "/" + active[0].total : "") :
      active.length ? "Falcon activity · " + active.length + " running" : "Falcon activity";
    for (const entry of active) {
      const elapsed = performance.now() - entry.started;
      if (entry.total) {
        entry.progress.value = entry.done;
        entry.count.textContent = entry.done.toLocaleString() + " / " + entry.total.toLocaleString() + " " + entry.unit;
        const left = entry.total - entry.done;
        entry.time.textContent = left && entry.samples >= 2 && elapsed >= 700 ?
          "About " + duration(elapsed * left / entry.done) + " left" :
          left ? "Estimating…" : "Finishing…";
      } else {
        entry.count.textContent = "In progress";
        entry.time.textContent = duration(elapsed) + " elapsed";
      }
    }
    if (refreshTimer && !active.length) { clearInterval(refreshTimer); refreshTimer = undefined; }
    if (!refreshTimer && active.length) refreshTimer = setInterval(refresh, 250);
  }
  toggle.addEventListener("click", () => { folded = !folded; refresh(); });

  function start(title, total, unit) {
    const card = element("article", list);
    card.hidden = true;
    const row = element("div", card, "activity-heading");
    element("strong", row, "", title);
    const dismiss = element("button", row, "activity-dismiss", "Dismiss");
    dismiss.type = "button"; dismiss.hidden = true;
    const detail = element("div", card, "activity-detail");
    const progress = element("progress", card);
    progress.setAttribute("aria-label", title);
    const meta = element("div", card, "activity-meta");
    const count = element("span", meta);
    const time = element("span", meta);
    const history = element("details", card);
    history.hidden = true;
    element("summary", history, "", "Details");
    const log = element("ol", history);
    const e = {card, title, total, unit, started:performance.now(), done:0, samples:0, progress, count, time, ended:false};
    if (total > 0) { progress.max = total; progress.value = 0; }
    entries.set(card, e);
    function show() {
      card.hidden = false; refresh();
    }
    // Fast background reads complete silently. Errors are always shown.
    const delay = setTimeout(() => { show(); live.textContent = title; }, 220);
    let removeTimer;
    function remove() {
      clearTimeout(removeTimer); clearTimeout(delay);
      card.remove(); entries.delete(card); refresh();
    }
    dismiss.addEventListener("click", remove);
    function advance(amount, message) {
      if (e.ended || !Number.isFinite(amount) || amount <= 0) return;
      e.done = total ? Math.min(total, e.done + amount) : e.done + amount;
      e.samples++;
      if (message) {
        detail.textContent = message;
        // Keep the most recent entries and avoid building thousands of DOM nodes.
        if (log.lastElementChild?.textContent !== message) {
          if (log.children.length >= 12) log.firstElementChild.remove();
          element("li", log, "", message); history.hidden = false;
        }
      }
    }
    function end(state, message) {
      if (e.ended) return;
      e.ended = true; clearTimeout(delay);
      if (state === "cancel" || (card.hidden && state === "done")) { remove(); return; }
      const failed = state === "failed";
      e.failed = failed;
      card.classList.toggle("activity-failed", failed);
      detail.textContent = message || (failed ? "Failed" : "Complete");
      progress.hidden = true; dismiss.hidden = false;
      count.textContent = total ? e.done.toLocaleString() + " / " + total.toLocaleString() + " " + unit : "";
      time.textContent = duration(performance.now() - e.started) + " elapsed";
      show(); live.textContent = title + ". " + detail.textContent;
      if (!failed) removeTimer = setTimeout(remove, 6000);
    }
    return {
      detail(message) { if (!e.ended) detail.textContent = message; },
      advance, step(message) { advance(1, message); },
      finish(message) { end("done", message); }, fail(message) { end("failed", String(message)); },
      cancel() { end("cancel"); }
    };
  }

  // An explicit decision suspends only the initiating handler. A second request
  // cancels the earlier one so an old approval cannot fire behind a new card.
  function confirm(title, message, label, origin) {
    if (pendingChoice) pendingChoice(false);
    folded = false;
    return new Promise(resolve => {
      const card = element("article", list);
      list.prepend(card);
      card.setAttribute("role", "group"); card.setAttribute("aria-label", title);
      element("strong", card, "", title);
      const content = element("div", card, "activity-detail");
      if (message instanceof Node) content.appendChild(message);
      else content.textContent = message;
      const buttons = element("div", card, "activity-choices");
      const cancel = element("button", buttons, "ghost", "Cancel");
      const accept = element("button", buttons, "primary", label);
      cancel.type = accept.type = "button";
      function choose(yes) {
        if (pendingChoice !== choose) return;
        const hasFocus = card.contains(document.activeElement);
        card.remove(); pendingChoice = undefined; refresh();
        if (hasFocus && origin && origin.isConnected) origin.focus();
        resolve(yes && (!origin || origin.isConnected));
      }
      pendingChoice = choose;
      accept.onclick = () => choose(true);
      cancel.onclick = () => choose(false);
      card.onkeydown = e => { if (e.key === "Escape") { e.stopPropagation(); choose(false); } };
      refresh(); live.textContent = title; cancel.focus();
    });
  }
  window.tvActivity = {start, confirm};

  let theater;
  function setting(key) { try { return sessionStorage.getItem(key); } catch { return null; } }
  function show(name) {
    if (theater) theater.cancel();
    theater = start("Switching to " + (name || "theater"));
    theater.detail("Loading the theater and restoring your mission files");
  }
  function done(error) {
    try { sessionStorage.removeItem("tv.loading"); } catch {}
    if (theater) {
      if (error) theater.fail(error);
      else theater.finish("Theater ready");
      theater = undefined;
    }
  }
  window.tvLoader = { show, done };
  if (setting("tv.loading") === "1") show(setting("tv.loadName"));
})();

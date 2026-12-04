"use strict";

// The thumbnails, page canvas and inspector are one synchronous paint. Share
// the existing computed tables there, then release them before the next edit.
function datacardContexts(create) {
  let current;
  return {
    get(flight) {
      if (!current) return create(flight);
      if (!current.has(flight)) current.set(flight, create(flight));
      return current.get(flight);
    },
    run(draw) {
      const outer = current;
      current = new Map();
      try { return draw(); }
      finally { current = outer; }
    }
  };
}

function renderDtcOnRedraw() {
  // The library can be hosted outside the DTC tab or finishing a squadron
  // edit. Keep its existing full redraw path in every such state.
  if (document.getElementById("section-dtc")?.classList.contains("active") ||
      ewsLibUi.manage || ewsLibUi.from || ewsLibUi.global || ewsSqWork) {
    renderDtcAll();
  } else {
    preparePilotDtc();
  }
}

// Only an on-screen render may defer a report. Printing and other synchronous
// consumers always use the existing calculation immediately.
function briefingRenderQueue({ items, prime, current, redraw, start, yieldTask }) {
  let drawing = 0, pending, prepared;
  return {
    draw(render) {
      drawing++;
      try { return render(); } finally { drawing--; }
    },
    wait(flight) {
      if (!drawing || !flight || prepared === flight || !current(flight)) return false;
      if (pending?.flight === flight) return true;
      let rows;
      try { rows = items(flight); } catch { return false; }
      if (!rows.length) return false;
      const work = { flight };
      pending = work;
      const job = start(rows.length);
      (async () => {
        try {
          for (const row of rows) {
            await yieldTask();
            if (pending !== work || !current(flight)) { job.cancel(); return; }
            // Reuse the original per-row cache. Its normal synchronous report
            // path still handles missing data and reports any calculation errors.
            try { prime(row); } catch { /* The report will handle this row. */ }
            job.step();
          }
          if (pending !== work || !current(flight)) { job.cancel(); return; }
          prepared = flight;
          redraw(flight);
          job.finish();
        } catch (error) {
          job.fail(String(error?.message || error));
        } finally {
          if (pending === work) pending = undefined;
        }
      })();
      return true;
    }
  };
}

module.exports = function patchRenderer(html) {
  function change(before, after) {
    const at = html.indexOf(before);
    if (at < 0 || at !== html.lastIndexOf(before)) throw new Error("Unexpected renderer source: " + before);
    html = html.slice(0, at) + after + html.slice(at + before.length);
  }
  change("    renderDmpiList();\n    renderDtcAll();",
    "    renderDmpiList();\n    renderDtcOnRedraw();");
  const prepare = "    if(!pilotDtc) initPilotDtc();\n    applyMissionToPilotDtc();";
  change("  function renderPilotDtcPanes(){\n" + prepare,
    renderDtcOnRedraw.toString() + "\n  function preparePilotDtc(){\n" + prepare +
    "\n  }\n  function renderPilotDtcPanes(){\n    preparePilotDtc();");
  change("    function buildCtx(f){", datacardContexts.toString() +
    "\n    const dcRenderContexts = datacardContexts(createDatacardContext);" +
    "\n    function buildCtx(f){ return dcRenderContexts.get(f); }" +
    "\n    function createDatacardContext(f){");
  change("    function renderAllDc(){", "    function renderAllDc(){ return dcRenderContexts.run(drawDatacards); }" +
    "\n    function drawDatacards(){");

  // Reuse the release's exact input selector. Keep the original report and
  // row calculation in place for the final render, exports and custom templates.
  const selector = /let sams = \[\]; try\{ sams = ([^;\n]+); \}catch\(e\)\{ console\.warn\("Threat picture: surface threats"/.exec(html);
  if (!selector) throw new Error("Missing briefing report row selector");
  change(selector[0], selector[0].replace(selector[1], "briefingInputRows(flight)"));
  change("  function bfThrCompute(flight){", briefingRenderQueue.toString() +
    "\n  function briefingInputRows(flight){ return " + selector[1] + "; }" +
    `\n  const screenBriefing = briefingRenderQueue({
    items: flight => briefingInputRows(flight).filter(row => {
      if (!row.uid || threatLosActive.has(row.uid)) return false;
      const cached = bfThrEntries[row.uid];
      return !cached || cached.lat !== bfTLat(row) || cached.lon !== bfTLon(row);
    }),
    prime: bfThrEntry,
    current: flight => activeFlight() === flight &&
      document.getElementById("section-briefing")?.classList.contains("active") &&
      document.getElementById("screen-plan")?.classList.contains("active"),
    redraw: flight => {
      const panel = document.getElementById("section-briefing");
      function publish() {
        if (activeFlight() !== flight || !panel?.classList.contains("active") ||
            !panel.querySelector("[data-briefing-pending]")) return;
        const focus = document.activeElement;
        if (panel.contains(focus) && focus.matches("input, textarea, select, [contenteditable=true]")) {
          focus.addEventListener("blur", () => setTimeout(publish, 0), {once: true});
        } else renderBriefingTab();
      }
      publish();
    },
    start: count => window.tvActivity.start("Preparing briefing", count, "rows"),
    yieldTask: () => globalThis.scheduler?.yield ? scheduler.yield() : new Promise(resolve => setTimeout(resolve, 0))
  });
  function bfThrCompute(flight){`);
  change("  function renderBriefingTab(){", "  function renderBriefingTab(){ return screenBriefing.draw(drawBriefingTab); }\n  function drawBriefingTab(){");
  const placeholder = "'<p class=\"hint\" role=\"status\" data-briefing-pending>Preparing briefing…</p>'";
  change("  function bfThrHtml(keys, c, ctx){", "  function bfThrHtml(keys, c, ctx){\n" +
    "    if (screenBriefing.wait(c.flight)) return " + placeholder + ";");
  // Two other briefing cards ask for the same report. Run their existing
  // eligibility checks first so templates without these fields do no new work.
  for (const flight of ["f", "c.flight"]) {
    const request = "      let D = null; try{ D = bfThrCompute(" + flight + "); }catch(e){ D = null; }";
    change(request, "      if (screenBriefing.wait(" + flight + ")) return " + placeholder + ";\n" + request);
  }
  return html;
};

module.exports.datacardContexts = datacardContexts;
module.exports.renderDtcOnRedraw = renderDtcOnRedraw;
module.exports.briefingRenderQueue = briefingRenderQueue;

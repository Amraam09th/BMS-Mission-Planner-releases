'use strict';

// Score objective instances before consulting the class cache. A second visit
// to an unchanged viewport should request exactly the same classes.
function chartObjectiveClasses(objectives, center, bounds, kmInFeet, marginKm, limit) {
  const west = bounds.getWest() - marginKm, east = bounds.getEast() + marginKm;
  const south = bounds.getSouth() - marginKm, north = bounds.getNorth() + marginKm;
  const visible = [];
  for (const object of objectives) {
    if (object.ocdIndex == null) continue;
    const x = object.east / kmInFeet, y = object.north / kmInFeet;
    if (!(x >= west && x <= east && y >= south && y <= north)) continue;
    const dx = x - center.lng, dy = y - center.lat;
    visible.push({ id: object.ocdIndex, distance: dx * dx + dy * dy });
  }
  visible.sort((a, b) => a.distance - b.distance);
  return visible.slice(0, limit).map(object => object.id);
}

// 'pending' includes both queued and already-running classes. Only work that
// has not started can be withdrawn. Datacards and the map share this queue.
function reconcileObjectiveQueue(view, cardNeeds, completed, pending, queue) {
  const wanted = new Set([...cardNeeds, ...view]);
  const wasQueued = new Set(queue);
  let change = 0;
  queue.length = 0;
  for (const id of wasQueued) {
    if ((!wanted.has(id) || completed.has(id)) && pending.delete(id)) change--;
  }
  for (const id of wanted) {
    if (completed.has(id)) continue;
    if (pending.has(id)) {
      if (wasQueued.has(id)) queue.push(id);
    } else {
      queue.push(id);
      pending.add(id);
      change++;
    }
  }
  return change;
}

function objdSetViewport(classes) {
  const change = reconcileObjectiveQueue(classes, objdCardNeed, objdClassDone, objdPending, objdQueue);
  objdLoadTotal = Math.max(objdPending.size, objdLoadTotal + change);
  objdPump();
  objdLoaderUpdate();
}

function objdPrefetch() {
  clearTimeout(objdPrefetchTimer);
  objdPrefetchTimer = setTimeout(() => {
    objdPrefetchTimer = null;
    if (autoSwitchedToSat) return; // The satellite view owns the queue now.
    if (!map || map.getZoom() < 5 || !OBJECTIVES?.length || !window.bmsBridge?.isNative()) {
      objdSetViewport([]);
      return;
    }
    try {
      objdSetViewport(chartObjectiveClasses(OBJECTIVES, map.getCenter(), map.getBounds(),
        FT_PER_KM, OBJD_MARGIN_KM, OBJD_MAX_ENTRIES));
    } catch {
      // Leaflet has no bounds before the first valid view.
      objdSetViewport([]);
    }
  }, 250);
}

module.exports = function patchViewport(html) {
  function at(mark) {
    const index = html.indexOf(mark);
    if (index < 0 || html.indexOf(mark, index + mark.length) !== -1) throw Error('Unexpected viewport source: ' + mark);
    return index;
  }
  function replace(before, after) {
    const index = at(before);
    html = html.slice(0, index) + after + html.slice(index + before.length);
  }

  const start = at('  function objdPrefetch(){'), end = at('  function objdEmpty(){');
  if (start >= end) throw Error('Unexpected chart prefetch range');
  html = html.slice(0, start) + [chartObjectiveClasses, reconcileObjectiveQueue, objdSetViewport, objdPrefetch]
    .map(fn => fn.toString()).join('\n\n') + '\n' + html.slice(end);

  const prune = at('    // Load what is missing (nearest first); drop stale queue entries from an earlier view.');
  const resume = at('    const entries = [];\n    cands.forEach(({ o }) => {');
  if (prune >= resume) throw Error('Unexpected satellite queue range');
  html = html.slice(0, prune) + '    objdSetViewport(cands.map(candidate => candidate.o.ocdIndex));\n' + html.slice(resume);
  replace('    if(!objdActive()){ objdClear(); return; }',
    '    if(!objdActive()){ if (autoSwitchedToSat) objdSetViewport([]); objdClear(); return; }');
  replace('      if(!objdPending.has(ob.ocdIndex)){ objdPending.add(ob.ocdIndex); objdQueue.push(ob.ocdIndex); objdLoadTotal++; objdPump(); }\n' +
    '      objdCardWait = true; objdCardNeed.add(ob.ocdIndex); return null;',
    '      objdCardWait = true;\n' +
    '      if (!objdCardNeed.has(ob.ocdIndex) || !objdPending.has(ob.ocdIndex)) {\n' +
    '        objdCardNeed.add(ob.ocdIndex);\n' +
    '        objdSetViewport(objdQueue);\n' +
    '      }\n      return null;');

  // Reuse the planner's count and status chip on the chart as well.
  replace('    if(!n || !objdActive()){ if(el) el.style.display = "none"; return; }\n    const host = $("sat-full");',
    '    const host = objdActive() ? $("sat-full") : (!autoSwitchedToSat && map && map.getZoom() >= 5 ? map.getContainer() : null);\n' +
    '    if(!n || !host){ if(el) el.style.display = "none"; return; }');
  replace('    if(!el) return;\n    const done = Math.max(0, objdLoadTotal - n);',
    '    if(!el) return;\n    if (el.parentNode !== host) host.appendChild(el);\n    const done = Math.max(0, objdLoadTotal - n);');
  replace('  .objd-loader{', '  #map > .objd-loader{ z-index: 1000; }\n  .objd-loader{');
  return html;
};

module.exports.chartObjectiveClasses = chartObjectiveClasses;
module.exports.reconcileObjectiveQueue = reconcileObjectiveQueue;

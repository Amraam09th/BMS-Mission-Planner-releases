'use strict';

// Share the activity panel's one pending decision with pilot/cache and file
// reviews. Opening a different review cancels the first, including text input.
function tvReviewInput(title, label, snapshot, origin, latest) {
  return async function review(message, initial) {
    const textInput = arguments.length > 1;
    const cancelled = textInput ? null : false;
    let current, before;
    try {
      current = reviewContext();
      before = JSON.stringify(snapshot());
    } catch { return cancelled; }
    const screen = document.querySelector('.screen.active');
    let content = message, input;
    if (textInput) {
      content = document.createElement('label');
      content.textContent = message;
      input = document.createElement('input');
      input.type = 'text';
      input.className = 'tv-review-input';
      input.value = initial == null ? '' : String(initial);
      content.appendChild(input);
    }
    const waiting = window.tvActivity.confirm(title, content, label, origin);
    if (input) {
      input.focus();
      input.select();
      input.addEventListener('keydown', event => {
        if (event.key === 'Enter' && !event.isComposing) {
          event.preventDefault();
          event.stopPropagation();
          input.closest('article')?.querySelector('.activity-choices .primary')?.click();
        }
      });
    }
    if (!await waiting) return cancelled;
    const matches = () => current() && (!origin || origin.isConnected) && document.querySelector('.screen.active') === screen &&
      before === JSON.stringify(snapshot());
    try {
      if (matches() && (!latest || (before === JSON.stringify(await latest()) && matches()))) return textInput ? input.value : true;
    } catch (error) {
      notify('warn', 'Could not verify selection', { detail: String(error?.message || error) });
      return cancelled;
    }
    notify('info', 'Selection changed', { detail: 'Review the current selection to continue.' });
    return cancelled;
  };
}

function tvTemplateVersion(file) {
  return file ? [file.name, file.mtime_ms, file.size] : null;
}

// Only identical actions on the same control share a lock. Other controls
// can still navigate, edit a draft, cancel, or open another review.
function tvOneUiAction(group, action) {
  return async function run(...args) {
    const event = args[0];
    const control = event?.target?.closest?.('button, input, select, a');
    // Re-rendering frequently replaces a button while an earlier request is
    // still saving. Its id/data and the handler group survive that replacement.
    const key = control ? JSON.stringify([control.tagName, control.id, control.dataset]) :
      (typeof event === 'string' ? event : group);
    let pending = tvPendingUiActions.get(group);
    if (!pending) { pending = new Set(); tvPendingUiActions.set(group, pending); }
    if (pending.has(key)) return;
    pending.add(key);
    try { return await action.apply(this, args); }
    finally {
      pending.delete(key);
      if (!pending.size) tvPendingUiActions.delete(group);
    }
  };
}

module.exports = function patchBrowserDialogs(html) {
  const lines = html.split('\n');
  const alertCall = /(?<![\w.$])alert\(/g;
  let alerts = 0;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trimStart().startsWith('//')) continue;
    lines[i] = lines[i].replace(alertCall, () => { alerts++; return "notify('warn', "; });
  }
  if (alerts !== 21) throw Error('Unexpected number of planner alerts: ' + alerts);

  // Match each decision within its original handler. The publisher's message,
  // default name, validation, write operation and cancellation branch survive.
  // A snapshot describes precisely the mutable data the decision applies to.
  const specs = [];
  function add(text, handler, title, button, state, origin) {
    specs.push({ text, handler, title, button, state, origin: origin || 'document.activeElement' });
  }
  function verify(read) { specs.at(-1).latest = read; }
  const members = 'libSyncM()?.squadronId';
  const kit = '[ewsKitUi.sel, ewsKitFind(ewsKitUi.sel)]';
  const currentEws = 'pilotDtc?.values?.ews';
  const catalog = 'ewsLibCatalogList().find(c => c.active)';
  add('Delete the catalog “', 'body.onclick =', 'Delete squadron catalog', 'Delete', '[cats.find(c => c.id === d.dataset.cdel), ' + members + ']', 'd');
  verify('[(await catList()).find(c => c.id === d.dataset.cdel), ' + members + ']');
  add('Delete \${sel.length} threat(s)', '$$("sq-bulk").addEventListener', 'Delete selected entries', 'Delete', '[st === ewsSqStore(), Array.from(ewsSq.checked), ewsSqStore().items.filter(x => ids.includes(x.id)), ' + members + ']', 'b');
  add('Delete “\${x.name}” from the squadron list? It stays in the History and can be restored.\`))', 'del.addEventListener', 'Delete entry', 'Delete', '[st === ewsSqStore(), cur(), read(), ' + members + ']', 'del');
  add('Delete \${sel.length} \${ad.nouns}', '$$("sq-bulk").addEventListener', 'Delete selected entries', 'Delete', '[sq(), Array.from(st.checked), cur().filter(x => ids.includes(x.id)), ' + members + ']', 'b');
  add('Delete “\${x.name}” from My library?', 'del.addEventListener', 'Delete entry', 'Delete', '[sq(), x0(), ' + members + ']', 'del');
  add('New catalog name:', 'const catPick =', 'Rename catalog', 'Rename', catalog, '$$("mng-catmenu")');
  add('Name of the exported library', 'const morePick =', 'Export library', 'Export', '[' + catalog + ', ewsLibAll()]', '$$("mng-catmenu")');
  add('< > |) :", ""); if(name == null)', 'box.querySelector("#kit-save")', 'Save kit', 'Continue', currentEws, 'box.querySelector("#kit-save")');
  add('A kit “\${name}” already exists', 'async function ewsKitSaveCurrent(', 'Replace kit', 'Replace', '[ewsKitFind(name), useBase ? pilotDtc.base.ews : pilotDtc.values.ews]');
  add('prompt("Kit name:", "")', '$$("kit-new").addEventListener', 'Create kit', 'Continue', currentEws, '$$("kit-new")');
  add('Kit name (created from:', '$$("kit-frompilot").addEventListener', 'Create kit', 'Continue', '[pilotDtc.base.ews, pilotDtc.sourceOf, pilotDtc.fileLabel]', '$$("kit-frompilot")');
  add('Replace the contents of kit', 'det.addEventListener("click"', 'Update kit', 'Replace', '[' + kit + ', ' + currentEws + ']', 'b');
  add('prompt("New name:", k.name)', 'det.addEventListener("click"', 'Rename kit', 'Rename', kit, 'b');
  add('Delete kit “', 'det.addEventListener("click"', 'Delete kit', 'Delete', kit, 'b');
  add('< > |):", ""); if(name == null)', 'menu.addEventListener("click"', 'Save kit', 'Continue', currentEws, '$("kit-btn")');
  add('Delete template “\${t.name}”', 'bt.addEventListener("click"', 'Delete template', 'Delete', 'tvTemplateVersion(t)', 'bt');
  verify('tvTemplateVersion((await window.bmsBridge.templateList()).find(f => f.name === t.name))');
  const templateForm = 'nameIn.value, form.hidden, pilotDtc.values.radio, pilotDtc.values.comms';
  add('A template “\${name}” already exists', '$("tpl-save-ok").addEventListener', 'Replace template', 'Replace', '[' + templateForm + ', tvTemplateVersion(existingTemplate)]', '$("tpl-save-ok")');
  verify('[' + templateForm + ', tvTemplateVersion((await window.bmsBridge.templateList()).find(f => f.name.toLowerCase() === name.toLowerCase()))]');
  add('Replace the working sets with', 'ld.addEventListener', 'Load library', 'Replace', '[pick(), agbLibFind(name), agbSets()]', 'ld');
  add('prompt("Library name (40', '$$("agb-lib-saveas").addEventListener', 'Save library', 'Continue', 'agbSets()', '$$("agb-lib-saveas")');
  add('A library “\${name}” already exists', '$$("agb-lib-saveas").addEventListener', 'Replace library', 'Replace', '[agbLibFind(name), agbSets()]', '$$("agb-lib-saveas")');
  add('Delete the library “\${name}”', 'dl.addEventListener', 'Delete library', 'Delete', '[pick(), agbLibFind(name)]', 'dl');
  add('Replace the existing set of', '$("agb-list").addEventListener', 'Replace set', 'Replace', '[agbUi.open, agbSets()[id], agbSetFromProfile(fm(), n)]', 'b');
  add('Delete the set of', 'rows.addEventListener("click"', 'Delete set', 'Delete', 'agbSets()[id]', 'b');
  add(' + e0.name + ', 'root.addEventListener("change"', 'Discard edits', 'Discard', '[el.value, S.ext(), LIBS.sop.sq().items.find(x => x.id === id), ' + members + ']', 'el');
  add('confirm("Make " + p.name', 'ewsMenuOpen(btn, "live-more"', 'Transfer organizer role', 'Transfer', '[s.you?.org, s.peers.get(p.id)?.id, s.peers.get(p.id)?.name, s.peers.get(p.id)?.kind]', 'liveChip');
  add('confirm("Remove " + p.name', 'ewsMenuOpen(btn, "live-more"', 'Remove from session', 'Remove', '[s.you?.org, s.peers.get(p.id)?.id, s.peers.get(p.id)?.name]', 'liveChip');
  add('End the live session for everyone?', 'pop.addEventListener("click"', 'End live session', 'End session', '[s.sessionId, s.you?.org, ' + members + ']', 'liveChip');
  add(' + S.ext.name + ', 'root.addEventListener("click"', 'Discard edits', 'Discard', '[S.ext, LIBS.dc.sq().items.find(x => x.id === it.id), ' + members + ']', 'el');
  add('Values you typed on flights are kept.', 'root.addEventListener("click"', 'Delete template', 'Delete', 'curTpl()', 'el');

  const callers = new Map();
  for (const { text, handler, title, button, state, origin, latest } of specs) {
    const found = lines.map((line, i) => line.includes(text) && /(?<![\w.$])(?:confirm|prompt)\(/.test(line) ? i : -1).filter(i => i >= 0);
    if (found.length !== 1) throw Error('Unexpected decision anchor: ' + text);
    const i = found[0];
    let start = i;
    while (start >= 0 && !lines[start].includes(handler)) start--;
    if (start < 0 || i - start > 150) throw Error('Missing decision handler: ' + handler);
    if (!handler.startsWith('async function ') && !callers.has(start)) callers.set(start, { handler, title });
    lines[i] = lines[i].replace(/(?<![\w.$])(?:confirm|prompt)\(/,
      () => 'await tvReviewInput(' + JSON.stringify(title) + ', ' + JSON.stringify(button) + ', () => ' + state + ', ' +
        origin + (latest ? ', async () => ' + latest : '') + ')(');
  }
  for (const [start, { handler, title }] of callers) {
    const line = lines[start], indent = line.match(/^\s*/)[0];
    const pos = line.indexOf(handler), tail = line.slice(pos);
    const arrow = /(?:async )?(?:\(\)|\w+) => \{/.exec(tail);
    if (!arrow) throw Error('Missing callback for ' + handler);
    const group = JSON.stringify(handler + ' ' + start);
    lines[start] = line.slice(0, pos + arrow.index) + 'tvOneUiAction(' + group + ', async ' + arrow[0].replace(/^async /, '') + tail.slice(arrow.index + arrow[0].length);
    let end = start;
    if (!/\}\);$/.test(line)) {
      end++;
      while (end < lines.length && !['};', '});', '}));'].some(suffix => lines[end] === indent + suffix)) end++;
    }
    if (end >= lines.length || end - start > 420) throw Error('Missing end for ' + handler);
    lines[end] = lines[end].replace(/\}(\)*;)$/, '})$1');
  }
  const remaining = lines.filter(l => !l.trimStart().startsWith('//') && /(?<![\w.$])(?:alert|confirm|prompt)\(/.test(l) && !l.includes('function confirm('));
  if (remaining.length) throw Error('Unrecognized native browser decision: ' + remaining[0].slice(0, 160));
  const style = lines.findIndex(l => l.includes('#tv-activity {'));
  const body = lines.findIndex(l => l.startsWith('  function pilotUseCloseDialog(){'));
  if (style < 0 || body < 0) throw Error('Apply activity and file reviews before browser dialogs');
  lines[style] = '#tv-activity .tv-review-input{display:block;box-sizing:border-box;width:100%;margin:8px 0 0;padding:6px 8px;color:var(--text);background:var(--surface);border:1px solid var(--border-control);border-radius:4px;}\n' + lines[style];
  lines[body] = tvReviewInput.toString() + '\n' + tvTemplateVersion.toString() + '\nconst tvPendingUiActions = new Map();\n' + tvOneUiAction.toString() + '\n' + lines[body];
  let result = lines.join('\n');
  function change(from, to) {
    const i = result.indexOf(from);
    if (i < 0 || result.indexOf(from, i + from.length) >= 0) throw Error('Unexpected review guard: ' + from);
    result = result.slice(0, i) + to + result.slice(i + from.length);
  }
  change('const exists = (await window.bmsBridge.templateList()).some(t => t.name.toLowerCase() === name.toLowerCase());',
    'const sameContext = reviewContext(), selectedTable = () => JSON.stringify([' + templateForm + ']), requestedTable = selectedTable();\n' +
    '          const existingTemplate = (await window.bmsBridge.templateList()).find(t => t.name.toLowerCase() === name.toLowerCase());\n' +
    '          if (!sameContext() || !nameIn.isConnected || selectedTable() !== requestedTable) return;\n' +
    '          const exists = !!existingTemplate;');
  change('if(k === "org"){ if(!await tvReviewInput(', 'if(k === "org"){ if(live.s !== s || !s.you?.org || s.peers.get(p.id)?.name !== p.name || s.peers.get(p.id)?.kind !== "member") return; if(!await tvReviewInput(');
  change('if(k === "kick"){ if(!await tvReviewInput(', 'if(k === "kick"){ if(live.s !== s || !s.you?.org || !s.peers.has(p.id) || s.peers.get(p.id).name !== p.name) return; if(!await tvReviewInput(');
  change('try { const m = await liveMember(); await liveClient().end(m, s.sessionId); }',
    'try { const squadron = libSyncM()?.squadronId, m = await liveMember(); if (live.s !== s || !s.you?.org || !m || m.squadronId !== squadron) { b.disabled = false; return; } await liveClient().end(m, s.sessionId); }');
  return result;
};

module.exports.tvReviewInput = tvReviewInput;
module.exports.tvOneUiAction = tvOneUiAction;

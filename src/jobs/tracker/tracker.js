(async function () {
  const $ = (id) => document.getElementById(id);
  let list = (await HJ.load()).tracker;
  let tableView = false;

  const setMsg = (t) => { $('msg').textContent = t; setTimeout(() => ($('msg').textContent = ''), 4000); };
  const persist = () => HJ.update('tracker', () => list);
  const safeUrl = (u) => { try { const x = new URL(u); return /^https?:$/.test(x.protocol) ? x.href : ''; } catch (_) { return ''; } };

  function filtered() {
    const q = $('q').value.trim().toLowerCase();
    const b = $('board').value;
    return list.filter((t) =>
      (!b || t.board === b) &&
      (!q || [t.title, t.company, t.notes].some((x) => String(x || '').toLowerCase().includes(q))));
  }

  function refreshBoards() {
    const cur = $('board').value;
    const boards = Array.from(new Set(list.map((t) => t.board).filter(Boolean))).sort();
    $('board').textContent = '';
    $('board').append(new Option('All boards', ''));
    boards.forEach((b) => $('board').append(new Option(b, b)));
    $('board').value = boards.includes(cur) ? cur : '';
  }

  function cardEl(t) {
    const d = document.createElement('div');
    d.className = 'card';
    d.draggable = true;
    d.addEventListener('dragstart', (e) => e.dataTransfer.setData('text/plain', t.key));
    const title = document.createElement('div');
    title.className = 't';
    const href = safeUrl(t.url);
    if (href) { const a = document.createElement('a'); a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = t.title || '(untitled)'; title.appendChild(a); }
    else title.textContent = t.title || '(untitled)';
    const c = Object.assign(document.createElement('div'), { className: 'c', textContent: t.company || '' });
    const m = Object.assign(document.createElement('div'), { className: 'm', textContent: [t.board, t.savedAt, t.followUp && 'follow up ' + t.followUp].filter(Boolean).join(' · ') });
    const acts = document.createElement('div');
    acts.className = 'acts';
    const edit = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Edit' });
    edit.addEventListener('click', () => openDialog(t));
    const del = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Delete', className: 'danger' });
    del.addEventListener('click', () => { if (confirm('Delete this job from the tracker?')) { list = list.filter((x) => x !== t); persist(); render(); } });
    acts.append(edit, del);
    d.append(title, c, m);
    if (t.notes) d.append(Object.assign(document.createElement('div'), { className: 'm', textContent: t.notes }));
    d.append(acts);
    return d;
  }

  function render() {
    refreshBoards();
    const rows = filtered();
    $('kanban').hidden = tableView;
    $('table').hidden = !tableView;
    $('view').textContent = tableView ? 'Kanban view' : 'Table view';
    if (!tableView) {
      const k = $('kanban');
      k.textContent = '';
      for (const stage of HJ.STAGES) {
        const col = document.createElement('div');
        col.className = 'col';
        const mine = rows.filter((t) => t.stage === stage);
        col.innerHTML = '<h2><span></span><span></span></h2>';
        col.querySelectorAll('span')[0].textContent = stage;
        col.querySelectorAll('span')[1].textContent = mine.length;
        col.addEventListener('dragover', (e) => { e.preventDefault(); col.classList.add('over'); });
        col.addEventListener('dragleave', () => col.classList.remove('over'));
        col.addEventListener('drop', (e) => {
          e.preventDefault();
          col.classList.remove('over');
          const t = list.find((x) => x.key === e.dataTransfer.getData('text/plain'));
          if (t) { t.stage = stage; persist(); render(); }
        });
        mine.forEach((t) => col.appendChild(cardEl(t)));
        k.appendChild(col);
      }
    } else {
      const tbl = document.createElement('table');
      tbl.innerHTML = '<thead><tr><th>Title</th><th>Company</th><th>Board</th><th>Stage</th><th>Saved</th><th>Follow up</th><th>Notes</th><th></th></tr></thead><tbody></tbody>';
      const body = tbl.querySelector('tbody');
      rows.forEach((t) => {
        const tr = document.createElement('tr');
        const href = safeUrl(t.url);
        const first = document.createElement('td');
        if (href) { const a = document.createElement('a'); a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = t.title || '(untitled)'; first.appendChild(a); } else first.textContent = t.title || '(untitled)';
        tr.appendChild(first);
        [t.company, t.board, t.stage, t.savedAt, t.followUp, t.notes].forEach((v) => tr.appendChild(Object.assign(document.createElement('td'), { textContent: v || '' })));
        const act = document.createElement('td');
        const e = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Edit' });
        e.addEventListener('click', () => openDialog(t));
        act.appendChild(e);
        tr.appendChild(act);
        body.appendChild(tr);
      });
      $('table').textContent = '';
      $('table').appendChild(tbl);
    }
  }

  function openDialog(t) {
    const isNew = !t;
    const x = t || { title: '', company: '', url: '', board: 'manual', stage: 'Saved', notes: '', followUp: '' };
    const dlg = document.createElement('dialog');
    dlg.innerHTML = `<form method="dialog"><h2></h2>
      <label>Title<input name="title" required></label><label>Company<input name="company"></label>
      <label>URL<input name="url" type="url"></label>
      <label>Stage<select name="stage"></select></label>
      <label>Follow-up date<input name="followUp" type="date"></label>
      <label>Notes<textarea name="notes" rows="3"></textarea></label>
      <div class="row"><button value="cancel" formnovalidate>Cancel</button><button value="ok">Save</button></div></form>`;
    dlg.querySelector('h2').textContent = isNew ? 'Add job' : 'Edit job';
    const f = dlg.querySelector('form');
    HJ.STAGES.forEach((s) => f.stage.append(new Option(s, s)));
    ['title', 'company', 'url', 'stage', 'followUp', 'notes'].forEach((k) => (f[k].value = x[k] || ''));
    dlg.addEventListener('close', () => {
      if (dlg.returnValue === 'ok') {
        ['title', 'company', 'url', 'stage', 'followUp', 'notes'].forEach((k) => (x[k] = f[k].value));
        if (isNew) { x.key = 'manual:' + Date.now(); x.savedAt = HJ.today(); list.unshift(x); }
        persist(); render();
      }
      dlg.remove();
    });
    document.body.appendChild(dlg);
    dlg.showModal();
  }

  $('q').addEventListener('input', render);
  $('board').addEventListener('change', render);
  $('view').addEventListener('click', () => { tableView = !tableView; render(); });
  $('add').addEventListener('click', () => openDialog(null));
  $('export').addEventListener('click', () => {
    const blob = new Blob([HJ.toCSV(filtered())], { type: 'text/csv' });
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: 'job-tracker.csv' });
    a.click();
    URL.revokeObjectURL(a.href);
  });
  $('import').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    const rows = HJ.parseCSV(await f.text()).filter((r) => r.title);
    let added = 0;
    for (const r of rows) {
      const key = (r.board || 'import') + ':' + (r.url || r.title + '|' + r.company);
      if (list.some((t) => t.key === key)) continue;
      list.push({ key, title: r.title, company: r.company || '', board: r.board || 'import', url: safeUrl(r.url), stage: HJ.STAGES.includes(r.stage) ? r.stage : 'Saved', savedAt: r.savedAt || HJ.today(), followUp: r.followUp || '', notes: r.notes || '' });
      added++;
    }
    await persist();
    render();
    setMsg(`Imported ${added} of ${rows.length} rows.`);
    e.target.value = '';
  });

  chrome.storage.onChanged.addListener(async (c, area) => {
    if (area === 'local' && c.tracker && JSON.stringify(c.tracker.newValue) !== JSON.stringify(list)) {
      list = c.tracker.newValue || [];
      render();
    }
  });

  render();
})();

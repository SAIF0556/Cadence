(async function () {
  const $ = (id) => document.getElementById(id);
  let list = (await HJ.load()).tracker;
  let tableView = false;
  let msgTimer = null;

  const setMsg = (t, type = 'success') => {
    const el = $('msg');
    el.textContent = t;
    el.className = `feedback-banner tracker-msg ${type}`;
    el.hidden = !t;
    clearTimeout(msgTimer);
    if (t) {
      msgTimer = setTimeout(() => {
        el.hidden = true;
        el.textContent = '';
      }, 4000);
    }
  };

  const persist = () => HJ.update('tracker', () => list);
  const safeUrl = (u) => {
    try {
      const x = new URL(u);
      return /^https?:$/.test(x.protocol) ? x.href : '';
    } catch (_) {
      return '';
    }
  };

  function filtered() {
    const q = $('q').value.trim().toLowerCase();
    const b = $('board').value;
    return list.filter(
      (t) =>
        (!b || t.board === b) &&
        (!q || [t.title, t.company, t.notes].some((x) => String(x || '').toLowerCase().includes(q)))
    );
  }

  function refreshBoards() {
    const cur = $('board').value;
    const boards = Array.from(new Set(list.map((t) => t.board).filter(Boolean))).sort();
    $('board').textContent = '';
    $('board').append(new Option('All boards', ''));
    boards.forEach((b) => $('board').append(new Option(b, b)));
    $('board').value = boards.includes(cur) ? cur : '';
  }

  function deleteItem(t) {
    if (!confirm('Delete this job from the tracker?')) return;
    list = list.filter((x) => x !== t);
    persist();
    render();
  }

  function createTitleNode(t) {
    const href = safeUrl(t.url);
    if (href) {
      const a = document.createElement('a');
      a.href = href;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = t.title || '(untitled)';
      return a;
    }
    const span = document.createElement('span');
    span.textContent = t.title || '(untitled)';
    return span;
  }

  function cardEl(t) {
    const d = document.createElement('div');
    d.className = 'card';
    d.draggable = true;
    d.addEventListener('dragstart', (e) => e.dataTransfer.setData('text/plain', t.key));

    const title = document.createElement('div');
    title.className = 't';
    title.appendChild(createTitleNode(t));

    const company = Object.assign(document.createElement('div'), {
      className: 'c',
      textContent: t.company || ''
    });

    const badges = document.createElement('div');
    badges.className = 'card-badges';
    if (t.board) {
      badges.appendChild(Object.assign(document.createElement('span'), { className: 'pill pill-board', textContent: t.board }));
    }
    if (t.savedAt) {
      badges.appendChild(Object.assign(document.createElement('span'), { className: 'pill', textContent: t.savedAt }));
    }
    if (t.followUp) {
      badges.appendChild(Object.assign(document.createElement('span'), { className: 'pill pill-followup', textContent: 'Follow up ' + t.followUp }));
    }

    d.append(title);
    if (t.company) d.append(company);
    if (badges.childNodes.length) d.append(badges);

    if (t.notes) {
      d.append(Object.assign(document.createElement('div'), { className: 'card-notes', textContent: t.notes }));
    }

    const acts = document.createElement('div');
    acts.className = 'acts';
    const edit = Object.assign(document.createElement('button'), { type: 'button', className: 'card-btn', textContent: 'Edit' });
    edit.addEventListener('click', () => openDialog(t));
    const del = Object.assign(document.createElement('button'), { type: 'button', className: 'card-btn danger', textContent: 'Delete' });
    del.addEventListener('click', () => deleteItem(t));
    acts.append(edit, del);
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
        col.dataset.stage = stage;

        const mine = rows.filter((t) => t.stage === stage);

        const head = document.createElement('div');
        head.className = 'col-header';
        const titleWrap = document.createElement('div');
        titleWrap.className = 'col-title-wrap';
        titleWrap.append(
          Object.assign(document.createElement('span'), { className: 'stage-dot' }),
          Object.assign(document.createElement('span'), { textContent: stage })
        );
        const count = Object.assign(document.createElement('span'), { className: 'col-count', textContent: String(mine.length) });
        head.append(titleWrap, count);
        col.appendChild(head);

        col.addEventListener('dragover', (e) => {
          e.preventDefault();
          col.classList.add('over');
        });
        col.addEventListener('dragleave', () => col.classList.remove('over'));
        col.addEventListener('drop', (e) => {
          e.preventDefault();
          col.classList.remove('over');
          const t = list.find((x) => x.key === e.dataTransfer.getData('text/plain'));
          if (t) {
            t.stage = stage;
            persist();
            render();
          }
        });

        if (mine.length === 0) {
          col.appendChild(Object.assign(document.createElement('div'), { className: 'col-empty', textContent: 'Drop jobs here' }));
        } else {
          mine.forEach((t) => col.appendChild(cardEl(t)));
        }
        k.appendChild(col);
      }
    } else {
      const wrap = $('table');
      wrap.textContent = '';

      if (rows.length === 0) {
        wrap.appendChild(Object.assign(document.createElement('div'), { className: 'table-empty', textContent: 'No tracked jobs match your current filters.' }));
        return;
      }

      const tbl = document.createElement('table');
      tbl.innerHTML = '<thead><tr><th>Title</th><th>Company</th><th>Board</th><th>Stage</th><th>Saved</th><th>Follow up</th><th>Notes</th><th></th></tr></thead><tbody></tbody>';
      const body = tbl.querySelector('tbody');

      rows.forEach((t) => {
        const tr = document.createElement('tr');
        const first = document.createElement('td');
        first.appendChild(createTitleNode(t));
        tr.appendChild(first);

        tr.appendChild(Object.assign(document.createElement('td'), { textContent: t.company || '' }));
        tr.appendChild(Object.assign(document.createElement('td'), { textContent: t.board || '' }));

        const stageTd = document.createElement('td');
        const stageBadge = Object.assign(document.createElement('span'), {
          className: 'stage-badge',
          textContent: t.stage || 'Saved'
        });
        stageBadge.dataset.stage = t.stage || 'Saved';
        stageTd.appendChild(stageBadge);
        tr.appendChild(stageTd);

        [t.savedAt, t.followUp, t.notes].forEach((v) =>
          tr.appendChild(Object.assign(document.createElement('td'), { textContent: v || '' }))
        );

        const act = document.createElement('td');
        const actWrap = document.createElement('div');
        actWrap.className = 'table-actions';
        const e = Object.assign(document.createElement('button'), { type: 'button', className: 'card-btn', textContent: 'Edit' });
        e.addEventListener('click', () => openDialog(t));
        const d = Object.assign(document.createElement('button'), { type: 'button', className: 'card-btn danger', textContent: 'Delete' });
        d.addEventListener('click', () => deleteItem(t));
        actWrap.append(e, d);
        act.appendChild(actWrap);
        tr.appendChild(act);
        body.appendChild(tr);
      });

      wrap.appendChild(tbl);
    }
  }

  function openDialog(t) {
    const isNew = !t;
    const x = t || { title: '', company: '', url: '', board: 'manual', stage: 'Saved', notes: '', followUp: '' };
    const dlg = document.createElement('dialog');
    dlg.className = 'tracker-dialog';
    dlg.innerHTML = `
      <div class="dialog-head">
        <h2></h2>
        <button type="button" class="dialog-close" aria-label="Close">&times;</button>
      </div>
      <form method="dialog" class="dialog-form">
        <label class="dialog-field">Title
          <input class="form-input" name="title" required placeholder="e.g. Senior Frontend Engineer">
        </label>
        <label class="dialog-field">Company
          <input class="form-input" name="company" placeholder="e.g. Acme Corp">
        </label>
        <label class="dialog-field">URL
          <input class="form-input" name="url" type="url" placeholder="https://...">
        </label>
        <div class="dialog-grid">
          <label class="dialog-field">Stage
            <select class="form-select" name="stage"></select>
          </label>
          <label class="dialog-field">Follow-up date
            <input class="form-input" name="followUp" type="date">
          </label>
        </div>
        <label class="dialog-field">Notes
          <textarea class="form-input" name="notes" rows="3" placeholder="Recruiter name, interview prep, salary range..."></textarea>
        </label>
        <div class="dialog-actions">
          <button type="button" class="btn-action dialog-cancel">Cancel</button>
          <button type="submit" class="btn-primary" value="ok">Save</button>
        </div>
      </form>`;

    dlg.querySelector('h2').textContent = isNew ? 'Add job' : 'Edit job';
    const f = dlg.querySelector('form');
    HJ.STAGES.forEach((s) => f.stage.append(new Option(s, s)));
    ['title', 'company', 'url', 'stage', 'followUp', 'notes'].forEach((k) => (f[k].value = x[k] || ''));

    dlg.querySelector('.dialog-close').addEventListener('click', () => dlg.close('cancel'));
    dlg.querySelector('.dialog-cancel').addEventListener('click', () => dlg.close('cancel'));
    dlg.addEventListener('click', (e) => {
      if (e.target === dlg) dlg.close('cancel');
    });

    dlg.addEventListener('close', () => {
      if (dlg.returnValue === 'ok') {
        ['title', 'company', 'url', 'stage', 'followUp', 'notes'].forEach((k) => (x[k] = f[k].value));
        if (isNew) {
          x.key = 'manual:' + Date.now();
          x.savedAt = HJ.today();
          list.unshift(x);
        }
        persist();
        render();
      }
      dlg.remove();
    });

    document.body.appendChild(dlg);
    dlg.showModal();
  }

  $('q').addEventListener('input', render);
  $('board').addEventListener('change', render);
  $('view').addEventListener('click', () => {
    tableView = !tableView;
    render();
  });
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
      list.push({
        key,
        title: r.title,
        company: r.company || '',
        board: r.board || 'import',
        url: safeUrl(r.url),
        stage: HJ.STAGES.includes(r.stage) ? r.stage : 'Saved',
        savedAt: r.savedAt || HJ.today(),
        followUp: r.followUp || '',
        notes: r.notes || ''
      });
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

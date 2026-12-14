(async function () {
  const $ = (id) => document.getElementById(id);
  let s = (await HJ.load()).settings;

  const save = (fn) => HJ.update('settings', (cur) => { fn(cur); s = cur; return cur; });
  const say = (t) => { $('msg').textContent = t; setTimeout(() => ($('msg').textContent = ''), 4000); };

  function renderChips() {
    document.querySelectorAll('.chips').forEach((box) => {
      const key = box.dataset.key;
      box.textContent = '';
      (s[key] || []).forEach((val, i) => {
        const chip = document.createElement('span');
        chip.className = 'chip';
        chip.append(document.createTextNode(val));
        const x = document.createElement('button');
        x.type = 'button';
        x.textContent = '×';
        x.setAttribute('aria-label', 'Remove ' + val);
        x.addEventListener('click', () => save((c) => c[key].splice(i, 1)).then(renderChips));
        chip.appendChild(x);
        box.appendChild(chip);
      });
    });
  }

  document.querySelectorAll('.adder').forEach((input) => {
    const key = input.previousElementSibling.dataset.key;
    const add = (raw) => {
      const items = raw.split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean);
      if (!items.length) return;
      save((c) => {
        for (const it of items) if (!c[key].some((e) => e.toLowerCase() === it.toLowerCase())) c[key].push(it);
      }).then(renderChips);
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { add(input.value); input.value = ''; } });
    input.addEventListener('paste', (e) => {
      const t = (e.clipboardData || window.clipboardData).getData('text');
      if (/[\n,;]/.test(t)) { e.preventDefault(); add(t); }
    });
  });

  $('viewedMode').value = s.viewedMode;
  $('applicantLimit').value = s.applicantLimit;
  $('autoMarkApplied').checked = s.autoMarkApplied;
  $('plan').value = s.plan;
  $('viewedMode').addEventListener('change', (e) => save((c) => (c.viewedMode = e.target.value)));
  $('applicantLimit').addEventListener('change', (e) => save((c) => (c.applicantLimit = Math.max(1, parseInt(e.target.value, 10) || 100))));
  $('autoMarkApplied').addEventListener('change', (e) => save((c) => (c.autoMarkApplied = e.target.checked)));
  $('plan').addEventListener('change', (e) => save((c) => (c.plan = e.target.value)));

  $('export').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify({ hidejobs: 1, settings: s }, null, 2)], { type: 'application/json' });
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: 'hidejobs-settings.json' });
    a.click();
    URL.revokeObjectURL(a.href);
  });
  $('import').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const j = JSON.parse(await f.text());
      if (!j || !j.settings || typeof j.settings !== 'object') throw new Error('bad file');
      await save((c) => { Object.assign(c, HJ.mergeSettings(j.settings)); });
      location.reload();
    } catch (_) { say('That file is not a valid settings export.'); }
  });

  $('clearState').addEventListener('click', async () => {
    if (!confirm('Forget every applied, dismissed and viewed job?')) return;
    await chrome.storage.local.remove(['state']);
    say('History cleared.');
  });
  $('wipe').addEventListener('click', async () => {
    if (!confirm('Delete ALL Job Search Filter data (settings, history, tracker)? Outreach queue and Cadence settings will be kept.')) return;
    await chrome.storage.local.remove(['settings', 'state', 'tracker', 'selectorOverrides', 'stats', 'reports', 'ui']);
    try { await chrome.storage.sync.clear(); } catch (_) { /* ignore */ }
    await chrome.storage.local.set({ settings: HJ.mergeSettings() });
    location.reload();
  });

  renderChips();
})();

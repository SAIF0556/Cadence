(async function () {
  const $ = (id) => document.getElementById(id);
  let s = (await HJ.load()).settings;
  let msgTimer = null;

  const save = (fn) => HJ.update('settings', (cur) => { fn(cur); s = cur; return cur; });
  const say = (t, type = 'success') => {
    const el = $('msg');
    el.textContent = t;
    el.className = `feedback-banner options-msg ${type}`;
    el.hidden = !t;
    clearTimeout(msgTimer);
    if (t) {
      msgTimer = setTimeout(() => {
        el.hidden = true;
        el.textContent = '';
      }, 4000);
    }
  };

  function renderChips() {
    document.querySelectorAll('.chips').forEach((box) => {
      const key = box.dataset.key;
      box.textContent = '';
      (s[key] || []).forEach((val) => {
        const chip = document.createElement('span');
        chip.className = 'chip';
        chip.append(document.createTextNode(val));
        const x = document.createElement('button');
        x.type = 'button';
        x.textContent = '×';
        x.setAttribute('aria-label', 'Remove ' + val);
        x.addEventListener('click', () =>
          save((c) => {
            c[key] = (c[key] || []).filter((item) => item !== val);
          }).then(renderChips)
        );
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
        if (!Array.isArray(c[key])) c[key] = [];
        for (const it of items) {
          if (!c[key].some((e) => e.toLowerCase() === it.toLowerCase())) c[key].push(it);
        }
      }).then(renderChips);
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        add(input.value);
        input.value = '';
      }
    });
    input.addEventListener('paste', (e) => {
      const t = (e.clipboardData || window.clipboardData).getData('text');
      if (/[\n,;]/.test(t)) {
        e.preventDefault();
        add(t);
      }
    });
  });

  $('viewedMode').value = s.viewedMode;
  $('applicantLimit').value = s.applicantLimit;
  $('autoMarkApplied').checked = s.autoMarkApplied;
  $('plan').value = s.plan;
  $('viewedMode').addEventListener('change', (e) => save((c) => (c.viewedMode = e.target.value)));
  $('applicantLimit').addEventListener('change', (e) =>
    save((c) => (c.applicantLimit = Math.max(1, parseInt(e.target.value, 10) || 100)))
  );
  $('autoMarkApplied').addEventListener('change', (e) => save((c) => (c.autoMarkApplied = e.target.checked)));
  $('plan').addEventListener('change', (e) => save((c) => (c.plan = e.target.value)));

  $('export').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify({ hidejobs: 1, settings: s }, null, 2)], { type: 'application/json' });
    const a = Object.assign(document.createElement('a'), {
      href: URL.createObjectURL(blob),
      download: 'hidejobs-settings.json'
    });
    a.click();
    URL.revokeObjectURL(a.href);
  });

  $('import').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const j = JSON.parse(await f.text());
      if (!j || !j.settings || typeof j.settings !== 'object') throw new Error('bad file');
      const merged = HJ.mergeSettings(j.settings);
      ['blockedCompanies', 'blockedKeywords', 'keywordExceptions'].forEach((k) => {
        if (!Array.isArray(merged[k])) merged[k] = [];
      });
      merged.applicantLimit = Math.max(1, Number(merged.applicantLimit) || 100);
      await save((c) => {
        Object.assign(c, merged);
      });
      location.reload();
    } catch (_) {
      say('That file is not a valid settings export.', 'error');
    }
    e.target.value = '';
  });

  $('clearState').addEventListener('click', async () => {
    if (!confirm('Forget every applied, dismissed and viewed job?')) return;
    await chrome.storage.local.remove(['state']);
    say('History cleared.', 'success');
  });

  $('wipe').addEventListener('click', async () => {
    if (!confirm('Delete ALL Job Search Filter data (settings, history, tracker)? Outreach queue and Cadence settings will be kept.')) return;
    await chrome.storage.local.remove(['settings', 'state', 'tracker', 'selectorOverrides', 'stats', 'reports', 'ui']);
    try {
      await chrome.storage.sync.clear();
    } catch (_) {
      /* ignore */
    }
    await chrome.storage.local.set({ settings: HJ.mergeSettings() });
    location.reload();
  });

  renderChips();
})();

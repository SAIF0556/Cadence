/*
 * Sticky right-side control panel injected into job boards.
 * Lives in a Shadow DOM so the site's CSS cannot affect it. Reads and writes the same
 * chrome.storage settings as the popup, so every surface stays in sync.
 */
(function (root) {
  const HJ = (root.HJ = root.HJ || {});

  const NAMES = {
    applied: 'Applied jobs', dismissed: 'Dismissed jobs', promoted: 'Promoted listings', viewed: 'Viewed jobs',
    reposted: 'Reposted jobs', applicants: 'Too many applicants', company: 'Blocked companies', keyword: 'Blocked keywords',
  };

  const CSS = `
    :host { all: initial; }
    .wrap { position: fixed; z-index: 2147483001; right: 0; top: 50%; transform: translateY(-50%);
      display: flex; align-items: flex-start; font: 500 13px/1.35 system-ui, sans-serif; color: #0f172a; }
    .tab { writing-mode: vertical-rl; cursor: pointer; padding: 12px 6px; border: 1px solid #cbd5e1; border-right: 0;
      border-radius: 8px 0 0 8px; background: #fff; color: inherit; font: 600 12px/1 system-ui, sans-serif; }
    .tab:hover, .tab:focus-visible { background: #0f172a; color: #fff; outline: none; }
    .body { width: 230px; padding: 10px 12px; background: #fff; border: 1px solid #cbd5e1; border-right: 0;
      border-radius: 0 0 0 10px; box-shadow: -4px 6px 24px rgba(15, 23, 42, .18); }
    .collapsed .body { display: none; }
    .head, li { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .head { font-weight: 700; margin-bottom: 2px; }
    .status { margin: 0 0 6px; color: #64748b; font-size: 12px; }
    ul { list-style: none; margin: 0; padding: 0; }
    li { padding: 5px 0; border-top: 1px solid #e2e8f0; }
    li.locked { opacity: .55; }
    .sub { display: block; color: #64748b; font-size: 11px; font-weight: 400; }
    .switch { position: relative; flex: none; width: 34px; height: 20px; }
    .switch input { position: absolute; inset: 0; opacity: 0; margin: 0; cursor: pointer; width: 100%; height: 100%; }
    .slider { position: absolute; inset: 0; border-radius: 20px; background: #94a3b8; transition: background .15s; pointer-events: none; }
    .slider::after { content: ''; position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%;
      background: #fff; transition: transform .15s; }
    input:checked + .slider { background: #16a34a; }
    input:checked + .slider::after { transform: translateX(14px); }
    input:focus-visible + .slider { outline: 2px solid #2563eb; outline-offset: 2px; }
    input:disabled { cursor: not-allowed; }
    @media (prefers-color-scheme: dark) {
      .wrap { color: #f1f5f9; }
      .tab, .body { background: #1e293b; border-color: #475569; }
      .tab:hover, .tab:focus-visible { background: #f1f5f9; color: #0f172a; }
      li { border-color: #334155; }
      .status, .sub { color: #94a3b8; }
    }
    @media (prefers-reduced-motion: reduce) { .slider, .slider::after { transition: none; } }
    @media (max-width: 700px) { .body { width: 200px; } }
  `;

  /**
   * Mounts the panel. Returns { render(data, counts) }.
   * data: result of HJ.load(); counts: { reason: n } for the current page.
   */
  HJ.mountPanel = function (initialCollapsed) {
    const host = document.createElement('div');
    host.className = 'hj-ui hj-panel-host';
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = CSS;
    const wrap = document.createElement('div');
    wrap.className = 'wrap' + (initialCollapsed ? ' collapsed' : '');
    shadow.append(style, wrap);

    let collapsed = !!initialCollapsed;
    let last = null;
    let lastSig = '';

    const mk = (tag, cls, txt) => {
      const e = document.createElement(tag);
      if (cls) e.className = cls;
      if (txt != null) e.textContent = txt;
      return e;
    };

    function toggleSwitch(label, checked, disabled, onChange) {
      const lab = mk('label', 'switch');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = checked;
      input.disabled = disabled;
      input.setAttribute('aria-label', label);
      input.addEventListener('change', () => onChange(input.checked));
      lab.append(input, mk('span', 'slider'));
      return lab;
    }

    function draw() {
      if (!last) return;
      const { data, counts } = last;
      const s = data.settings;
      const total = Object.values(counts).reduce((a, b) => a + b, 0);
      wrap.className = 'wrap' + (collapsed ? ' collapsed' : '');
      wrap.textContent = '';

      const tab = mk('button', 'tab', collapsed ? 'Filters' : 'Hide ›');
      tab.type = 'button';
      tab.setAttribute('aria-expanded', String(!collapsed));
      tab.title = collapsed ? 'Show filter panel' : 'Collapse filter panel';
      tab.addEventListener('click', () => {
        collapsed = !collapsed;
        HJ.update('ui', (u) => { u.panelCollapsed = collapsed; return u; });
        lastSig = '';
        draw();
      });

      const body = mk('div', 'body');
      const head = mk('div', 'head');
      head.append(mk('span', '', 'Job Search Filter'),
        toggleSwitch('Filtering enabled', !s.paused, false, (on) => HJ.update('settings', (c) => { c.paused = !on; return c; })));
      body.append(head, mk('p', 'status', s.paused ? 'Paused' : `${total} hidden on this page`));

      const ul = mk('ul');
      for (const f of HJ.FILTERS) {
        const ok = HJ.allowed(f, s.plan);
        const li = mk('li', ok ? '' : 'locked');
        const name = mk('span', '', NAMES[f]);
        if (!ok) name.appendChild(mk('span', 'sub', 'Pro Filter plan'));
        else if (counts[f]) name.appendChild(mk('span', 'sub', `${counts[f]} on this page`));
        li.append(name, toggleSwitch(NAMES[f], !!s.filters[f] && ok, !ok || s.paused,
          (on) => HJ.update('settings', (c) => { c.filters[f] = on; return c; })));
        ul.appendChild(li);
      }
      body.appendChild(ul);
      wrap.append(tab, body);
    }

    return {
      host,
      render(data, counts) {
        last = { data, counts: counts || {} };
        // Skip redraws when nothing visible changed (render is called on every page pass).
        const sig = JSON.stringify([data.settings.paused, data.settings.plan, data.settings.filters, last.counts, collapsed]);
        if (sig === lastSig) return;
        lastSig = sig;
        draw();
      },
    };
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = HJ;
})(typeof globalThis !== 'undefined' ? globalThis : this);

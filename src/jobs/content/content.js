/*
 * Content script: applies filters, shows the hidden-count banner, records dismiss / view / apply.
 * Filtering runs entirely on-device. It never reads form fields and never clicks anything for the user.
 */
(async function () {
  const HJ = globalThis.HJ;
  if (!HJ || !HJ.adapterFor) return;

  let data = await HJ.load();
  const adapter = HJ.adapterFor(location.hostname, data.selectorOverrides);
  if (!adapter) return;

  const sessionKeep = new Set();        // jobs opened this session stay visible until the next navigation
  const countedToday = new Set();       // keys already counted in today's "hidden" stat
  let counts = {};                      // reason -> number hidden on this page
  let showHidden = false;
  let lastUrl = location.href;
  let banner = null;
  let timer = null;
  let noCardsTimer = null;

  // ---------- helpers ----------
  const el = (tag, cls, txt) => {
    const e = document.createElement(tag);
    e.className = cls || '';
    if (txt != null) e.textContent = txt;
    return e;
  };

  function labelCounts() {
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    const parts = Object.entries(counts).filter(([, n]) => n).map(([r, n]) => `${n} ${HJ.REASON_LABELS[r]}`);
    return { total, text: parts.join(', ') };
  }

  // ---------- core pass ----------
  function pass() {
    if (!document.body) return;
    const cards = adapter.findCards();
    counts = {};
    let found = 0;
    const newlyHidden = [];

    for (const card of cards) {
      const job = adapter.read(card);
      if (!job) continue;
      found++;
      stampCompany(card, job);
      initCard(card, job);
      const verdict = HJ.evaluate(job, data.settings, data.state, { keep: sessionKeep });
      if (!verdict) {
        delete card.dataset.hj;
        delete card.dataset.hjReason;
        continue;
      }
      counts[verdict.reason] = (counts[verdict.reason] || 0) + 1;
      card.dataset.hjReason = HJ.REASON_LABELS[verdict.reason];
      card.dataset.hj = showHidden && verdict.mode === 'hide' ? 'reveal' : verdict.mode;
      const key = HJ.jobKey(job);
      if (!countedToday.has(key)) { countedToday.add(key); newlyHidden.push(key); }
      const unhide = card.querySelector(':scope > .hj-actions .hj-unhide');
      if (unhide) unhide.hidden = !(showHidden || verdict.mode === 'dim');
    }

    if (newlyHidden.length) bumpStats(newlyHidden.length);
    renderBanner();
    renderPanel();
    watchForEmpty(found);
  }

  // ---------- sticky side panel ----------
  let panel = null;
  let panelStarting = false;
  async function renderPanel() {
    if (!HJ.mountPanel) return;
    if (!panel) {
      if (panelStarting) return;
      panelStarting = true;
      let collapsed = false;
      try { collapsed = !!((await chrome.storage.local.get('ui')).ui || {}).panelCollapsed; } catch (_) {}
      panel = HJ.mountPanel(collapsed);
      document.documentElement.appendChild(panel.host);
    }
    panel.render(data, counts);
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(pass, 40);
  }

  // ---------- per-card controls ----------
  function initCard(card, job) {
    card.dataset.hjKey = HJ.jobKey(job);
    if (card.querySelector(':scope > .hj-actions')) return;
    card.dataset.hjInit = '1';
    if (getComputedStyle(card).position === 'static') card.style.position = 'relative';

    const box = el('div', 'hj-ui hj-actions');
    const mk = (label, title, fn, extra) => {
      const b = el('button', 'hj-btn ' + (extra || ''), label);
      b.type = 'button';
      b.title = title;
      b.addEventListener('click', (ev) => { ev.preventDefault(); ev.stopPropagation(); fn(); });
      box.appendChild(b);
      return b;
    };
    mk('Save', 'Save to HideJobs tracker', () => saveToTracker(card, 'Saved'));
    mk('Hide company', 'Always hide jobs from this company', () => {
      const c = (card.dataset.hjCompany || '').trim();
      if (!c) return;
      HJ.update('settings', (s) => {
        if (!s.blockedCompanies.includes(c)) s.blockedCompanies.push(c);
        s.filters.company = true;
        return s;
      });
    }, 'hj-hidecompany');
    const u = mk('Unhide', 'Show this job again', () => {
      const key = card.dataset.hjKey;
      HJ.update('state', (st) => { st.unhidden[key] = Date.now(); return st; });
    }, 'hj-unhide');
    u.hidden = true;
    card.appendChild(box);
  }

  // Keep a company string on the card for the "Hide company" button.
  function stampCompany(card, job) { card.dataset.hjCompany = job.company || ''; }

  // ---------- banner (F-11) ----------
  function renderBanner() {
    const { total, text } = labelCounts();
    if (!total && !showHidden) { if (banner) banner.remove(), (banner = null); return; }
    if (!banner) {
      banner = el('div', 'hj-ui hj-banner');
      banner.setAttribute('role', 'status');
      document.documentElement.appendChild(banner);
    }
    banner.className = 'hj-ui hj-banner';
    banner.textContent = '';
    banner.appendChild(el('span', '', total ? `${total} hidden: ${text}` : 'Nothing hidden on this page'));
    const b = el('button', 'hj-btn', showHidden ? 'Hide again' : 'Show hidden');
    b.type = 'button';
    b.addEventListener('click', () => { showHidden = !showHidden; pass(); });
    banner.appendChild(b);
  }

  // Diagnostics contain no job content: only the board and URL path (no query string).
  const sentReports = new Set();
  function sendReport(auto) {
    const sig = adapter.id + location.pathname;
    if (auto && sentReports.has(sig)) return;
    sentReports.add(sig);
    const report = { board: adapter.id, path: location.pathname, kind: 'selectors-failed', auto, at: Date.now() };
    HJ.update('reports', (r) => {
      const list = Array.isArray(r.list) ? r.list : [];
      list.push({ board: report.board, path: report.path, at: report.at });
      return { list: list.slice(-20) };
    });
    try { chrome.runtime.sendMessage({ type: 'hj:report', report }); } catch (_) { /* extension reloaded */ }
  }

  // Failure state: selectors matched nothing on a page that should be a list.
  function watchForEmpty(found) {
    clearTimeout(noCardsTimer);
    if (found || !adapter.isListPage(location)) return;
    noCardsTimer = setTimeout(() => {
      if (adapter.findCards().some((c) => adapter.read(c))) return;
      if (banner) banner.remove();
      banner = el('div', 'hj-ui hj-banner hj-warn');
      banner.setAttribute('role', 'status');
      banner.appendChild(el('span', '', 'Filters paused on this page, we are fixing it.'));
      sendReport(true); // automatic: reaches the local dev receiver once per board + path
      const b = el('button', 'hj-btn', 'Report');
      b.type = 'button';
      b.addEventListener('click', () => {
        sendReport(false);
        b.textContent = 'Reported';
        b.disabled = true;
      });
      banner.appendChild(b);
      document.documentElement.appendChild(banner);
    }, 6000);
  }

  // ---------- recording state ----------
  function bumpStats(n) {
    HJ.update('stats', (s) => { const d = HJ.today(); s[d] = (s[d] || 0) + n; return s; });
  }

  function markViewed(key) {
    sessionKeep.add(key); // do not yank the job the user is reading out of the list
    HJ.update('state', (st) => { if (!st.viewed[key]) st.viewed[key] = Date.now(); return st; });
  }

  function markDismissed(key) {
    HJ.update('state', (st) => { st.dismissed[key] = Date.now(); return st; });
    sessionKeep.delete(key);
  }

  function markApplied(jobId, hint) {
    if (!jobId || !data.settings.autoMarkApplied) return;
    const key = adapter.id + ':' + jobId;
    HJ.update('state', (st) => { st.applied[key] = Date.now(); return st; });
    HJ.update('tracker', (list) => {
      const i = list.findIndex((t) => t.key === key);
      if (i >= 0) { if (list[i].stage === 'Saved') list[i].stage = 'Applied'; }
      else if (hint) list.unshift(Object.assign({ key, board: adapter.id, stage: 'Applied', savedAt: HJ.today() }, hint));
      return list;
    });
  }

  function saveToTracker(card, stage) {
    const job = adapter.read(card);
    if (!job) return;
    const key = HJ.jobKey(job);
    HJ.update('tracker', (list) => {
      if (!list.some((t) => t.key === key)) {
        list.unshift({ key, board: job.board, title: job.title, company: job.company, url: job.url, stage, savedAt: HJ.today(), notes: '', followUp: '' });
      }
      return list;
    });
  }

  // ---------- event wiring ----------
  const cardOf = (t) => (t && t.closest ? t.closest('[data-hj-key]') : null);
  const matchesAny = (node, sels) => !!(sels && sels.length && node.closest && node.closest(sels.join(',')));
  const looksLikeApply = (node) => {
    const b = node.closest && node.closest('button, a, [role="button"]');
    if (!b) return false;
    const label = ((b.getAttribute('aria-label') || '') + ' ' + (b.innerText || '')).trim();
    return /^(submit application|apply( now| on company site| on employer site)?|easy apply|apply with indeed)$/i.test(label.replace(/\s+/g, ' ')) ||
      /submit application/i.test(label) || matchesAny(b, adapter.applyBtn);
  };

  document.addEventListener('click', (ev) => {
    const t = ev.target;
    if (!t || (t.closest && t.closest('.hj-ui'))) return;
    const card = cardOf(t);
    if (card) {
      if (matchesAny(t, adapter.dismiss)) return markDismissed(card.dataset.hjKey);
      return markViewed(card.dataset.hjKey);
    }
    // Apply detection: only the click target's own label is inspected, never any form field.
    if (looksLikeApply(t)) {
      const jobId = adapter.currentJobId ? adapter.currentJobId(location.href) : null;
      const cur = jobId && document.querySelector(`[data-hj-key="${CSS.escape(adapter.id + ':' + jobId)}"]`);
      const job = cur ? adapter.read(cur) : null;
      markApplied(jobId, job && { title: job.title, company: job.company, url: job.url });
    }
  }, true);

  // Cross-tab / popup sync: re-evaluate immediately when job filter storage keys change.
  const HJ_KEYS = ['settings', 'state', 'tracker', 'selectorOverrides', 'stats'];
  chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area !== 'local') return;
    if (!HJ_KEYS.some((k) => Object.prototype.hasOwnProperty.call(changes, k))) return;
    data = await HJ.load();
    schedule();
  });

  chrome.runtime.onMessage.addListener((msg, _s, send) => {
    if (msg && msg.type === 'hj:getCounts') {
      const { total } = labelCounts();
      send({ board: adapter.id, counts, total, paused: data.settings.paused });
    }
  });

  const observer = new MutationObserver((muts) => {
    const real = muts.some((m) => Array.from(m.addedNodes).some((n) => !(n.nodeType === 1 && n.classList.contains('hj-ui')) && !(n.nodeType === 1 && n.closest && n.closest('.hj-ui'))));
    if (real) schedule();
  });
  const start = () => {
    observer.observe(document.documentElement, { childList: true, subtree: true });
    pass();
  };
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start, { once: true });

  // Single-page navigation: reset per-page session state when the URL changes.
  // Selecting a job in the list only changes the "current job" param, which must NOT reset the
  // keep-visible set, otherwise a job you just opened would vanish while you read it.
  const pageSig = () => {
    const u = new URL(location.href);
    ['currentJobId', 'vjk', 'jk', 'jl', 'lvk'].forEach((p) => u.searchParams.delete(p));
    return u.pathname + '?' + u.searchParams.toString();
  };
  let lastSig = pageSig();
  setInterval(() => {
    if (location.href === lastUrl) return;
    lastUrl = location.href;
    const sig = pageSig();
    if (sig !== lastSig) { lastSig = sig; sessionKeep.clear(); }
    schedule();
  }, 800);
})();

/* chrome.storage.local is the source of truth for all state (PRD F-12, section 8). */
(function (root) {
  const HJ = (root.HJ = root.HJ || {});
  const EMPTY_STATE = () => ({ applied: {}, dismissed: {}, viewed: {}, firstSeen: {}, unhidden: {} });

  HJ.mergeSettings = function (saved) {
    const d = HJ.DEFAULT_SETTINGS;
    const s = Object.assign({}, d, saved || {});
    s.filters = Object.assign({}, d.filters, (saved && saved.filters) || {});
    return s;
  };

  HJ.load = async function () {
    const r = await chrome.storage.local.get(['settings', 'state', 'tracker', 'selectorOverrides', 'stats']);
    return {
      settings: HJ.mergeSettings(r.settings),
      state: Object.assign(EMPTY_STATE(), r.state || {}),
      tracker: r.tracker || [],
      selectorOverrides: r.selectorOverrides || {},
      stats: r.stats || {},
    };
  };

  // Serialise writes inside one context so rapid clicks cannot clobber each other.
  let chain = Promise.resolve();
  HJ.update = function (key, fn) {
    chain = chain.then(async () => {
      const r = await chrome.storage.local.get(key);
      let cur = r[key];
      if (key === 'settings') cur = HJ.mergeSettings(cur);
      else if (key === 'state') cur = Object.assign(EMPTY_STATE(), cur || {});
      else if (key === 'tracker') cur = cur || [];
      else cur = cur || {};
      const next = fn(cur) || cur;
      await chrome.storage.local.set({ [key]: next });
      return next;
    }).catch((e) => console.warn('[HideJobs] storage update failed', e));
    return chain;
  };

  HJ.today = () => new Date().toISOString().slice(0, 10);

  if (typeof module !== 'undefined' && module.exports) module.exports = HJ;
})(typeof globalThis !== 'undefined' ? globalThis : this);

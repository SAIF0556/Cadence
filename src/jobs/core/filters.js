/* Pure filtering logic. No DOM / chrome.* access, so it is unit-testable in Node. */
(function (root) {
  const HJ = (root.HJ = root.HJ || {});

  HJ.FILTERS = ['applied', 'dismissed', 'promoted', 'viewed', 'reposted', 'applicants', 'company', 'keyword'];

  // PRD section 6.1 tiers. B = Basic (free), P = Pro Filter.
  HJ.TIERS = {
    applied: 'B', dismissed: 'B', promoted: 'B', viewed: 'B',
    reposted: 'P', applicants: 'P', company: 'P', keyword: 'P',
  };

  HJ.REASON_LABELS = {
    applied: 'applied', dismissed: 'dismissed', promoted: 'promoted', viewed: 'viewed',
    reposted: 'reposted', applicants: 'high applicants', company: 'company', keyword: 'keyword',
  };

  HJ.DEFAULT_SETTINGS = {
    paused: false,
    // No billing backend exists yet, so every build defaults to 'pro'. Gating is
    // enforced through HJ.allowed(), so switching the default to 'basic' later is a one-line change.
    plan: 'pro',
    filters: {
      applied: true, dismissed: true, promoted: true, viewed: false,
      reposted: false, applicants: false, company: true, keyword: true,
    },
    viewedMode: 'dim', // 'dim' | 'hide'
    applicantLimit: 100,
    blockedCompanies: [], // entries may use "Google|Alphabet" for aliases
    blockedKeywords: [],
    keywordExceptions: [],
    autoMarkApplied: true,
    showUpsell: true,
  };

  HJ.allowed = function (filter, plan) {
    return HJ.TIERS[filter] === 'B' || plan === 'pro' || plan === 'ai';
  };

  HJ.jobKey = (job) => job.board + ':' + job.id;

  HJ.normalizeCompany = function (s) {
    return String(s || '')
      .toLowerCase()
      .replace(/[.,'’]/g, '')
      .replace(/\b(inc|llc|ltd|corp|corporation|co|gmbh|plc|company)\b/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  };

  HJ.companyBlocked = function (company, list) {
    const norm = HJ.normalizeCompany(company);
    if (!norm) return false;
    for (const entry of list || []) {
      for (const alias of String(entry).split('|')) {
        const e = HJ.normalizeCompany(alias);
        if (e && (norm === e || norm.startsWith(e + ' '))) return true;
      }
    }
    return false;
  };

  HJ.keywordHit = function (text, list) {
    const hay = String(text || '').toLowerCase();
    for (const k of list || []) {
      const kw = String(k).trim().toLowerCase();
      if (kw && hay.includes(kw)) return kw;
    }
    return null;
  };

  /** "Over 100 people clicked apply" -> 101, "57 applicants" -> 57, nothing -> null. */
  HJ.parseApplicants = function (text) {
    const t = String(text || '');
    let m = t.match(/over\s+(\d[\d,]*)\s+(?:people|applicants|applications)/i);
    if (m) return parseInt(m[1].replace(/,/g, ''), 10) + 1;
    m = t.match(/(\d[\d,]*)(\+)?\s+(?:applicants|applications|people clicked apply)/i);
    if (m) return parseInt(m[1].replace(/,/g, ''), 10) + (m[2] ? 1 : 0);
    return null;
  };

  /** Flags from the text of a card's status area (not its title). */
  HJ.detectFlags = function (text) {
    const t = String(text || '');
    return {
      promoted: /\b(promoted|sponsored)\b/i.test(t),
      applied: /\bapplied\b/i.test(t),
      viewed: /\bviewed\b/i.test(t),
      reposted: /\breposted\b/i.test(t),
    };
  };

  /**
   * Decide what to do with a job.
   * job: {board,id,title,company,text,applicants,flags:{...}}
   * state: {applied,dismissed,viewed,firstSeen,unhidden} -> maps keyed by jobKey
   * returns null (show) or {reason, mode: 'hide'|'dim'}
   */
  HJ.evaluate = function (job, settings, state, opts) {
    if (settings.paused) return null;
    const key = HJ.jobKey(job);
    const keep = (opts && opts.keep) || null; // keys kept visible this session (e.g. just opened)
    if (state.unhidden && state.unhidden[key]) return null;
    if (keep && keep.has(key)) return null;
    const on = (f) => settings.filters[f] && HJ.allowed(f, settings.plan);
    const flags = job.flags || {};

    if (on('applied') && (state.applied[key] || flags.applied)) return { reason: 'applied', mode: 'hide' };
    if (on('dismissed') && state.dismissed[key]) return { reason: 'dismissed', mode: 'hide' };
    if (on('promoted') && flags.promoted) return { reason: 'promoted', mode: 'hide' };
    if (on('viewed') && (state.viewed[key] || flags.viewed)) return { reason: 'viewed', mode: settings.viewedMode === 'hide' ? 'hide' : 'dim' };
    if (on('reposted') && flags.reposted) return { reason: 'reposted', mode: 'hide' };
    if (on('applicants') && job.applicants != null && job.applicants > settings.applicantLimit) return { reason: 'applicants', mode: 'hide' };
    if (on('company') && HJ.companyBlocked(job.company, settings.blockedCompanies)) return { reason: 'company', mode: 'hide' };
    if (on('keyword')) {
      const hay = (job.title || '') + ' ' + (job.text || '');
      if (HJ.keywordHit(hay, settings.blockedKeywords) && !HJ.keywordHit(hay, settings.keywordExceptions)) {
        return { reason: 'keyword', mode: 'hide' };
      }
    }
    return null;
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = HJ;
})(typeof globalThis !== 'undefined' ? globalThis : this);

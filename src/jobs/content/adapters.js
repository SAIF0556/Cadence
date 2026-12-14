/*
 * One adapter per job board, all exposing the same shape (PRD section 8):
 *   cards      CSS selectors that match a job card in a results list
 *   jobId(card)  stable job id (the string `id` is the board name)
 *   title/company/state/text/dismiss  selectors relative to a card
 *   currentJobId(url)  id of the job open in the detail pane (for apply detection)
 *   applyBtn   selectors for apply / submit controls
 *
 * IMPORTANT: these selectors were written from knowledge of each board's markup and have NOT been
 * verified against the live sites. Boards change markup often, so every field can be overridden at
 * runtime from chrome.storage.local key "selectorOverrides" ({ [adapterId]: { cards: [...], ... } }),
 * which is where a remote config (data only, never code) plugs in.
 */
(function (root) {
  const HJ = (root.HJ = root.HJ || {});
  const fromHref = (card, re) => {
    const a = card.querySelector('a[href]');
    const m = a && a.getAttribute('href').match(re);
    return m ? m[1] : null;
  };

  const ADAPTERS = [
    {
      id: 'linkedin',
      hosts: /(^|\.)linkedin\.com$/,
      listPath: /^\/jobs\//,
      cards: ['li[data-occludable-job-id]', 'li.jobs-search-results__list-item', 'div.job-card-container[data-job-id]', 'li.scaffold-layout__list-item'],
      title: ['.job-card-list__title', 'a.job-card-container__link', '.job-card-list__title--link'],
      company: ['.artdeco-entity-lockup__subtitle', '.job-card-container__primary-description', '.job-card-container__company-name'],
      state: ['.job-card-container__footer-wrapper', '.job-card-container__footer-job-state', '.job-card-list__footer-wrapper', '.artdeco-entity-lockup__caption + *'],
      dismiss: ['button[aria-label^="Dismiss"]', 'button.job-card-container__action'],
      applyBtn: ['button.jobs-apply-button', 'button[aria-label*="Submit application"]', 'a.jobs-apply-button'],
      jobId(card) {
        return card.getAttribute('data-occludable-job-id') ||
          card.getAttribute('data-job-id') ||
          (card.querySelector('[data-job-id]') || {}).getAttribute?.('data-job-id') ||
          fromHref(card, /\/jobs\/view\/(\d+)/);
      },
      // Structural fallback for LinkedIn's newer, hashed-class layout (e.g. /jobs/search-results/):
      // find job links, then climb to the largest ancestor that still holds only that one job id.
      fallbackCards(rootEl) {
        const re = /\/jobs\/view\/(\d+)/;
        const idOf = (a) => { const m = (a.getAttribute('href') || '').match(re); return m && m[1]; };
        const ids = (el) => new Set(Array.from(el.querySelectorAll('a[href*="/jobs/view/"]')).map(idOf).filter(Boolean));
        const out = new Map();
        for (const a of (rootEl || document).querySelectorAll('a[href*="/jobs/view/"]')) {
          const id = idOf(a);
          if (!id || out.has(id)) continue;
          let card = a;
          for (let p = a.parentElement; p && p !== document.body; p = p.parentElement) {
            if (ids(p).size > 1) break;
            card = p;
            if (p.matches('li, [role="listitem"], [data-job-id], [data-occludable-job-id]')) break;
          }
          if (card !== a) out.set(id, card);
        }
        return Array.from(out.values());
      },
      currentJobId(url) {
        const u = new URL(url);
        return u.searchParams.get('currentJobId') || (u.pathname.match(/\/jobs\/view\/(\d+)/) || [])[1] || null;
      },
    },
    {
      id: 'indeed',
      hosts: /(^|\.)indeed\.[a-z.]+$/,
      listPath: /^\/(jobs|q-|m\/jobs|viewjob)?/,
      cards: ['div.job_seen_beacon', 'li:has(h2.jobTitle)', 'div[data-jk]'],
      title: ['h2.jobTitle', '[data-testid="jobTitle"]'],
      company: ['[data-testid="company-name"]', 'span.companyName'],
      state: ['.sponsoredJob', '[data-testid="attribute_snippet_testid"]', '.new', '[class*="applied"]', '.date', '.myJobsStateDate', '.sponsoredGray'],
      dismiss: ['button[aria-label*="not interested" i]'],
      applyBtn: ['#indeedApplyButton', 'button[id*="apply" i]', 'button[data-testid*="apply" i]'],
      jobId(card) {
        const el = card.matches('[data-jk]') ? card : card.querySelector('[data-jk]');
        return (el && el.getAttribute('data-jk')) || fromHref(card, /[?&]jk=([0-9a-f]+)/i);
      },
      currentJobId(url) {
        const u = new URL(url);
        return u.searchParams.get('vjk') || u.searchParams.get('jk');
      },
    },
    {
      id: 'glassdoor',
      hosts: /(^|\.)glassdoor\.[a-z.]+$/,
      listPath: /\/(Job|job)/,
      cards: ['li[data-test="jobListing"]', 'li[data-jobid]', 'li.JobsList_jobListItem__wjTHv'],
      title: ['[data-test="job-title"]', 'a[class*="JobCard_jobTitle"]'],
      company: ['[class*="EmployerProfile_compactEmployerName"]', '[data-test="employer-short-name"]', '[class*="EmployerProfile_employerNameContainer"]'],
      state: ['[data-test="applied-label"]', '[data-test="sponsored-label"]', '[class*="JobCard_listingAge"]', '[class*="JobCard_jobTagsContainer"]'],
      dismiss: [],
      applyBtn: ['button[data-test="applyButton"]', 'a[data-test="applyButton"]'],
      jobId(card) {
        return card.getAttribute('data-jobid') || fromHref(card, /jobListingId=(\d+)/) || fromHref(card, /[?&]jl=(\d+)/);
      },
      currentJobId(url) {
        const u = new URL(url);
        return u.searchParams.get('jl') || u.searchParams.get('jobListingId');
      },
    },
    {
      id: 'monster',
      hosts: /(^|\.)monster\.[a-z.]+$/,
      listPath: /\/(jobs|job-openings)/,
      cards: ['[data-testid="svx_jobCard"]', '[data-testid="job-card"]', 'article[data-jobid]', 'div[data-test-id="svx-job-card"]'],
      title: ['[data-testid="jobTitle"]', 'h3 a', 'h2 a'],
      company: ['[data-testid="company"]', '[data-testid="companyName"]'],
      state: ['[data-testid="sponsored-label"]', '[data-testid="applied-label"]', '[class*="sponsored" i]', '[class*="applied" i]'],
      dismiss: [],
      applyBtn: ['button[data-testid*="apply" i]', 'a[data-testid*="apply" i]'],
      jobId(card) {
        return card.getAttribute('data-jobid') || card.id || fromHref(card, /\/([0-9a-f-]{8,})(?:[/?#]|$)/i);
      },
      currentJobId(url) {
        return (new URL(url).pathname.match(/([0-9a-f-]{8,})$/i) || [])[1] || null;
      },
    },
    {
      id: 'ziprecruiter',
      hosts: /(^|\.)ziprecruiter\.[a-z.]+$/,
      listPath: /\/(jobs|candidate|jobs-search|Jobs)/i,
      cards: ['article.job_result_two_pane', '[data-testid="job-card"]', 'div.job_result_wrapper', 'article[id^="job-card-"]'],
      title: ['[data-testid="job-card-title"]', 'h2', 'button[aria-label^="View"]'],
      company: ['[data-testid="job-card-company"]', 'a[data-testid="job-card-company"]', '.company_name'],
      state: ['[data-testid="sponsored"]', '[class*="sponsored" i]', '[data-testid="applied-badge"]', '[class*="applied" i]'],
      dismiss: ['button[aria-label*="Not interested" i]', 'button[aria-label*="Dismiss" i]'],
      applyBtn: ['button[aria-label*="Apply" i]', 'a[aria-label*="Apply" i]'],
      jobId(card) {
        return card.id.replace(/^job-card-/, '') || card.getAttribute('data-job-id') || fromHref(card, /\/(?:jobs|c)\/[^/]*\/([^/?#]+)/) || fromHref(card, /[?&]lvk=([^&]+)/);
      },
      currentJobId(url) {
        return new URL(url).searchParams.get('lvk');
      },
    },
  ];

  const join = (arr) => (arr || []).join(',');
  const first = (card, sels) => (sels && sels.length ? card.querySelector(join(sels)) : null);
  const text = (el) => (el ? (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim() : '');

  HJ.adapterFor = function (hostname, overrides) {
    const base = ADAPTERS.find((a) => a.hosts.test(hostname));
    if (!base) return null;
    const a = Object.assign({}, base, (overrides && overrides[base.id]) || {});

    a.cardSelector = join(a.cards);
    a.isListPage = (loc) => a.listPath.test(loc.pathname);
    a.findCards = (rootEl) => {
      let els = Array.from((rootEl || document).querySelectorAll(a.cardSelector));
      if (!els.length && a.fallbackCards) els = a.fallbackCards(rootEl);
      // Drop nested matches (a card inside another card).
      return els.filter((el) => !els.some((o) => o !== el && o.contains(el)));
    };
    a.read = (card) => {
      const id = a.jobId(card);
      if (!id) return null;
      const titleEl = first(card, a.title);
      const companyEl = first(card, a.company);
      const title = text(titleEl);
      const company = text(companyEl);
      // Status flags come from the status area, never from the title (e.g. "Applied Scientist").
      const stateEls = a.state && a.state.length ? Array.from(card.querySelectorAll(join(a.state))) : [];
      const stateText = stateEls.map(text).join(' ');
      const full = text(card);
      const rest = full.replace(title, ' ').replace(company, ' ');
      const flagSource = stateText || (a.state && a.state.length ? '' : rest);
      const link = card.querySelector('a[href]');
      return {
        board: a.id,
        id: String(id),
        title,
        company,
        text: full,
        url: link ? link.href : location.href,
        applicants: HJ.parseApplicants(full),
        flags: HJ.detectFlags(flagSource),
      };
    };
    return a;
  };

  HJ.ADAPTERS = ADAPTERS;
  if (typeof module !== 'undefined' && module.exports) module.exports = HJ;
})(typeof globalThis !== 'undefined' ? globalThis : this);

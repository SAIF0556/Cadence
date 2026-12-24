/* Pure scheduling rules for Cadence outreach. No DOM / chrome.* access, so it is unit-testable in Node. */
(function (root) {
  const MINUTE = 60 * 1000;
  const MAX_STEPS = 10000;

  const INTERRUPTED_ERROR =
    'Interrupted while sending (browser closed or extension restarted). It may have been delivered. ' +
    'Check LinkedIn before retrying.';

  /** Local calendar date as YYYY-MM-DD. */
  function localDateKey(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function readSettings(settings = {}) {
    const match = /^(\d{1,2}):(\d{2})$/.exec(String(settings.defaultTime || '').trim());
    return {
      staggerMs: Math.max(1, Number(settings.staggerMinutes) || 3) * MINUTE,
      jitterMs: Math.max(0, Number(settings.jitterSeconds) || 0) * 1000,
      dailyLimit: Math.max(1, Number(settings.dailyLimit) || 50),
      enforceDailyLimit: Boolean(settings.enforceDailyLimit),
      hours: match ? Math.min(23, Number(match[1])) : 9,
      minutes: match ? Math.min(59, Number(match[2])) : 30,
    };
  }

  /** The moment a message takes up on the timeline, or null if it no longer blocks a slot. */
  function occupiedTime(m) {
    if (m.status === 'pending') return m.scheduledTime;
    if (m.status === 'sending') return m.sendingAt || m.scheduledTime;
    if (m.status === 'sent') return m.sentAt || m.scheduledTime;
    return null;
  }

  /** The moment a message counts toward a day's cap, or null if it does not count. */
  function countedTime(m) {
    return m.status === 'failed' ? null : m.sentAt || m.scheduledTime;
  }

  /**
   * Pick `count` send times, each at or after `baseEpoch`.
   * A time is free when no other message is within the stagger interval of it. Consecutive times are
   * one stagger interval plus random jitter apart. With the daily cap on, a full local day rolls over
   * to the next day at the default time.
   */
  function allocateSendTimes({ baseEpoch, count, existing = [], settings = {}, random = Math.random }) {
    const cfg = readSettings(settings);
    const jitter = () => (cfg.jitterMs > 0 ? Math.floor(random() * cfg.jitterMs) : 0);
    const occupied = [];
    const dayCounts = new Map();
    const countDay = (t) => {
      const key = localDateKey(new Date(t));
      dayCounts.set(key, (dayCounts.get(key) || 0) + 1);
    };

    for (const m of existing) {
      const t = occupiedTime(m);
      if (Number.isFinite(t)) occupied.push(t);
      const c = countedTime(m);
      if (Number.isFinite(c)) countDay(c);
    }

    const freeSlotFrom = (start) => {
      let cursor = start;
      for (let step = 0; step < MAX_STEPS; step++) {
        if (cfg.enforceDailyLimit && (dayCounts.get(localDateKey(new Date(cursor))) || 0) >= cfg.dailyLimit) {
          const next = new Date(cursor);
          next.setDate(next.getDate() + 1);
          next.setHours(cfg.hours, cfg.minutes, 0, 0);
          cursor = next.getTime();
          continue;
        }
        let clash = null;
        for (const t of occupied) {
          if (Math.abs(t - cursor) < cfg.staggerMs && (clash === null || t > clash)) clash = t;
        }
        if (clash === null) return cursor;
        cursor = clash + cfg.staggerMs + jitter();
      }
      throw new Error('Could not find a free send slot.');
    };

    const times = [];
    let cursor = baseEpoch;
    for (let i = 0; i < count; i++) {
      if (i > 0) cursor += cfg.staggerMs + jitter();
      cursor = freeSlotFrom(cursor);
      times.push(cursor);
      occupied.push(cursor);
      countDay(cursor);
    }
    return times;
  }

  const isDue = (m, now) => m.status === 'pending' && !(m.scheduledTime > now);

  /**
   * Decide what to do with due messages, without side effects.
   * - A `sending` message that is not the one in flight belongs to a send that no longer runs: it fails.
   * - While a send is in flight, due messages wait (the worker checks again when that send ends).
   * - Otherwise due messages get fresh slots from `now`; if the first gets `now` it is claimed for sending.
   * Returns { messages, changed, claimed } where `claimed` is the message to send now, or null.
   */
  function planDue(messages, { now, inFlightId = null, settings = {}, random = Math.random }) {
    const list = messages.map((m) => ({ ...m }));
    let changed = false;

    for (const m of list) {
      if (m.status === 'sending' && m.id !== inFlightId) {
        m.status = 'failed';
        m.error = INTERRUPTED_ERROR;
        changed = true;
      }
    }

    const due = list
      .filter((m) => isDue(m, now))
      .sort((a, b) => (a.scheduledTime || 0) - (b.scheduledTime || 0));
    if (!due.length || list.some((m) => m.status === 'sending')) {
      return { messages: list, changed, claimed: null };
    }

    const dueIds = new Set(due.map((m) => m.id));
    const times = allocateSendTimes({
      baseEpoch: now,
      count: due.length,
      existing: list.filter((m) => !dueIds.has(m.id)),
      settings,
      random,
    });

    let claimed = null;
    due.forEach((m, i) => {
      if (i === 0 && times[0] <= now) {
        m.status = 'sending';
        m.sendingAt = now;
        m.scheduledTime = now;
        m.error = null;
        claimed = m;
      } else {
        m.scheduledTime = times[i];
      }
    });
    return { messages: list, changed: true, claimed };
  }

  const api = { localDateKey, allocateSendTimes, planDue, INTERRUPTED_ERROR };
  root.CadenceSchedule = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);

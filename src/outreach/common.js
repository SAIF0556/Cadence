// Shared constants and pure utilities for Cadence

const CADENCE_DEFAULT_SETTINGS = {
  defaultTime: '09:30',
  staggerMinutes: 3,
  jitterSeconds: 45,
  dailyLimit: 50,
  enforceDailyLimit: true
};

/**
 * Load user settings merged with defaults from chrome.storage.local.
 * @returns {Promise<typeof CADENCE_DEFAULT_SETTINGS>}
 */
function getCadenceSettings() {
  return new Promise((resolve) => {
    chrome.storage.local.get({ cadenceSettings: {} }, (result) => {
      resolve({ ...CADENCE_DEFAULT_SETTINGS, ...(result.cadenceSettings || {}) });
    });
  });
}

/**
 * Format a Date object into a local-time string suitable for <input type="datetime-local">.
 * @param {Date} date
 * @returns {string}
 */
function toLocalDateTimeInputValue(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${year}-${month}-${day}T${hours}:${minutes}`;
}

/**
 * Parse "HH:MM" safely with fallback to 09:30.
 * @param {string} timeStr
 * @returns {{ hours: number, minutes: number }}
 */
function parseTimeHHMM(timeStr) {
  const match = /^(\d{1,2}):(\d{2})$/.exec((timeStr || '').trim());
  if (!match) return { hours: 9, minutes: 30 };
  const hours = Math.min(23, Math.max(0, Number(match[1])));
  const minutes = Math.min(59, Math.max(0, Number(match[2])));
  return { hours, minutes };
}

/**
 * Compute a preset Date relative to now using the user's configured defaultTime.
 * @param {'1h'|'tomorrow'|'nextMonday'} preset
 * @param {string} defaultTime
 * @returns {Date}
 */
function getPresetDate(preset, defaultTime = CADENCE_DEFAULT_SETTINGS.defaultTime) {
  const now = new Date();
  const { hours, minutes } = parseTimeHHMM(defaultTime);

  if (preset === '1h') {
    const d = new Date(now.getTime() + 60 * 60 * 1000);
    d.setSeconds(0, 0);
    return d;
  }

  if (preset === 'nextMonday') {
    const d = new Date(now);
    const day = d.getDay(); // 0 = Sun, 1 = Mon, ...
    const daysUntilMonday = ((8 - day) % 7) || 7;
    d.setDate(d.getDate() + daysUntilMonday);
    d.setHours(hours, minutes, 0, 0);
    return d;
  }

  // Default: 'tomorrow'
  const d = new Date(now);
  d.setDate(d.getDate() + 1);
  d.setHours(hours, minutes, 0, 0);
  return d;
}

/**
 * Extract a readable recipient name from a LinkedIn /in/<slug> URL.
 * @param {string} url
 * @returns {string}
 */
function parseNameFromProfileUrl(url) {
  const match = url.match(/\/in\/([^/?#\s]+)/);
  if (!match) return 'LinkedIn Connection';

  const parts = match[1].split('-').filter((word) => {
    if (!word) return false;
    if (/^\d+$/.test(word)) return false;
    // Strip LinkedIn random trailing alphanumeric hash suffixes (e.g. a1b2c3d4 or 12345ab)
    if (word.length >= 6 && /\d/.test(word) && /^[a-z0-9]+$/i.test(word)) return false;
    return true;
  });

  const formatted = parts
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');

  return formatted || 'LinkedIn Connection';
}

/**
 * Canonical https://www.linkedin.com/in/<slug>/ form of a LinkedIn profile link, or null if it is not one.
 * Accepts relative links ("/in/jane") and drops query strings and fragments.
 * @param {string} href
 * @returns {string|null}
 */
function normalizeProfileUrl(href) {
  if (typeof href !== 'string' || !href.trim()) return null;
  let url;
  try {
    url = new URL(href.trim(), 'https://www.linkedin.com');
  } catch (_) {
    return null;
  }
  if (!/^https?:$/.test(url.protocol)) return null;
  if (url.hostname !== 'linkedin.com' && !url.hostname.endsWith('.linkedin.com')) return null;
  const match = url.pathname.match(/^\/in\/([^/]+)\/?$/);
  return match ? `https://www.linkedin.com/in/${match[1]}/` : null;
}

/**
 * LinkedIn conversation id from a /messaging/thread/<id>/ link, or null.
 * @param {string} href
 * @returns {string|null}
 */
function threadIdFromHref(href) {
  if (typeof href !== 'string') return null;
  const match = href.match(/\/messaging\/thread\/([^/?#\s]+)/);
  return match ? match[1] : null;
}

/**
 * Decide who a scheduled message goes to, using only the conversation being composed in.
 * In a chat bubble, only links inside that bubble count; a full conversation page uses its address.
 * Never guesses from elsewhere on the page, so a message cannot be pinned to a different conversation.
 * @param {{inOverlay: boolean, overlayThreadHref: ?string, overlayProfileHref: ?string, pageUrl: string}} info
 * @returns {{threadId: string}|{profileUrl: string}|null}
 */
function resolveConversationTarget({ inOverlay, overlayThreadHref, overlayProfileHref, pageUrl } = {}) {
  if (inOverlay) {
    const threadId = threadIdFromHref(overlayThreadHref);
    if (threadId) return { threadId };
    const profileUrl = normalizeProfileUrl(overlayProfileHref);
    return profileUrl ? { profileUrl } : null;
  }
  const threadId = threadIdFromHref(pageUrl);
  return threadId ? { threadId } : null;
}

/**
 * Replace supported personalization placeholders ({{firstName}}, {{name}}, {{fullName}}).
 * Falls back gracefully when recipient name is generic.
 * @param {string} template
 * @param {string} recipientName
 * @returns {string}
 */
function interpolateMessageTemplate(template, recipientName) {
  const cleanName = (recipientName || '').trim();
  const isGeneric = !cleanName || cleanName.toLowerCase() === 'linkedin connection';
  const fullName = isGeneric ? 'there' : cleanName;
  const firstName = isGeneric ? 'there' : cleanName.split(/\s+/)[0];

  return template
    .replace(/\{\{\s*firstName\s*\}\}/gi, firstName)
    .replace(/\{\{\s*(fullName|name)\s*\}\}/gi, fullName);
}

/**
 * Escape HTML special characters for safe innerHTML rendering.
 * @param {string} text
 * @returns {string}
 */
function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Popup dashboard logic for Cadence Job Suite

let currentSettings = { ...CADENCE_DEFAULT_SETTINGS };
let jobFilterData = null;
let jobPageCounts = null;

const JOB_FILTER_NAMES = {
  applied: 'Applied jobs',
  dismissed: 'Dismissed jobs',
  promoted: 'Promoted listings',
  viewed: 'Viewed jobs',
  reposted: 'Reposted jobs',
  applicants: 'Too many applicants',
  company: 'Blocked companies',
  keyword: 'Blocked keywords'
};

document.addEventListener('DOMContentLoaded', async () => {
  currentSettings = await getCadenceSettings();
  initTabs();
  initScheduleForm();
  initHistoryActions();
  initJobsTab();
  initSettingsForm();
  await refreshJobFilterState();
  renderDashboard();

  chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area !== 'local') return;
    if (changes.cadenceSettings) {
      currentSettings = { ...CADENCE_DEFAULT_SETTINGS, ...(changes.cadenceSettings.newValue || {}) };
      updateScheduleHelperText();
      populateSettingsInputs();
    }
    if (changes.scheduledMessages || changes.cadenceSettings) {
      renderDashboard();
    }
    if (['settings', 'state', 'stats', 'tracker', 'selectorOverrides'].some((k) => Object.prototype.hasOwnProperty.call(changes, k))) {
      await refreshJobFilterState();
      renderDashboard();
    }
  });
});

function initTabs() {
  const tabs = document.querySelectorAll('.tab-btn');
  tabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      tabs.forEach((t) => t.classList.remove('active'));
      document.querySelectorAll('.tab-section').forEach((s) => s.classList.remove('active'));

      tab.classList.add('active');
      document.getElementById(`tab-${tab.dataset.tab}-section`).classList.add('active');
    });
  });
}

function showBanner(elementId, message, type) {
  const el = document.getElementById(elementId);
  if (!el) return;
  el.textContent = message;
  el.className = `feedback-banner ${type}`;
  el.style.display = 'block';
  if (type === 'success') {
    setTimeout(() => {
      el.style.display = 'none';
    }, 4500);
  }
}

function hideBanner(elementId) {
  const el = document.getElementById(elementId);
  if (el) el.style.display = 'none';
}

function updateScheduleHelperText() {
  const descEl = document.getElementById('schedule-cadence-desc');
  if (!descEl) return;
  const jitterNote = currentSettings.jitterSeconds > 0 ? ` (+0-${currentSettings.jitterSeconds}s jitter)` : '';
  const limitNote = currentSettings.enforceDailyLimit
    ? `Daily cap: ${currentSettings.dailyLimit}/day (auto-rollover on).`
    : `Suggested cap: ${currentSettings.dailyLimit}/day.`;
  descEl.textContent = `Default: tomorrow at ${currentSettings.defaultTime}. Bulk sends stagger ${currentSettings.staggerMinutes}m apart${jitterNote}. ${limitNote}`;
}

function parseRecipientLines(rawText) {
  const lines = rawText.split('\n');
  const recipients = [];
  const seenUrls = new Set();

  lines.forEach((rawLine) => {
    const line = rawLine.trim();
    if (!line) return;

    // Support either "url" or "url, Name" / "Name, url"
    const parts = line.split(',').map((p) => p.trim()).filter(Boolean);
    const urlPart = parts.find((p) => p.includes('/in/'));
    if (!urlPart) return;

    const match = urlPart.match(/(https?:\/\/[^\s,]*linkedin\.com\/in\/[^/?#\s]+|\/in\/[^/?#\s]+)/i);
    if (!match) return;

    let normalizedUrl = match[1];
    if (normalizedUrl.startsWith('/in/')) {
      normalizedUrl = `https://www.linkedin.com${normalizedUrl}`;
    }
    if (!normalizedUrl.endsWith('/')) {
      normalizedUrl += '/';
    }

    if (seenUrls.has(normalizedUrl)) return;
    seenUrls.add(normalizedUrl);

    const explicitName = parts.find((p) => p !== urlPart && !p.toLowerCase().includes('linkedin.com'));
    const name = explicitName || parseNameFromProfileUrl(normalizedUrl);
    recipients.push({ name, url: normalizedUrl });
  });

  return recipients;
}

function computeStaggeredTimestamps(baseEpoch, count, existingMessages, settings) {
  const { hours, minutes } = parseTimeHHMM(settings.defaultTime);
  const staggerMs = Math.max(1, Number(settings.staggerMinutes) || 3) * 60 * 1000;
  const maxJitterMs = Math.max(0, Number(settings.jitterSeconds) || 0) * 1000;
  const dailyLimit = Math.max(1, Number(settings.dailyLimit) || 50);

  // Track counts per local calendar date (YYYY-MM-DD) for pending/sending/sent messages
  const dayCounts = new Map();
  existingMessages.forEach((m) => {
    if (m.status === 'failed') return;
    const key = localDateKey(new Date(m.sentAt || m.scheduledTime));
    dayCounts.set(key, (dayCounts.get(key) || 0) + 1);
  });

  const timestamps = [];
  let cursor = baseEpoch;

  for (let i = 0; i < count; i++) {
    if (i > 0) {
      const jitter = maxJitterMs > 0 ? Math.floor(Math.random() * maxJitterMs) : 0;
      cursor += staggerMs + jitter;
    }

    if (settings.enforceDailyLimit) {
      while (true) {
        const key = localDateKey(new Date(cursor));
        const used = dayCounts.get(key) || 0;
        if (used < dailyLimit) {
          dayCounts.set(key, used + 1);
          break;
        }
        // Roll over to next day at configured defaultTime
        const nextDay = new Date(cursor);
        nextDay.setDate(nextDay.getDate() + 1);
        nextDay.setHours(hours, minutes, 0, 0);
        cursor = nextDay.getTime();
      }
    }

    timestamps.push(cursor);
  }

  return timestamps;
}

function localDateKey(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function initScheduleForm() {
  const form = document.getElementById('schedule-form');
  const recipientMode = document.getElementById('recipient-mode');
  const groupProfileInput = document.getElementById('group-profile-input');
  const groupCompanyInput = document.getElementById('group-company-input');
  const profileUrlsTextarea = document.getElementById('profile-urls');
  const csvFileInput = document.getElementById('csv-file-input');
  const msgTextarea = document.getElementById('schedule-msg-text');
  const btnLoad = document.getElementById('btn-load-connections');
  const scrapeStatus = document.getElementById('scrape-status');
  const previewBox = document.getElementById('connections-preview');
  const datetimeInput = document.getElementById('schedule-datetime');

  window.scrapedConnections = [];

  function setDefaultDateTime() {
    datetimeInput.value = toLocalDateTimeInputValue(getPresetDate('tomorrow', currentSettings.defaultTime));
    datetimeInput.min = toLocalDateTimeInputValue(new Date());
  }
  setDefaultDateTime();
  updateScheduleHelperText();

  // Quick date/time presets
  document.querySelectorAll('.preset-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      const d = getPresetDate(chip.dataset.preset, currentSettings.defaultTime);
      datetimeInput.value = toLocalDateTimeInputValue(d);
    });
  });

  // Personalization variable insertion chips
  document.querySelectorAll('.var-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      const token = chip.dataset.var;
      const start = msgTextarea.selectionStart ?? msgTextarea.value.length;
      const end = msgTextarea.selectionEnd ?? msgTextarea.value.length;
      msgTextarea.value =
        msgTextarea.value.slice(0, start) + token + msgTextarea.value.slice(end);
      msgTextarea.focus();
      msgTextarea.setSelectionRange(start + token.length, start + token.length);
    });
  });

  // CSV / TXT import into Profile Links textarea
  csvFileInput.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = () => {
      const parsed = parseRecipientLines(String(reader.result || ''));
      if (parsed.length === 0) {
        showBanner('schedule-feedback', 'No LinkedIn /in/ profile URLs found in the imported file.', 'error');
      } else {
        profileUrlsTextarea.value = parsed.map((r) => `${r.url}, ${r.name}`).join('\n');
        showBanner('schedule-feedback', `Imported ${parsed.length} recipient(s) from ${file.name}.`, 'success');
      }
      csvFileInput.value = '';
    };
    reader.readAsText(file);
  });

  recipientMode.addEventListener('change', (e) => {
    const isProfile = e.target.value === 'profile';
    groupProfileInput.style.display = isProfile ? 'flex' : 'none';
    groupCompanyInput.style.display = isProfile ? 'none' : 'flex';
  });

  btnLoad.addEventListener('click', async () => {
    scrapeStatus.textContent = 'Connecting to active LinkedIn tab...';
    scrapeStatus.className = 'scrape-status-message info';
    previewBox.style.display = 'none';
    window.scrapedConnections = [];

    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

      if (!tab || !tab.url || !tab.url.includes('linkedin.com')) {
        scrapeStatus.textContent = 'Please make sure a LinkedIn tab is open and active.';
        scrapeStatus.className = 'scrape-status-message error';
        return;
      }

      chrome.tabs.sendMessage(tab.id, { action: 'scrapeConnections' }, (response) => {
        if (chrome.runtime.lastError) {
          scrapeStatus.textContent = 'Scraper inactive. Make sure you are on a LinkedIn page and refresh it.';
          scrapeStatus.className = 'scrape-status-message error';
          return;
        }

        if (response && response.success) {
          const connections = response.connections;
          if (connections.length === 0) {
            scrapeStatus.textContent = 'No connections found. Open a LinkedIn People Search first.';
            scrapeStatus.className = 'scrape-status-message error';
          } else {
            scrapeStatus.textContent = `Found ${connections.length} connection(s). Ready to schedule.`;
            scrapeStatus.className = 'scrape-status-message success';
            previewBox.style.display = 'block';
            previewBox.innerHTML = connections
              .map((c) => `• <strong>${escapeHtml(c.name)}</strong> (${escapeHtml(c.url)})`)
              .join('<br>');
            window.scrapedConnections = connections;
          }
        } else {
          scrapeStatus.textContent = 'Error scraping connections: ' + (response ? response.error : 'No response.');
          scrapeStatus.className = 'scrape-status-message error';
        }
      });
    } catch (err) {
      scrapeStatus.textContent = 'Scraper error: ' + err.message;
      scrapeStatus.className = 'scrape-status-message error';
    }
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    hideBanner('schedule-feedback');

    const mode = recipientMode.value;
    const rawTemplate = msgTextarea.value.trim();
    const selectedTime = datetimeInput.value;

    if (!rawTemplate) {
      showBanner('schedule-feedback', 'Please enter message content.', 'error');
      return;
    }

    const epoch = new Date(selectedTime).getTime();
    if (!selectedTime || Number.isNaN(epoch) || epoch <= Date.now()) {
      showBanner('schedule-feedback', 'Execution date & time must be in the future.', 'error');
      return;
    }

    let recipients = [];
    if (mode === 'profile') {
      const urlsInput = profileUrlsTextarea.value.trim();
      if (!urlsInput) {
        showBanner('schedule-feedback', 'Please paste at least one LinkedIn profile URL or import a CSV.', 'error');
        return;
      }
      recipients = parseRecipientLines(urlsInput);
      if (recipients.length === 0) {
        showBanner('schedule-feedback', 'No valid LinkedIn /in/ profile URLs found.', 'error');
        return;
      }
    } else {
      if (!window.scrapedConnections || window.scrapedConnections.length === 0) {
        showBanner('schedule-feedback', 'Click "Load Connections from Active Tab" before scheduling.', 'error');
        return;
      }
      recipients = window.scrapedConnections;
    }

    chrome.storage.local.get({ scheduledMessages: [] }, (result) => {
      const existingMsgs = result.scheduledMessages;
      const scheduleEpochs = computeStaggeredTimestamps(
        epoch,
        recipients.length,
        existingMsgs,
        currentSettings
      );

      const newMessages = recipients.map((rec, idx) => ({
        id: `${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 5)}`,
        threadId: rec.threadId || null,
        profileUrl: rec.url || null,
        recipientName: rec.name,
        messageText: interpolateMessageTemplate(rawTemplate, rec.name),
        scheduledTime: scheduleEpochs[idx],
        status: 'pending',
        createdAt: Date.now()
      }));

      chrome.storage.local.set({ scheduledMessages: [...existingMsgs, ...newMessages] }, () => {
        form.reset();
        groupProfileInput.style.display = 'flex';
        groupCompanyInput.style.display = 'none';
        previewBox.style.display = 'none';
        scrapeStatus.textContent = '';
        window.scrapedConnections = [];
        setDefaultDateTime();

        showBanner(
          'schedule-feedback',
          `Scheduled ${recipients.length} message(s)!`,
          'success'
        );
        document.querySelector('[data-tab="pending"]').click();
      });
    });
  });
}

function initHistoryActions() {
  document.getElementById('btn-clear-history').addEventListener('click', () => {
    chrome.storage.local.get({ scheduledMessages: [] }, (result) => {
      const remaining = result.scheduledMessages.filter(
        (m) => m.status === 'pending' || m.status === 'sending'
      );
      chrome.storage.local.set({ scheduledMessages: remaining }, renderDashboard);
    });
  });

  document.getElementById('btn-export-history').addEventListener('click', () => {
    chrome.storage.local.get({ scheduledMessages: [] }, (result) => {
      const history = result.scheduledMessages.filter(
        (m) => m.status === 'sent' || m.status === 'failed'
      );
      if (history.length === 0) return;

      const csvCell = (val) => `"${String(val ?? '').replace(/"/g, '""')}"`;
      const rows = [
        ['Recipient', 'Profile/Thread', 'Status', 'Timestamp', 'Message', 'Error'].map(csvCell).join(',')
      ];
      history.forEach((m) => {
        const target = m.profileUrl || (m.threadId ? `thread:${m.threadId}` : '');
        const ts = new Date(m.sentAt || m.scheduledTime).toISOString();
        rows.push([m.recipientName, target, m.status, ts, m.messageText, m.error || ''].map(csvCell).join(','));
      });

      const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `cadence-history-${localDateKey(new Date())}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    });
  });
}

function populateSettingsInputs() {
  document.getElementById('setting-default-time').value = currentSettings.defaultTime;
  document.getElementById('setting-stagger').value = currentSettings.staggerMinutes;
  document.getElementById('setting-jitter').value = currentSettings.jitterSeconds;
  document.getElementById('setting-daily-limit').value = currentSettings.dailyLimit;
  document.getElementById('setting-enforce-limit').checked = Boolean(currentSettings.enforceDailyLimit);
}

function initSettingsForm() {
  populateSettingsInputs();

  document.getElementById('settings-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const updated = {
      defaultTime: document.getElementById('setting-default-time').value || '09:30',
      staggerMinutes: Math.max(1, Number(document.getElementById('setting-stagger').value) || 3),
      jitterSeconds: Math.max(0, Number(document.getElementById('setting-jitter').value) || 0),
      dailyLimit: Math.max(1, Number(document.getElementById('setting-daily-limit').value) || 50),
      enforceDailyLimit: document.getElementById('setting-enforce-limit').checked
    };

    chrome.storage.local.set({ cadenceSettings: updated }, () => {
      currentSettings = updated;
      updateScheduleHelperText();
      showBanner('settings-feedback', 'Settings saved.', 'success');
    });
  });

  document.getElementById('btn-reset-settings').addEventListener('click', () => {
    const defaults = { ...CADENCE_DEFAULT_SETTINGS };
    chrome.storage.local.set({ cadenceSettings: defaults }, () => {
      currentSettings = defaults;
      populateSettingsInputs();
      updateScheduleHelperText();
      showBanner('settings-feedback', 'Settings reset to defaults.', 'success');
    });
  });
}

function renderDashboard() {
  chrome.storage.local.get({ scheduledMessages: [] }, (result) => {
    const messages = result.scheduledMessages;
    messages.sort((a, b) => a.scheduledTime - b.scheduledTime);

    const pending = messages.filter((m) => m.status === 'pending' || m.status === 'sending');
    const history = messages.filter((m) => m.status === 'sent' || m.status === 'failed');

    document.getElementById('stat-pending-val').textContent = pending.length;
    document.getElementById('stat-sent-val').textContent = messages.filter((m) => m.status === 'sent').length;

    const todayKey = localDateKey(new Date());
    const todayCount = messages.filter(
      (m) => m.status !== 'failed' && localDateKey(new Date(m.sentAt || m.scheduledTime)) === todayKey
    ).length;
    const hiddenToday = (jobFilterData && jobFilterData.stats && jobFilterData.stats[HJ.today()]) || 0;
    document.getElementById('footer-daily-usage').textContent =
      `Today: ${todayCount} / ${currentSettings.dailyLimit} outreach · ${hiddenToday} jobs hidden`;

    renderQueue(pending);
    renderHistory(history);
  });
}

async function fetchJobPageCounts() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab && tab.id != null) {
      jobPageCounts = await chrome.tabs.sendMessage(tab.id, { type: 'hj:getCounts' });
    }
  } catch (_) {
    jobPageCounts = null;
  }
}

async function refreshJobFilterState() {
  if (typeof HJ === 'undefined') return;
  jobFilterData = await HJ.load();
  await fetchJobPageCounts();
  renderJobsTab();
}

function initJobsTab() {
  const masterEl = document.getElementById('jobs-master');
  const optsBtn = document.getElementById('btn-jobs-options');

  if (masterEl) {
    masterEl.addEventListener('change', (e) => {
      HJ.update('settings', (cur) => {
        cur.paused = !e.target.checked;
        return cur;
      });
    });
  }

  if (optsBtn) {
    optsBtn.addEventListener('click', () => {
      chrome.runtime.openOptionsPage();
    });
  }
}

function renderJobsTab() {
  if (!jobFilterData) return;
  const s = jobFilterData.settings;
  const masterEl = document.getElementById('jobs-master');
  const statusEl = document.getElementById('jobs-status');
  const ul = document.getElementById('jobs-filters');
  if (!masterEl || !statusEl || !ul) return;

  masterEl.checked = !s.paused;
  const hiddenToday = jobFilterData.stats[HJ.today()] || 0;
  statusEl.textContent = jobPageCounts
    ? `${jobPageCounts.total} hidden on this page · ${hiddenToday} today`
    : `Open a supported job board to filter · ${hiddenToday} today`;

  ul.textContent = '';
  for (const f of HJ.FILTERS) {
    const ok = HJ.allowed(f, s.plan);
    const li = document.createElement('li');
    li.className = ok ? 'jobs-filter-item' : 'jobs-filter-item locked';

    const nameWrap = document.createElement('div');
    nameWrap.className = 'jobs-filter-name';
    nameWrap.textContent = JOB_FILTER_NAMES[f];

    const sub = document.createElement('span');
    sub.className = ok ? 'jobs-filter-sub' : 'jobs-filter-sub is-locked';
    if (!ok) {
      sub.textContent = 'Pro Filter plan';
    } else if (jobPageCounts && jobPageCounts.counts && jobPageCounts.counts[f]) {
      sub.textContent = `${jobPageCounts.counts[f]} on this page`;
    }
    if (sub.textContent) nameWrap.appendChild(sub);

    const switchLabel = document.createElement('label');
    switchLabel.className = 'toggle-switch';

    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = Boolean(s.filters[f]) && ok;
    input.disabled = !ok || s.paused;
    input.setAttribute('aria-label', JOB_FILTER_NAMES[f]);
    input.addEventListener('change', () => {
      HJ.update('settings', (cur) => {
        cur.filters[f] = input.checked;
        return cur;
      });
    });

    const slider = document.createElement('span');
    slider.className = 'toggle-slider';

    switchLabel.append(input, slider);
    li.append(nameWrap, switchLabel);
    ul.appendChild(li);
  }
}

function renderQueue(messages) {
  const listEl = document.getElementById('pending-list');
  const emptyEl = document.getElementById('pending-empty');
  listEl.innerHTML = '';

  if (messages.length === 0) {
    emptyEl.style.display = 'flex';
    listEl.style.display = 'none';
    return;
  }

  emptyEl.style.display = 'none';
  listEl.style.display = 'flex';

  messages.forEach((msg) => {
    const card = document.createElement('div');
    card.className = 'message-card';
    card.dataset.id = msg.id;

    const formattedTime = formatDateTime(msg.scheduledTime);
    const timeRemaining = formatRelativeTime(msg.scheduledTime);
    const safeStatus = escapeHtml(msg.status);

    card.innerHTML = `
      <div class="card-header">
        <h4 class="card-title">To: ${escapeHtml(msg.recipientName)}</h4>
        <div class="card-actions">
          ${msg.status === 'pending' ? `
            <button class="action-btn edit-btn" title="Edit message or time" aria-label="Edit">
              <svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor">
                <path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/>
              </svg>
            </button>
          ` : ''}
          <button class="action-btn delete-btn" title="Cancel schedule" aria-label="Cancel schedule">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
              <path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/>
            </svg>
          </button>
        </div>
      </div>
      <p class="card-text">${escapeHtml(msg.messageText)}</p>
      <div class="card-edit-panel" style="display: none;">
        <textarea class="form-input form-textarea edit-msg-input"></textarea>
        <input type="datetime-local" class="form-input edit-time-input">
        <div class="card-edit-error" style="display: none;"></div>
        <div class="card-edit-actions">
          <button type="button" class="btn-subtle edit-cancel-btn">Cancel</button>
          <button type="button" class="btn-subtle edit-save-btn">Save</button>
        </div>
      </div>
      <div class="card-footer">
        <span class="card-time">🕒 ${escapeHtml(formattedTime)} (${escapeHtml(timeRemaining)})</span>
        <span class="status-badge status-${safeStatus}">${safeStatus}</span>
      </div>
    `;

    card.querySelector('.delete-btn').addEventListener('click', () => {
      deleteMessage(msg.id, card);
    });

    const editBtn = card.querySelector('.edit-btn');
    if (editBtn) {
      const editPanel = card.querySelector('.card-edit-panel');
      const cardTextEl = card.querySelector('.card-text');
      const editMsgInput = card.querySelector('.edit-msg-input');
      const editTimeInput = card.querySelector('.edit-time-input');
      const editErrorEl = card.querySelector('.card-edit-error');

      editBtn.addEventListener('click', () => {
        const isOpen = editPanel.style.display === 'flex';
        if (isOpen) {
          editPanel.style.display = 'none';
          cardTextEl.style.display = '-webkit-box';
        } else {
          editMsgInput.value = msg.messageText;
          editTimeInput.value = toLocalDateTimeInputValue(new Date(msg.scheduledTime));
          editTimeInput.min = toLocalDateTimeInputValue(new Date());
          editErrorEl.style.display = 'none';
          editErrorEl.textContent = '';
          editPanel.style.display = 'flex';
          cardTextEl.style.display = 'none';
        }
      });

      card.querySelector('.edit-cancel-btn').addEventListener('click', () => {
        editErrorEl.style.display = 'none';
        editPanel.style.display = 'none';
        cardTextEl.style.display = '-webkit-box';
      });

      card.querySelector('.edit-save-btn').addEventListener('click', () => {
        const nextText = editMsgInput.value.trim();
        const nextEpoch = new Date(editTimeInput.value).getTime();
        if (!nextText) {
          editErrorEl.textContent = 'Message content cannot be empty.';
          editErrorEl.style.display = 'block';
          return;
        }
        if (Number.isNaN(nextEpoch) || nextEpoch <= Date.now()) {
          editErrorEl.textContent = 'Scheduled time must be in the future.';
          editErrorEl.style.display = 'block';
          return;
        }
        editErrorEl.style.display = 'none';

        chrome.storage.local.get({ scheduledMessages: [] }, (result) => {
          const updated = result.scheduledMessages.map((m) =>
            m.id === msg.id ? { ...m, messageText: nextText, scheduledTime: nextEpoch } : m
          );
          chrome.storage.local.set({ scheduledMessages: updated }, renderDashboard);
        });
      });
    }

    listEl.appendChild(card);
  });
}

function renderHistory(messages) {
  const listEl = document.getElementById('history-list');
  const emptyEl = document.getElementById('history-empty');
  const toolbarEl = document.getElementById('history-toolbar');
  listEl.innerHTML = '';

  if (messages.length === 0) {
    emptyEl.style.display = 'flex';
    listEl.style.display = 'none';
    toolbarEl.style.display = 'none';
    return;
  }

  emptyEl.style.display = 'none';
  listEl.style.display = 'flex';
  toolbarEl.style.display = 'flex';

  const historyMsgs = [...messages].reverse();

  historyMsgs.forEach((msg) => {
    const card = document.createElement('div');
    card.className = 'message-card';
    card.dataset.id = msg.id;

    const formattedTime = formatDateTime(msg.sentAt || msg.scheduledTime);
    const statusLabel = msg.status === 'failed' ? 'failed' : 'sent';

    card.innerHTML = `
      <div class="card-header">
        <h4 class="card-title">To: ${escapeHtml(msg.recipientName)}</h4>
        <div class="card-actions">
          ${msg.status === 'failed' ? '<button class="action-btn retry-btn" title="Retry in 1 minute">Retry</button>' : ''}
          <button class="action-btn delete-btn" title="Clear log" aria-label="Clear log">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
              <path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/>
            </svg>
          </button>
        </div>
      </div>
      <p class="card-text">${escapeHtml(msg.messageText)}</p>
      ${msg.status === 'failed' && msg.error ? `<div class="card-error">⚠️ Error: ${escapeHtml(msg.error)}</div>` : ''}
      <div class="card-footer">
        <span class="card-time">${msg.status === 'sent' ? '✉️ Sent' : '❌ Failed'} ${escapeHtml(formattedTime)}</span>
        <span class="status-badge status-${statusLabel}">${escapeHtml(msg.status)}</span>
      </div>
    `;

    card.querySelector('.delete-btn').addEventListener('click', () => {
      deleteMessage(msg.id, card);
    });

    const retryBtn = card.querySelector('.retry-btn');
    if (retryBtn) {
      retryBtn.addEventListener('click', () => {
        chrome.storage.local.get({ scheduledMessages: [] }, (result) => {
          const updated = result.scheduledMessages.map((m) =>
            m.id === msg.id
              ? { ...m, status: 'pending', error: null, scheduledTime: Date.now() + 60 * 1000 }
              : m
          );
          chrome.storage.local.set({ scheduledMessages: updated }, () => {
            renderDashboard();
            document.querySelector('[data-tab="pending"]').click();
          });
        });
      });
    }

    listEl.appendChild(card);
  });
}

function deleteMessage(msgId, cardElement) {
  cardElement.style.transition = 'all 0.2s ease';
  cardElement.style.opacity = '0';
  cardElement.style.transform = 'scale(0.95) translateY(-6px)';

  setTimeout(() => {
    chrome.storage.local.get({ scheduledMessages: [] }, (result) => {
      const updatedMsgs = result.scheduledMessages.filter((m) => m.id !== msgId);
      chrome.storage.local.set({ scheduledMessages: updatedMsgs }, renderDashboard);
    });
  }, 200);
}

function formatDateTime(epoch) {
  return new Date(epoch).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function formatRelativeTime(epoch) {
  const diff = epoch - Date.now();
  if (diff <= 0) return 'due now';

  const mins = Math.round(diff / 60000);
  if (mins < 60) return `in ${mins}m`;

  const hours = Math.round(mins / 60);
  if (hours < 24) return `in ${hours}h`;

  const days = Math.round(hours / 24);
  return `in ${days}d`;
}

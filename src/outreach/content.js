// Content script for Cadence

setInterval(injectScheduleButton, 1000);

function queryFirst(selectors, root = document) {
  for (const sel of selectors) {
    const el = root.querySelector(sel);
    if (el) return el;
  }
  return null;
}

// Listen to scrape requests from the popup dashboard
chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
  if (!request || request.action !== 'scrapeConnections') return false;
  try {
    const connections = scrapeSearchConnections();
    sendResponse({ success: true, connections });
  } catch (err) {
    sendResponse({ success: false, error: err.message });
  }
  return false;
});

function scrapeSearchConnections() {
  const links = document.querySelectorAll(CADENCE_SELECTORS.profileLinks);
  const seen = new Set();
  const results = [];

  links.forEach((link) => {
    const href = link.getAttribute('href');
    if (!href) return;

    const match = href.match(/\/in\/([^/?#\s]+)/);
    if (!match) return;
    const urlId = match[1];

    if (urlId === 'ACoAA' || seen.has(urlId)) return;
    seen.add(urlId);

    const nameEl = queryFirst(CADENCE_SELECTORS.searchCardNameElements, link) || link;
    let name = nameEl.textContent.trim().split('\n')[0].trim();

    if (
      name &&
      name.length > 2 &&
      !name.includes('View') &&
      !name.includes('profile') &&
      !name.toLowerCase().includes('degree connection')
    ) {
      results.push({
        name,
        url: `https://www.linkedin.com/in/${urlId}/`
      });
    }
  });

  return results;
}

function injectScheduleButton() {
  const sendBtn = queryFirst(CADENCE_SELECTORS.sendButtons.slice(0, 3));
  if (!sendBtn) return;

  const parent = sendBtn.parentElement;
  if (!parent || parent.querySelector('.cadence-schedule-btn')) return;

  const scheduleBtn = document.createElement('button');
  scheduleBtn.type = 'button';
  scheduleBtn.className = 'cadence-schedule-btn';
  scheduleBtn.title = 'Schedule with Cadence';
  scheduleBtn.setAttribute('aria-label', 'Schedule message with Cadence');

  scheduleBtn.innerHTML = `
    <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
      <path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10 10-4.5 10-10S17.5 2 12 2zm0 18c-4.4 0-8-3.6-8-8s3.6-8 8-8 8 3.6 8 8-3.6 8-8 8zm.5-13H11v6l5.2 3.2.8-1.3-4.5-2.7V7z"/>
    </svg>
  `;

  parent.insertBefore(scheduleBtn, sendBtn);

  scheduleBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    openSchedulingModal(sendBtn);
  });
}

async function openSchedulingModal(sendBtn) {
  // Everything below is read from the conversation this Send button belongs to, never from elsewhere
  // on the page, so the name and the delivery target always belong to the same person.
  const overlay = sendBtn.closest(CADENCE_SELECTORS.conversationContainers[0]);
  const container = overlay || sendBtn.closest(CADENCE_SELECTORS.conversationContainers[1]);
  const hrefIn = (root, sel) => {
    const link = root && root.querySelector(sel);
    return link ? link.getAttribute('href') : null;
  };

  const target = resolveConversationTarget({
    inOverlay: Boolean(overlay),
    overlayThreadHref: hrefIn(overlay, CADENCE_SELECTORS.overlayThreadLinks),
    overlayProfileHref: hrefIn(overlay, CADENCE_SELECTORS.overlayProfileLinks),
    pageUrl: window.location.href
  });
  if (!target) {
    showToast('Could not tell which conversation this is, so nothing was scheduled. Open it in LinkedIn Messaging and try again.', 'error');
    return;
  }

  const recipientName = findRecipientName(container);
  const composerForm = sendBtn.closest(CADENCE_SELECTORS.composerForms.join(','));
  const inputEl = composerForm ? queryFirst(CADENCE_SELECTORS.messageInputs, composerForm) : null;
  const initialText = inputEl ? composerText(inputEl) : '';

  const settings = await getCadenceSettings();
  createModalShadowDOM(recipientName, target, initialText, inputEl, settings);
}

/** The draft in a LinkedIn composer, one line per paragraph (innerText would add blank lines between them). */
function composerText(inputEl) {
  const paragraphs = inputEl.querySelectorAll(':scope > p');
  if (!paragraphs.length) return inputEl.innerText.trim();
  return Array.from(paragraphs, (p) => p.innerText.replace(/\n$/, '')).join('\n').trim();
}

/** Name shown in the conversation's own header. On a full page, chat bubbles are skipped. */
function findRecipientName(container) {
  const root = container || document;
  for (const sel of CADENCE_SELECTORS.recipientNameElements) {
    for (const el of root.querySelectorAll(sel)) {
      if (!container && el.closest(CADENCE_SELECTORS.conversationContainers[0])) continue;
      const name = el.textContent.trim();
      if (name) return name;
    }
  }
  return 'LinkedIn Connection';
}

function createModalShadowDOM(recipientName, target, initialText, originalInputEl, settings) {
  const existingContainer = document.getElementById('cadence-modal-container');
  if (existingContainer) existingContainer.remove();

  const container = document.createElement('div');
  container.id = 'cadence-modal-container';
  document.body.appendChild(container);

  const shadow = container.attachShadow({ mode: 'open' });

  shadow.innerHTML = `
    <style>
      .modal-overlay {
        position: fixed;
        inset: 0;
        background: rgba(15, 23, 42, 0.62);
        backdrop-filter: blur(4px);
        display: flex;
        align-items: center;
        justify-content: center;
        z-index: 999999;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      }
      .modal-card {
        background: #ffffff;
        border-radius: 16px;
        box-shadow: 0 20px 25px -5px rgba(0, 0, 0, 0.14), 0 10px 10px -5px rgba(0, 0, 0, 0.06);
        width: 440px;
        max-width: 92%;
        padding: 24px;
        box-sizing: border-box;
        border: 1px solid #e2e8f0;
        animation: scaleIn 0.2s cubic-bezier(0.16, 1, 0.3, 1);
      }
      @keyframes scaleIn {
        from { transform: scale(0.95); opacity: 0; }
        to { transform: scale(1); opacity: 1; }
      }
      .modal-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        margin-bottom: 18px;
      }
      .modal-title {
        font-size: 18px;
        font-weight: 700;
        color: #0f172a;
        margin: 0;
      }
      .modal-subtitle {
        font-size: 12px;
        color: #64748b;
        margin: 2px 0 0;
      }
      .close-btn {
        background: none;
        border: none;
        color: #64748b;
        font-size: 24px;
        cursor: pointer;
        padding: 0 4px;
        line-height: 1;
      }
      .close-btn:hover { color: #0f172a; }
      .form-group { margin-bottom: 14px; }
      .form-label {
        display: block;
        font-size: 13px;
        font-weight: 600;
        color: #475569;
        margin-bottom: 6px;
      }
      .recipient-badge {
        background: #f0f7ff;
        border: 1px solid #d0e7ff;
        color: #0077b5;
        font-weight: 600;
        padding: 6px 12px;
        border-radius: 8px;
        display: inline-block;
        font-size: 13px;
      }
      .input-text {
        width: 100%;
        box-sizing: border-box;
        border: 1px solid #cbd5e1;
        border-radius: 8px;
        padding: 10px 12px;
        font-size: 14px;
        color: #0f172a;
        outline: none;
        font-family: inherit;
        transition: border-color 0.15s ease, box-shadow 0.15s ease;
      }
      .input-text:focus {
        border-color: #0077b5;
        box-shadow: 0 0 0 3px rgba(0, 119, 181, 0.15);
      }
      textarea.input-text {
        resize: vertical;
        min-height: 88px;
      }
      .hint-text {
        font-size: 11px;
        color: #64748b;
        margin-top: 5px;
      }
      .preset-row {
        display: flex;
        gap: 6px;
        margin-top: 8px;
      }
      .preset-btn {
        background: #f1f5f9;
        border: 1px solid #e2e8f0;
        color: #334155;
        font-size: 12px;
        font-weight: 600;
        padding: 4px 10px;
        border-radius: 999px;
        cursor: pointer;
        transition: all 0.15s ease;
      }
      .preset-btn:hover {
        background: #e0f2fe;
        border-color: #7dd3fc;
        color: #0369a1;
      }
      .actions-container {
        display: flex;
        justify-content: flex-end;
        gap: 10px;
        margin-top: 20px;
      }
      .btn {
        padding: 10px 16px;
        font-size: 14px;
        font-weight: 600;
        border-radius: 8px;
        cursor: pointer;
        border: none;
        transition: all 0.15s ease;
      }
      .btn-cancel { background: #f1f5f9; color: #475569; }
      .btn-cancel:hover { background: #e2e8f0; color: #0f172a; }
      .btn-submit { background: #0077b5; color: #ffffff; }
      .btn-submit:hover { background: #006097; }
      .error-msg {
        color: #dc2626;
        font-size: 12px;
        font-weight: 500;
        margin-top: 4px;
        display: none;
      }
    </style>

    <div class="modal-overlay">
      <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="cadence-modal-title">
        <div class="modal-header">
          <div>
            <h3 class="modal-title" id="cadence-modal-title">Schedule with Cadence</h3>
            <p class="modal-subtitle">Make outreach simpler</p>
          </div>
          <button class="close-btn" id="close-x" aria-label="Close">&times;</button>
        </div>

        <div class="form-group">
          <span class="form-label">To</span>
          <div class="recipient-badge" id="recipient-badge"></div>
        </div>

        <div class="form-group">
          <label class="form-label" for="msg-text">Message Content</label>
          <textarea class="input-text" id="msg-text" placeholder="Type your scheduled message here..."></textarea>
          <div class="hint-text">Tip: Use {{firstName}} or {{name}} for automatic personalization.</div>
          <div class="error-msg" id="msg-error">Please enter a message.</div>
        </div>

        <div class="form-group">
          <label class="form-label" for="schedule-time">Send Date &amp; Time</label>
          <input class="input-text" type="datetime-local" id="schedule-time">
          <div class="preset-row">
            <button type="button" class="preset-btn" data-preset="1h">+1 hour</button>
            <button type="button" class="preset-btn" data-preset="tomorrow">Tomorrow (${settings.defaultTime})</button>
            <button type="button" class="preset-btn" data-preset="nextMonday">Next Mon</button>
          </div>
          <div class="error-msg" id="time-error">Scheduled time must be in the future.</div>
        </div>

        <div class="actions-container">
          <button class="btn btn-cancel" id="btn-cancel">Cancel</button>
          <button class="btn btn-submit" id="btn-schedule">Schedule Message</button>
        </div>
      </div>
    </div>
  `;

  // Populate dynamic fields safely via DOM properties
  shadow.getElementById('recipient-badge').textContent = recipientName;
  const msgInput = shadow.getElementById('msg-text');
  msgInput.value = initialText;

  const timeInput = shadow.getElementById('schedule-time');
  timeInput.value = toLocalDateTimeInputValue(getPresetDate('tomorrow', settings.defaultTime));
  timeInput.min = toLocalDateTimeInputValue(new Date());

  shadow.querySelectorAll('.preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = getPresetDate(btn.dataset.preset, settings.defaultTime);
      timeInput.value = toLocalDateTimeInputValue(target);
    });
  });

  const closeX = shadow.getElementById('close-x');
  const cancelBtn = shadow.getElementById('btn-cancel');
  const scheduleBtn = shadow.getElementById('btn-schedule');
  const msgError = shadow.getElementById('msg-error');
  const timeError = shadow.getElementById('time-error');
  const overlay = shadow.querySelector('.modal-overlay');

  const onKeyDown = (e) => {
    if (e.key === 'Escape') closeModal();
  };
  const closeModal = () => {
    document.removeEventListener('keydown', onKeyDown);
    container.remove();
  };

  document.addEventListener('keydown', onKeyDown);
  closeX.addEventListener('click', closeModal);
  cancelBtn.addEventListener('click', closeModal);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closeModal();
  });

  scheduleBtn.addEventListener('click', async () => {
    const rawText = msgInput.value.trim();
    const selectedTime = timeInput.value;

    let valid = true;
    if (!rawText) {
      msgError.style.display = 'block';
      valid = false;
    } else {
      msgError.style.display = 'none';
    }

    const schedEpoch = new Date(selectedTime).getTime();
    if (!selectedTime || Number.isNaN(schedEpoch) || schedEpoch <= Date.now()) {
      timeError.style.display = 'block';
      valid = false;
    } else {
      timeError.style.display = 'none';
    }

    if (!valid) return;

    const personalizedText = interpolateMessageTemplate(rawText, recipientName);
    scheduleBtn.disabled = true;

    // The background worker owns the queue: it picks the final time (stagger and daily cap) and stores it.
    let res;
    try {
      res = await chrome.runtime.sendMessage({
        type: 'cadence:schedule',
        startAt: schedEpoch,
        requests: [{ ...target, recipientName, messageText: personalizedText }]
      });
    } catch (_) {
      res = { ok: false, error: 'Cadence is not responding. Reload this page and try again.' };
    }
    if (!res || !res.ok) {
      scheduleBtn.disabled = false;
      showToast(`Not scheduled: ${(res && res.error) || 'Cadence did not respond.'}`, 'error');
      return;
    }

    closeModal();
    if (originalInputEl) {
      originalInputEl.innerHTML = '';
      originalInputEl.dispatchEvent(new Event('input', { bubbles: true }));
    }

    const actual = res.messages[0].scheduledTime;
    const prettyTime = new Date(actual).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const prettyDate = new Date(actual).toLocaleDateString([], { month: 'short', day: 'numeric' });
    const moved = Math.abs(actual - schedEpoch) >= 60 * 1000 ? ' (moved to keep your stagger interval and daily cap)' : '';
    showToast(`Scheduled for ${recipientName} on ${prettyDate} at ${prettyTime}${moved}.`, 'success');
  });
}

function showToast(message, type = 'success') {
  let container = document.getElementById('cadence-toast-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'cadence-toast-container';
    container.style.cssText = `
      position: fixed;
      bottom: 24px;
      right: 24px;
      z-index: 9999999;
      display: flex;
      flex-direction: column;
      gap: 10px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    `;
    document.body.appendChild(container);
  }

  if (!document.getElementById('cadence-toast-keyframes')) {
    const style = document.createElement('style');
    style.id = 'cadence-toast-keyframes';
    style.textContent = `
      @keyframes cadenceSlideIn {
        from { transform: translateY(20px); opacity: 0; }
        to { transform: translateY(0); opacity: 1; }
      }
      @keyframes cadenceFadeOut {
        to { opacity: 0; transform: translateY(-10px); }
      }
    `;
    document.head.appendChild(style);
  }

  const toast = document.createElement('div');
  const bg = type === 'success' ? '#0077b5' : '#dc2626';
  toast.style.cssText = `
    background: ${bg};
    color: white;
    padding: 12px 18px;
    border-radius: 8px;
    font-size: 14px;
    font-weight: 600;
    box-shadow: 0 10px 15px -3px rgba(0, 0, 0, 0.14), 0 4px 6px -2px rgba(0, 0, 0, 0.06);
    display: flex;
    align-items: center;
    gap: 8px;
    animation: cadenceSlideIn 0.25s cubic-bezier(0.16, 1, 0.3, 1), cadenceFadeOut 0.5s ease 4.5s forwards;
  `;

  const icon = document.createElement('span');
  icon.style.fontSize = '16px';
  icon.textContent = type === 'success' ? '✔' : '✖';

  const textSpan = document.createElement('span');
  textSpan.textContent = message;

  toast.appendChild(icon);
  toast.appendChild(textSpan);
  container.appendChild(toast);

  setTimeout(() => {
    toast.remove();
  }, 5000);
}

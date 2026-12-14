// Unified Background Service Worker for Cadence Job Suite

importScripts(
  '../outreach/common.js',
  '../outreach/selectors.js',
  '../jobs/core/filters.js',
  '../jobs/core/storage.js'
);

chrome.runtime.onInstalled.addListener(async () => {
  // Initialize Cadence outreach storage defaults
  const outreach = await chrome.storage.local.get({
    scheduledMessages: [],
    cadenceSettings: CADENCE_DEFAULT_SETTINGS
  });
  await chrome.storage.local.set({
    scheduledMessages: outreach.scheduledMessages,
    cadenceSettings: { ...CADENCE_DEFAULT_SETTINGS, ...(outreach.cadenceSettings || {}) }
  });

  // Initialize HideJobs filter settings (preferring synced settings if present)
  const jobRes = await chrome.storage.local.get('settings');
  if (!jobRes.settings) {
    let synced = null;
    try {
      synced = (await chrome.storage.sync.get('settings')).settings;
    } catch (_) {
      /* sync unavailable */
    }
    await chrome.storage.local.set({ settings: HJ.mergeSettings(synced) });
  }
});

chrome.runtime.onStartup.addListener(async () => {
  const { scheduledMessages = [] } = await chrome.storage.local.get({ scheduledMessages: [] });
  await syncAlarms(scheduledMessages);
});

let mirrorTimer = null;

chrome.storage.onChanged.addListener(async (changes, areaName) => {
  if (areaName !== 'local') return;

  // Sync alarms whenever the scheduled outreach queue changes
  if (changes.scheduledMessages) {
    await syncAlarms(changes.scheduledMessages.newValue || []);
  }

  // Mirror job filter settings to chrome.storage.sync (local remains source of truth)
  if (changes.settings) {
    clearTimeout(mirrorTimer);
    mirrorTimer = setTimeout(() => {
      chrome.storage.sync.set({ settings: changes.settings.newValue }).catch(() => {
        /* quota or offline */
      });
    }, 1500);
  }
});

// Handle outreach alarm triggers
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name.startsWith('msg_')) {
    const msgId = alarm.name.replace('msg_', '');
    await triggerSend(msgId);
  }
});

async function syncAlarms(messages) {
  const activeAlarms = await chrome.alarms.getAll();
  const activeAlarmNames = new Set(activeAlarms.map((a) => a.name));

  const pendingMessages = messages.filter((m) => m.status === 'pending');
  const pendingMsgIds = new Set(pendingMessages.map((m) => `msg_${m.id}`));

  // Clear alarms for deleted or non-pending messages
  for (const alarm of activeAlarms) {
    if (alarm.name.startsWith('msg_') && !pendingMsgIds.has(alarm.name)) {
      await chrome.alarms.clear(alarm.name);
    }
  }

  // Create alarms for new pending messages
  for (const msg of pendingMessages) {
    const alarmName = `msg_${msg.id}`;
    if (!activeAlarmNames.has(alarmName)) {
      const when = msg.scheduledTime;
      if (when > Date.now()) {
        chrome.alarms.create(alarmName, { when });
      } else {
        triggerSend(msg.id);
      }
    }
  }
}

async function updateMessageState(msgId, patch) {
  const { scheduledMessages = [] } = await chrome.storage.local.get({ scheduledMessages: [] });
  const idx = scheduledMessages.findIndex((m) => m.id === msgId);
  if (idx === -1) return null;

  scheduledMessages[idx] = { ...scheduledMessages[idx], ...patch };
  await chrome.storage.local.set({ scheduledMessages });
  return scheduledMessages[idx];
}

async function triggerSend(msgId) {
  const { scheduledMessages = [] } = await chrome.storage.local.get({ scheduledMessages: [] });
  const msg = scheduledMessages.find((m) => m.id === msgId);

  if (!msg) {
    console.error(`Message ${msgId} not found in storage.`);
    return;
  }

  // Prevent double sending
  if (msg.status !== 'pending') {
    return;
  }

  const resolvedText = interpolateMessageTemplate(msg.messageText, msg.recipientName);
  await updateMessageState(msgId, { status: 'sending', error: null });

  try {
    await deliverMessage({ ...msg, messageText: resolvedText });
    await updateMessageState(msgId, { status: 'sent', sentAt: Date.now() });
    showNotification(msgId, `Sent to ${msg.recipientName}`, resolvedText);
  } catch (error) {
    console.error('Message delivery failed:', error);
    const errMsg = error.message || String(error);
    await updateMessageState(msgId, { status: 'failed', error: errMsg });
    showNotification(msgId, `Failed to send to ${msg.recipientName}`, `Error: ${errMsg}`);
  }
}

// Deliver message by loading page in a background tab and automating UI
async function deliverMessage(msg) {
  const targetUrl = msg.profileUrl || `https://www.linkedin.com/messaging/thread/${msg.threadId}/`;
  const tab = await chrome.tabs.create({ url: targetUrl, active: false });

  try {
    await waitForTabLoad(tab.id);

    const func = msg.profileUrl ? automateProfileMessageInPage : automateSendMessageInPage;
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func,
      args: [msg.messageText, CADENCE_SELECTORS]
    });

    if (results && results[0] && results[0].result) {
      // Allow network request to finish before closing background tab
      await new Promise((resolve) => setTimeout(resolve, 3000));
    } else {
      throw new Error('UI automation script failed to send the message.');
    }
  } finally {
    try {
      await chrome.tabs.remove(tab.id);
    } catch (err) {
      console.error(`Error removing tab ${tab.id}:`, err);
    }
  }
}

function waitForTabLoad(tabId, timeoutMs = 25000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      reject(new Error('Timeout waiting for LinkedIn page to load.'));
    }, timeoutMs);

    const listener = (id, changeInfo) => {
      if (id === tabId && changeInfo.status === 'complete') {
        chrome.tabs.onUpdated.removeListener(listener);
        clearTimeout(timer);
        resolve();
      }
    };

    chrome.tabs.onUpdated.addListener(listener);
  });
}

// Injected into a LinkedIn messaging thread tab (must remain self-contained)
async function automateSendMessageInPage(text, selectors) {
  const findFirst = (list, root = document) => {
    for (const sel of list) {
      const el = root.querySelector(sel);
      if (el) return el;
    }
    return null;
  };

  const escapeForParagraph = (raw) =>
    raw
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/\n/g, '<br>');

  return new Promise((resolve, reject) => {
    let attempts = 0;
    const maxAttempts = 30;

    const interval = setInterval(() => {
      attempts++;
      const input = findFirst(selectors.messageInputs);
      const sendBtn = findFirst(selectors.sendButtons);

      if (input && sendBtn) {
        clearInterval(interval);
        try {
          input.innerHTML = `<p>${escapeForParagraph(text)}</p>`;
          input.dispatchEvent(new Event('input', { bubbles: true }));

          setTimeout(() => {
            if (sendBtn.hasAttribute('disabled')) {
              sendBtn.removeAttribute('disabled');
            }
            sendBtn.click();
            resolve('Send button clicked.');
          }, 1000);
        } catch (err) {
          reject(`Automation error: ${err.message}`);
        }
      } else if (attempts >= maxAttempts) {
        clearInterval(interval);
        reject('Could not find messaging input container or send button.');
      }
    }, 500);
  });
}

// Injected into a LinkedIn profile tab to open the chat overlay and send (must remain self-contained)
async function automateProfileMessageInPage(text, selectors) {
  const findFirst = (list, root = document) => {
    for (const sel of list) {
      const el = root.querySelector(sel);
      if (el) return el;
    }
    return null;
  };

  const escapeForParagraph = (raw) =>
    raw
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/\n/g, '<br>');

  return new Promise((resolve, reject) => {
    let attempts = 0;
    const maxAttempts = 30;

    const interval = setInterval(() => {
      attempts++;

      const buttons = Array.from(document.querySelectorAll('button'));
      const messageBtn = buttons.find((b) => {
        const txt = b.textContent.trim().toLowerCase();
        const aria = (b.getAttribute('aria-label') || '').toLowerCase();
        return (
          txt === 'message' ||
          b.querySelector('.artdeco-button__text')?.textContent.trim().toLowerCase() === 'message' ||
          aria === 'send a message' ||
          aria.includes('message to')
        );
      });

      if (messageBtn) {
        clearInterval(interval);
        clickMessageAndSend(messageBtn);
        return;
      }

      const moreBtn = buttons.find((b) => {
        const txt = b.textContent.trim().toLowerCase();
        const aria = (b.getAttribute('aria-label') || '').toLowerCase();
        return txt.includes('more') || aria.includes('more actions');
      });

      if (moreBtn && attempts === 8) {
        moreBtn.click();
      }

      if (attempts >= maxAttempts) {
        clearInterval(interval);
        reject('Could not find the Message button on this profile page.');
      }
    }, 500);

    function clickMessageAndSend(btn) {
      btn.click();

      let chatAttempts = 0;
      const maxChatAttempts = 20;

      const chatInterval = setInterval(() => {
        chatAttempts++;
        const activeBubble = document.querySelector(selectors.activeOverlayBubble) || document;
        const input = findFirst(selectors.messageInputs, activeBubble);
        const sendBtn = findFirst(selectors.sendButtons, activeBubble);

        if (input && sendBtn) {
          clearInterval(chatInterval);
          try {
            input.innerHTML = `<p>${escapeForParagraph(text)}</p>`;
            input.dispatchEvent(new Event('input', { bubbles: true }));

            setTimeout(() => {
              if (sendBtn.hasAttribute('disabled')) {
                sendBtn.removeAttribute('disabled');
              }
              sendBtn.click();
              resolve('Message sent via profile page overlay.');
            }, 1200);
          } catch (err) {
            reject(`Failed while interacting with the chat bubble: ${err.message}`);
          }
        } else if (chatAttempts >= maxChatAttempts) {
          clearInterval(chatInterval);
          reject('Could not locate the message editor or send button inside the overlay chat window.');
        }
      }, 500);
    }
  });
}

function showNotification(id, title, message) {
  chrome.notifications.create(
    id,
    {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon-128.png'),
      title,
      message: message.length > 80 ? `${message.substring(0, 77)}...` : message
    },
    () => {
      if (chrome.runtime.lastError) {
        console.error('Notification error:', chrome.runtime.lastError.message);
      }
    }
  );
}

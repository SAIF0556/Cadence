// Unified Background Service Worker for Cadence Job Suite
//
// This worker is the only code that writes the outreach queue (chrome.storage.local.scheduledMessages).
// The popup and the LinkedIn content script ask it to change the queue with runtime messages
// (see handleRequest), and every read-modify-write here runs under one lock, so no update is lost and
// a message can only be claimed for sending once.

importScripts(
  '../outreach/common.js',
  '../outreach/selectors.js',
  '../outreach/scheduling.js',
  '../jobs/core/filters.js',
  '../jobs/core/storage.js'
);

const ALARM_PREFIX = 'msg_';
const RETRY_DELAY_MS = 60 * 1000;
const PAST_TOLERANCE_MS = 60 * 1000;
const POST_SEND_DELAY_MS = 2000;
const MAX_MESSAGE_LENGTH = 8000;
const MAX_BATCH = 1000;
const THREAD_ID_RE = /^[^/?#\s]+$/;

const logError = (err) => console.error('[Cadence]', err);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------- queue access ----------

let queueLock = Promise.resolve();

/** Run `fn` after every earlier locked task has finished. */
function withLock(fn) {
  const run = queueLock.then(fn);
  queueLock = run.catch(() => {});
  return run;
}

async function readQueue() {
  const { scheduledMessages } = await chrome.storage.local.get({ scheduledMessages: [] });
  return Array.isArray(scheduledMessages) ? scheduledMessages : [];
}

const writeQueue = (scheduledMessages) => chrome.storage.local.set({ scheduledMessages });

/** Read the queue and settings, let `fn` return `{ queue, result }`, write `queue`, resolve with `result`. */
function mutateQueue(fn) {
  return withLock(async () => {
    const [queue, settings] = await Promise.all([readQueue(), getCadenceSettings()]);
    const { queue: next, result } = fn(queue, settings);
    await writeQueue(next);
    return result;
  });
}

function patchMessage(id, patch) {
  return withLock(async () => {
    const queue = await readQueue();
    const i = queue.findIndex((m) => m.id === id);
    if (i === -1) return null; // deleted while sending
    queue[i] = { ...queue[i], ...patch };
    await writeQueue(queue);
    return queue[i];
  });
}

// ---------- lifecycle ----------

chrome.runtime.onInstalled.addListener(() => {
  withLock(async () => {
    const stored = await chrome.storage.local.get(['scheduledMessages', 'cadenceSettings']);
    const patch = { cadenceSettings: { ...CADENCE_DEFAULT_SETTINGS, ...(stored.cadenceSettings || {}) } };
    if (!Array.isArray(stored.scheduledMessages)) patch.scheduledMessages = [];
    await chrome.storage.local.set(patch);
  })
    .then(initJobFilterSettings)
    .then(reconcile)
    .catch(logError);
});

// Registering onStartup makes Chrome start this worker when the browser opens.
chrome.runtime.onStartup.addListener(() => {
  reconcile().catch(logError);
});

// Every time the worker starts (browser start, install, update, wake-up): rebuild alarms, which Chrome
// may drop on update or restart, and recover sends that were cut off.
reconcile().catch(logError);

async function initJobFilterSettings() {
  const jobRes = await chrome.storage.local.get('settings');
  if (jobRes.settings) return;
  let synced = null;
  try {
    synced = (await chrome.storage.sync.get('settings')).settings;
  } catch (_) {
    /* sync unavailable */
  }
  await chrome.storage.local.set({ settings: HJ.mergeSettings(synced) });
}

let mirrorTimer = null;

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local') return;

  if (changes.scheduledMessages) {
    syncAlarms()
      .then((hasDue) => (hasDue ? processDue() : null))
      .catch(logError);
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

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name.startsWith(ALARM_PREFIX)) processDue().catch(logError);
});

function reconcile() {
  return syncAlarms().then(() => processDue());
}

/**
 * Make the alarms match the queue: one alarm per future pending message, at its current time.
 * Reads the queue itself (not a storage event's snapshot) under the lock, so an older event can never
 * put back an old time. Resolves with true when some pending message is already due.
 */
function syncAlarms() {
  return withLock(async () => {
    const [queue, alarms] = await Promise.all([readQueue(), chrome.alarms.getAll()]);
    const current = new Map(alarms.filter((a) => a.name.startsWith(ALARM_PREFIX)).map((a) => [a.name, a]));
    const wanted = new Set();
    const now = Date.now();
    let hasDue = false;

    for (const m of queue) {
      if (m.status !== 'pending') continue;
      if (!(m.scheduledTime > now)) {
        hasDue = true;
        continue;
      }
      const name = ALARM_PREFIX + m.id;
      wanted.add(name);
      const alarm = current.get(name);
      if (!alarm || Math.abs(alarm.scheduledTime - m.scheduledTime) > 1000) {
        // Not awaited: alarms.create only returns a promise from Chrome 111.
        chrome.alarms.create(name, { when: m.scheduledTime });
      }
    }
    for (const name of current.keys()) {
      if (!wanted.has(name)) await chrome.alarms.clear(name);
    }
    return hasDue;
  });
}

// ---------- sending ----------

let inFlightId = null; // the message this worker instance is sending right now

/** Claim at most one due message and send it; re-space the rest so nothing goes out in a burst. */
async function processDue() {
  const claimed = await withLock(async () => {
    const [queue, settings] = await Promise.all([readQueue(), getCadenceSettings()]);
    const plan = CadenceSchedule.planDue(queue, { now: Date.now(), inFlightId, settings, random: Math.random });
    if (!plan.changed) return null;
    await writeQueue(plan.messages);
    if (plan.claimed) inFlightId = plan.claimed.id;
    return plan.claimed;
  });
  if (claimed) await sendClaimed(claimed);
}

async function sendClaimed(msg) {
  const text = interpolateMessageTemplate(msg.messageText, msg.recipientName);
  try {
    await deliverMessage({ ...msg, messageText: text });
    await patchMessage(msg.id, { status: 'sent', sentAt: Date.now(), error: null });
    showNotification(msg.id, `Sent to ${msg.recipientName}`, text);
  } catch (error) {
    const errMsg = (error && error.message) || String(error);
    console.error('[Cadence] Message delivery failed:', errMsg);
    await patchMessage(msg.id, { status: 'failed', error: errMsg });
    showNotification(msg.id, `Failed to send to ${msg.recipientName}`, `Error: ${errMsg}`);
  } finally {
    inFlightId = null;
  }
  await processDue(); // the next message may have become due meanwhile
}

// Deliver message by loading page in a background tab and automating UI
async function deliverMessage(msg) {
  const targetUrl = msg.profileUrl || `https://www.linkedin.com/messaging/thread/${msg.threadId}/`;
  const tab = await chrome.tabs.create({ url: targetUrl, active: false });

  try {
    await waitForTabLoad(tab.id);
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: automateMessageInPage,
      args: [msg.messageText, CADENCE_SELECTORS, msg.profileUrl ? 'profile' : 'thread']
    });
    const outcome = results && results[0] && results[0].result;
    if (!outcome || outcome.ok !== true) {
      throw new Error((outcome && outcome.error) || 'The LinkedIn page did not report whether the message was sent.');
    }
    // Allow the network request to finish before closing the background tab
    await sleep(POST_SEND_DELAY_MS);
  } finally {
    try {
      await chrome.tabs.remove(tab.id);
    } catch (err) {
      console.error(`[Cadence] Error removing tab ${tab.id}:`, err);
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

/**
 * Injected into a LinkedIn tab. Must stay self-contained: no references to anything outside it.
 * mode 'thread': the tab shows a conversation. mode 'profile': open the chat from a profile page first.
 * Always resolves with { ok: true } or { ok: false, error }, and reports success only once LinkedIn
 * has cleared the message box after Send.
 */
async function automateMessageInPage(text, selectors, mode) {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const waitFor = async (check, tries, everyMs) => {
    for (let i = 0; i < tries; i++) {
      const value = check();
      if (value) return value;
      await wait(everyMs);
    }
    return null;
  };
  const findFirst = (list, root) => {
    for (const sel of list) {
      const el = root.querySelector(sel);
      if (el) return el;
    }
    return null;
  };
  const escapeHtml = (raw) => raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const lower = (s) => (s || '').trim().toLowerCase();

  // The send button is only looked for inside the input's own composer form.
  const findComposer = (root) => {
    const input = findFirst(selectors.messageInputs, root);
    const form = input && input.closest(selectors.composerForms.join(','));
    const sendBtn = form && findFirst(selectors.sendButtons, form);
    return sendBtn ? { input, sendBtn } : null;
  };

  const openProfileChat = async () => {
    const buttons = () => Array.from(document.querySelectorAll('button'));
    const isMessageButton = (b) => {
      const aria = lower(b.getAttribute('aria-label'));
      const label = b.querySelector('.artdeco-button__text');
      return lower(b.textContent) === 'message' || (label && lower(label.textContent) === 'message') ||
        aria === 'send a message' || aria.includes('message to');
    };
    const isMoreButton = (b) => lower(b.getAttribute('aria-label')).includes('more actions') || lower(b.textContent) === 'more';

    for (let attempt = 1; attempt <= 30; attempt++) {
      const messageBtn = buttons().find(isMessageButton);
      if (messageBtn) {
        const before = new Set(document.querySelectorAll(selectors.activeOverlayBubble));
        messageBtn.click();
        // Use the chat window that this click opened. If none is new, only a lone open window is safe.
        const bubble = await waitFor(() => {
          const open = Array.from(document.querySelectorAll(selectors.activeOverlayBubble));
          return open.find((b) => !before.has(b)) || null;
        }, 10, 300);
        if (bubble) return { ok: true, root: bubble };
        const open = document.querySelectorAll(selectors.activeOverlayBubble);
        if (open.length === 1) return { ok: true, root: open[0] };
        return {
          ok: false,
          error: open.length
            ? 'Several chat windows were open, so Cadence could not tell which one belongs to this person.'
            : 'The chat window did not open after clicking Message.'
        };
      }
      if (attempt === 8) {
        const more = buttons().find(isMoreButton);
        if (more) more.click();
      }
      await wait(500);
    }
    return { ok: false, error: 'Could not find the Message button on this profile page.' };
  };

  try {
    let root = document;
    if (mode === 'profile') {
      const opened = await openProfileChat();
      if (!opened.ok) return opened;
      root = opened.root;
    }

    const composer = await waitFor(() => findComposer(root), mode === 'profile' ? 20 : 30, 500);
    if (!composer) {
      return { ok: false, error: 'Could not find the message box or its Send button in this conversation.' };
    }

    composer.input.focus();
    composer.input.innerHTML = text
      .split('\n')
      .map((line) => `<p>${escapeHtml(line) || '<br>'}</p>`)
      .join('');
    composer.input.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(1000);

    if (composer.sendBtn.hasAttribute('disabled')) composer.sendBtn.removeAttribute('disabled');
    composer.sendBtn.click();

    const isEmpty = (el) => el.innerText.replace(/\s+/g, '') === '';
    const cleared = await waitFor(() => {
      if (composer.input.isConnected) return isEmpty(composer.input);
      const again = findComposer(root); // LinkedIn may re-render the composer after sending
      return again ? isEmpty(again.input) : false;
    }, 32, 250);

    return cleared
      ? { ok: true }
      : { ok: false, error: 'Clicked Send but LinkedIn did not confirm the message was sent. Check the conversation before retrying.' };
  } catch (err) {
    return { ok: false, error: `Automation error: ${err && err.message ? err.message : err}` };
  }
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
        console.error('[Cadence] Notification error:', chrome.runtime.lastError.message);
      }
    }
  );
}

// ---------- requests from the popup and the LinkedIn content script ----------

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (!request || typeof request.type !== 'string' || !request.type.startsWith('cadence:')) return false;
  if (!sender || sender.id !== chrome.runtime.id) {
    sendResponse({ ok: false, error: 'Request refused.' });
    return false;
  }
  handleRequest(request).then(
    (result) => sendResponse({ ok: true, ...result }),
    (err) => sendResponse({ ok: false, error: (err && err.message) || String(err) })
  );
  return true; // respond asynchronously
});

async function handleRequest(req) {
  switch (req.type) {
    case 'cadence:schedule':
      return scheduleMessages(req);
    case 'cadence:update':
      return updateMessage(req);
    case 'cadence:retry':
      return retryMessage(req);
    case 'cadence:delete':
      return deleteMessage(req);
    case 'cadence:clearHistory':
      return clearHistory();
    default:
      throw new Error(`Unknown request: ${req.type}`);
  }
}

function cleanMessageText(raw) {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) throw new Error('Message content cannot be empty.');
  if (text.length > MAX_MESSAGE_LENGTH) throw new Error(`Messages can be at most ${MAX_MESSAGE_LENGTH} characters.`);
  return text;
}

function requestedTime(raw) {
  const t = Number(raw);
  if (!Number.isFinite(t)) throw new Error('Pick a valid date and time.');
  if (t < Date.now() - PAST_TOLERANCE_MS) throw new Error('Scheduled time must be in the future.');
  return t;
}

function cleanRecipient(r) {
  if (!r || typeof r !== 'object') throw new Error('Invalid recipient.');
  const messageText = cleanMessageText(r.messageText);
  const name = typeof r.recipientName === 'string' ? r.recipientName.trim().slice(0, 200) : '';
  const recipientName = name || 'LinkedIn Connection';

  if (r.profileUrl != null) {
    const profileUrl = normalizeProfileUrl(r.profileUrl);
    if (!profileUrl) throw new Error(`Not a LinkedIn profile link: ${String(r.profileUrl).slice(0, 200)}`);
    return { recipientName, messageText, profileUrl, threadId: null };
  }
  if (r.threadId != null) {
    if (typeof r.threadId !== 'string' || !THREAD_ID_RE.test(r.threadId)) throw new Error('Invalid LinkedIn conversation id.');
    return { recipientName, messageText, profileUrl: null, threadId: r.threadId };
  }
  throw new Error('Each message needs a LinkedIn profile link or conversation.');
}

const newMessageId = (i) => `${Date.now()}_${i}_${Math.random().toString(36).slice(2, 8)}`;
const allocate = (baseEpoch, count, existing, settings) =>
  CadenceSchedule.allocateSendTimes({ baseEpoch, count, existing, settings, random: Math.random });

function scheduleMessages({ startAt, requests }) {
  if (!Array.isArray(requests) || requests.length === 0) throw new Error('Nothing to schedule.');
  if (requests.length > MAX_BATCH) throw new Error(`At most ${MAX_BATCH} messages can be scheduled at once.`);
  const start = requestedTime(startAt);
  const recipients = requests.map(cleanRecipient);

  return mutateQueue((queue, settings) => {
    const now = Date.now();
    const times = allocate(Math.max(start, now), recipients.length, queue, settings);
    const created = recipients.map((r, i) => ({
      id: newMessageId(i),
      threadId: r.threadId,
      profileUrl: r.profileUrl,
      recipientName: r.recipientName,
      messageText: r.messageText,
      scheduledTime: times[i],
      status: 'pending',
      createdAt: now
    }));
    return {
      queue: queue.concat(created),
      result: {
        requestedTime: start,
        messages: created.map((m) => ({ id: m.id, recipientName: m.recipientName, scheduledTime: m.scheduledTime }))
      }
    };
  });
}

function updateMessage({ id, messageText, scheduledTime }) {
  const text = cleanMessageText(messageText);
  const requested = requestedTime(scheduledTime);

  return mutateQueue((queue, settings) => {
    const i = queue.findIndex((m) => m.id === id);
    if (i === -1) throw new Error('That message is no longer in the queue.');
    if (queue[i].status !== 'pending') throw new Error('Only queued messages can be edited.');
    const [time] = allocate(Math.max(requested, Date.now()), 1, queue.filter((_, j) => j !== i), settings);
    const next = queue.slice();
    next[i] = { ...queue[i], messageText: text, scheduledTime: time };
    return { queue: next, result: { requestedTime: requested, scheduledTime: time } };
  });
}

function retryMessage({ id }) {
  return mutateQueue((queue, settings) => {
    const i = queue.findIndex((m) => m.id === id);
    if (i === -1) throw new Error('That message is no longer in the history.');
    if (queue[i].status !== 'failed') throw new Error('Only failed messages can be retried.');
    const [time] = allocate(Date.now() + RETRY_DELAY_MS, 1, queue.filter((_, j) => j !== i), settings);
    const next = queue.slice();
    next[i] = { ...queue[i], status: 'pending', error: null, scheduledTime: time };
    return { queue: next, result: { scheduledTime: time } };
  });
}

function deleteMessage({ id }) {
  return mutateQueue((queue) => ({ queue: queue.filter((m) => m.id !== id), result: {} }));
}

function clearHistory() {
  return mutateQueue((queue) => ({
    queue: queue.filter((m) => m.status === 'pending' || m.status === 'sending'),
    result: {}
  }));
}

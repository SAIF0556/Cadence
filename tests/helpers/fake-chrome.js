'use strict';
// In-memory stand-in for the parts of the chrome.* API the background worker uses.
// Values are structured-cloned on the way in and out, as Chrome serialises storage.

const EXT_ID = 'test-extension-id';

function createFakeChrome({ pageScript } = {}) {
  const pendingTimers = new Set();
  let activity = 0;
  const touch = () => { activity++; };

  // Fire listeners on a later macrotask, as Chrome dispatches events asynchronously.
  const later = (fn) => {
    const h = setTimeout(() => { pendingTimers.delete(h); touch(); fn(); }, 0);
    pendingTimers.add(h);
  };

  function event() {
    const listeners = new Set();
    return {
      addListener: (fn) => listeners.add(fn),
      removeListener: (fn) => listeners.delete(fn),
      hasListener: (fn) => listeners.has(fn),
      _listeners: listeners,
    };
  }

  function withCallback(promise, cb) {
    if (typeof cb !== 'function') return promise;
    promise.then((v) => later(() => cb(v)));
    return undefined;
  }

  // ---------- storage ----------
  const onChanged = event();
  function storageArea(areaName) {
    let data = {};
    function pick(keys) {
      if (keys == null) return structuredClone(data);
      if (typeof keys === 'string') keys = [keys];
      if (Array.isArray(keys)) {
        const out = {};
        for (const k of keys) if (k in data) out[k] = structuredClone(data[k]);
        return out;
      }
      const out = {};
      for (const [k, def] of Object.entries(keys)) {
        out[k] = k in data ? structuredClone(data[k]) : structuredClone(def);
      }
      return out;
    }
    function emit(changes) {
      if (!Object.keys(changes).length) return;
      later(() => { for (const fn of onChanged._listeners) fn(structuredClone(changes), areaName); });
    }
    return {
      get(keys, cb) { touch(); return withCallback(Promise.resolve(pick(keys)), cb); },
      set(items, cb) {
        touch();
        const changes = {};
        for (const [k, v] of Object.entries(items)) {
          const newValue = structuredClone(v);
          changes[k] = { oldValue: k in data ? data[k] : undefined, newValue };
          data[k] = newValue;
        }
        emit(changes);
        return withCallback(Promise.resolve(), cb);
      },
      remove(keys, cb) {
        touch();
        const changes = {};
        for (const k of [].concat(keys)) {
          if (k in data) { changes[k] = { oldValue: data[k] }; delete data[k]; }
        }
        emit(changes);
        return withCallback(Promise.resolve(), cb);
      },
      clear(cb) { touch(); data = {}; return withCallback(Promise.resolve(), cb); },
      _seed(items) { data = { ...data, ...structuredClone(items) }; },
    };
  }

  // ---------- alarms ----------
  const alarmMap = new Map();
  const onAlarm = event();
  const alarms = {
    create(name, info) {
      touch();
      const when = info.when != null ? info.when : Date.now() + (info.delayInMinutes || 0) * 60000;
      alarmMap.set(name, { name, scheduledTime: when });
      return Promise.resolve();
    },
    get(name) { touch(); return Promise.resolve(alarmMap.has(name) ? { ...alarmMap.get(name) } : undefined); },
    getAll() { touch(); return Promise.resolve(Array.from(alarmMap.values(), (a) => ({ ...a }))); },
    clear(name) { touch(); return Promise.resolve(alarmMap.delete(name)); },
    clearAll() { touch(); const had = alarmMap.size > 0; alarmMap.clear(); return Promise.resolve(had); },
    onAlarm,
  };

  // ---------- tabs ----------
  let nextTabId = 100;
  const openTabs = new Map();
  const onUpdated = event();
  const stats = { maxOpenTabs: 0, tabsCreated: 0 };
  const tabs = {
    create({ url, active }) {
      touch();
      const tab = { id: nextTabId++, url, active: !!active, status: 'loading', windowId: 1 };
      openTabs.set(tab.id, tab);
      stats.tabsCreated++;
      stats.maxOpenTabs = Math.max(stats.maxOpenTabs, openTabs.size);
      later(() => {
        if (!openTabs.has(tab.id)) return;
        tab.status = 'complete';
        for (const fn of onUpdated._listeners) fn(tab.id, { status: 'complete' }, { ...tab });
      });
      return Promise.resolve({ ...tab });
    },
    remove(id) {
      touch();
      if (!openTabs.delete(id)) return Promise.reject(new Error(`No tab with id: ${id}.`));
      return Promise.resolve();
    },
    query() { touch(); return Promise.resolve([]); },
    onUpdated,
  };

  // ---------- scripting ----------
  const scriptCalls = [];
  const scripting = {
    async executeScript({ target, func, args }) {
      touch();
      const tab = openTabs.get(target.tabId);
      if (!tab) throw new Error(`No tab with id: ${target.tabId}.`);
      const call = { tabId: target.tabId, url: tab.url, funcName: func.name, args: structuredClone(args || []) };
      scriptCalls.push(call);
      const result = pageScript ? await pageScript(call) : { ok: true };
      return [{ documentId: `doc-${target.tabId}`, frameId: 0, result: structuredClone(result) }];
    },
  };

  // ---------- notifications ----------
  const shownNotifications = [];
  const notifications = {
    create(id, options, cb) {
      touch();
      shownNotifications.push({ id, ...options });
      if (cb) later(() => cb(id));
    },
  };

  // ---------- runtime ----------
  const onMessage = event();
  const runtime = {
    id: EXT_ID,
    lastError: undefined,
    getURL: (p) => `chrome-extension://${EXT_ID}/${p}`,
    onInstalled: event(),
    onStartup: event(),
    onMessage,
  };

  /** Deliver a runtime message the way Chrome does; resolves with the first response. */
  function dispatchMessage(message, sender = { id: EXT_ID }) {
    touch();
    return new Promise((resolve) => {
      let responded = false;
      let async = false;
      const sendResponse = (value) => {
        if (responded) return;
        responded = true;
        touch();
        resolve(value === undefined ? undefined : structuredClone(value));
      };
      for (const fn of onMessage._listeners) {
        if (fn(structuredClone(message), sender, sendResponse) === true) async = true;
      }
      if (!async && !responded) resolve(undefined);
    });
  }

  /** Fire an alarm by name, as Chrome does when its time comes (one-shot alarms are removed first). */
  function fireAlarm(name) {
    touch();
    const alarm = alarmMap.get(name) || { name, scheduledTime: Date.now() };
    alarmMap.delete(name);
    for (const fn of onAlarm._listeners) fn({ ...alarm });
  }

  const local = storageArea('local');
  const chrome = {
    storage: { local, sync: storageArea('sync'), onChanged },
    alarms,
    tabs,
    scripting,
    notifications,
    runtime,
  };

  return {
    chrome,
    dispatchMessage,
    fireAlarm,
    seed: (items) => local._seed(items),
    scriptCalls,
    shownNotifications,
    stats,
    openTabs,
    alarmMap,
    pendingTimers,
    activity: () => activity,
  };
}

module.exports = { createFakeChrome, EXT_ID };

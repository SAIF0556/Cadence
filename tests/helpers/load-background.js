'use strict';
// Runs extension scripts in a vm context, the way Chrome runs them, with a fake chrome API.

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..', '..');
const BG_DIR = path.join(ROOT, 'src', 'background');

/**
 * Load one or more plain scripts (no module system) into a fresh context and return it.
 * Top-level function declarations become properties of the returned context.
 */
function loadScripts(relPaths, globals = {}) {
  const ctx = vm.createContext({ console, URL, structuredClone, ...globals });
  for (const rel of relPaths) {
    const file = path.join(ROOT, rel);
    vm.runInContext(fs.readFileSync(file, 'utf8'), ctx, { filename: file });
  }
  return ctx;
}

/**
 * Start the background service worker against a fake chrome.
 * Timers inside the worker run `timeScale` times faster so waits like "3 s after sending" stay short.
 */
function loadBackground(fake, { timeScale = 100 } = {}) {
  const workerTimers = new Set();
  const ctx = vm.createContext({
    chrome: fake.chrome,
    console,
    URL,
    structuredClone,
    setTimeout(fn, ms, ...args) {
      const h = setTimeout(() => { workerTimers.delete(h); fn(...args); }, Math.ceil((ms || 0) / timeScale));
      workerTimers.add(h);
      return h;
    },
    clearTimeout(h) { workerTimers.delete(h); clearTimeout(h); },
    setInterval,
    clearInterval,
  });
  ctx.self = ctx;
  ctx.importScripts = (...rels) => {
    for (const rel of rels) {
      const file = path.resolve(BG_DIR, rel);
      vm.runInContext(fs.readFileSync(file, 'utf8'), ctx, { filename: file });
    }
  };
  const file = path.join(BG_DIR, 'background.js');
  vm.runInContext(fs.readFileSync(file, 'utf8'), ctx, { filename: file });

  /** Resolve once the worker has gone quiet: no timers pending and no chrome calls for a while. */
  async function idle({ quietMs = 60, maxMs = 5000 } = {}) {
    const started = Date.now();
    let last = -1;
    let quietSince = Date.now();
    for (;;) {
      await new Promise((r) => setTimeout(r, 10));
      const now = Date.now();
      const busy = workerTimers.size > 0 || fake.pendingTimers.size > 0;
      if (busy || fake.activity() !== last) {
        last = fake.activity();
        quietSince = now;
      } else if (now - quietSince >= quietMs) {
        return;
      }
      if (now - started > maxMs) throw new Error('background worker did not go idle');
    }
  }

  return { ctx, idle };
}

/** Turn a value from another realm into plain objects so deepStrictEqual can compare it. */
const plain = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

module.exports = { loadScripts, loadBackground, plain, ROOT };

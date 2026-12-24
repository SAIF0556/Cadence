'use strict';
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { createFakeChrome } = require('./helpers/fake-chrome.js');
const { loadBackground } = require('./helpers/load-background.js');

const MIN = 60_000;
const SETTINGS = { defaultTime: '09:30', staggerMinutes: 3, jitterSeconds: 0, dailyLimit: 50, enforceDailyLimit: true };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Local wall-clock time `days` from today. */
const dayAt = (days, h, m) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  d.setHours(h, m, 0, 0);
  return d.getTime();
};

const message = (id, fields) => ({
  id,
  recipientName: `Person ${id}`,
  profileUrl: `https://www.linkedin.com/in/person-${id}/`,
  threadId: null,
  messageText: `Hello ${id}`,
  status: 'pending',
  createdAt: Date.now() - 60 * MIN,
  ...fields,
});

async function startWorker(queue = [], { settings = {}, pageScript } = {}) {
  const fake = createFakeChrome({ pageScript });
  fake.seed({ cadenceSettings: { ...SETTINGS, ...settings }, scheduledMessages: queue });
  const worker = loadBackground(fake);
  await worker.idle();
  const queueNow = async () => (await fake.chrome.storage.local.get({ scheduledMessages: [] })).scheduledMessages;
  return {
    fake,
    worker,
    queueNow,
    find: async (id) => (await queueNow()).find((m) => m.id === id),
    deliveries: () => fake.scriptCalls.map((c) => c.args[0]),
    request: async (msg, sender) => {
      const res = await fake.dispatchMessage(msg, sender);
      await worker.idle();
      return res;
    },
  };
}

describe('background worker: alarms', () => {
  test('a pending message with no alarm gets one when the worker starts', async () => {
    const when = Date.now() + 60 * MIN;
    const { fake } = await startWorker([message('a', { scheduledTime: when })]);
    assert.equal(fake.alarmMap.get('msg_a')?.scheduledTime, when);
  });

  test('an edited time in storage moves the alarm', async () => {
    const { fake, worker } = await startWorker([]);
    const first = Date.now() + 60 * MIN;
    const edited = Date.now() + 120 * MIN;
    await fake.chrome.storage.local.set({ scheduledMessages: [message('a', { scheduledTime: first })] });
    await worker.idle();
    assert.equal(fake.alarmMap.get('msg_a')?.scheduledTime, first);

    await fake.chrome.storage.local.set({ scheduledMessages: [message('a', { scheduledTime: edited })] });
    await worker.idle();
    assert.equal(fake.alarmMap.get('msg_a')?.scheduledTime, edited);
  });
});

describe('background worker: sending', () => {
  test('a page script reporting success marks the message sent', async () => {
    const w = await startWorker([message('a', { scheduledTime: Date.now() - 1000 })], { pageScript: () => ({ ok: true }) });
    w.fake.fireAlarm('msg_a');
    await w.worker.idle();
    const a = await w.find('a');
    assert.equal(a.status, 'sent');
    assert.equal(typeof a.sentAt, 'number');
    assert.deepEqual(w.deliveries(), ['Hello a']);
  });

  test('a page script reporting failure marks the message failed with its error', async () => {
    const error = 'Could not find the Message button on this profile page.';
    const w = await startWorker([message('a', { scheduledTime: Date.now() - 1000 })], { pageScript: () => ({ ok: false, error }) });
    w.fake.fireAlarm('msg_a');
    await w.worker.idle();
    const a = await w.find('a');
    assert.equal(a.status, 'failed');
    assert.equal(a.error, error);
  });

  test('two alarms firing at once never send in parallel or twice', async () => {
    const due = Date.now() + 150;
    const w = await startWorker([message('a', { scheduledTime: due }), message('b', { scheduledTime: due })]);
    await sleep(Math.max(0, due - Date.now()) + 50);
    w.fake.fireAlarm('msg_a');
    w.fake.fireAlarm('msg_b');
    await w.worker.idle();

    assert.equal(w.fake.stats.maxOpenTabs, 1);
    assert.deepEqual(w.deliveries(), ['Hello a']);
    const [a, b] = [await w.find('a'), await w.find('b')];
    assert.equal(a.status, 'sent');
    assert.equal(b.status, 'pending');
    assert.ok(b.scheduledTime - a.scheduledTime >= 3 * MIN, 'b waits for the stagger after a');
    assert.equal(w.fake.alarmMap.get('msg_b')?.scheduledTime, b.scheduledTime);
  });

  test('five overdue messages at startup: one is sent, the rest are spread out', async () => {
    const queue = [60, 50, 40, 30, 20].map((ago, i) => message(`m${i + 1}`, { scheduledTime: Date.now() - ago * MIN }));
    const w = await startWorker(queue);

    assert.deepEqual(w.deliveries(), ['Hello m1']);
    const all = await w.queueNow();
    const claim = all.find((m) => m.id === 'm1').scheduledTime;
    const rest = all.filter((m) => m.id !== 'm1').sort((x, y) => x.scheduledTime - y.scheduledTime);
    assert.deepEqual(rest.map((m) => [m.id, m.status, m.scheduledTime - claim]), [
      ['m2', 'pending', 3 * MIN],
      ['m3', 'pending', 6 * MIN],
      ['m4', 'pending', 9 * MIN],
      ['m5', 'pending', 12 * MIN],
    ]);
    for (const m of rest) assert.equal(w.fake.alarmMap.get(`msg_${m.id}`)?.scheduledTime, m.scheduledTime);
  });

  test('a message left in sending at startup becomes failed and is not resent', async () => {
    const w = await startWorker([message('a', { status: 'sending', scheduledTime: Date.now() - 5 * MIN, sendingAt: Date.now() - 5 * MIN })]);
    const a = await w.find('a');
    assert.equal(a.status, 'failed');
    assert.match(a.error, /Interrupted/);
    assert.deepEqual(w.deliveries(), []);
  });
});

describe('background worker: queue requests', () => {
  test('scheduling two recipients stores them a stagger apart, each with an alarm', async () => {
    const w = await startWorker([]);
    const base = dayAt(1, 10, 0);
    const res = await w.request({
      type: 'cadence:schedule',
      startAt: base,
      requests: [
        { recipientName: 'Jane Doe', profileUrl: 'https://www.linkedin.com/in/jane-doe/', messageText: 'Hi Jane' },
        { recipientName: 'John Roe', profileUrl: 'https://www.linkedin.com/in/john-roe/', messageText: 'Hi John' },
      ],
    });
    assert.equal(res?.ok, true);
    const queue = await w.queueNow();
    assert.deepEqual(queue.map((m) => [m.recipientName, m.status, m.scheduledTime]), [
      ['Jane Doe', 'pending', base],
      ['John Roe', 'pending', base + 3 * MIN],
    ]);
    for (const m of queue) assert.equal(w.fake.alarmMap.get(`msg_${m.id}`)?.scheduledTime, m.scheduledTime);
  });

  test('an inline message for a day at the cap moves to the next morning', async () => {
    const w = await startWorker(
      [message('a', { scheduledTime: dayAt(1, 10, 0) }), message('b', { scheduledTime: dayAt(1, 10, 3) })],
      { settings: { dailyLimit: 2 } }
    );
    const res = await w.request({
      type: 'cadence:schedule',
      startAt: dayAt(1, 12, 0),
      requests: [{ recipientName: 'Jane Doe', threadId: '2-abc==', messageText: 'Hi Jane' }],
    });
    assert.equal(res?.ok, true);
    assert.equal(res.messages[0].scheduledTime, dayAt(2, 9, 30));
    const stored = (await w.queueNow()).find((m) => m.recipientName === 'Jane Doe');
    assert.equal(stored.scheduledTime, dayAt(2, 9, 30));
  });

  test('editing a message keeps the stagger from its neighbours and moves its alarm', async () => {
    const w = await startWorker([message('a', { scheduledTime: dayAt(1, 10, 0) }), message('b', { scheduledTime: dayAt(1, 11, 0) })]);
    const res = await w.request({ type: 'cadence:update', id: 'b', messageText: 'Edited', scheduledTime: dayAt(1, 10, 1) });
    assert.equal(res?.ok, true);
    const b = await w.find('b');
    assert.equal(b.messageText, 'Edited');
    assert.equal(b.scheduledTime, dayAt(1, 10, 3));
    assert.equal(w.fake.alarmMap.get('msg_b')?.scheduledTime, dayAt(1, 10, 3));
  });

  test('editing a message that was already sent is refused', async () => {
    const w = await startWorker([message('a', { status: 'sent', scheduledTime: Date.now() - 10 * MIN, sentAt: Date.now() - 10 * MIN })]);
    const res = await w.request({ type: 'cadence:update', id: 'a', messageText: 'Edited', scheduledTime: Date.now() + 60 * MIN });
    assert.equal(res?.ok, false);
    assert.equal((await w.find('a')).messageText, 'Hello a');
  });

  test('retrying a failed message queues it at least a minute out', async () => {
    const w = await startWorker([message('a', { status: 'failed', error: 'boom', scheduledTime: Date.now() - 10 * MIN })]);
    const before = Date.now();
    const res = await w.request({ type: 'cadence:retry', id: 'a' });
    assert.equal(res?.ok, true);
    const a = await w.find('a');
    assert.equal(a.status, 'pending');
    assert.equal(a.error, null);
    assert.ok(a.scheduledTime >= before + MIN);
    assert.equal(w.fake.alarmMap.get('msg_a')?.scheduledTime, a.scheduledTime);
  });

  test('deleting a message removes it and its alarm', async () => {
    const w = await startWorker([message('a', { scheduledTime: Date.now() + 60 * MIN })]);
    const res = await w.request({ type: 'cadence:delete', id: 'a' });
    assert.equal(res?.ok, true);
    assert.deepEqual(await w.queueNow(), []);
    assert.equal(w.fake.alarmMap.has('msg_a'), false);
  });

  test('clearing history keeps queued messages', async () => {
    const w = await startWorker([
      message('a', { scheduledTime: Date.now() + 60 * MIN }),
      message('b', { status: 'sent', scheduledTime: Date.now() - 60 * MIN, sentAt: Date.now() - 60 * MIN }),
      message('c', { status: 'failed', error: 'boom', scheduledTime: Date.now() - 30 * MIN }),
    ]);
    const res = await w.request({ type: 'cadence:clearHistory' });
    assert.equal(res?.ok, true);
    assert.deepEqual((await w.queueNow()).map((m) => m.id), ['a']);
  });

  test('requests from another extension are refused', async () => {
    const w = await startWorker([]);
    const res = await w.request(
      { type: 'cadence:schedule', startAt: dayAt(1, 10, 0), requests: [{ recipientName: 'Jane Doe', profileUrl: 'https://www.linkedin.com/in/jane-doe/', messageText: 'Hi' }] },
      { id: 'some-other-extension' }
    );
    assert.equal(res?.ok, false);
    assert.deepEqual(await w.queueNow(), []);
  });

  test('a profile link outside LinkedIn is refused', async () => {
    const w = await startWorker([]);
    const res = await w.request({
      type: 'cadence:schedule',
      startAt: dayAt(1, 10, 0),
      requests: [{ recipientName: 'Jane Doe', profileUrl: 'https://evil.example/in/jane-doe/', messageText: 'Hi' }],
    });
    assert.equal(res?.ok, false);
    assert.deepEqual(await w.queueNow(), []);
  });
});

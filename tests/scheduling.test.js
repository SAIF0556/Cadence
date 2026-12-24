'use strict';
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { allocateSendTimes, planDue } = require('../src/outreach/scheduling.js');

// Local wall-clock times in December 2026.
const at = (day, h, m, s = 0) => new Date(2026, 11, day, h, m, s).getTime();
const SETTINGS = { defaultTime: '09:30', staggerMinutes: 3, jitterSeconds: 0, dailyLimit: 50, enforceDailyLimit: true };
const noJitter = () => 0;
const pending = (id, scheduledTime) => ({ id, status: 'pending', scheduledTime });

describe('allocateSendTimes', () => {
  const allocate = (baseEpoch, count, existing = [], settings = {}, random = noJitter) =>
    allocateSendTimes({ baseEpoch, count, existing, settings: { ...SETTINGS, ...settings }, random });

  test('spaces one batch by the stagger interval', () => {
    assert.deepEqual(allocate(at(24, 10, 0), 3), [at(24, 10, 0), at(24, 10, 3), at(24, 10, 6)]);
  });

  test('adds random jitter of up to jitterSeconds between messages', () => {
    assert.deepEqual(allocate(at(24, 10, 0), 2, [], { jitterSeconds: 60 }, () => 0.5), [at(24, 10, 0), at(24, 10, 3, 30)]);
  });

  test('gives no times for an empty batch', () => {
    assert.deepEqual(allocate(at(24, 10, 0), 0), []);
  });

  test('a second batch for the same time does not overlap the first', () => {
    const firstBatch = [pending('a', at(24, 10, 0)), pending('b', at(24, 10, 3)), pending('c', at(24, 10, 6))];
    assert.deepEqual(allocate(at(24, 10, 0), 2, firstBatch), [at(24, 10, 9), at(24, 10, 12)]);
  });

  test('uses a free gap between queued messages', () => {
    const queue = [pending('a', at(24, 10, 0)), pending('b', at(24, 10, 10))];
    assert.deepEqual(allocate(at(24, 10, 4), 1, queue), [at(24, 10, 4)]);
  });

  test('moves a time that is too close to a queued message past its stagger window', () => {
    const queue = [pending('a', at(24, 10, 0)), pending('b', at(24, 10, 10))];
    assert.deepEqual(allocate(at(24, 10, 1), 1, queue), [at(24, 10, 3)]);
  });

  test('keeps clear of a message sent moments ago', () => {
    const sent = { id: 's', status: 'sent', scheduledTime: at(24, 9, 0), sentAt: at(24, 10, 0) };
    assert.deepEqual(allocate(at(24, 10, 1), 1, [sent]), [at(24, 10, 3)]);
  });

  test('keeps clear of a message being sent', () => {
    const sending = { id: 's', status: 'sending', scheduledTime: at(24, 9, 0), sendingAt: at(24, 10, 0) };
    assert.deepEqual(allocate(at(24, 10, 1), 1, [sending]), [at(24, 10, 3)]);
  });

  test('failed messages neither block slots nor count toward the cap', () => {
    const failed = { id: 'f', status: 'failed', scheduledTime: at(24, 10, 0) };
    assert.deepEqual(allocate(at(24, 10, 0), 1, [failed], { dailyLimit: 1 }), [at(24, 10, 0)]);
  });

  test('a full day rolls over to the next day at the default time', () => {
    const queue = [pending('a', at(24, 10, 0)), pending('b', at(24, 10, 3))];
    assert.deepEqual(allocate(at(24, 12, 0), 1, queue, { dailyLimit: 2 }), [at(25, 9, 30)]);
  });

  test('a batch fills the rest of a day, then continues the next morning', () => {
    const queue = [pending('a', at(24, 10, 0))];
    assert.deepEqual(allocate(at(24, 11, 0), 3, queue, { dailyLimit: 2 }), [at(24, 11, 0), at(25, 9, 30), at(25, 9, 33)]);
  });

  test('sent messages count toward the day they were sent', () => {
    const sent = { id: 's', status: 'sent', scheduledTime: at(23, 10, 0), sentAt: at(24, 8, 0) };
    assert.deepEqual(allocate(at(24, 12, 0), 1, [sent], { dailyLimit: 1 }), [at(25, 9, 30)]);
  });

  test('with the cap off, a full day does not roll over', () => {
    const queue = [pending('a', at(24, 10, 0))];
    assert.deepEqual(allocate(at(24, 12, 0), 1, queue, { dailyLimit: 1, enforceDailyLimit: false }), [at(24, 12, 0)]);
  });
});

describe('planDue', () => {
  const NOW = at(24, 15, 0);
  const plan = (messages, { inFlightId = null, settings = {} } = {}) =>
    planDue(messages, { now: NOW, inFlightId, settings: { ...SETTINGS, ...settings }, random: noJitter });
  const byId = (result, id) => result.messages.find((m) => m.id === id);

  test('does nothing when no message is due', () => {
    const result = plan([pending('a', at(24, 16, 0))]);
    assert.equal(result.changed, false);
    assert.equal(result.claimed, null);
    assert.equal(byId(result, 'a').scheduledTime, at(24, 16, 0));
  });

  test('marks a sending message failed when no send is in flight', () => {
    const result = plan([{ id: 'a', status: 'sending', scheduledTime: at(24, 14, 50), sendingAt: at(24, 14, 50) }]);
    assert.equal(result.changed, true);
    assert.equal(byId(result, 'a').status, 'failed');
    assert.match(byId(result, 'a').error, /Interrupted/);
    assert.equal(result.claimed, null);
  });

  test('leaves the in-flight message alone', () => {
    const result = plan([{ id: 'a', status: 'sending', scheduledTime: at(24, 14, 59), sendingAt: at(24, 14, 59) }], { inFlightId: 'a' });
    assert.equal(result.changed, false);
    assert.equal(byId(result, 'a').status, 'sending');
  });

  test('claims a due message for sending now', () => {
    const result = plan([pending('a', at(24, 15, 0))]);
    assert.equal(result.claimed.id, 'a');
    assert.equal(byId(result, 'a').status, 'sending');
    assert.equal(byId(result, 'a').sendingAt, NOW);
    assert.equal(byId(result, 'a').scheduledTime, NOW);
  });

  test('claims one of several due messages and spreads the rest out by the stagger', () => {
    const result = plan([pending('a', at(24, 9, 0)), pending('b', at(24, 9, 1)), pending('c', at(24, 9, 2))]);
    assert.equal(result.claimed.id, 'a');
    assert.deepEqual(
      ['b', 'c'].map((id) => [byId(result, id).status, byId(result, id).scheduledTime]),
      [['pending', at(24, 15, 3)], ['pending', at(24, 15, 6)]]
    );
  });

  test('waits while a send is in flight', () => {
    const result = plan(
      [{ id: 'a', status: 'sending', scheduledTime: at(24, 14, 59), sendingAt: at(24, 14, 59) }, pending('b', at(24, 14, 59))],
      { inFlightId: 'a' }
    );
    assert.equal(result.claimed, null);
    assert.equal(byId(result, 'b').status, 'pending');
    assert.equal(byId(result, 'b').scheduledTime, at(24, 14, 59));
  });

  test('moves a due message to the next day when today is at the cap', () => {
    const sentToday = { id: 's', status: 'sent', scheduledTime: at(24, 10, 0), sentAt: at(24, 10, 0) };
    const result = plan([sentToday, pending('a', at(24, 14, 0))], { settings: { dailyLimit: 1 } });
    assert.equal(result.claimed, null);
    assert.equal(byId(result, 'a').scheduledTime, at(25, 9, 30));
  });

  test('holds a due message until the stagger has passed since the last send', () => {
    const justSent = { id: 's', status: 'sent', scheduledTime: at(24, 14, 59), sentAt: at(24, 14, 59) };
    const result = plan([justSent, pending('a', at(24, 15, 0))]);
    assert.equal(result.claimed, null);
    assert.equal(byId(result, 'a').scheduledTime, at(24, 15, 2));
  });
});

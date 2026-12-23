import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { homeBriefing } from '../src/daily-briefing.js';

const source = readFileSync(new URL('../supabase/functions/lifecase-connect/push-reminders.js', import.meta.url), 'utf8')
  .replace(/^import .*$/gm, '').replace(/export async function/g, 'async function');
const freshDevice = () => ({
  id: 'device', endpoint: 'https://web.push.apple.com/abcdefghijk',
  p256dh: 'a'.repeat(87), auth: 'b'.repeat(22), briefing_sent_on: null,
});
function mockService(day) {
  let device = freshDevice();
  const service = {
    rpc: async () => ({ data: { publicKey: 'test-public', privateKey: 'test-private' } }),
    from: () => {
      let op = '', value = {};
      return {
        select() { if (!op) op = 'select'; return this; },
        order() { return this; }, limit() { return this; }, or() { return this; }, eq() { return this; },
        update(v) { op = 'update'; value = v; return this; },
        delete() { op = 'delete'; return this; },
        maybeSingle() { op = 'claim'; return this; },
        then(resolve, reject) {
          let data = null;
          if (op === 'select') data = device && device.briefing_sent_on !== day ? [{ ...device }] : [];
          else if (op === 'claim' && device && device.briefing_sent_on !== day) {
            device.briefing_sent_on = value.briefing_sent_on;
            data = { id: device.id };
          } else if (op === 'update' && device) Object.assign(device, value);
          else if (op === 'delete') device = null;
          return Promise.resolve({ data }).then(resolve, reject);
        },
      };
    },
    device: () => device,
  };
  return service;
}
function sender(errorCode = 0) {
  const sent = [];
  const push = { sendNotification: async (_device, payload) => {
    sent.push(JSON.parse(payload));
    if (errorCode) throw Object.assign(new Error('synthetic push failure'), { statusCode: errorCode });
  }};
  const { deliverBriefings } = new Function('webPush', 'Failure', source + '\nreturn { deliverBriefings };')(push, Error);
  return { sent, deliverBriefings };
}

test('daily briefing sends only at 08:00 Zurich, once per opted-in device and date', async () => {
  const { sent, deliverBriefings } = sender();
  const db = mockService('2026-12-24');
  const morning = new Date('2026-12-24T07:00:00Z');
  assert.equal((await deliverBriefings(db, new Date('2026-12-24T06:00:00Z'))).briefingDelivered, 0);
  assert.equal((await deliverBriefings(db, morning)).briefingDelivered, 1);
  assert.equal((await deliverBriefings(db, morning)).briefingDelivered, 0);
  assert.equal(db.device().briefing_sent_on, '2026-12-24');
  assert.deepEqual(sent, [{ kind: 'briefing' }]);
  const summer = mockService('2027-07-24');
  assert.equal((await deliverBriefings(summer, new Date('2027-07-24T06:00:00Z'))).briefingDelivered, 1);
});

test('retryable push errors release daily claim, invalid device gets removed', async () => {
  const db = mockService('2026-12-24');
  const morning = new Date('2026-12-24T07:00:00Z');
  assert.equal((await sender(503).deliverBriefings(db, morning)).briefingFailures, 1);
  assert.equal(db.device().briefing_sent_on, null);
  assert.equal((await sender().deliverBriefings(db, morning)).briefingDelivered, 1);
  const expired = mockService('2026-12-24');
  assert.equal((await sender(410).deliverBriefings(expired, morning)).briefingDelivered, 0);
  assert.equal(expired.device(), null);
});
test('home briefing gives immediate local counts and distinguishes incomplete calendar', () => {
  const snapshot = { facts: { days: [{ appointments: 2, shifts: 1, tasks: 1, overlaps: 1 }], overdue: 1, reminders: 2, suggestions: 1 } };
  const html = homeBriefing(snapshot, true);
  assert.match(html, /2 Termine/);
  assert.match(html, /1 Schicht/);
  assert.match(html, /1 Aufgabe oder Frist/);
  assert.match(html, /Überschneidungen/);
  assert.match(html, /2 fällige Erinnerungen/);
  assert.match(html, /noch nicht vollständig geladen/);
  assert.match(html, /Tagesbrief öffnen/);
});

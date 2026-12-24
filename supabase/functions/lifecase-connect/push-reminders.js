import webPush from 'npm:web-push@3.6.7';
import { Failure } from './providers.js';

const hosts = new Set(['web.push.apple.com', 'fcm.googleapis.com', 'updates.push.services.mozilla.com', 'wns2-ln2p.notify.windows.com']);
const acceptKey = (key, length) => typeof key === 'string' && key.length === length && /^[A-Za-z0-9_-]+$/.test(key);

function endpointOf(input) {
  // Browsers issue these URLs. Restrict outbound delivery to supported push vendors.
  if (typeof input !== 'string' || input.length > 2048 || /[\s\\]/.test(input)) throw new Failure(400, 'Ungültiges Push-Gerät.');
  let url;
  try { url = new URL(input); } catch { throw new Failure(400, 'Ungültiges Push-Gerät.'); }
  if (url.protocol !== 'https:' || !hosts.has(url.hostname) || url.port || url.username || url.password ||
      url.pathname.length < 10 || url.hash || url.search) {
    throw new Failure(400, 'Dieser Browser-Push-Dienst wird derzeit nicht unterstützt.');
  }
  return url.href;
}
function validSubscription(input) {
  const endpoint = endpointOf(input?.endpoint);
  if (!acceptKey(input?.keys?.p256dh, 87) || !acceptKey(input?.keys?.auth, 22)) throw new Failure(400, 'Ungültige Push-Verschlüsselungsschlüssel.');
  return { endpoint, p256dh: input.keys.p256dh, auth: input.keys.auth };
}
function get(result) {
  if (result.error) throw new Failure(503, 'Die Benachrichtigungen sind momentan nicht verfügbar.');
  return result.data;
}
async function keysFor(service, create = false) {
  const keys = get(await service.rpc('lifecase_push_keys'));
  if (keys || !create) return keys;
  return get(await service.rpc('lifecase_push_keys', { p_keys: webPush.generateVAPIDKeys() }));
}
export async function managePush(service, user, action, values) {
  if (action === 'push-public-key') return { key: (await keysFor(service, true)).publicKey };
  if (action === 'push-subscribe') {
    const device = validSubscription(values.subscription);
    // One subscription is tied to one user. A fresh successful opt-in replaces a prior user on that browser.
    const existing = get(await service.from('lifecase_push_devices').select('id,user_id').eq('endpoint', device.endpoint).maybeSingle());
    if (existing && existing.user_id !== user) {
      get(await service.from('lifecase_push_devices').delete().eq('id', existing.id).eq('user_id', existing.user_id));
    }
    get(await service.from('lifecase_push_devices').upsert({ user_id: user, ...device }, { onConflict: 'endpoint' }));
    return { subscribed: true };
  }
  if (action === 'push-timed-status' || action === 'push-timed-enable') {
    const endpoint = endpointOf(values.endpoint);
    const owned = () => service.from('lifecase_push_devices').select('id,timed_enabled_at').eq('user_id', user).eq('endpoint', endpoint).maybeSingle();
    let device = get(await owned());
    if (action === 'push-timed-enable') {
      if (typeof values.enabled !== 'boolean') throw new Failure(400, 'Ungültige Erinnerungseinstellung.');
      if (!device && values.enabled) throw new Failure(409, 'Aktiviere zuerst Benachrichtigungen auf diesem Gerät.');
      if (device && values.enabled && !device.timed_enabled_at) {
        get(await service.from('lifecase_push_devices').update({timed_enabled_at:new Date().toISOString()})
          .eq('user_id',user).eq('id',device.id).is('timed_enabled_at',null));
      } else if (device && !values.enabled && device.timed_enabled_at) {
        get(await service.from('lifecase_push_devices').update({timed_enabled_at:null}).eq('user_id',user).eq('id',device.id));
      }
      device = get(await owned());
    }
    return {subscribed: Boolean(device),enabled: Boolean(device?.timed_enabled_at),activatedAt:device?.timed_enabled_at??null};
  }
  const endpoint = endpointOf(values.endpoint);
  get(await service.from('lifecase_push_devices').delete().eq('user_id', user).eq('endpoint', endpoint));
  return { subscribed: false };
}

async function deliverExpiries(service) {
  const [rows, keys] = await Promise.all([service.rpc('lifecase_due_push').then(get), keysFor(service)]);
  if (!keys || !rows.length) return { delivered: 0, failures: 0 };
  const byDevice = new Map();
  for (const row of rows) {
    if (!byDevice.has(row.device_id)) byDevice.set(row.device_id, []);
    byDevice.get(row.device_id).push(row);
  }
  const groups = [...byDevice.values()].slice(0, 60);
  let delivered = 0;
  let failures = 0;
  for (let offset = 0; offset < groups.length; offset += 8) {
    const batch = await Promise.allSettled(groups.slice(offset, offset + 8).map(async records => {
      const first = records[0];
      const device = validSubscription({ endpoint: first.endpoint, keys: { p256dh: first.p256dh, auth: first.auth } });
      try {
        await webPush.sendNotification({ endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } },
          JSON.stringify({ kind: 'expiry' }), { TTL: 12 * 3600, timeout: 7000, urgency: 'normal',
            vapidDetails: { subject: 'https://joelism.github.io/LifeCase/', ...keys } });
      } catch (error) {
        if ([404, 410].includes(error.statusCode)) {
          get(await service.from('lifecase_push_devices').delete().eq('id', first.device_id));
          return false;
        }
        throw error;
      }
      get(await service.from('lifecase_push_sent').upsert(records.map(record => ({
        device_id: record.device_id, record_id: record.record_id, expiry: record.expiry,
      })), { onConflict: 'device_id,record_id,expiry', ignoreDuplicates: true }));
      return true;
    }));
    delivered += batch.filter(result => result.status === 'fulfilled' && result.value).length;
    failures += batch.filter(result => result.status === 'rejected').length;
  }
  return { delivered, failures };
}

const zurichDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Zurich', year: 'numeric', month: '2-digit', day: '2-digit' });
const zurichHour = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Zurich', hour: '2-digit', hourCycle: 'h23' });

// Only existing opted-in devices receive a generic daily invitation to the locally
// rendered briefing. There are no appointment names, health details or AI calls.
export async function deliverBriefings(service, now = new Date()) {
  if (zurichHour.format(now) !== '08') return { briefingDelivered: 0, briefingFailures: 0 };
  const day = zurichDate.format(now);
  const keys = await keysFor(service);
  if (!keys) return { briefingDelivered: 0, briefingFailures: 0 };
  const needsBriefing = 'briefing_sent_on.is.null,briefing_sent_on.lt.' + day;
  const devices = get(await service.from('lifecase_push_devices').select('id,endpoint,p256dh,auth,briefing_sent_on')
    .or(needsBriefing).order('id').limit(60));
  let briefingDelivered = 0;
  let briefingFailures = 0;
  for (let offset = 0; offset < devices.length; offset += 8) {
    const batch = await Promise.allSettled(devices.slice(offset, offset + 8).map(async device => {
      const valid = validSubscription({ endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } });
      // An atomic per-device/day claim keeps overlapping scheduler executions from
      // sending the same briefing twice. Release the claim on a retryable failure.
      const claimed = get(await service.from('lifecase_push_devices').update({ briefing_sent_on: day })
        .eq('id', device.id).or(needsBriefing).select('id').maybeSingle());
      if (!claimed) return false;
      try {
        await webPush.sendNotification({ endpoint: valid.endpoint, keys: { p256dh: valid.p256dh, auth: valid.auth } },
          JSON.stringify({ kind: 'briefing' }), { TTL: 12 * 3600, timeout: 7000, urgency: 'normal',
            vapidDetails: { subject: 'https://joelism.github.io/LifeCase/', ...keys } });
      } catch (error) {
        if ([404, 410].includes(error.statusCode)) {
          get(await service.from('lifecase_push_devices').delete().eq('id', device.id));
          return false;
        }
        get(await service.from('lifecase_push_devices').update({ briefing_sent_on: device.briefing_sent_on })
          .eq('id', device.id).eq('briefing_sent_on', day));
        throw error;
      }
      return true;
    }));
    briefingDelivered += batch.filter(result => result.status === 'fulfilled' && result.value).length;
    briefingFailures += batch.filter(result => result.status === 'rejected').length;
  }
  return { briefingDelivered, briefingFailures };
}

export async function deliverReminders(service) {
  // Neither kind of reminder should block the other on failure.
  const [expiry, briefing] = await Promise.allSettled([deliverExpiries(service), deliverBriefings(service)]);
  return { ...(expiry.status === 'fulfilled' ? expiry.value : { delivered: 0, failures: 1 }),
    ...(briefing.status === 'fulfilled' ? briefing.value : { briefingDelivered: 0, briefingFailures: 1 }) };
}

// Only explicit new timed reminders on separately activated devices. Keys and the
// anonymous notification ID are returned only after a fresh transactional check.
export async function deliverTimedReminders(service, transport = webPush) {
  const keys = await keysFor(service);
  if (!keys) return {timedDelivered:0,timedFailures:0};
  const claims = get(await service.rpc('lifecase_claim_timed_push'));
  let timedDelivered=0,timedFailures=0;
  const finish = async (token,outcome) => get(await service.rpc('lifecase_finish_timed_push',{p_token:token,p_outcome:outcome}));
  for (let offset=0;offset<claims.length;offset+=8) {
    const outcomes=await Promise.allSettled(claims.slice(offset,offset+8).map(async ({claim_token:token})=>{
      const confirmed=get(await service.rpc('lifecase_confirm_timed_push',{p_token:token}));
      if (!confirmed) return false;
      let valid;
      try {
        valid=validSubscription({endpoint:confirmed.endpoint,keys:{p256dh:confirmed.p256dh,auth:confirmed.auth}});
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(confirmed.notificationId??'')) throw new Error('Invalid notification identifier');
      } catch {
        await finish(token,'failed'); throw new Error('Invalid timed reminder device');
      }
      try {
        await transport.sendNotification({endpoint:valid.endpoint,keys:{p256dh:valid.p256dh,auth:valid.auth}},
          JSON.stringify({kind:'timed-reminder',notificationId:confirmed.notificationId}),{TTL:300,timeout:7000,urgency:'normal',
            vapidDetails:{subject:'https://joelism.github.io/LifeCase/',...keys}});
      } catch(error) {
        // A transport timeout has uncertain delivery; do not blindly send again.
        // Only definite HTTP 429/5xx responses are eligible for the bounded retry.
        const status=Number(error?.statusCode);
        await finish(token,status===429||(status>=500&&status<=599)?'retry':'failed');
        throw new Error('Timed reminder delivery failed');
      }
      await finish(token,'sent');
      return true;
    }));
    timedDelivered+=outcomes.filter(r=>r.status==='fulfilled'&&r.value).length;
    timedFailures+=outcomes.filter(r=>r.status==='rejected').length;
  }
  return {timedDelivered,timedFailures};
}

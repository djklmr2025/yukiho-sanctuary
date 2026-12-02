'use strict';

/*
 * ARKAIOS · Centro de Notificaciones In-Game para La Bóveda de los Frágiles.
 * Todas las notificaciones salen enmarcadas explícitamente como avisos oficiales del juego,
 * tanto en la bandeja del navegador/celular como en el correo opcional (opt-in).
 */
const crypto = require('crypto');
const { getStore } = require('./stores.js');

const NOTIFICATION_BRAND = 'La Bóveda de los Frágiles · ARKAIOS';
const NOTIFICATION_SENDER = 'Yukiho (Personaje del Juego)';
const NOTIFICATION_BADGE = 'NOTIFICACIÓN DEL JUEGO';
const NOTIFICATION_DISCLAIMER = 'Aviso oficial generado dentro del juego La Bóveda de los Frágiles.';

const MAX_NOTICES = 30;
let notificationsStoreOverride = null;

function _setNotificationsStore(store) {
  notificationsStoreOverride = store || null;
}

function resolveStore(storeOverride = null) {
  return storeOverride || notificationsStoreOverride || getStore();
}

function cleanId(raw, fallback = 'global') {
  const s = String(raw || '')
    .trim()
    .replace(/[^A-Za-z0-9_.-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return s || fallback;
}

function cleanText(raw, maxLen = 400) {
  return String(raw ?? '')
    .replace(/\r\n/g, '\n')
    .trim()
    .slice(0, maxLen);
}

function cleanEmail(raw) {
  const e = String(raw || '').trim().toLowerCase().slice(0, 160);
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : '';
}

function buildGameNotification({
  id = null,
  title = 'Mensaje en el departamento',
  body = '',
  category = 'story',
  roomId = null,
  at = null,
} = {}) {
  return {
    id: id || `gnt_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
    brand: NOTIFICATION_BRAND,
    sender: NOTIFICATION_SENDER,
    badge: NOTIFICATION_BADGE,
    disclaimer: NOTIFICATION_DISCLAIMER,
    category: cleanText(category || 'story', 40) || 'story',
    title: cleanText(title, 120) || 'Aviso de La Bóveda de los Frágiles',
    body: cleanText(body, 400),
    roomId: roomId ? cleanId(roomId, '') : null,
    at: at || new Date().toISOString(),
  };
}

const UNIVERSAL_STARTER_NOTIFICATIONS = Object.freeze([
  buildGameNotification({
    id: 'gnt_welcome_sanctuary',
    title: 'Bienvenida al Santuario (Aviso del Juego)',
    body: 'La lluvia sigue afuera en Cancún. Cada mensaje o escena nueva aparecerá con el sello oficial de La Bóveda de los Frágiles.',
    category: 'system',
    at: '2026-12-02T00:00:00.000Z',
  }),
  buildGameNotification({
    id: 'gnt_yukiho_morning_frame',
    title: 'Yukiho dejó una nota en la sala (Juego)',
    body: '«Buenos días… dejé un poco de té caliente en la cocina antes de que salieras. Cuando vuelvas al juego seguimos nuestra historia.»',
    category: 'story',
    at: '2026-12-02T00:01:00.000Z',
  }),
]);

async function savePreferences({
  playerId = 'guest',
  browserPush = false,
  emailOptIn = false,
  email = '',
  frequency = 'turn',
} = {}, storeOverride = null) {
  const pid = cleanId(playerId, 'guest');
  const validEmail = cleanEmail(email);
  const cleanFreq = ['turn', 'chapter', 'daily'].includes(frequency) ? frequency : 'turn';
  const prefs = {
    playerId: pid,
    browserPush: Boolean(browserPush),
    emailOptIn: Boolean(emailOptIn && validEmail),
    email: validEmail,
    frequency: cleanFreq,
    updatedAt: new Date().toISOString(),
  };

  const store = resolveStore(storeOverride);
  await store.runTransaction(async (tx) => {
    await tx.get(`coop_notification_prefs/${pid}`);
    tx.set(`coop_notification_prefs/${pid}`, prefs);
  });

  return { ok: true, preferences: prefs };
}

async function getPreferences({ playerId = 'guest' } = {}, storeOverride = null) {
  const pid = cleanId(playerId, 'guest');
  const store = resolveStore(storeOverride);
  const stored = await store.runTransaction(async (tx) => tx.get(`coop_notification_prefs/${pid}`));
  return stored || {
    playerId: pid,
    browserPush: false,
    emailOptIn: false,
    email: '',
    frequency: 'turn',
    updatedAt: null,
  };
}

async function listNotifications({ playerId = 'guest', roomId = null } = {}, storeOverride = null) {
  const pid = cleanId(playerId, 'guest');
  const rid = roomId ? cleanId(roomId, '') : '';
  const store = resolveStore(storeOverride);

  const data = await store.runTransaction(async (tx) => {
    const prefsDoc = await tx.get(`coop_notification_prefs/${pid}`);
    const playerFeed = await tx.get(`coop_notifications/${pid}`);
    const roomFeed = rid && rid !== pid ? await tx.get(`coop_notifications/${rid}`) : null;
    return { prefsDoc, playerFeed, roomFeed };
  });

  const merged = [
    ...(Array.isArray(data.roomFeed && data.roomFeed.items) ? data.roomFeed.items : []),
    ...(Array.isArray(data.playerFeed && data.playerFeed.items) ? data.playerFeed.items : []),
    ...UNIVERSAL_STARTER_NOTIFICATIONS,
  ];

  const seen = new Set();
  const notifications = [];
  for (const item of merged) {
    if (!item || !item.id || seen.has(item.id)) continue;
    seen.add(item.id);
    notifications.push(item);
  }
  notifications.sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));

  return {
    ok: true,
    brand: NOTIFICATION_BRAND,
    sender: NOTIFICATION_SENDER,
    preferences: data.prefsDoc || {
      playerId: pid,
      browserPush: false,
      emailOptIn: false,
      email: '',
      frequency: 'turn',
      updatedAt: null,
    },
    notifications: notifications.slice(0, MAX_NOTICES),
  };
}

async function sendNotification({
  scopeId = null,
  playerId = 'guest',
  roomId = null,
  title = 'Nuevo aviso de Yukiho',
  body = '',
  category = 'story',
  fetchImpl = globalThis.fetch,
} = {}, storeOverride = null) {
  const pid = cleanId(playerId, 'guest');
  const targetScope = cleanId(scopeId || roomId || pid, pid);
  const store = resolveStore(storeOverride);

  const notice = buildGameNotification({
    title,
    body,
    category,
    roomId: roomId || (scopeId && scopeId !== pid ? scopeId : null),
  });

  const prefs = await store.runTransaction(async (tx) => {
    const existingFeed = (await tx.get(`coop_notifications/${targetScope}`)) || { items: [] };
    const existingPrefs = await tx.get(`coop_notification_prefs/${pid}`);
    const nextItems = [notice, ...(Array.isArray(existingFeed.items) ? existingFeed.items : [])].slice(0, MAX_NOTICES);
    tx.set(`coop_notifications/${targetScope}`, {
      scopeId: targetScope,
      updatedAt: notice.at,
      items: nextItems,
    });
    return existingPrefs;
  });

  let emailDelivery = 'disabled';
  if (prefs && prefs.emailOptIn && prefs.email) {
    const apiKey = process.env.RESEND_API_KEY;
    if (apiKey && typeof fetchImpl === 'function') {
      try {
        const from = process.env.NOTIFY_FROM_EMAIL || 'Yukiho Sanctuary <onboarding@resend.dev>';
        const subject = `[La Bóveda de los Frágiles · Juego] ${notice.title}`;
        const html = [
          `<div style="font-family:Arial,sans-serif;background:#0b1120;color:#f8fafc;padding:20px;border-radius:12px;border:1px solid #334155;">`,
          `<div style="font-size:12px;letter-spacing:1px;color:#f472b6;font-weight:bold;">🎮 ${NOTIFICATION_BADGE} · ${NOTIFICATION_BRAND}</div>`,
          `<h2 style="margin:8px 0 6px;color:#fbbf24;">${notice.title}</h2>`,
          `<p style="font-size:14px;line-height:1.5;color:#e2e8f0;">${notice.body}</p>`,
          `<hr style="border:none;border-top:1px solid #1e293b;margin:14px 0;">`,
          `<small style="color:#94a3b8;">Remitente: ${NOTIFICATION_SENDER} · ${NOTIFICATION_DISCLAIMER}</small>`,
          `</div>`,
        ].join('');
        const mailRes = await fetchImpl('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            from,
            to: [prefs.email],
            subject,
            text: `[${NOTIFICATION_BRAND}] ${notice.title}\n\n${notice.body}\n\n(${NOTIFICATION_DISCLAIMER})`,
            html,
          }),
        });
        emailDelivery = mailRes && mailRes.ok ? 'sent' : 'failed';
      } catch (_) {
        emailDelivery = 'failed';
      }
    } else {
      emailDelivery = 'queued_no_provider';
    }
  }

  return {
    ok: true,
    notification: notice,
    emailDelivery,
  };
}

module.exports = {
  NOTIFICATION_BRAND,
  NOTIFICATION_SENDER,
  NOTIFICATION_BADGE,
  NOTIFICATION_DISCLAIMER,
  UNIVERSAL_STARTER_NOTIFICATIONS,
  buildGameNotification,
  savePreferences,
  getPreferences,
  listNotifications,
  sendNotification,
  _setNotificationsStore,
};

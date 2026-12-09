'use strict';

/*
 * ARKAIOS · Puente General Cloud 2-Jugadores (Humano vs Humano / Humano vs Agente con API Key).
 * 100% desacoplado de entornos locales o agentes privados: cada sala en Firestore vive por roomId
 * con llaves dedicadas (plk_ jugador, ptk_ compañero humano, agk_ agente externo).
 */
const crypto = require('crypto');
const { getStore } = require('./stores.js');
const { buildAgentGuide, detectPlayerMoveIntent } = require('../../lib/agent-narrator.js');
const notifications = require('./notifications.js');

const DEFAULT_ROOMS = Object.freeze([
  'sala',
  'comedor',
  'cocina',
  'terraza',
  'recamara',
  'bano_tina',
  'bano_recamara',
  'azotehuela',
]);

const VALID_MODES = new Set(['solo_ai', 'coop_human', 'coop_agent', 'agent_vs_agent']);
const MAX_EVENTS = 100;
const MAX_HISTORY = 12;
const ONLINE_TTL_MS = 90000;
const PRESENCE_WRITE_THROTTLE_MS = 45000;
const TYPING_TTL_MS = 8000;

let coopStoreOverride = null;

class CoopError extends Error {
  constructor(status, message, code = 'COOP_ERROR') {
    super(message);
    this.name = 'CoopError';
    this.status = status;
    this.code = code;
  }
}

function _setCoopStore(store) {
  coopStoreOverride = store || null;
}

function resolveStore(storeOverride = null) {
  return storeOverride || coopStoreOverride || getStore();
}

function sha256Hex(raw) {
  return crypto.createHash('sha256').update(String(raw || '')).digest('hex');
}

function safeHashMatch(rawToken, storedHash) {
  if (!rawToken || !storedHash) return false;
  const candidate = sha256Hex(rawToken);
  const a = Buffer.from(candidate, 'utf8');
  const b = Buffer.from(String(storedHash), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function cleanStr(val, maxLen = 500) {
  return String(val ?? '')
    .replace(/\r\n/g, '\n')
    .trim()
    .slice(0, maxLen);
}

function cleanPlace(val) {
  const s = String(val || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, '_')
    .replace(/[^a-z0-9_.]/g, '');
  if (!s) return null;
  if (s === 'baño_tina' || s === 'bano') return 'bano_tina';
  if (s === 'baño_privado' || s === 'bano_privado') return 'bano_recamara';
  if (s === 'habitacion' || s === 'cuarto' || s === 'dormitorio') return 'recamara';
  if (s === 'balcon') return 'terraza';
  return s.slice(0, 48);
}

function normalizeGender(raw) {
  const g = String(raw ?? '').trim().toLowerCase();
  if (g === 'femenino' || g === 'female' || g === 'mujer' || g === 'f') return 'femenino';
  if (g === 'masculino' || g === 'male' || g === 'hombre' || g === 'm') return 'masculino';
  return null;
}

function cleanRoomId(raw) {
  const r = String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
  return /^YK-[A-Z0-9]{4,12}$/.test(r) ? r : null;
}

function randomCode(len = 6) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i += 1) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

function generateViewerToken() {
  return `vwk_${randomCode(12)}`;
}

function normalizeViewerToken(raw) {
  const s = String(raw || '').trim();
  if (/^vwk_[A-Za-z0-9]{12}$/.test(s)) {
    return `vwk_${s.slice(4).toUpperCase()}`;
  }
  return s;
}

function appendRoomEvent(room, type, details, nowMs) {
  room.lastSeq = Number(room.lastSeq || 0) + 1;
  const at = new Date(nowMs).toISOString();
  room.updatedAt = at;
  const ev = { seq: room.lastSeq, type, at, ...details };
  const list = Array.isArray(room.events) ? room.events : [];
  list.push(ev);
  room.events = list.slice(-MAX_EVENTS);
  return ev;
}

function computeChatStatus(room, nowMs) {
  const cs = room.chatStatus || {};
  const playerOnline = Boolean(room.presence && room.presence.playerLastSeenMs && (nowMs - room.presence.playerLastSeenMs) <= ONLINE_TTL_MS);
  const partnerOnline = Boolean(room.presence && room.presence.partnerLastSeenMs && (nowMs - room.presence.partnerLastSeenMs) <= ONLINE_TTL_MS);
  const playerTyping = Boolean(cs.playerTypingAtMs && (nowMs - cs.playerTypingAtMs) <= TYPING_TTL_MS);
  const partnerTyping = Boolean(cs.partnerTypingAtMs && (nowMs - cs.partnerTypingAtMs) <= TYPING_TTL_MS);
  const playerReadSeq = Number(cs.playerReadSeq || 0);
  const partnerReadSeq = Number(cs.partnerReadSeq || 0);
  const lastYukihoSeq = Number(cs.lastYukihoSeq || 0);
  const lastPlayerSeq = Number(cs.lastPlayerSeq || 0);

  let yukihoMessageReceipt = 'none';
  if (lastYukihoSeq > 0) {
    yukihoMessageReceipt = playerReadSeq >= lastYukihoSeq ? 'read' : (playerOnline ? 'delivered' : 'sent');
  }

  let playerMessageReceipt = 'none';
  if (lastPlayerSeq > 0) {
    playerMessageReceipt = partnerReadSeq >= lastPlayerSeq ? 'read' : (partnerOnline ? 'delivered' : 'sent');
  }

  const partnerName = room.partnerName || (room.mode === 'agent_vs_agent' ? 'Agente 2' : (room.mode === 'coop_agent' ? 'Agente Externo' : 'Jugador 2'));
  return {
    playerTyping,
    partnerTyping,
    ninaTyping: partnerTyping,
    playerOnline,
    partnerOnline,
    ninaOnline: partnerOnline,
    playerReadSeq,
    partnerReadSeq,
    playerMessageReceipt,
    ninaMessageReceipt: yukihoMessageReceipt,
    playerStatusForAgent: playerTyping
      ? `✍️ ${room.playerName} está escribiendo...`
      : (playerOnline ? `${room.playerName} en línea` : `${room.playerName} desconectado`),
    agentStatusForPlayer: partnerTyping
      ? `✍️ ${partnerName} (Yukiho) está escribiendo...`
      : (room.pendingTurn
        ? (partnerReadSeq >= lastPlayerSeq && lastPlayerSeq > 0
          ? `✓✓ Leído por ${partnerName} · preparando respuesta...`
          : `✓ Turno en espera de ${partnerName}...`)
        : (partnerOnline ? `● ${partnerName} conectado` : `○ ${partnerName} en espera`)),
  };
}

function buildPublicSnapshot(room, nowMs, callerRole = 'viewer') {
  const chatStatus = computeChatStatus(room, nowMs);
  const narratorInput = {
    active: room.mode !== 'solo_ai',
    sessionId: room.roomId,
    agentName: room.partnerName || 'Yukiho',
    playerName: room.playerName,
    chapter: room.chapter,
    bondPercent: room.bondPercent,
    statusText: room.statusText,
    milestone: room.milestone,
    location: room.location,
    flags: room.flags,
    recentHistory: room.recentHistory,
    pendingTurn: room.pendingTurn,
  };
  const agentGuide = buildAgentGuide(narratorInput, chatStatus);
  const isParticipant = callerRole === 'player' || callerRole === 'partner' || callerRole === 'agent';

  return {
    roomId: room.roomId,
    mode: room.mode,
    playerName: room.playerName,
    playerGender: room.playerGender || 'masculino',
    partnerName: room.partnerName || 'Yukiho',
    partnerGender: room.partnerGender || 'femenino',
    viewerEnabled: Boolean(room.viewerEnabled),
    viewerToken: isParticipant ? (room.viewerToken || null) : null,
    chapter: room.chapter,
    bondPercent: room.bondPercent,
    statusText: room.statusText,
    milestone: room.milestone,
    location: { ...(room.location || { yukiho: 'sala', jugador: 'sala' }) },
    availablePlaces: [...DEFAULT_ROOMS],
    flags: { ...(room.flags || {}) },
    recentHistory: Array.isArray(room.recentHistory) ? room.recentHistory.map((h) => ({ ...h })) : [],
    pendingTurn: room.pendingTurn ? { ...room.pendingTurn } : null,
    presence: {
      playerOnline: chatStatus.playerOnline,
      partnerOnline: chatStatus.partnerOnline,
      agentOnline: chatStatus.partnerOnline,
      bothOnline: chatStatus.playerOnline && chatStatus.partnerOnline,
    },
    chatStatus,
    agentGuide,
    lastSeq: room.lastSeq,
    updatedAt: room.updatedAt,
  };
}

function authenticateRole(room, token) {
  const raw = String(token || '').trim();
  if (!raw) throw new CoopError(401, 'Falta token de acceso o API key de sala.', 'UNAUTHORIZED');
  if (safeHashMatch(raw, room.playerTokenHash)) return 'player';
  if (room.partnerTokenHash && safeHashMatch(raw, room.partnerTokenHash)) return 'partner';
  if (room.agentApiKeyHash && safeHashMatch(raw, room.agentApiKeyHash)) return 'agent';
  const normViewer = normalizeViewerToken(raw);
  const matchesViewer = (room.viewerTokenHash && (safeHashMatch(normViewer, room.viewerTokenHash) || safeHashMatch(raw, room.viewerTokenHash)))
    || (room.viewerToken && (normViewer === room.viewerToken || raw === room.viewerToken));
  if (matchesViewer) {
    if (!room.viewerEnabled) {
      throw new CoopError(403, 'El modo espectador está desactivado por los jugadores de esta sala.', 'VIEWER_DISABLED');
    }
    return 'viewer';
  }
  throw new CoopError(401, 'Token o API key inválido para esta sala.', 'UNAUTHORIZED');
}

async function createRoom({
  playerName = 'Jugador 1',
  playerId = 'guest',
  playerGender = 'masculino',
  partnerName = '',
  partnerGender = 'femenino',
  mode = 'coop_human',
  viewerEnabled = false,
  chapter = 1,
  bondPercent = 20,
  statusText = 'Contigo en el departamento',
  milestone = 'Llegada al Refugio',
  location = null,
  flags = null,
  recentHistory = null,
} = {}, storeOverride = null) {
  const store = resolveStore(storeOverride);
  const nowMs = Date.now();
  const roomId = `YK-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const joinCode = randomCode(6);
  const playerToken = `plk_${crypto.randomBytes(18).toString('base64url')}`;
  const agentApiKey = `agk_${crypto.randomBytes(20).toString('base64url')}`;
  const viewerToken = generateViewerToken();
  const cleanMode = VALID_MODES.has(mode) ? mode : 'coop_human';

  const safeLoc = {
    yukiho: cleanPlace(location && location.yukiho) || 'sala',
    jugador: cleanPlace(location && (location.jugador || location.saul)) || 'sala',
  };
  const safeHist = Array.isArray(recentHistory)
    ? recentHistory.slice(-MAX_HISTORY).map((h) => ({
      chapter: Number(h && h.chapter) || 1,
      playerChoice: h && h.playerChoice ? cleanStr(h.playerChoice, 400) : null,
      narration: cleanStr(h && h.narration, 900),
      dialogue: cleanStr(h && h.dialogue, 700),
      timestamp: h && h.timestamp ? cleanStr(h.timestamp, 40) : null,
    }))
    : [];

  const defaultPartner = cleanMode === 'agent_vs_agent'
    ? 'Agente 2'
    : (cleanMode === 'coop_agent' ? 'Agente Externo' : 'Jugador 2');
  const room = {
    roomId,
    mode: cleanMode,
    playerId: cleanStr(playerId || 'guest', 64) || 'guest',
    playerName: cleanStr(playerName || 'Jugador 1', 48) || 'Jugador 1',
    playerGender: normalizeGender(playerGender) || 'masculino',
    partnerName: cleanStr(partnerName || defaultPartner, 48) || defaultPartner,
    partnerGender: normalizeGender(partnerGender) || 'femenino',
    joinCodeHash: sha256Hex(joinCode),
    playerTokenHash: sha256Hex(playerToken),
    partnerTokenHash: null,
    agentApiKeyHash: sha256Hex(agentApiKey),
    viewerEnabled: Boolean(viewerEnabled),
    viewerToken,
    viewerTokenHash: sha256Hex(viewerToken),
    chapter: Math.max(1, Number(chapter) || 1),
    bondPercent: Math.max(0, Math.min(100, Number(bondPercent) || 20)),
    statusText: cleanStr(statusText, 200) || 'Contigo en el departamento',
    milestone: cleanStr(milestone, 140) || 'Llegada al Refugio',
    location: safeLoc,
    flags: flags && typeof flags === 'object' ? { ...flags } : {},
    recentHistory: safeHist,
    pendingTurn: null,
    presence: { playerLastSeenMs: nowMs, partnerLastSeenMs: 0 },
    chatStatus: { playerTypingAtMs: 0, partnerTypingAtMs: 0, playerReadSeq: 1, partnerReadSeq: 0, lastPlayerSeq: 0, lastYukihoSeq: 0 },
    lastSeq: 0,
    events: [],
    createdAt: new Date(nowMs).toISOString(),
    updatedAt: new Date(nowMs).toISOString(),
  };

  appendRoomEvent(room, 'room_created', { mode: cleanMode, playerName: room.playerName }, nowMs);

  await store.runTransaction(async (tx) => {
    await tx.get(`coop_rooms/${roomId}`);
    tx.set(`coop_rooms/${roomId}`, room);
  });

  const snap = buildPublicSnapshot(room, nowMs, 'player');
  return {
    ok: true,
    roomId,
    mode: room.mode,
    joinCode,
    playerToken,
    agentApiKey,
    viewerEnabled: room.viewerEnabled,
    viewerToken,
    state: snap,
    agentGuide: snap.agentGuide,
    chatStatus: snap.chatStatus,
    lastSeq: room.lastSeq,
  };
}

async function joinRoom({
  roomId,
  joinCode,
  partnerName = 'Jugador 2',
  originGender = 'femenino',
  partnerGender = null,
} = {}, storeOverride = null) {
  const rid = cleanRoomId(roomId);
  if (!rid) throw new CoopError(400, 'Código de sala inválido (formato YK-XXXXXX).');
  const cleanJoin = String(joinCode || '').trim().toUpperCase();
  if (!cleanJoin) throw new CoopError(400, 'Falta código de invitación de la sala.');

  const resolvedGender = normalizeGender(partnerGender !== null ? partnerGender : originGender) || 'femenino';

  const store = resolveStore(storeOverride);
  const nowMs = Date.now();
  const partnerToken = `ptk_${crypto.randomBytes(18).toString('base64url')}`;

  const out = await store.runTransaction(async (tx) => {
    const room = await tx.get(`coop_rooms/${rid}`);
    if (!room) throw new CoopError(404, 'Sala no encontrada.');
    if (!safeHashMatch(cleanJoin, room.joinCodeHash)) {
      throw new CoopError(403, 'Código de invitación incorrecto.');
    }
    room.partnerName = cleanStr(partnerName || 'Jugador 2', 48) || 'Jugador 2';
    room.partnerGender = resolvedGender;
    room.partnerTokenHash = sha256Hex(partnerToken);
    room.mode = 'coop_human';
    room.presence = { ...(room.presence || {}), partnerLastSeenMs: nowMs };
    room.chatStatus = { ...(room.chatStatus || {}), partnerReadSeq: room.lastSeq };
    appendRoomEvent(room, 'partner_joined', { partnerName: room.partnerName, originGender: resolvedGender }, nowMs);
    tx.set(`coop_rooms/${rid}`, room);
    return buildPublicSnapshot(room, nowMs, 'partner');
  });

  return {
    ok: true,
    roomId: rid,
    mode: out.mode,
    partnerName: out.partnerName,
    partnerToken,
    viewerEnabled: out.viewerEnabled,
    viewerToken: out.viewerToken,
    state: out,
    agentGuide: out.agentGuide,
    chatStatus: out.chatStatus,
    lastSeq: out.lastSeq,
  };
}

async function getRoomState({ roomId, token, sinceSeq = 0 } = {}, storeOverride = null) {
  const rid = cleanRoomId(roomId);
  if (!rid) throw new CoopError(400, 'roomId inválido.');
  const store = resolveStore(storeOverride);
  const nowMs = Date.now();
  const since = Math.max(0, Number(sinceSeq) || 0);

  let room = typeof store.get === 'function'
    ? await store.get(`coop_rooms/${rid}`)
    : await store.runTransaction(async (tx) => tx.get(`coop_rooms/${rid}`));
  if (!room) throw new CoopError(404, 'Sala no encontrada.');
  const role = authenticateRole(room, token);

  let shouldWrite = false;
  if (role !== 'viewer') {
    room.presence = room.presence || {};
    room.chatStatus = room.chatStatus || {};
    if (role === 'player') {
      const prevSeen = Number(room.presence.playerLastSeenMs || 0);
      const prevReadSeq = Number(room.chatStatus.playerReadSeq || 0);
      const nextReadSeq = Math.max(prevReadSeq, Number(room.lastSeq || 0));
      shouldWrite = (nowMs - prevSeen) >= PRESENCE_WRITE_THROTTLE_MS || nextReadSeq > prevReadSeq;
      room.presence.playerLastSeenMs = nowMs;
      room.chatStatus.playerReadSeq = nextReadSeq;
    } else {
      const prevSeen = Number(room.presence.partnerLastSeenMs || 0);
      const prevReadSeq = Number(room.chatStatus.partnerReadSeq || 0);
      const nextReadSeq = Math.max(prevReadSeq, Number(room.lastSeq || 0));
      shouldWrite = (nowMs - prevSeen) >= PRESENCE_WRITE_THROTTLE_MS || nextReadSeq > prevReadSeq;
      room.presence.partnerLastSeenMs = nowMs;
      room.chatStatus.partnerReadSeq = nextReadSeq;
    }
  }

  if (shouldWrite) {
    try {
      room = await store.runTransaction(async (tx) => {
        const fresh = await tx.get(`coop_rooms/${rid}`);
        if (!fresh) throw new CoopError(404, 'Sala no encontrada.');
        fresh.presence = fresh.presence || {};
        fresh.chatStatus = fresh.chatStatus || {};
        if (role === 'player') {
          fresh.presence.playerLastSeenMs = nowMs;
          fresh.chatStatus.playerReadSeq = Math.max(Number(fresh.chatStatus.playerReadSeq || 0), Number(fresh.lastSeq || 0));
        } else {
          fresh.presence.partnerLastSeenMs = nowMs;
          fresh.chatStatus.partnerReadSeq = Math.max(Number(fresh.chatStatus.partnerReadSeq || 0), Number(fresh.lastSeq || 0));
        }
        tx.set(`coop_rooms/${rid}`, fresh);
        return fresh;
      });
    } catch (err) {
      // Do not break read polling if Firestore daily free write quota is exhausted (HTTP 429)
      if (!/429|RESOURCE_EXHAUSTED|quota/i.test(String(err && err.message || ''))) {
        throw err;
      }
    }
  }

  const snap = buildPublicSnapshot(room, nowMs, role);
  return {
    ok: true,
    roomId: rid,
    mode: room.mode,
    role,
    state: snap,
    chatStatus: snap.chatStatus,
    agentGuide: role === 'viewer' ? null : snap.agentGuide,
    events: (room.events || []).filter((e) => e.seq > since),
    lastSeq: room.lastSeq,
  };
}

async function setTyping({ roomId, token, typing = false } = {}, storeOverride = null) {
  const rid = cleanRoomId(roomId);
  if (!rid) throw new CoopError(400, 'roomId inválido.');
  const store = resolveStore(storeOverride);
  const nowMs = Date.now();
  return store.runTransaction(async (tx) => {
    const room = await tx.get(`coop_rooms/${rid}`);
    if (!room) throw new CoopError(404, 'Sala no encontrada.');
    const role = authenticateRole(room, token);
    if (role === 'viewer') throw new CoopError(403, 'Modo Espectador (Solo Vista): acción no permitida.', 'VIEWER_READ_ONLY');
    room.chatStatus = room.chatStatus || {};
    if (role === 'player') {
      room.chatStatus.playerTypingAtMs = typing ? nowMs : 0;
    } else {
      room.chatStatus.partnerTypingAtMs = typing ? nowMs : 0;
    }
    tx.set(`coop_rooms/${rid}`, room);
    return { ok: true, roomId: rid, role, chatStatus: computeChatStatus(room, nowMs) };
  });
}

async function submitPlayerAction({ roomId, token, text, playerLocation = null, playerName = null, playerGender = null } = {}, storeOverride = null) {
  const rid = cleanRoomId(roomId);
  if (!rid) throw new CoopError(400, 'roomId inválido.');
  const cleanText = cleanStr(text, 700);
  if (!cleanText) throw new CoopError(400, 'El mensaje del jugador no puede estar vacío.');
  const store = resolveStore(storeOverride);
  const nowMs = Date.now();

  return store.runTransaction(async (tx) => {
    const room = await tx.get(`coop_rooms/${rid}`);
    if (!room) throw new CoopError(404, 'Sala no encontrada.');
    const role = authenticateRole(room, token);
    if (role !== 'player') throw new CoopError(403, 'Solo Jugador 1 puede enviar acciones de jugador.');
    if (playerName) room.playerName = cleanStr(playerName, 48) || room.playerName;
    const g = normalizeGender(playerGender);
    if (g) room.playerGender = g;

    const explicitLoc = cleanPlace(playerLocation);
    const detectedLoc = detectPlayerMoveIntent(cleanText);
    const resolvedLoc = detectedLoc || explicitLoc || (room.location && room.location.jugador) || 'sala';
    room.location = { ...(room.location || { yukiho: 'sala', jugador: 'sala' }), jugador: resolvedLoc };

    const turn = {
      turnId: `turn_${nowMs.toString(36)}_${Number(room.lastSeq || 0) + 1}`,
      playerName: room.playerName,
      playerLocation: resolvedLoc,
      playerText: cleanText,
      createdAt: new Date(nowMs).toISOString(),
    };
    room.pendingTurn = turn;
    room.presence = { ...(room.presence || {}), playerLastSeenMs: nowMs };
    room.chatStatus = { ...(room.chatStatus || {}), playerTypingAtMs: 0 };

    const ev = appendRoomEvent(room, 'player_turn', { turn }, nowMs);
    room.chatStatus.lastPlayerSeq = ev.seq;
    room.chatStatus.playerReadSeq = ev.seq;
    tx.set(`coop_rooms/${rid}`, room);

    return {
      ok: true,
      roomId: rid,
      turn,
      event: ev,
      state: buildPublicSnapshot(room, nowMs, 'player'),
    };
  });
}

async function submitPartnerReply({
  roomId,
  token,
  dialogue,
  narration = '',
  moveTo = null,
  emote = null,
  statusText = '',
  bondChange = 3,
  options = null,
  partnerName = null,
  partnerGender = null,
  originGender = null,
} = {}, storeOverride = null) {
  const rid = cleanRoomId(roomId);
  if (!rid) throw new CoopError(400, 'roomId inválido.');
  const cleanDialogue = cleanStr(dialogue, 900);
  const cleanNarration = cleanStr(narration, 900);
  if (!cleanDialogue && !cleanNarration) {
    throw new CoopError(400, 'Se requiere dialogue o narration para responder como Yukiho.');
  }

  const store = resolveStore(storeOverride);
  const nowMs = Date.now();

  const out = await store.runTransaction(async (tx) => {
    const room = await tx.get(`coop_rooms/${rid}`);
    if (!room) throw new CoopError(404, 'Sala no encontrada.');
    const role = authenticateRole(room, token);
    if (role !== 'partner' && role !== 'agent') {
      throw new CoopError(403, 'Solo el Jugador 2 o un Agente externo autorizado puede responder como Yukiho.');
    }
    if (partnerName) room.partnerName = cleanStr(partnerName, 48) || room.partnerName;
    const g = normalizeGender(partnerGender !== null ? partnerGender : originGender);
    if (g) room.partnerGender = g;

    const prevLoc = (room.location && room.location.yukiho) || 'sala';
    const nextYukihoLoc = cleanPlace(moveTo) || prevLoc;
    room.location = { ...(room.location || { yukiho: 'sala', jugador: 'sala' }), yukiho: nextYukihoLoc };

    const delta = Math.max(-10, Math.min(15, Number(bondChange) || 0));
    room.bondPercent = Math.max(0, Math.min(100, Number(room.bondPercent || 20) + delta));
    room.chapter = Number(room.chapter || 1) + 1;
    if (statusText) room.statusText = cleanStr(statusText, 120);

    const safeOpts = Array.isArray(options) && options.length
      ? options.slice(0, 4).map((o) => cleanStr(o, 180)).filter(Boolean)
      : [
        'Responderle con calma y continuar la plática',
        'Acompañarla en el mismo cuarto o preparar té',
        'Preguntarle cómo se siente ahora',
      ];

    const pendingPlayerText = room.pendingTurn ? room.pendingTurn.playerText : null;
    const scene = {
      pendingPlayerText,
      narration: cleanNarration || 'Yukiho responde con serenidad desde su lugar en el departamento.',
      dialogue: cleanDialogue,
      status_text: room.statusText,
      bond_change: delta,
      ubicacion: { ...room.location },
      options: safeOpts,
      emote: emote ? cleanStr(emote, 32).toLowerCase() : null,
      actor: room.partnerName || (role === 'agent' ? 'Agente Externo' : 'Jugador 2'),
    };

    room.recentHistory = [
      ...(Array.isArray(room.recentHistory) ? room.recentHistory : []),
      {
        chapter: room.chapter,
        playerChoice: pendingPlayerText,
        narration: scene.narration,
        dialogue: scene.dialogue,
        timestamp: new Date(nowMs).toISOString(),
      },
    ].slice(-MAX_HISTORY);

    room.pendingTurn = null;
    room.presence = { ...(room.presence || {}), partnerLastSeenMs: nowMs };
    room.chatStatus = { ...(room.chatStatus || {}), partnerTypingAtMs: 0 };

    const ev = appendRoomEvent(room, 'yukiho_scene', { scene, role }, nowMs);
    room.chatStatus.lastYukihoSeq = ev.seq;
    room.chatStatus.partnerReadSeq = ev.seq;
    tx.set(`coop_rooms/${rid}`, room);

    return {
      ok: true,
      roomId: rid,
      role,
      playerId: room.playerId,
      event: ev,
      scene,
      state: buildPublicSnapshot(room, nowMs, role),
    };
  });

  // Push a framed in-game notification so the player sees it inside the game / mobile notification
  try {
    const preview = cleanDialogue || cleanNarration;
    await notifications.sendNotification({
      scopeId: rid,
      roomId: rid,
      playerId: out.playerId,
      title: `Yukiho respondió en ${out.state.location.yukiho}`,
      body: preview.slice(0, 220),
      category: 'scene_reply',
    }, store);
  } catch (_) {}

  return {
    ok: true,
    roomId: out.roomId,
    role: out.role,
    event: out.event,
    scene: out.scene,
    state: out.state,
  };
}

async function submitEmote({ roomId, token, actor = null, emote = '' } = {}, storeOverride = null) {
  const rid = cleanRoomId(roomId);
  if (!rid) throw new CoopError(400, 'roomId inválido.');
  const cleanEmote = cleanStr(emote, 32).toLowerCase();
  if (!cleanEmote) throw new CoopError(400, 'Falta el nombre del emote.');
  const store = resolveStore(storeOverride);
  const nowMs = Date.now();

  return store.runTransaction(async (tx) => {
    const room = await tx.get(`coop_rooms/${rid}`);
    if (!room) throw new CoopError(404, 'Sala no encontrada.');
    const role = authenticateRole(room, token);
    if (role === 'viewer') throw new CoopError(403, 'Modo Espectador (Solo Vista): no puedes enviar emotes.', 'VIEWER_READ_ONLY');
    const resolvedActor = role === 'player' ? 'jugador' : (actor === 'jugador' ? 'jugador' : 'yukiho');
    const ev = appendRoomEvent(room, 'emote', { actor: resolvedActor, emote: cleanEmote }, nowMs);
    tx.set(`coop_rooms/${rid}`, room);
    return { ok: true, roomId: rid, event: ev, state: buildPublicSnapshot(room, nowMs, role) };
  });
}

async function switchMode({ roomId, token, targetMode = 'solo_ai' } = {}, storeOverride = null) {
  const rid = cleanRoomId(roomId);
  if (!rid) throw new CoopError(400, 'roomId inválido.');
  if (!VALID_MODES.has(targetMode)) {
    throw new CoopError(400, 'Modo inválido; usa solo_ai, coop_human o coop_agent.');
  }
  const store = resolveStore(storeOverride);
  const nowMs = Date.now();

  return store.runTransaction(async (tx) => {
    const room = await tx.get(`coop_rooms/${rid}`);
    if (!room) throw new CoopError(404, 'Sala no encontrada.');
    const role = authenticateRole(room, token);
    if (role !== 'player') throw new CoopError(403, 'Solo Jugador 1 puede cambiar el modo de la partida.');

    const fromMode = room.mode;
    room.mode = targetMode;
    room.pendingTurn = null;
    if (targetMode === 'coop_agent') {
      room.partnerName = 'Agente Externo';
    } else if (targetMode === 'agent_vs_agent') {
      room.partnerName = 'Agente 2';
    } else if (targetMode === 'solo_ai') {
      room.partnerName = 'Yukiho (IA Integrada)';
    }
    const ev = appendRoomEvent(room, 'mode_switch', { fromMode, toMode: targetMode, pendingCleared: true }, nowMs);
    tx.set(`coop_rooms/${rid}`, room);
    return { ok: true, roomId: rid, mode: room.mode, event: ev, state: buildPublicSnapshot(room, nowMs, role) };
  });
}

async function closeChapter({ roomId, token, title = '', summary = '' } = {}, storeOverride = null) {
  const rid = cleanRoomId(roomId);
  if (!rid) throw new CoopError(400, 'roomId inválido.');
  const store = resolveStore(storeOverride);
  const nowMs = Date.now();

  return store.runTransaction(async (tx) => {
    const room = await tx.get(`coop_rooms/${rid}`);
    if (!room) throw new CoopError(404, 'Sala no encontrada.');
    const role = authenticateRole(room, token);
    if (role === 'viewer') throw new CoopError(403, 'Modo Espectador (Solo Vista): no puedes cerrar capítulos.', 'VIEWER_READ_ONLY');

    const closedChapter = Math.max(1, Number(room.chapter) || 1);
    const chapterTitle = cleanStr(title || `Fin del Capítulo ${closedChapter}`, 160) || `Fin del Capítulo ${closedChapter}`;
    const chapterSummary = cleanStr(summary || '', 400);
    const closedAt = new Date(nowMs).toISOString();

    room.pendingTurn = null;
    room.milestone = chapterTitle;
    room.statusText = cleanStr(chapterSummary || `${chapterTitle} — Partida guardada`, 200);
    room.flags = { ...(room.flags || {}), chapterClosed: closedChapter, lastCheckpointAt: closedAt };

    const ev = appendRoomEvent(room, 'chapter_closed', {
      chapter: closedChapter,
      title: chapterTitle,
      summary: chapterSummary,
      pendingCleared: true,
    }, nowMs);
    tx.set(`coop_rooms/${rid}`, room);

    const snap = buildPublicSnapshot(room, nowMs, role);
    const checkpoint = {
      schema: 'yukiho-sanctuary-checkpoint-v1',
      closedAt,
      roomId: rid,
      chapter: closedChapter,
      title: chapterTitle,
      summary: chapterSummary,
      bondPercent: room.bondPercent,
      milestone: room.milestone,
      statusText: room.statusText,
      location: { ...room.location },
      flags: { ...room.flags },
      recentHistory: snap.recentHistory,
      lastSeq: room.lastSeq,
    };
    return {
      ok: true,
      roomId: rid,
      chapter: closedChapter,
      title: chapterTitle,
      event: ev,
      checkpoint,
      state: snap,
    };
  });
}

async function setViewerMode({ roomId, token, enabled = true, rotate = false } = {}, storeOverride = null) {
  const rid = cleanRoomId(roomId);
  if (!rid) throw new CoopError(400, 'roomId inválido.');
  const store = resolveStore(storeOverride);
  const nowMs = Date.now();

  return store.runTransaction(async (tx) => {
    const room = await tx.get(`coop_rooms/${rid}`);
    if (!room) throw new CoopError(404, 'Sala no encontrada.');
    const role = authenticateRole(room, token);
    if (role === 'viewer') {
      throw new CoopError(403, 'Solo los jugadores o agentes de la sala pueden activar o desactivar el modo espectador.', 'VIEWER_READ_ONLY');
    }
    room.viewerEnabled = Boolean(enabled);
    if (!room.viewerToken || !room.viewerTokenHash || Boolean(rotate)) {
      const fresh = generateViewerToken();
      room.viewerToken = fresh;
      room.viewerTokenHash = sha256Hex(fresh);
    }
    const ev = appendRoomEvent(room, 'viewer_mode', {
      viewerEnabled: room.viewerEnabled,
      rotated: Boolean(rotate),
      byRole: role,
    }, nowMs);
    tx.set(`coop_rooms/${rid}`, room);
    return {
      ok: true,
      roomId: rid,
      role,
      viewerEnabled: room.viewerEnabled,
      viewerToken: room.viewerToken,
      event: ev,
      state: buildPublicSnapshot(room, nowMs, role),
    };
  });
}

module.exports = {
  CoopError,
  VALID_MODES,
  DEFAULT_ROOMS,
  createRoom,
  joinRoom,
  getRoomState,
  setTyping,
  submitPlayerAction,
  submitPartnerReply,
  submitEmote,
  switchMode,
  closeChapter,
  setViewerMode,
  _setCoopStore,
};

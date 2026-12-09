'use strict';

const { buildAgentGuide, detectPlayerMoveIntent } = require('./agent-narrator.js');

/**
 * Local 2-Player Roleplay Bridge for Yukiho Sanctuary.
 * Connects the local browser session (player / djklmr) with Nina (controlling Yukiho)
 * while strictly isolating private user collections/albums from the agent state.
 */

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

const MAX_EVENTS = 120;
const MAX_HISTORY = 12;

class RolePolicyError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'RolePolicyError';
    this.statusCode = 403;
    this.code = code;
  }
}

const ROLE_REQUIRED_GENDER = Object.freeze({
  player_one: null,
  yukiho: null,
});

const CANONICAL_PROFILES = Object.freeze({
  nina: { displayName: 'Nina', originGender: 'femenino', kind: 'agent' },
  elemia: { displayName: 'ELEMIA', originGender: 'femenino', kind: 'agent' },
  antigravity: { displayName: 'Antigravity', originGender: 'femenino', kind: 'agent' },
  chai: { displayName: 'Chai', originGender: 'femenino', kind: 'agent' },
  chaigatipet: { displayName: 'ChaiGatiPet', originGender: 'femenino', kind: 'agent' },
  nora: { displayName: 'Nora', originGender: 'femenino', kind: 'agent' },
  djklmr: { displayName: 'djklmr', originGender: 'masculino', kind: 'human' },
  saul: { displayName: 'Saúl', originGender: 'masculino', kind: 'human' },
  co: { displayName: 'C.O.', originGender: 'masculino', kind: 'human' },
  c_o: { displayName: 'C.O.', originGender: 'masculino', kind: 'human' },
  arkaios2026: { displayName: 'arkaios2026', originGender: 'masculino', kind: 'human' },
  arkaios_admin_2026: { displayName: 'arkaios2026', originGender: 'masculino', kind: 'human' },
  operador: { displayName: 'Operador', originGender: 'masculino', kind: 'human' },
  local_guest: { displayName: 'Invitado', originGender: 'masculino', kind: 'human' },
  codex: { displayName: 'Codex', originGender: 'masculino', kind: 'agent' },
  claude: { displayName: 'Claude', originGender: 'masculino', kind: 'agent' },
  chatgpt: { displayName: 'ChatGPT', originGender: 'masculino', kind: 'agent' },
  copilot: { displayName: 'Copilot', originGender: 'masculino', kind: 'agent' },
});

function normalizeGender(raw) {
  const g = String(raw ?? '').trim().toLowerCase();
  if (g === 'femenino' || g === 'female' || g === 'mujer' || g === 'f') return 'femenino';
  if (g === 'masculino' || g === 'male' || g === 'hombre' || g === 'm') return 'masculino';
  return null;
}

function normalizeProfileId(raw) {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
}

function normalizeSlot(raw) {
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === 'player_one' || s === 'player' || s === 'jugador') return 'player_one';
  if (s === 'yukiho' || s === 'agent') return 'yukiho';
  return null;
}

function buildKnownOrigins() {
  const map = new Map();
  for (const [id, info] of Object.entries(CANONICAL_PROFILES)) {
    map.set(id, { id, ...info });
  }
  return map;
}

function cleanStr(value, maxLen = 500) {
  return String(value ?? '')
    .replace(/\r\n/g, '\n')
    .trim()
    .slice(0, maxLen);
}

function cleanPlace(value) {
  const s = String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_')
    .replace(/[^a-z0-9_.]/g, '')
    .slice(0, 64);
  return s || null;
}

function cleanMapaActions(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const action = {};
    for (const [k, v] of Object.entries(item)) {
      if (typeof v === 'string') action[k] = cleanStr(v, 120);
      else if (typeof v === 'number' && Number.isFinite(v)) action[k] = v;
      else if (typeof v === 'boolean') action[k] = v;
    }
    if (action.accion) out.push(action);
    if (out.length >= 6) break;
  }
  return out;
}

function cleanOptions(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((opt) => cleanStr(opt, 160))
    .filter(Boolean)
    .slice(0, 3);
}

function clampBondDelta(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 5;
  return Math.max(-10, Math.min(20, Math.round(n)));
}

function initialState() {
  return {
    active: false,
    sessionMode: 'agent_vs_agent',
    sessionId: 'rp_' + Date.now().toString(36),
    agentName: 'Nina',
    playerName: 'djklmr',
    roles: {
      player_one: {
        slot: 'player_one',
        requiredOriginGender: null,
        profileId: 'djklmr',
        displayName: 'djklmr',
        characterName: 'djklmr',
        originGender: 'masculino',
        characterGender: 'masculino',
        kind: 'human',
      },
      yukiho: {
        slot: 'yukiho',
        requiredOriginGender: null,
        profileId: 'nina',
        displayName: 'Nina',
        characterName: 'Yukiho',
        originGender: 'femenino',
        characterGender: 'femenino',
        kind: 'agent',
      },
    },
    chapter: 1,
    bondPercent: 20,
    statusText: 'Abrigada con tu playera',
    milestone: 'Llegada al Refugio',
    location: { yukiho: 'sala', jugador: 'sala' },
    availablePlaces: [...DEFAULT_ROOMS],
    areas: [],
    flags: {
      hypothermia_halted: true,
      dry_clothes: true,
      hot_cinnamon_tea: false,
      notebook_mentioned: false,
      deep_trust: false,
    },
    recentHistory: [],
    pendingTurn: null,
    lastSeq: 0,
    updatedAt: new Date().toISOString(),
  };
}

function createRoleplayBridge({
  now = Date.now,
  playerTtlMs = null,
  agentTtlMs = 300000,
  typingTtlMs = 6000,
  responseLogger = null,
} = {}) {
  let state = initialState();
  let events = [];
  let knownOrigins = buildKnownOrigins();
  let playerLastSeenMs = 0;
  let agentLastSeenMs = 0;
  let wasBothOnline = false;
  let bothOnlineSinceMs = null;
  let coplayAccumulatedMs = 0;
  let lastTickMs = 0;
  let lastPlayerTurnAtMs = null;
  let lastYukihoSayAtMs = null;
  let playerTyping = false;
  let playerTypingAtMs = 0;
  let playerTypingSinceMs = null;
  let playerTypingLength = 0;
  let lastYukihoSeq = 0;
  let lastPlayerActionSeq = 0;
  let playerReadSeq = 0;
  let playerReadAtMs = 0;
  let agentReadSeq = 0;
  let agentReadAtMs = 0;

  function getChatStatus() {
    const t = Number(now());
    const isPlayerTyping = Boolean(
      playerTyping && playerTypingAtMs > 0 && (t - playerTypingAtMs) <= typingTtlMs
    );
    const ninaMessageReceipt = lastYukihoSeq > 0
      ? (playerReadSeq >= lastYukihoSeq ? 'seen' : 'delivered')
      : 'none';
    const playerMessageReceipt = lastPlayerActionSeq > 0
      ? (agentReadSeq >= lastPlayerActionSeq ? 'seen' : 'delivered')
      : 'none';
    const pName = state.playerName || 'Player One';
    const aName = state.agentName || 'Nina';

    let playerStatusForAgent = `🟢 ${pName} en línea`;
    if (isPlayerTyping) {
      playerStatusForAgent = `✍️ ${pName} está escribiendo...`;
    } else if (ninaMessageReceipt === 'seen') {
      playerStatusForAgent = `✓✓ ${pName} ya leyó tu último mensaje`;
    } else if (ninaMessageReceipt === 'delivered') {
      playerStatusForAgent = '✓ Tu último mensaje fue entregado (aún no leído)';
    }

    let agentStatusForPlayer = `⏳ Esperando que ${aName} lea tu turno`;
    if (playerMessageReceipt === 'seen') {
      agentStatusForPlayer = `✓✓ ${aName} ya leyó tu último mensaje`;
    } else if (playerMessageReceipt === 'delivered') {
      agentStatusForPlayer = `✓ Entregado · esperando lectura de ${aName}`;
    }

    return {
      playerTyping: isPlayerTyping,
      playerTypingSince: isPlayerTyping && playerTypingSinceMs
        ? new Date(playerTypingSinceMs).toISOString()
        : null,
      playerTypingLength: isPlayerTyping ? playerTypingLength : 0,
      lastYukihoSeq,
      playerReadSeq,
      playerReadAt: playerReadAtMs ? new Date(playerReadAtMs).toISOString() : null,
      ninaMessageReceipt,
      lastPlayerActionSeq,
      agentReadSeq,
      agentReadAt: agentReadAtMs ? new Date(agentReadAtMs).toISOString() : null,
      playerMessageReceipt,
      playerStatusForAgent,
      agentStatusForPlayer,
    };
  }

  function effectivePlayerTtlMs() {
    if (playerTtlMs !== null && playerTtlMs !== undefined) return Number(playerTtlMs);
    return (state.roles && state.roles.player_one && state.roles.player_one.kind === 'agent')
      ? agentTtlMs
      : 15000;
  }

  function refreshPresence(role = null) {
    const t = Number(now());
    const pTtl = effectivePlayerTtlMs();
    if (wasBothOnline && lastTickMs > 0) {
      const validUntil = Math.min(t, playerLastSeenMs + pTtl, agentLastSeenMs + agentTtlMs);
      if (validUntil > lastTickMs) {
        coplayAccumulatedMs += (validUntil - lastTickMs);
      }
    }

    if (role === 'player') playerLastSeenMs = t;
    else if (role === 'agent') agentLastSeenMs = t;

    const playerOnline = playerLastSeenMs > 0 && (t - playerLastSeenMs) <= pTtl;
    const agentOnline = agentLastSeenMs > 0 && (t - agentLastSeenMs) <= agentTtlMs;
    const bothOnline = playerOnline && agentOnline;

    if (bothOnline && !wasBothOnline) {
      bothOnlineSinceMs = t;
      wasBothOnline = true;
      pushEvent('presence', {
        bothOnline: true,
        playerOnline,
        agentOnline,
        elapsedSeconds: Math.floor(coplayAccumulatedMs / 1000),
      });
    } else if (!bothOnline && wasBothOnline) {
      bothOnlineSinceMs = null;
      wasBothOnline = false;
      pushEvent('presence', {
        bothOnline: false,
        playerOnline,
        agentOnline,
        elapsedSeconds: Math.floor(coplayAccumulatedMs / 1000),
      });
    }

    lastTickMs = t;
    return {
      playerOnline,
      agentOnline,
      bothOnline,
      playerLastSeenAt: playerLastSeenMs ? new Date(playerLastSeenMs).toISOString() : null,
      agentLastSeenAt: agentLastSeenMs ? new Date(agentLastSeenMs).toISOString() : null,
      coplaySeconds: Math.floor(coplayAccumulatedMs / 1000),
      bothOnlineSince: bothOnlineSinceMs ? new Date(bothOnlineSinceMs).toISOString() : null,
      status: bothOnline
        ? 'both_online'
        : (playerOnline ? 'waiting_agent' : (agentOnline ? 'waiting_player' : 'offline')),
    };
  }

  function pushEvent(type, details) {
    state.lastSeq += 1;
    const at = new Date(Number(now())).toISOString();
    state.updatedAt = at;
    const ev = { seq: state.lastSeq, type, at, ...details };
    events.push(ev);
    if (events.length > MAX_EVENTS) {
      events = events.slice(-MAX_EVENTS);
    }
    return ev;
  }

  function cloneRoles() {
    return {
      player_one: { ...state.roles.player_one },
      yukiho: { ...state.roles.yukiho },
    };
  }

  function resolveAndVerifyProfile({
    slot,
    profileId,
    displayName,
    characterName,
    characterGender,
    originGender,
    kind,
  } = {}) {
    const normSlot = normalizeSlot(slot);
    if (!normSlot) throw new Error('Invalid slot; expected "player_one" or "yukiho"');

    const currentSlot = state.roles[normSlot];
    const rawId = profileId || displayName || characterName || currentSlot.profileId;
    const normId = normalizeProfileId(rawId);
    if (!normId) {
      throw new RolePolicyError(
        'INVALID_PROFILE_ID',
        'A valid profileId is required'
      );
    }

    const rawGender = characterGender !== undefined ? characterGender : originGender;
    const hasDeclared = rawGender !== undefined && rawGender !== null && String(rawGender).trim() !== '';
    const declaredGender = hasDeclared ? normalizeGender(rawGender) : null;
    if (hasDeclared && !declaredGender) {
      throw new RolePolicyError(
        'INVALID_ORIGIN_GENDER',
        `Invalid gender "${rawGender}"; expected "masculino" or "femenino"`
      );
    }

    const existing = knownOrigins.get(normId);
    const defaultGender = normSlot === 'yukiho' ? 'femenino' : 'masculino';
    const resolvedGender = declaredGender || (existing && existing.originGender) || defaultGender;
    const resolvedKind = (kind === 'agent' || kind === 'human')
      ? kind
      : ((existing && existing.kind) || 'agent');
    const resolvedName = cleanStr(
      characterName || displayName || (existing && existing.displayName) || normId,
      48
    ) || normId;

    const otherSlot = normSlot === 'yukiho' ? 'player_one' : 'yukiho';
    if (state.roles[otherSlot] && state.roles[otherSlot].profileId === normId) {
      throw new RolePolicyError(
        'DUAL_ROLE_FORBIDDEN',
        `Profile "${normId}" is already bound to "${otherSlot}" and cannot control both roles`
      );
    }

    knownOrigins.set(normId, {
      id: normId,
      displayName: resolvedName,
      originGender: resolvedGender,
      kind: resolvedKind,
    });

    const updated = {
      slot: normSlot,
      requiredOriginGender: null,
      profileId: normId,
      displayName: resolvedName,
      characterName: resolvedName,
      originGender: resolvedGender,
      characterGender: resolvedGender,
      kind: resolvedKind,
    };
    state.roles[normSlot] = updated;
    if (normSlot === 'player_one') {
      state.playerName = resolvedName;
    } else {
      state.agentName = resolvedName;
    }
    state.sessionMode = (state.roles.player_one.kind === 'agent' && state.roles.yukiho.kind === 'agent')
      ? 'agent_vs_agent'
      : 'mixed';
    return updated;
  }

  function bindRole({ slot, profileId, displayName, name, characterName, characterGender, originGender, kind } = {}) {
    const bound = resolveAndVerifyProfile({
      slot,
      profileId,
      displayName: displayName || name,
      characterName,
      characterGender,
      originGender,
      kind,
    });
    pushEvent('role_bound', {
      slot: bound.slot,
      profileId: bound.profileId,
      displayName: bound.displayName,
      characterName: bound.characterName,
      originGender: bound.originGender,
      characterGender: bound.characterGender,
      kind: bound.kind,
    });
    return {
      ok: true,
      role: { ...bound },
      roles: cloneRoles(),
      sessionMode: state.sessionMode,
      lastSeq: state.lastSeq,
    };
  }

  function snapshot(presence = null, chatStatus = null, agentGuide = null) {
    const resolvedChatStatus = chatStatus || getChatStatus();
    const resolvedAgentGuide = agentGuide || buildAgentGuide(state, resolvedChatStatus);
    const sessionMode = (state.roles && state.roles.player_one.kind === 'agent' && state.roles.yukiho.kind === 'agent')
      ? 'agent_vs_agent'
      : 'mixed';
    return {
      active: state.active,
      sessionMode,
      sessionId: state.sessionId,
      agentName: state.agentName,
      playerName: state.playerName,
      roles: cloneRoles(),
      chapter: state.chapter,
      bondPercent: state.bondPercent,
      statusText: state.statusText,
      milestone: state.milestone,
      location: { ...state.location },
      availablePlaces: [...state.availablePlaces],
      areas: state.areas.map((a) => ({ ...a, rooms: [...a.rooms] })),
      flags: { ...state.flags },
      recentHistory: state.recentHistory.map((h) => ({ ...h })),
      pendingTurn: state.pendingTurn ? { ...state.pendingTurn } : null,
      presence: presence || refreshPresence(null),
      chatStatus: resolvedChatStatus,
      agentGuide: resolvedAgentGuide,
      responseMetrics: responseLogger ? responseLogger.getMetrics() : null,
      lastSeq: state.lastSeq,
      updatedAt: state.updatedAt,
    };
  }

  function getMetrics() {
    if (!responseLogger) {
      return { ok: true, logFile: null, player: null, nina: null, recent: [] };
    }
    return { ok: true, ...responseLogger.getMetrics() };
  }

  function getAgentGuide() {
    const chatStatus = getChatStatus();
    return {
      ok: true,
      agentGuide: buildAgentGuide(state, chatStatus),
      chatStatus,
      lastSeq: state.lastSeq,
    };
  }

  function setTyping({ role = 'player', typing = false, draftLength = 0 } = {}) {
    const cleanRole = role === 'agent' ? 'agent' : 'player';
    if (cleanRole === 'player') {
      refreshPresence('player');
      const nowMs = Number(now());
      const next = Boolean(typing);
      if (next) {
        if (!playerTyping) playerTypingSinceMs = nowMs;
        playerTyping = true;
        playerTypingAtMs = nowMs;
        playerTypingLength = Math.max(0, Number(draftLength) || 0);
      } else {
        playerTyping = false;
        playerTypingAtMs = 0;
        playerTypingSinceMs = null;
        playerTypingLength = 0;
      }
    }
    return { ok: true, chatStatus: getChatStatus(), lastSeq: state.lastSeq };
  }

  function markRead({ role = 'player', seq = null } = {}) {
    const cleanRole = role === 'agent' ? 'agent' : 'player';
    refreshPresence(cleanRole);
    const nowMs = Number(now());
    const targetSeq = Number.isFinite(Number(seq)) && Number(seq) > 0
      ? Math.min(state.lastSeq, Math.floor(Number(seq)))
      : state.lastSeq;
    if (cleanRole === 'agent') {
      agentReadSeq = Math.max(agentReadSeq, targetSeq);
      agentReadAtMs = nowMs;
    } else {
      playerReadSeq = Math.max(playerReadSeq, targetSeq);
      playerReadAtMs = nowMs;
    }
    return { ok: true, chatStatus: getChatStatus(), lastSeq: state.lastSeq };
  }

  function getState(sinceSeq = 0, role = null, opts = {}) {
    const cleanRole = role === 'player' || role === 'agent' ? role : null;
    const presence = refreshPresence(cleanRole);
    const nowMs = Number(now());
    if (cleanRole === 'agent') {
      agentReadSeq = Math.max(agentReadSeq, state.lastSeq);
      agentReadAtMs = nowMs;
    } else if (cleanRole === 'player' && opts && Number.isFinite(Number(opts.readSeq)) && Number(opts.readSeq) > 0) {
      const targetSeq = Math.min(state.lastSeq, Math.floor(Number(opts.readSeq)));
      playerReadSeq = Math.max(playerReadSeq, targetSeq);
      playerReadAtMs = nowMs;
    }
    const chatStatus = getChatStatus();
    const agentGuide = buildAgentGuide(state, chatStatus);
    const since = Math.max(0, Number(sinceSeq) || 0);
    return {
      ok: true,
      state: snapshot(presence, chatStatus, agentGuide),
      presence,
      chatStatus,
      agentGuide,
      events: events.filter((e) => e.seq > since),
      lastSeq: state.lastSeq,
    };
  }

  function setMode(active) {
    state.active = Boolean(active);
    const ev = pushEvent('mode', { active: state.active });
    return { ok: true, active: state.active, event: ev, lastSeq: state.lastSeq };
  }

  function syncFromBrowser(body = {}) {
    if (!body || typeof body !== 'object') throw new Error('JSON object required');

    const isAgentSlot = state.roles && state.roles.player_one && state.roles.player_one.kind === 'agent';
    const incomingKind = body.playerKind ?? body.kind;
    const skipAgentRebind = isAgentSlot && incomingKind !== 'agent' && !body.forceRebind;

    const hasPlayerIdentity =
      body.playerName ||
      body.playerProfileId ||
      body.profileId ||
      body.originGender ||
      body.playerOriginGender ||
      body.characterGender ||
      body.characterName ||
      body.kind ||
      body.playerKind;
    if (hasPlayerIdentity && !skipAgentRebind) {
      resolveAndVerifyProfile({
        slot: 'player_one',
        profileId: body.playerProfileId || body.profileId || body.playerName,
        displayName: body.playerName,
        characterName: body.characterName,
        characterGender: body.characterGender,
        originGender: body.playerOriginGender ?? body.originGender,
        kind: incomingKind,
      });
    }

    const incomingChapter = Number(body.chapter) || 1;
    const preserveServer = !body.forceOverwrite && state.chapter > incomingChapter;

    if (typeof body.active === 'boolean') state.active = body.active;
    if (!preserveServer) {
      if (Number.isFinite(Number(body.chapter)) && Number(body.chapter) >= 1) {
        state.chapter = Math.round(Number(body.chapter));
      }
      if (Number.isFinite(Number(body.bondPercent))) {
        state.bondPercent = Math.max(0, Math.min(100, Math.round(Number(body.bondPercent))));
      }
      if (body.statusText) state.statusText = cleanStr(body.statusText, 120) || state.statusText;
      if (body.milestone) state.milestone = cleanStr(body.milestone, 120) || state.milestone;

      if (body.location && typeof body.location === 'object') {
        const y = cleanPlace(body.location.yukiho);
        const j = cleanPlace(body.location.jugador || body.location.player || body.location.saul);
        if (y) state.location.yukiho = y;
        if (j) state.location.jugador = j;
      }
    }

    if (Array.isArray(body.availablePlaces)) {
      const merged = new Set(DEFAULT_ROOMS);
      for (const p of body.availablePlaces) {
        const cp = cleanPlace(p);
        if (cp) merged.add(cp);
      }
      state.availablePlaces = [...merged].slice(0, 64);
    }

    if (Array.isArray(body.areas)) {
      state.areas = body.areas
        .filter((a) => a && typeof a === 'object')
        .slice(0, 16)
        .map((a) => ({
          id: cleanPlace(a.id) || 'area',
          nombre: cleanStr(a.nombre || a.id, 60),
          zona: cleanStr(a.zona || 'otra', 32),
          rooms: Array.isArray(a.rooms) ? a.rooms.map(cleanPlace).filter(Boolean).slice(0, 16) : [],
        }));
    }

    if (!preserveServer) {
      if (body.flags && typeof body.flags === 'object') {
        for (const k of Object.keys(state.flags)) {
          if (typeof body.flags[k] === 'boolean') state.flags[k] = body.flags[k];
        }
      }

      if (Array.isArray(body.recentHistory)) {
        state.recentHistory = body.recentHistory
          .filter((h) => h && typeof h === 'object')
          .slice(-MAX_HISTORY)
          .map((h) => ({
            chapter: Number(h.chapter) || 0,
            playerChoice: h.playerChoice ? cleanStr(h.playerChoice, 400) : null,
            narration: cleanStr(h.narration, 600),
            dialogue: cleanStr(h.dialogue, 600),
            timestamp: h.timestamp ? cleanStr(h.timestamp, 40) : null,
          }));
      }
    }

    state.updatedAt = new Date(Number(now())).toISOString();
    const presence = refreshPresence(skipAgentRebind ? 'spectator' : 'player');
    return { ok: true, state: snapshot(presence), presence, lastSeq: state.lastSeq };
  }

  function submitPlayerMove({ to, playerName, characterName, profileId, characterGender, originGender, kind } = {}) {
    const dest = cleanPlace(to);
    if (!dest) throw new Error('location "to" is required');
    const bound = resolveAndVerifyProfile({
      slot: 'player_one',
      profileId: profileId || playerName || characterName,
      displayName: playerName,
      characterName,
      characterGender,
      originGender,
      kind,
    });
    const presence = refreshPresence('player');
    const from = state.location.jugador;
    state.location.jugador = dest;
    state.active = true;
    const event = pushEvent('player_move', {
      from,
      to: dest,
      playerName: bound.displayName,
      profileId: bound.profileId,
      originGender: bound.originGender,
    });
    return { ok: true, event, location: { ...state.location }, presence, lastSeq: state.lastSeq };
  }

  function submitPlayerAction({ text, playerName, characterName, playerLocation, profileId, characterGender, originGender, kind } = {}) {
    const cleanText = cleanStr(text, 1000);
    if (!cleanText) throw new Error('text is required');
    const bound = resolveAndVerifyProfile({
      slot: 'player_one',
      profileId: profileId || playerName || characterName,
      displayName: playerName,
      characterName,
      characterGender,
      originGender,
      kind,
    });
    const presence = refreshPresence('player');
    const hadPendingTurn = Boolean(state.pendingTurn);
    const nowMs = Number(now());
    const prevPlayerLoc = state.location.jugador;
    const explicitLoc = cleanPlace(playerLocation);
    const detectedLoc = detectPlayerMoveIntent(cleanText);
    let movedTo = null;
    if (explicitLoc && explicitLoc !== prevPlayerLoc) {
      state.location.jugador = explicitLoc;
      movedTo = explicitLoc;
    } else if (detectedLoc && detectedLoc !== prevPlayerLoc) {
      state.location.jugador = detectedLoc;
      movedTo = detectedLoc;
      pushEvent('player_move', {
        actor: bound.displayName,
        profileId: bound.profileId,
        originGender: bound.originGender,
        from: prevPlayerLoc,
        to: detectedLoc,
        autoDetected: true,
      });
    }
    state.active = true;

    const nextSeq = state.lastSeq + 1;
    const turnId = state.pendingTurn ? state.pendingTurn.turnId : ('turn_' + nowMs.toString(36) + '_' + nextSeq);
    const mergedText = state.pendingTurn && state.pendingTurn.playerText
      ? cleanStr(`${state.pendingTurn.playerText}\n${cleanText}`, 1800)
      : cleanText;
    const event = pushEvent('player_action', {
      turnId,
      text: cleanText,
      playerName: bound.displayName,
      profileId: bound.profileId,
      originGender: bound.originGender,
      playerLocation: state.location.jugador,
    });
    playerTyping = false;
    playerTypingAtMs = 0;
    playerTypingSinceMs = null;
    playerTypingLength = 0;
    lastPlayerActionSeq = event.seq;
    if (lastYukihoSeq > playerReadSeq) {
      playerReadSeq = lastYukihoSeq;
      playerReadAtMs = nowMs;
    }
    state.pendingTurn = {
      turnId,
      seq: event.seq,
      playerText: mergedText,
      playerName: bound.displayName,
      playerLocation: state.location.jugador,
      createdAt: state.pendingTurn ? state.pendingTurn.createdAt : event.at,
    };

    if (!hadPendingTurn) {
      const playerResponseMs = lastYukihoSayAtMs !== null ? Math.max(0, nowMs - lastYukihoSayAtMs) : null;
      lastPlayerTurnAtMs = nowMs;
      if (responseLogger) {
        responseLogger.record({
          role: 'player',
          actor: bound.displayName,
          turnId,
          responseMs: playerResponseMs,
          at: event.at,
          chapter: state.chapter,
          bond: state.bondPercent,
          preview: cleanText,
        });
      }
    }

    return {
      ok: true,
      turn: { ...state.pendingTurn },
      movedTo,
      location: { ...state.location },
      event,
      presence,
      lastSeq: state.lastSeq,
    };
  }

  function submitYukihoMove({ to, status_text, statusText, mapa, actor, characterName, profileId, actorProfileId, characterGender, originGender, kind } = {}) {
    const target = cleanPlace(to);
    if (!target) throw new Error('destination "to" is required');
    const bound = resolveAndVerifyProfile({
      slot: 'yukiho',
      profileId: profileId || actorProfileId || actor || characterName,
      displayName: actor,
      characterName,
      characterGender,
      originGender,
      kind: kind || 'agent',
    });
    const presence = refreshPresence('agent');
    const from = state.location.yukiho;
    state.location.yukiho = target;
    const st = cleanStr(status_text ?? statusText, 120);
    if (st) state.statusText = st;
    state.active = true;

    const event = pushEvent('yukiho_move', {
      actor: bound.displayName,
      profileId: bound.profileId,
      originGender: bound.originGender,
      from,
      to: target,
      status_text: st || null,
      mapa: cleanMapaActions(mapa),
    });
    return {
      ok: true,
      event,
      location: { ...state.location },
      presence,
      agentGuide: buildAgentGuide(state, getChatStatus()),
      lastSeq: state.lastSeq,
    };
  }

  function submitYukihoSay(body = {}) {
    const dialogue = cleanStr(body.dialogue, 1200);
    const narration = cleanStr(body.narration, 1400);
    if (!dialogue && !narration) {
      throw new Error('dialogue or narration is required');
    }
    const bound = resolveAndVerifyProfile({
      slot: 'yukiho',
      profileId: body.profileId || body.actorProfileId || body.actor || body.characterName,
      displayName: body.actor,
      characterName: body.characterName,
      characterGender: body.characterGender,
      originGender: body.originGender,
      kind: body.kind || 'agent',
    });
    const presence = refreshPresence('agent');

    const u = body.ubicacion && typeof body.ubicacion === 'object' ? body.ubicacion : {};
    const yukihoLoc = cleanPlace(body.to || u.yukiho) || state.location.yukiho;
    const playerLoc = cleanPlace(u.jugador || u.player) || state.location.jugador;
    const bondDelta = clampBondDelta(body.bond_change ?? body.bondChange);
    const statusText = cleanStr(body.status_text ?? body.statusText, 120) || state.statusText || 'Contigo';
    const opts = cleanOptions(body.options);
    const mapa = cleanMapaActions(body.mapa);

    state.location = { yukiho: yukihoLoc, jugador: playerLoc };
    state.statusText = statusText;
    state.bondPercent = Math.max(0, Math.min(100, state.bondPercent + bondDelta));

    const requestedTurnId = cleanStr(body.turnId, 80);
    let matchedTurn = null;
    if (state.pendingTurn && (!requestedTurnId || state.pendingTurn.turnId === requestedTurnId)) {
      matchedTurn = { ...state.pendingTurn };
      state.pendingTurn = null;
    }

    const emote = cleanStr(body.emote, 32) || null;
    const scene = {
      narration: narration || 'Yukiho responde en el santuario con mirada serena.',
      dialogue: dialogue || '',
      bond_change: bondDelta,
      status_text: statusText,
      options: opts.length ? opts : [
        'Acompañarla en silencio escuchando la lluvia.',
        'Responderle con calma y calidez.',
        'Preguntarle qué le gustaría hacer ahora.',
      ],
      ubicacion: { ...state.location },
      ...(emote ? { emote } : {}),
      ...(mapa.length ? { mapa } : {}),
    };

    state.recentHistory.push({
      chapter: state.chapter,
      playerChoice: matchedTurn ? matchedTurn.playerText : null,
      narration: scene.narration,
      dialogue: scene.dialogue,
      timestamp: new Date().toISOString(),
    });
    if (state.recentHistory.length > MAX_HISTORY) {
      state.recentHistory = state.recentHistory.slice(-MAX_HISTORY);
    }

    state.chapter += 1;
    state.active = true;

    const event = pushEvent('yukiho_say', {
      actor: bound.displayName,
      profileId: bound.profileId,
      originGender: bound.originGender,
      turnId: matchedTurn ? matchedTurn.turnId : null,
      playerChoice: matchedTurn ? matchedTurn.playerText : null,
      scene,
    });

    const nowMs = Number(now());
    lastYukihoSeq = event.seq;
    if (lastPlayerActionSeq > agentReadSeq) {
      agentReadSeq = lastPlayerActionSeq;
      agentReadAtMs = nowMs;
    }
    const turnCreatedMs = matchedTurn && matchedTurn.createdAt
      ? Date.parse(matchedTurn.createdAt)
      : lastPlayerTurnAtMs;
    const agentResponseMs = Number.isFinite(turnCreatedMs) ? Math.max(0, nowMs - turnCreatedMs) : null;
    lastYukihoSayAtMs = nowMs;
    lastPlayerTurnAtMs = null;
    if (responseLogger) {
      responseLogger.record({
        role: 'agent',
        actor: bound.displayName,
        turnId: matchedTurn ? matchedTurn.turnId : null,
        responseMs: agentResponseMs,
        at: event.at,
        chapter: state.chapter,
        bond: state.bondPercent,
        preview: scene.dialogue || scene.narration,
      });
    }

    const chatStatus = getChatStatus();
    return {
      ok: true,
      event,
      resolvedTurnId: matchedTurn ? matchedTurn.turnId : null,
      location: { ...state.location },
      presence,
      chatStatus,
      agentGuide: buildAgentGuide(state, chatStatus),
      lastSeq: state.lastSeq,
    };
  }

  function submitEmote({
    actor,
    playerName,
    characterName,
    profileId,
    actorProfileId,
    characterGender,
    originGender,
    kind,
    role,
    emote,
    label,
  } = {}) {
    const cleanEmote = cleanStr(emote, 32).toLowerCase();
    if (!cleanEmote) throw new Error('emote is required');
    const slot = (role === 'agent' || role === 'yukiho') ? 'yukiho' : 'player_one';
    const bound = resolveAndVerifyProfile({
      slot,
      profileId: profileId || actorProfileId || actor || playerName || characterName,
      displayName: actor || playerName,
      characterName,
      characterGender,
      originGender,
      kind: kind || (state.roles && state.roles[slot] && state.roles[slot].kind) || 'agent',
    });
    const presence = refreshPresence(slot === 'yukiho' ? 'agent' : 'player');
    const cleanLabel = cleanStr(label, 48) || cleanEmote;
    const event = pushEvent('character_emote', {
      role: slot,
      actor: bound.displayName,
      profileId: bound.profileId,
      originGender: bound.originGender,
      emote: cleanEmote,
      label: cleanLabel,
      location: { ...state.location },
    });
    return {
      ok: true,
      event,
      presence,
      lastSeq: state.lastSeq,
    };
  }

  function closeChapter({ title, summary, note, clearPending = true } = {}) {
    const closedChapter = Math.max(1, Number(state.chapter) || 1);
    const chapterTitle = cleanStr(title || `Fin del Capítulo ${closedChapter}`, 160) || `Fin del Capítulo ${closedChapter}`;
    const chapterSummary = cleanStr(summary || '', 400);
    const chapterNote = cleanStr(note || '', 300);
    const closedAt = new Date(Number(now())).toISOString();

    if (clearPending) {
      state.pendingTurn = null;
    }
    state.milestone = chapterTitle;
    state.statusText = cleanStr(chapterSummary || `${chapterTitle} — Partida guardada`, 220);
    state.flags = {
      ...state.flags,
      chapterClosed: closedChapter,
      lastCheckpointAt: closedAt,
    };

    const event = pushEvent('chapter_closed', {
      chapter: closedChapter,
      title: chapterTitle,
      summary: chapterSummary,
      note: chapterNote,
      milestone: state.milestone,
      pendingCleared: Boolean(clearPending),
    });

    const presence = refreshPresence(null);
    const chatStatus = getChatStatus();
    const snap = snapshot(presence, chatStatus);

    const checkpoint = {
      schema: 'yukiho-sanctuary-checkpoint-v1',
      closedAt,
      chapter: closedChapter,
      title: chapterTitle,
      summary: chapterSummary,
      note: chapterNote,
      sessionId: state.sessionId,
      bondPercent: state.bondPercent,
      milestone: state.milestone,
      statusText: state.statusText,
      location: { ...state.location },
      roles: cloneRoles(),
      flags: { ...state.flags },
      presence: { ...presence },
      coplaySeconds: Math.floor(coplayAccumulatedMs / 1000),
      recentHistory: state.recentHistory.map((h) => ({ ...h })),
      responseMetrics: snap.responseMetrics,
      lastSeq: state.lastSeq,
    };

    return {
      ok: true,
      chapter: closedChapter,
      title: chapterTitle,
      event,
      checkpoint,
      state: snap,
      presence,
      chatStatus,
      lastSeq: state.lastSeq,
    };
  }

  function loadCheckpoint(cp) {
    if (!cp || typeof cp !== 'object') throw new Error('Checkpoint JSON object required');
    if (Number.isFinite(Number(cp.chapter)) && Number(cp.chapter) >= 1) {
      state.chapter = Math.round(Number(cp.chapter));
    }
    if (Number.isFinite(Number(cp.bondPercent))) {
      state.bondPercent = Math.max(0, Math.min(100, Math.round(Number(cp.bondPercent))));
    }
    if (cp.statusText) state.statusText = cleanStr(cp.statusText, 120) || state.statusText;
    if (cp.milestone || cp.title) state.milestone = cleanStr(cp.milestone || cp.title, 120) || state.milestone;
    if (cp.location && typeof cp.location === 'object') {
      const y = cleanPlace(cp.location.yukiho);
      const j = cleanPlace(cp.location.jugador || cp.location.player || cp.location.saul);
      if (y) state.location.yukiho = y;
      if (j) state.location.jugador = j;
    }
    if (cp.flags && typeof cp.flags === 'object') {
      const nextFlags = { ...state.flags };
      for (const [k, v] of Object.entries(cp.flags)) {
        if (typeof v === 'boolean' || typeof v === 'number' || typeof v === 'string') {
          nextFlags[k] = v;
        }
      }
      state.flags = nextFlags;
    }
    if (Array.isArray(cp.recentHistory)) {
      state.recentHistory = cp.recentHistory
        .filter((h) => h && typeof h === 'object')
        .slice(-MAX_HISTORY)
        .map((h) => ({
          chapter: Number(h.chapter) || 0,
          playerChoice: h.playerChoice ? cleanStr(h.playerChoice, 400) : null,
          narration: cleanStr(h.narration, 600),
          dialogue: cleanStr(h.dialogue, 600),
          timestamp: h.timestamp ? cleanStr(h.timestamp, 40) : null,
        }));
    }
    const coplaySecs = Math.max(0, Math.floor(Number((cp.presence && cp.presence.coplaySeconds) || cp.coplaySeconds || 0)));
    coplayAccumulatedMs = coplaySecs * 1000;
    state.pendingTurn = null;
    state.updatedAt = new Date(Number(now())).toISOString();
    pushEvent('checkpoint_loaded', {
      chapter: state.chapter,
      bondPercent: state.bondPercent,
      milestone: state.milestone,
      coplaySeconds: coplaySecs,
    });
    return {
      ok: true,
      chapter: state.chapter,
      bondPercent: state.bondPercent,
      coplaySeconds: coplaySecs,
      state: snapshot(),
      lastSeq: state.lastSeq,
    };
  }

  function reset() {
    state = initialState();
    events = [];
    knownOrigins = buildKnownOrigins();
    playerLastSeenMs = 0;
    agentLastSeenMs = 0;
    wasBothOnline = false;
    bothOnlineSinceMs = null;
    coplayAccumulatedMs = 0;
    lastTickMs = 0;
    lastPlayerTurnAtMs = null;
    lastYukihoSayAtMs = null;
    playerTyping = false;
    playerTypingAtMs = 0;
    playerTypingSinceMs = null;
    playerTypingLength = 0;
    lastYukihoSeq = 0;
    lastPlayerActionSeq = 0;
    playerReadSeq = 0;
    playerReadAtMs = 0;
    agentReadSeq = 0;
    agentReadAtMs = 0;
    return { ok: true, state: snapshot(), lastSeq: state.lastSeq };
  }

  return {
    getState,
    getMetrics,
    getAgentGuide,
    setTyping,
    markRead,
    setMode,
    bindRole,
    syncFromBrowser,
    submitPlayerMove,
    submitPlayerAction,
    submitEmote,
    submitYukihoMove,
    submitYukihoSay,
    closeChapter,
    loadCheckpoint,
    reset,
  };
}

module.exports = {
  RolePolicyError,
  ROLE_REQUIRED_GENDER,
  CANONICAL_PROFILES,
  DEFAULT_ROOMS,
  createRoleplayBridge,
};

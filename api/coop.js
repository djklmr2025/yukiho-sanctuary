'use strict';

/*
 * ARKAIOS · /api/coop — Puente Cloud 2-Jugadores general (Humano vs Humano o Humano vs Agente externo con API Key).
 * - GET  /api/coop?roomId=YK-...&sinceSeq=0   (Bearer token o X-Agent-Key)
 * - POST /api/coop  { op: 'create_room' | 'join_room' | 'player_action' | 'partner_reply' | 'emote' | 'typing' | 'switch_mode' | 'close_chapter', ... }
 */
const { allowedCaller, clientIp, createLimiter } = require('./_lib/http.js');
const coop = require('./_lib/coop.js');

const perIp = createLimiter(120, 60000);

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Agent-Key');
  res.setHeader('Cache-Control', 'no-store');
}

function sendJson(res, status, payload) {
  setCors(res);
  return res.status(status).json(payload);
}

function extractToken(req, body = {}) {
  const auth = String((req.headers && req.headers.authorization) || '');
  const bearer = /^Bearer\s+(\S+)$/i.exec(auth);
  if (bearer) return bearer[1].trim();
  const xKey = req.headers && (req.headers['x-agent-key'] || req.headers['x-api-key']);
  if (xKey) return String(xKey).trim();
  if (req.query && (req.query.token || req.query.key)) return String(req.query.token || req.query.key).trim();
  if (body && (body.token || body.agentApiKey)) return String(body.token || body.agentApiKey).trim();
  return '';
}

function isAuthorizedCaller(req, token, op = '') {
  const isRoomToken = /^(agk|plk|ptk|vwk)_/.test(String(token || ''));
  if (req.headers && req.headers['sec-fetch-site'] === 'cross-site' && !isRoomToken) {
    return false;
  }
  if (isRoomToken) return true;
  if (op === 'create_room' && !(req.headers && req.headers['sec-fetch-site'])) return true;
  return allowedCaller(req);
}

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    setCors(res);
    return res.status(204).end();
  }
  if (perIp(clientIp(req))) {
    return sendJson(res, 429, { ok: false, error: 'Demasiadas solicitudes; espera un momento.' });
  }

  const body = (req.body && typeof req.body === 'object') ? req.body : {};
  const token = extractToken(req, body);
  const op = String(body.op || '').trim();

  if (!isAuthorizedCaller(req, token, op)) {
    return sendJson(res, 403, { ok: false, error: 'Origen no permitido.' });
  }

  try {
    if (req.method === 'GET') {
      const q = req.query || {};
      const out = await coop.getRoomState({
        roomId: q.roomId,
        token,
        sinceSeq: q.sinceSeq,
      });
      return sendJson(res, 200, out);
    }

    if (req.method !== 'POST') {
      return sendJson(res, 405, { ok: false, error: 'Método no permitido.' });
    }

    if (op === 'create_room') {
      return sendJson(res, 200, await coop.createRoom(body));
    }
    if (op === 'join_room') {
      return sendJson(res, 200, await coop.joinRoom(body));
    }
    if (op === 'player_action') {
      return sendJson(res, 200, await coop.submitPlayerAction({ ...body, token }));
    }
    if (op === 'partner_reply') {
      return sendJson(res, 200, await coop.submitPartnerReply({ ...body, token }));
    }
    if (op === 'emote') {
      return sendJson(res, 200, await coop.submitEmote({ ...body, token }));
    }
    if (op === 'typing') {
      return sendJson(res, 200, await coop.setTyping({ ...body, token }));
    }
    if (op === 'switch_mode') {
      return sendJson(res, 200, await coop.switchMode({ ...body, token }));
    }
    if (op === 'close_chapter') {
      return sendJson(res, 200, await coop.closeChapter({ ...body, token }));
    }
    if (op === 'set_viewer') {
      return sendJson(res, 200, await coop.setViewerMode({ ...body, token }));
    }

    return sendJson(res, 400, { ok: false, error: 'Operación desconocida en /api/coop.' });
  } catch (err) {
    const status = (err && Number.isInteger(err.status)) ? err.status : 500;
    return sendJson(res, status, {
      ok: false,
      error: (err && err.message) ? err.message : 'Error interno en /api/coop.',
      ...(err && err.code ? { code: err.code } : {}),
    });
  }
};

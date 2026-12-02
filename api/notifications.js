'use strict';

/*
 * ARKAIOS · /api/notifications — Centro oficial de avisos in-game (web/celular y correo opt-in).
 * - GET  /api/notifications?playerId=...&roomId=...
 * - POST /api/notifications  { op: 'preferences' | 'send' | 'test', ... }
 */
const { allowedCaller, clientIp, createLimiter } = require('./_lib/http.js');
const coop = require('./_lib/coop.js');
const notifications = require('./_lib/notifications.js');

const perIp = createLimiter(60, 60000);

function sendJson(res, status, payload) {
  res.setHeader('Cache-Control', 'no-store');
  return res.status(status).json(payload);
}

function extractAgentKey(req, body = {}) {
  const auth = String((req.headers && req.headers.authorization) || '');
  const bearer = /^Bearer\s+(\S+)$/i.exec(auth);
  if (bearer && bearer[1].startsWith('agk_')) return bearer[1].trim();
  const xKey = req.headers && (req.headers['x-agent-key'] || req.headers['x-api-key']);
  if (xKey && String(xKey).startsWith('agk_')) return String(xKey).trim();
  if (body && body.agentApiKey && String(body.agentApiKey).startsWith('agk_')) return String(body.agentApiKey).trim();
  return '';
}

module.exports = async function handler(req, res) {
  if (perIp(clientIp(req))) {
    return sendJson(res, 429, { ok: false, error: 'Demasiadas solicitudes.' });
  }

  const body = (req.body && typeof req.body === 'object') ? req.body : {};
  const agentKey = extractAgentKey(req, body);
  const fromBrowser = allowedCaller(req);

  if (!fromBrowser && !agentKey) {
    return sendJson(res, 403, { ok: false, error: 'Origen no permitido.' });
  }

  try {
    if (req.method === 'GET') {
      if (!fromBrowser) return sendJson(res, 403, { ok: false, error: 'Solo lectura desde el navegador autorizado.' });
      const q = req.query || {};
      return sendJson(res, 200, await notifications.listNotifications({
        playerId: q.playerId || 'guest',
        roomId: q.roomId || null,
      }));
    }

    if (req.method !== 'POST') {
      return sendJson(res, 405, { ok: false, error: 'Método no permitido.' });
    }

    const op = String(body.op || '').trim();
    if (op === 'preferences') {
      if (!fromBrowser) return sendJson(res, 403, { ok: false, error: 'Solo desde el juego.' });
      return sendJson(res, 200, await notifications.savePreferences(body));
    }

    if (op === 'test') {
      if (!fromBrowser) return sendJson(res, 403, { ok: false, error: 'Solo desde el juego.' });
      return sendJson(res, 200, await notifications.sendNotification({
        scopeId: body.roomId || body.playerId || 'guest',
        roomId: body.roomId || null,
        playerId: body.playerId || 'guest',
        title: 'Prueba de notificación de La Bóveda de los Frágiles',
        body: '«Mi amor, una cosita… dejé café tibio en la mesa del comedor.» (Ejemplo enmarcado como aviso oficial del juego para celular y correo).',
        category: 'test',
      }));
    }

    if (op === 'send') {
      if (!fromBrowser) {
        if (!body.roomId || !agentKey) {
          return sendJson(res, 401, { ok: false, error: 'Se requiere roomId y API key de agente.' });
        }
        await coop.getRoomState({ roomId: body.roomId, token: agentKey });
      }
      return sendJson(res, 200, await notifications.sendNotification({
        scopeId: body.scopeId || body.roomId || body.playerId || 'guest',
        roomId: body.roomId || null,
        playerId: body.playerId || 'guest',
        title: body.title || 'Yukiho te envió un aviso en el juego',
        body: body.body || '',
        category: body.category || 'story',
      }));
    }

    return sendJson(res, 400, { ok: false, error: 'Operación desconocida en /api/notifications.' });
  } catch (err) {
    const status = (err && Number.isInteger(err.status)) ? err.status : 500;
    return sendJson(res, status, {
      ok: false,
      error: (err && err.message) ? err.message : 'Error interno en /api/notifications.',
    });
  }
};

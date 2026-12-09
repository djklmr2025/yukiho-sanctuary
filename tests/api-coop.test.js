'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createMemoryStore, toFirestoreFields, fromFirestoreFields } = require('../api/_lib/stores.js');
const coop = require('../api/_lib/coop.js');
const notifications = require('../api/_lib/notifications.js');
const { createDevServer } = require('../scripts/dev-server.js');

async function startTestServer() {
  const memStore = createMemoryStore();
  coop._setCoopStore(memStore);
  notifications._setNotificationsStore(memStore);
  const server = createDevServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    server,
    baseUrl: `http://127.0.0.1:${port}`,
    cleanup: async () => {
      coop._setCoopStore(null);
      notifications._setNotificationsStore(null);
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

test('Human vs Human coop room enforces joinCode, originGender, turns, emotes, and game notifications', async () => {
  const ctx = await startTestServer();
  const browserHeaders = {
    'Content-Type': 'application/json',
    Origin: 'https://yukiho-sanctuary.vercel.app',
  };

  try {
    const created = await (await fetch(`${ctx.baseUrl}/api/coop`, {
      method: 'POST',
      headers: browserHeaders,
      body: JSON.stringify({
        op: 'create_room',
        mode: 'coop_human',
        playerId: 'p_alex',
        playerName: 'Alex',
        chapter: 4,
        bondPercent: 42,
        location: { yukiho: 'sala', jugador: 'sala' },
        flags: { hot_cinnamon_tea: true },
      }),
    })).json();

    assert.equal(created.ok, true);
    assert.match(created.roomId, /^YK-[A-Z0-9]+$/);
    assert.ok(created.playerToken.startsWith('plk_'));
    assert.ok(created.agentApiKey.startsWith('agk_'));

    const mascJoin = await (await fetch(`${ctx.baseUrl}/api/coop`, {
      method: 'POST',
      headers: browserHeaders,
      body: JSON.stringify({
        op: 'join_room',
        roomId: created.roomId,
        joinCode: created.joinCode,
        partnerName: 'Invitado',
        originGender: 'masculino',
      }),
    })).json();
    assert.equal(mascJoin.ok, true);
    assert.equal(mascJoin.state.partnerGender, 'masculino');

    const joined = await (await fetch(`${ctx.baseUrl}/api/coop`, {
      method: 'POST',
      headers: browserHeaders,
      body: JSON.stringify({
        op: 'join_room',
        roomId: created.roomId,
        joinCode: created.joinCode,
        partnerName: 'Sofía',
        originGender: 'femenino',
      }),
    })).json();

    assert.equal(joined.ok, true);
    assert.ok(joined.partnerToken.startsWith('ptk_'));

    const pAction = await (await fetch(`${ctx.baseUrl}/api/coop`, {
      method: 'POST',
      headers: { ...browserHeaders, Authorization: `Bearer ${created.playerToken}` },
      body: JSON.stringify({
        op: 'player_action',
        roomId: created.roomId,
        text: 'Voy a la cocina a preparar té caliente.',
      }),
    })).json();
    assert.equal(pAction.ok, true);
    assert.equal(pAction.state.location.jugador, 'cocina');
    assert.ok(pAction.state.pendingTurn);

    const pReply = await (await fetch(`${ctx.baseUrl}/api/coop`, {
      method: 'POST',
      headers: { ...browserHeaders, Authorization: `Bearer ${joined.partnerToken}` },
      body: JSON.stringify({
        op: 'partner_reply',
        roomId: created.roomId,
        dialogue: 'Aquí estoy contigo en la cocina, ¿te ayudo con las tazas?',
        narration: 'Yukiho entra despacio en la cocina con una sonrisa tranquila.',
        moveTo: 'cocina',
        emote: 'sonrisa',
        bondChange: 5,
      }),
    })).json();
    assert.equal(pReply.ok, true);
    assert.equal(pReply.state.location.yukiho, 'cocina');
    assert.equal(pReply.state.bondPercent, 47);
    assert.equal(pReply.state.pendingTurn, null);

    const notifRes = await (await fetch(`${ctx.baseUrl}/api/notifications?playerId=p_alex&roomId=${created.roomId}`, {
      headers: { Origin: 'https://yukiho-sanctuary.vercel.app' },
    })).json();
    assert.equal(notifRes.ok, true);
    assert.ok(notifRes.notifications.some((n) => n.badge === 'NOTIFICACIÓN DEL JUEGO' && n.roomId === created.roomId));
  } finally {
    await ctx.cleanup();
  }
});

test('Firestore REST field serialization round-trips nested room and wallet objects accurately', () => {
  const sample = {
    roomId: 'YK-54F792',
    chapter: 31,
    ratio: 1.5,
    viewerEnabled: true,
    pendingTurn: null,
    tags: ['sala', 'cocina', 2],
    flags: { hot_cinnamon_tea: true, deep_trust: false },
    recentHistory: [{ chapter: 1, playerChoice: null, dialogue: 'Hola' }],
    omitMe: undefined,
  };
  const fields = toFirestoreFields(sample);
  assert.equal('omitMe' in fields, false);
  const back = fromFirestoreFields(fields);
  assert.deepEqual(back, {
    roomId: 'YK-54F792',
    chapter: 31,
    ratio: 1.5,
    viewerEnabled: true,
    pendingTurn: null,
    tags: ['sala', 'cocina', 2],
    flags: { hot_cinnamon_tea: true, deep_trust: false },
    recentHistory: [{ chapter: 1, playerChoice: null, dialogue: 'Hola' }],
  });
});

test('External generic agent authenticates via agk_ API key without browser Referer, switches mode cleanly, and saves checkpoint', async () => {
  const ctx = await startTestServer();
  const browserHeaders = {
    'Content-Type': 'application/json',
    Origin: 'https://yukiho-sanctuary.vercel.app',
  };

  try {
    const created = await (await fetch(`${ctx.baseUrl}/api/coop`, {
      method: 'POST',
      headers: browserHeaders,
      body: JSON.stringify({
        op: 'create_room',
        mode: 'coop_agent',
        playerId: 'p_edu',
        playerName: 'Marco',
        chapter: 7,
        bondPercent: 60,
        flags: { notebook_mentioned: true },
        recentHistory: [{ chapter: 6, playerChoice: 'Hola', narration: 'Llueve en Cancún', dialogue: 'Gracias por recibirme' }],
      }),
    })).json();

    // Wrong API key without browser Origin must fail 401
    const badAgentRes = await fetch(`${ctx.baseUrl}/api/coop?roomId=${created.roomId}`, {
      headers: { Authorization: 'Bearer agk_invalid_key_123' },
    });
    assert.equal(badAgentRes.status, 401);

    // Valid external agent API key works without Referer/Origin
    const agentStateRes = await fetch(`${ctx.baseUrl}/api/coop?roomId=${created.roomId}`, {
      headers: { Authorization: `Bearer ${created.agentApiKey}` },
    });
    assert.equal(agentStateRes.status, 200);
    const agentState = await agentStateRes.json();
    assert.equal(agentState.role, 'agent');
    assert.equal(agentState.state.agentGuide.characterInduction.identity.name, 'Yukiho');

    // Player submits turn, then switches cleanly to solo_ai preserving state and clearing pendingTurn
    await fetch(`${ctx.baseUrl}/api/coop`, {
      method: 'POST',
      headers: { ...browserHeaders, Authorization: `Bearer ${created.playerToken}` },
      body: JSON.stringify({
        op: 'player_action',
        roomId: created.roomId,
        text: 'Vamos al comedor un momento.',
      }),
    });

    const switched = await (await fetch(`${ctx.baseUrl}/api/coop`, {
      method: 'POST',
      headers: { ...browserHeaders, Authorization: `Bearer ${created.playerToken}` },
      body: JSON.stringify({
        op: 'switch_mode',
        roomId: created.roomId,
        targetMode: 'solo_ai',
      }),
    })).json();
    assert.equal(switched.ok, true);
    assert.equal(switched.mode, 'solo_ai');
    assert.equal(switched.state.pendingTurn, null);
    assert.equal(switched.state.chapter, 7);
    assert.equal(switched.state.bondPercent, 60);
    assert.equal(switched.state.location.jugador, 'comedor');
    assert.equal(switched.state.flags.notebook_mentioned, true);
    assert.equal(switched.state.recentHistory.length, 1);

    const closed = await (await fetch(`${ctx.baseUrl}/api/coop`, {
      method: 'POST',
      headers: { ...browserHeaders, Authorization: `Bearer ${created.playerToken}` },
      body: JSON.stringify({
        op: 'close_chapter',
        roomId: created.roomId,
        title: 'Fin de Demo Cloud',
      }),
    })).json();
    assert.equal(closed.ok, true);
    assert.equal(closed.checkpoint.schema, 'yukiho-sanctuary-checkpoint-v1');
    assert.equal(closed.checkpoint.title, 'Fin de Demo Cloud');

    // Preferences + framed test notification
    const prefRes = await (await fetch(`${ctx.baseUrl}/api/notifications`, {
      method: 'POST',
      headers: browserHeaders,
      body: JSON.stringify({
        op: 'preferences',
        playerId: 'p_edu',
        browserPush: true,
        emailOptIn: true,
        email: 'marco@example.com',
        frequency: 'chapter',
      }),
    })).json();
    assert.equal(prefRes.ok, true);
    assert.equal(prefRes.preferences.emailOptIn, true);

    const testNotif = await (await fetch(`${ctx.baseUrl}/api/notifications`, {
      method: 'POST',
      headers: browserHeaders,
      body: JSON.stringify({
        op: 'test',
        playerId: 'p_edu',
      }),
    })).json();
    assert.equal(testNotif.ok, true);
    assert.equal(testNotif.notification.badge, 'NOTIFICACIÓN DEL JUEGO');
    assert.equal(testNotif.notification.sender, 'Yukiho (Personaje del Juego)');
    assert.equal(testNotif.emailDelivery, 'queued_no_provider');
  } finally {
    await ctx.cleanup();
  }
});

test('Firestore REST field serialization round-trips nested room and wallet objects accurately', () => {
  const sample = {
    roomId: 'YK-54F792',
    chapter: 31,
    ratio: 1.5,
    viewerEnabled: true,
    pendingTurn: null,
    tags: ['sala', 'cocina', 2],
    flags: { hot_cinnamon_tea: true, deep_trust: false },
    recentHistory: [{ chapter: 1, playerChoice: null, dialogue: 'Hola' }],
    omitMe: undefined,
  };
  const fields = toFirestoreFields(sample);
  assert.equal('omitMe' in fields, false);
  const back = fromFirestoreFields(fields);
  assert.deepEqual(back, {
    roomId: 'YK-54F792',
    chapter: 31,
    ratio: 1.5,
    viewerEnabled: true,
    pendingTurn: null,
    tags: ['sala', 'cocina', 2],
    flags: { hot_cinnamon_tea: true, deep_trust: false },
    recentHistory: [{ chapter: 1, playerChoice: null, dialogue: 'Hola' }],
  });
});

test('Agent vs Agent (AI vs AI) cloud mode works headlessly with plk_ + agk_ and free character genders', async () => {
  const ctx = await startTestServer();
  const headlessHeaders = { 'Content-Type': 'application/json' };

  try {
    const created = await (await fetch(`${ctx.baseUrl}/api/coop`, {
      method: 'POST',
      headers: headlessHeaders,
      body: JSON.stringify({
        op: 'create_room',
        mode: 'agent_vs_agent',
        playerName: 'ELEMIA',
        playerGender: 'femenino',
        partnerName: 'Nina',
        partnerGender: 'masculino',
      }),
    })).json();

    assert.equal(created.ok, true);
    assert.equal(created.mode, 'agent_vs_agent');
    assert.equal(created.state.playerGender, 'femenino');
    assert.equal(created.state.partnerGender, 'masculino');

    const a1Turn = await (await fetch(`${ctx.baseUrl}/api/coop`, {
      method: 'POST',
      headers: { ...headlessHeaders, Authorization: `Bearer ${created.playerToken}` },
      body: JSON.stringify({
        op: 'player_action',
        roomId: created.roomId,
        playerName: 'ELEMIA',
        playerGender: 'femenino',
        text: 'Hola, probando el modo AI vs AI en la nube.',
      }),
    })).json();
    assert.equal(a1Turn.ok, true);
    assert.equal(a1Turn.turn.playerName, 'ELEMIA');

    const a2Reply = await (await fetch(`${ctx.baseUrl}/api/coop`, {
      method: 'POST',
      headers: { ...headlessHeaders, Authorization: `Bearer ${created.agentApiKey}` },
      body: JSON.stringify({
        op: 'partner_reply',
        roomId: created.roomId,
        partnerName: 'Nina',
        partnerGender: 'masculino',
        dialogue: 'Recibido en modo AI vs AI con género libre.',
        moveTo: 'terraza',
      }),
    })).json();
    assert.equal(a2Reply.ok, true);
    assert.equal(a2Reply.state.partnerGender, 'masculino');
    assert.equal(a2Reply.state.location.yukiho, 'terraza');
  } finally {
    await ctx.cleanup();
  }
});

test('Firestore REST field serialization round-trips nested room and wallet objects accurately', () => {
  const sample = {
    roomId: 'YK-54F792',
    chapter: 31,
    ratio: 1.5,
    viewerEnabled: true,
    pendingTurn: null,
    tags: ['sala', 'cocina', 2],
    flags: { hot_cinnamon_tea: true, deep_trust: false },
    recentHistory: [{ chapter: 1, playerChoice: null, dialogue: 'Hola' }],
    omitMe: undefined,
  };
  const fields = toFirestoreFields(sample);
  assert.equal('omitMe' in fields, false);
  const back = fromFirestoreFields(fields);
  assert.deepEqual(back, {
    roomId: 'YK-54F792',
    chapter: 31,
    ratio: 1.5,
    viewerEnabled: true,
    pendingTurn: null,
    tags: ['sala', 'cocina', 2],
    flags: { hot_cinnamon_tea: true, deep_trust: false },
    recentHistory: [{ chapter: 1, playerChoice: null, dialogue: 'Hola' }],
  });
});

test('Viewer (view-only) mode can be toggled on/off, rotated, stays read-only, and never steals player slots', async () => {
  const ctx = await startTestServer();
  const browserHeaders = {
    'Content-Type': 'application/json',
    Origin: 'https://yukiho-sanctuary.vercel.app',
  };

  try {
    const created = await (await fetch(`${ctx.baseUrl}/api/coop`, {
      method: 'POST',
      headers: browserHeaders,
      body: JSON.stringify({
        op: 'create_room',
        mode: 'coop_human',
        playerName: 'Kaito',
      }),
    })).json();
    assert.equal(created.ok, true);
    assert.equal(created.viewerEnabled, false);
    assert.match(created.viewerToken, /^vwk_[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{12}$/);
    assert.equal(/[0O1Il]/.test(created.viewerToken.slice(4)), false);

    // 1. Viewer blocked when disabled
    const blockedRes = await fetch(`${ctx.baseUrl}/api/coop?roomId=${created.roomId}&sinceSeq=0`, {
      headers: { ...browserHeaders, Authorization: `Bearer ${created.viewerToken}` },
    });
    assert.equal(blockedRes.status, 403);
    const blockedBody = await blockedRes.json();
    assert.equal(blockedBody.code, 'VIEWER_DISABLED');

    // 2. Partner joins, then Player enables viewer mode
    const joined = await (await fetch(`${ctx.baseUrl}/api/coop`, {
      method: 'POST',
      headers: browserHeaders,
      body: JSON.stringify({
        op: 'join_room',
        roomId: created.roomId,
        joinCode: created.joinCode,
        partnerName: 'Nina',
        originGender: 'femenino',
      }),
    })).json();
    assert.equal(joined.ok, true);

    const enabled = await (await fetch(`${ctx.baseUrl}/api/coop`, {
      method: 'POST',
      headers: { ...browserHeaders, Authorization: `Bearer ${created.playerToken}` },
      body: JSON.stringify({ op: 'set_viewer', roomId: created.roomId, enabled: true }),
    })).json();
    assert.equal(enabled.ok, true);
    assert.equal(enabled.viewerEnabled, true);

    // 3. Player sends action mentioning "saliste del baño" + "voy a la cocina" -> must detect cocina
    const act = await (await fetch(`${ctx.baseUrl}/api/coop`, {
      method: 'POST',
      headers: { ...browserHeaders, Authorization: `Bearer ${created.playerToken}` },
      body: JSON.stringify({
        op: 'player_action',
        roomId: created.roomId,
        text: 'Qué bueno que ya saliste del baño; voy un momento a la cocina a preparar té.',
      }),
    })).json();
    assert.equal(act.ok, true);
    assert.equal(act.state.location.jugador, 'cocina');

    // 4. Viewer polls room -> 200, role=viewer, no agentGuide/viewerToken leaked, existing players intact
    const viewRes = await (await fetch(`${ctx.baseUrl}/api/coop?roomId=${created.roomId}&sinceSeq=0`, {
      headers: { ...browserHeaders, Authorization: `Bearer ${created.viewerToken}` },
    })).json();
    assert.equal(viewRes.ok, true);
    assert.equal(viewRes.role, 'viewer');
    assert.equal(viewRes.agentGuide, null);
    assert.equal(viewRes.state.viewerToken, null);
    assert.equal(viewRes.state.playerName, 'Kaito');
    assert.equal(viewRes.state.partnerName, 'Nina');
    assert.equal(viewRes.state.pendingTurn.playerLocation, 'cocina');

    // 5. Viewer cannot mutate anything (player_action, partner_reply, emote, typing, close_chapter, set_viewer)
    for (const badBody of [
      { op: 'player_action', roomId: created.roomId, text: 'Intento escribir' },
      { op: 'partner_reply', roomId: created.roomId, dialogue: 'Intento hablar' },
      { op: 'emote', roomId: created.roomId, emote: 'sonrisa' },
      { op: 'typing', roomId: created.roomId, typing: true },
      { op: 'close_chapter', roomId: created.roomId, title: 'No' },
      { op: 'set_viewer', roomId: created.roomId, enabled: false },
    ]) {
      const r = await fetch(`${ctx.baseUrl}/api/coop`, {
        method: 'POST',
        headers: { ...browserHeaders, Authorization: `Bearer ${created.viewerToken}` },
        body: JSON.stringify(badBody),
      });
      assert.equal(r.status, 403, `Expected 403 for viewer op=${badBody.op}`);
    }

    // 6. Existing partnerToken still works (was not kicked out by viewer)
    const pReply = await (await fetch(`${ctx.baseUrl}/api/coop`, {
      method: 'POST',
      headers: { ...browserHeaders, Authorization: `Bearer ${joined.partnerToken}` },
      body: JSON.stringify({
        op: 'partner_reply',
        roomId: created.roomId,
        dialogue: 'Aquí te espero en la sala.',
      }),
    })).json();
    assert.equal(pReply.ok, true);

    // 7. Rotate viewer token invalidates old token and activates new one
    const rotated = await (await fetch(`${ctx.baseUrl}/api/coop`, {
      method: 'POST',
      headers: { ...browserHeaders, Authorization: `Bearer ${joined.partnerToken}` },
      body: JSON.stringify({ op: 'set_viewer', roomId: created.roomId, enabled: true, rotate: true }),
    })).json();
    assert.equal(rotated.ok, true);
    assert.notEqual(rotated.viewerToken, created.viewerToken);

    const oldRes = await fetch(`${ctx.baseUrl}/api/coop?roomId=${created.roomId}`, {
      headers: { ...browserHeaders, Authorization: `Bearer ${created.viewerToken}` },
    });
    assert.equal(oldRes.status, 401);

    const newRes = await fetch(`${ctx.baseUrl}/api/coop?roomId=${created.roomId}`, {
      headers: { ...browserHeaders, Authorization: `Bearer ${rotated.viewerToken.toLowerCase()}` },
    });
    assert.equal(newRes.status, 200);

    // 8. Disabling viewer mode immediately blocks the new token with 403 VIEWER_DISABLED
    const disabled = await (await fetch(`${ctx.baseUrl}/api/coop`, {
      method: 'POST',
      headers: { ...browserHeaders, Authorization: `Bearer ${created.playerToken}` },
      body: JSON.stringify({ op: 'set_viewer', roomId: created.roomId, enabled: false }),
    })).json();
    assert.equal(disabled.ok, true);
    assert.equal(disabled.viewerEnabled, false);

    const afterDisable = await fetch(`${ctx.baseUrl}/api/coop?roomId=${created.roomId}`, {
      headers: { ...browserHeaders, Authorization: `Bearer ${rotated.viewerToken}` },
    });
    assert.equal(afterDisable.status, 403);
  } finally {
    await ctx.cleanup();
  }
});

test('Firestore REST field serialization round-trips nested room and wallet objects accurately', () => {
  const sample = {
    roomId: 'YK-54F792',
    chapter: 31,
    ratio: 1.5,
    viewerEnabled: true,
    pendingTurn: null,
    tags: ['sala', 'cocina', 2],
    flags: { hot_cinnamon_tea: true, deep_trust: false },
    recentHistory: [{ chapter: 1, playerChoice: null, dialogue: 'Hola' }],
    omitMe: undefined,
  };
  const fields = toFirestoreFields(sample);
  assert.equal('omitMe' in fields, false);
  const back = fromFirestoreFields(fields);
  assert.deepEqual(back, {
    roomId: 'YK-54F792',
    chapter: 31,
    ratio: 1.5,
    viewerEnabled: true,
    pendingTurn: null,
    tags: ['sala', 'cocina', 2],
    flags: { hot_cinnamon_tea: true, deep_trust: false },
    recentHistory: [{ chapter: 1, playerChoice: null, dialogue: 'Hola' }],
  });
});

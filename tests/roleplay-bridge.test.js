'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { createRoleplayBridge, RolePolicyError } = require('../lib/roleplay-bridge.js');
const { createResponseTimeLogger } = require('../lib/response-time-logger.js');
const { createDevServer } = require('../scripts/dev-server.js');

test('createRoleplayBridge enforces narrative isolation, bounds, and turn lifecycle', () => {
  const bridge = createRoleplayBridge();

  const synced = bridge.syncFromBrowser({
    active: true,
    playerName: 'djklmr',
    chapter: 3,
    bondPercent: 45,
    statusText: 'Preparando té',
    location: { yukiho: 'Cocina', jugador: 'Sala' },
    privateAlbums: ['secret-album'],
    customMods: [{ src: 'secret.png' }],
    amrBalance: 9999,
  });

  assert.equal(synced.state.active, true);
  assert.equal(synced.state.playerName, 'djklmr');
  assert.deepEqual(synced.state.location, { yukiho: 'cocina', jugador: 'sala' });
  assert.equal('privateAlbums' in synced.state, false);
  assert.equal('customMods' in synced.state, false);
  assert.equal('amrBalance' in synced.state, false);

  const pMove = bridge.submitPlayerMove({ to: 'cocina' });
  assert.equal(pMove.location.jugador, 'cocina');
  assert.equal(pMove.event.type, 'player_move');

  const pAct = bridge.submitPlayerAction({ text: 'Te traje una taza de té caliente.' });
  assert.ok(pAct.turn.turnId.startsWith('turn_'));
  assert.equal(bridge.getState().state.pendingTurn.turnId, pAct.turn.turnId);

  const yMove = bridge.submitYukihoMove({ to: 'terraza', status_text: 'Mirando la lluvia' });
  assert.equal(yMove.location.yukiho, 'terraza');

  const ySay = bridge.submitYukihoSay({
    dialogue: 'Gracias por el té, la lluvia se ve hermosa desde aquí.',
    narration: 'Yukiho camina hasta el barandal de la terraza con la taza tibia.',
    bond_change: 99,
    options: ['Acompañarla en la terraza.', 'Sentarnos en la sala.'],
  });

  assert.equal(ySay.resolvedTurnId, pAct.turn.turnId);
  assert.equal(ySay.event.scene.bond_change, 20);
  const after = bridge.getState().state;
  assert.equal(after.pendingTurn, null);
  assert.equal(after.bondPercent, 65);
  assert.equal(after.chapter, 4);
  assert.equal(after.location.yukiho, 'terraza');
});

test('dev-server HTTP /api/roleplay/* round-trip and /private-albums isolation', async () => {
  const notifiedTurns = [];
  const server = createDevServer({
    onPlayerAction: (res) => notifiedTurns.push(res.turn),
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const syncRes = await fetch(`${baseUrl}/api/roleplay/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ active: true, playerName: 'djklmr', location: { yukiho: 'sala', jugador: 'sala' } }),
    });
    assert.equal(syncRes.status, 200);

    const actRes = await fetch(`${baseUrl}/api/roleplay/player-action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Vamos a la cocina a preparar té.' }),
    });
    const actData = await actRes.json();
    assert.equal(actRes.status, 200);
    assert.ok(actData.turn.turnId);
    assert.equal(notifiedTurns.length, 1);
    assert.equal(notifiedTurns[0].turnId, actData.turn.turnId);
    assert.equal(notifiedTurns[0].playerText, 'Vamos a la cocina a preparar té.');
    const cursorBeforeYukiho = actData.lastSeq;

    const moveRes = await fetch(`${baseUrl}/api/roleplay/yukiho-move`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ to: 'cocina', status_text: 'En la cocina contigo' }),
    });
    assert.equal(moveRes.status, 200);

    const sayRes = await fetch(`${baseUrl}/api/roleplay/yukiho-say`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        dialogue: '¡Vamos! Aquí pongo a calentar el agua para el té.',
        narration: 'Yukiho entra a la cocina y enciende la estufa suavemente.',
        bond_change: 8,
        to: 'cocina',
      }),
    });
    const sayData = await sayRes.json();
    assert.equal(sayRes.status, 200);
    assert.equal(sayData.resolvedTurnId, actData.turn.turnId);

    const pollRes = await fetch(`${baseUrl}/api/roleplay/state?since=${cursorBeforeYukiho}`);
    const pollData = await pollRes.json();
    assert.equal(pollRes.status, 200);
    assert.deepEqual(pollData.events.map((e) => e.type), ['presence', 'yukiho_move', 'yukiho_say']);
    assert.equal(pollData.state.pendingTurn, null);
    assert.equal(pollData.state.location.yukiho, 'cocina');

    const privRes = await fetch(`${baseUrl}/private-albums/memorias_santuario/1.jpg`);
    assert.equal(privRes.status, 403);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('presence detector and co-op timer only tick while both player and Nina are online', () => {
  let fakeNow = 1_700_000_000_000;
  const bridge = createRoleplayBridge({
    now: () => fakeNow,
    playerTtlMs: 15_000,
    agentTtlMs: 90_000,
  });

  // 1. Only player online -> timer stays at 0
  let s = bridge.getState(0, 'player');
  assert.equal(s.presence.playerOnline, true);
  assert.equal(s.presence.agentOnline, false);
  assert.equal(s.presence.bothOnline, false);
  assert.equal(s.presence.coplaySeconds, 0);

  fakeNow += 10_000;
  s = bridge.getState(0, 'player');
  assert.equal(s.presence.coplaySeconds, 0);

  // 2. Nina connects -> bothOnline flips true
  s = bridge.getState(0, 'agent');
  assert.equal(s.presence.bothOnline, true);
  assert.equal(s.presence.status, 'both_online');

  // 3. Advance 12s while both remain active
  fakeNow += 6_000;
  bridge.getState(0, 'player');
  fakeNow += 6_000;
  s = bridge.getState(0, 'player');
  assert.equal(s.presence.coplaySeconds, 12);

  // 4. Advance past agent TTL (90s) -> stops counting at expiry window, pauses cleanly
  fakeNow += 120_000;
  s = bridge.getState(0, 'player');
  assert.equal(s.presence.agentOnline, false);
  assert.equal(s.presence.bothOnline, false);
  const pausedSeconds = s.presence.coplaySeconds;
  assert.ok(pausedSeconds >= 12 && pausedSeconds <= 102);

  // 5. Player keeps waiting offline -> timer stays frozen
  fakeNow += 30_000;
  s = bridge.getState(0, 'player');
  assert.equal(s.presence.coplaySeconds, pausedSeconds);

  // 6. Nina returns -> resumes from pausedSeconds
  const back = bridge.submitYukihoMove({ to: 'cocina' });
  assert.equal(back.presence.bothOnline, true);
  assert.equal(back.presence.coplaySeconds, pausedSeconds);
});

test('enforces strict origin-gender role binding (Player One = masculino, Yukiho = femenino)', async () => {
  const bridge = createRoleplayBridge();

  // 1. Canonical feminine agent (ELEMIA) binds cleanly to Yukiho
  const elemiaBind = bridge.bindRole({ slot: 'yukiho', profileId: 'elemia', displayName: 'ELEMIA' });
  assert.equal(elemiaBind.ok, true);
  assert.equal(elemiaBind.role.originGender, 'femenino');
  assert.equal(elemiaBind.role.profileId, 'elemia');

  // 2. Feminine profile cannot control Player One
  assert.throws(
    () => bridge.bindRole({ slot: 'player_one', profileId: 'nina' }),
    (err) => err instanceof RolePolicyError && err.code === 'ROLE_GENDER_MISMATCH' && err.statusCode === 403
  );

  // 3. Masculine agent cannot control Yukiho
  assert.throws(
    () => bridge.bindRole({ slot: 'yukiho', profileId: 'codex' }),
    (err) => err instanceof RolePolicyError && err.code === 'ROLE_GENDER_MISMATCH' && err.statusCode === 403
  );

  // 4. Spoofing canonical origin gender is blocked
  assert.throws(
    () => bridge.bindRole({ slot: 'yukiho', profileId: 'codex', originGender: 'femenino' }),
    (err) => err instanceof RolePolicyError && err.code === 'ORIGIN_GENDER_IMMUTABLE' && err.statusCode === 403
  );
  assert.throws(
    () => bridge.bindRole({ slot: 'player_one', profileId: 'nina', originGender: 'masculino' }),
    (err) => err instanceof RolePolicyError && err.code === 'ORIGIN_GENDER_IMMUTABLE' && err.statusCode === 403
  );

  // 5. Unknown profile must declare originGender
  assert.throws(
    () => bridge.bindRole({ slot: 'yukiho', profileId: 'sofia' }),
    (err) => err instanceof RolePolicyError && err.code === 'ORIGIN_GENDER_REQUIRED' && err.statusCode === 403
  );

  // 6. Custom feminine profile binds to Yukiho and cannot switch gender to claim Player One
  const sofiaBind = bridge.bindRole({ slot: 'yukiho', profileId: 'sofia', displayName: 'Sofía', originGender: 'femenino' });
  assert.equal(sofiaBind.role.originGender, 'femenino');
  assert.throws(
    () => bridge.bindRole({ slot: 'player_one', profileId: 'sofia', originGender: 'masculino' }),
    (err) => err instanceof RolePolicyError && err.code === 'ORIGIN_GENDER_IMMUTABLE' && err.statusCode === 403
  );

  // 7. HTTP endpoints enforce 403 and support /api/roleplay/bind-role
  const server = createDevServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const badYukiho = await fetch(`${baseUrl}/api/roleplay/yukiho-say`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actor: 'Codex', dialogue: 'Hola' }),
    });
    const badYukihoData = await badYukiho.json();
    assert.equal(badYukiho.status, 403);
    assert.equal(badYukihoData.code, 'ROLE_GENDER_MISMATCH');

    const badPlayer = await fetch(`${baseUrl}/api/roleplay/player-action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playerName: 'Nina', text: 'Hola' }),
    });
    const badPlayerData = await badPlayer.json();
    assert.equal(badPlayer.status, 403);
    assert.equal(badPlayerData.code, 'ROLE_GENDER_MISMATCH');

    const okBind = await fetch(`${baseUrl}/api/roleplay/bind-role`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slot: 'player_one',
        profileId: 'arkaios_admin_2026',
        displayName: 'arkaios2026',
        originGender: 'masculino',
        kind: 'human',
      }),
    });
    const okBindData = await okBind.json();
    assert.equal(okBind.status, 200);
    assert.equal(okBindData.ok, true);
    assert.equal(okBindData.role.originGender, 'masculino');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('records player and Nina response times to .log file and /api/roleplay/metrics', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arkaios-rp-log-'));
  const logFile = path.join(tmpDir, 'response-times.log');
  let fakeNow = Date.parse('2026-12-02T04:00:00.000Z');
  const logger = createResponseTimeLogger({ logFile, now: () => fakeNow });
  const bridge = createRoleplayBridge({ now: () => fakeNow, responseLogger: logger });
  const server = createDevServer({ bridge });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. First player turn (initial baseline, responseMs = null)
    const p1 = bridge.submitPlayerAction({ playerName: 'arkaios2026', text: 'Hola Yukiho, ¿cómo sigues?' });
    assert.ok(p1.turn.turnId);

    // 2. Nina responds 42 seconds later
    fakeNow += 42000;
    const n1 = bridge.submitYukihoSay({ actor: 'Nina', dialogue: 'Mucho mejor gracias al té tibio.' });
    assert.equal(n1.resolvedTurnId, p1.turn.turnId);

    // 3. Player replies 18 seconds after Nina
    fakeNow += 18000;
    bridge.submitPlayerAction({ playerName: 'arkaios2026', text: 'Me alegra mucho escucharlo.' });

    // 4. Nina replies 1m 15s (75s) later
    fakeNow += 75000;
    bridge.submitYukihoSay({ actor: 'Nina', dialogue: 'Aquí contigo me siento tranquila.' });

    const res = await fetch(`${baseUrl}/api/roleplay/metrics`);
    assert.equal(res.status, 200);
    const metrics = await res.json();
    assert.equal(metrics.ok, true);
    assert.equal(metrics.nina.turns, 2);
    assert.equal(metrics.nina.measuredTurns, 2);
    assert.equal(metrics.nina.minResponseMs, 42000);
    assert.equal(metrics.nina.maxResponseMs, 75000);
    assert.equal(metrics.nina.avgResponseMs, 58500);
    assert.equal(metrics.player.turns, 2);
    assert.equal(metrics.player.measuredTurns, 1);
    assert.equal(metrics.player.lastResponseMs, 18000);
    assert.equal(metrics.player.lastResponseHuman, '18s');

    const logContent = fs.readFileSync(logFile, 'utf8');
    assert.match(logContent, /ARKAIOS Roleplay Response-Time History/);
    assert.match(logContent, /NINA \| Nina \| .* \| 42000ms \| 42s/);
    assert.match(logContent, /PLAYER \| arkaios2026 \| .* \| 18000ms \| 18s/);
    assert.match(logContent, /NINA \| Nina \| .* \| 75000ms \| 1m 15s/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('provides narrator agentGuide with room actions and contextual replyOptions for Nina', async () => {
  const bridge = createRoleplayBridge();
  bridge.submitPlayerAction({
    playerName: 'arkaios2026',
    text: 'Voy al comedor a preparar la cena, ¿vienes conmigo?',
  });

  const st = bridge.getState(0, 'agent');
  assert.ok(st.agentGuide);
  assert.ok(st.agentGuide.characterInduction);
  assert.ok(st.state.agentGuide);
  assert.ok(st.state.agentGuide.characterInduction);
  assert.equal(st.state.agentGuide.characterInduction.identity.name, 'Yukiho');
  assert.equal(st.agentGuide.characterInduction.identity.name, 'Yukiho');
  assert.ok(st.agentGuide.characterInduction.coreMemory);
  assert.ok(st.agentGuide.characterInduction.secret);
  assert.ok(st.agentGuide.characterInduction.roleSplit.playerTwo);
  assert.equal(st.agentGuide.currentRoom.id, 'sala');
  assert.equal(st.agentGuide.playerLocation.id, 'comedor');
  assert.equal(st.agentGuide.playerLocation.sameRoom, false);
  assert.equal(st.agentGuide.situation.needsReply, true);
  assert.match(st.agentGuide.narratorSummary, /Sala/);
  assert.match(st.agentGuide.narratorSummary, /Comedor/);
  assert.ok(Array.isArray(st.agentGuide.replyOptions));
  assert.ok(st.agentGuide.replyOptions.length >= 3);
  assert.ok(st.agentGuide.replyOptions.some((o) => o.suggestedTo === 'comedor'));

  const moved = bridge.submitYukihoMove({ actor: 'Nina', to: 'comedor', status_text: 'En el comedor' });
  assert.equal(moved.agentGuide.currentRoom.id, 'comedor');
  assert.equal(moved.agentGuide.playerLocation.sameRoom, true);
  assert.ok(moved.agentGuide.currentRoom.actionsHere.some((a) => /desayunar|comer|cenar/i.test(a)));

  const server = createDevServer({ bridge });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/roleplay/agent-guide`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.agentGuide.currentRoom.id, 'comedor');
    assert.ok(data.agentGuide.currentRoom.props.includes('mesa de comedor'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('auto-moves player sprite when player-action text expresses room movement (including comedor) and ignores negations', () => {
  const bridge = createRoleplayBridge();

  const a1 = bridge.submitPlayerAction({ playerName: 'arkaios2026', text: 'Voy a la cocina por té tibio.' });
  assert.equal(a1.movedTo, 'cocina');
  assert.equal(a1.location.jugador, 'cocina');

  bridge.submitYukihoSay({ actor: 'Nina', dialogue: 'Aquí te espero.' });

  const a2 = bridge.submitPlayerAction({ playerName: 'arkaios2026', text: 'Vamos al comedor a cenar juntos.' });
  assert.equal(a2.movedTo, 'comedor');
  assert.equal(a2.location.jugador, 'comedor');

  bridge.submitYukihoSay({ actor: 'Nina', dialogue: 'Qué rico huele la cena.' });

  const a3 = bridge.submitPlayerAction({ playerName: 'arkaios2026', text: 'Mejor no vayas a la terraza todavía, quédate aquí.' });
  assert.equal(a3.movedTo, null);
  assert.equal(a3.location.jugador, 'comedor');
});

test('generates story-reactive narrator options when player steps into bedroom to take a phone call', () => {
  const bridge = createRoleplayBridge();
  const res = bridge.submitPlayerAction({
    playerName: 'arkaios2026',
    text: 'Perdona está sonando mi celular procederé a mi cuarto a contestar me das un minuto porfa',
  });

  assert.equal(res.movedTo, 'recamara');
  assert.equal(res.location.jugador, 'recamara');
  assert.equal(res.location.yukiho, 'sala');

  const st = bridge.getState(0, 'agent');
  assert.equal(st.agentGuide.storyBeat, 'player_stepped_away_call');
  assert.match(st.agentGuide.narratorCue, /Recámara/);
  assert.match(st.agentGuide.narratorCue, /llamada/);

  const optionIds = st.agentGuide.replyOptions.map((o) => o.id);
  assert.deepEqual(optionIds, [
    'explorar_cuarto',
    'mirar_ventana',
    'acercarse_a_escuchar',
    'respetar_y_preparar',
  ]);
});

test('tracks bidirectional WhatsApp-style typing indicator and read receipts (chatStatus)', async () => {
  let fakeNow = Date.parse('2026-12-02T05:30:00.000Z');
  const bridge = createRoleplayBridge({ now: () => fakeNow, typingTtlMs: 6000 });
  const server = createDevServer({ bridge });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Player starts typing -> Nina sees playerTyping=true & narrator cue
    const typingRes = await fetch(`${baseUrl}/api/roleplay/typing`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'player', typing: true, draftLength: 24 }),
    });
    assert.equal(typingRes.status, 200);
    const typingData = await typingRes.json();
    assert.equal(typingData.chatStatus.playerTyping, true);
    assert.equal(typingData.chatStatus.playerTypingLength, 24);
    assert.match(typingData.chatStatus.playerStatusForAgent, /escribiendo/);

    const ninaGuideWhileTyping = await (await fetch(`${baseUrl}/api/roleplay/agent-guide`)).json();
    assert.equal(ninaGuideWhileTyping.agentGuide.playerActivity.typing, true);
    assert.match(ninaGuideWhileTyping.agentGuide.narratorSummary, /está escribiendo/);

    // 2. Typing TTL expires if idle beyond 6s
    fakeNow += 7000;
    const afterTtl = await (await fetch(`${baseUrl}/api/roleplay/agent-guide`)).json();
    assert.equal(afterTtl.chatStatus.playerTyping, false);

    // 3. Player sends a turn -> receipt starts as delivered, then Nina polling /state?role=agent marks it seen
    await fetch(`${baseUrl}/api/roleplay/typing`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'player', typing: true, draftLength: 10 }),
    });
    const pTurn = await (await fetch(`${baseUrl}/api/roleplay/player-action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playerName: 'arkaios2026', text: '¿Sigues despierta?' }),
    })).json();
    assert.equal(pTurn.ok, true);

    const beforeNinaPolls = await (await fetch(`${baseUrl}/api/roleplay/state?role=player&since=0`)).json();
    assert.equal(beforeNinaPolls.chatStatus.playerTyping, false);
    assert.equal(beforeNinaPolls.chatStatus.playerMessageReceipt, 'delivered');

    await fetch(`${baseUrl}/api/roleplay/state?role=agent&since=0`);
    const afterNinaPolls = await (await fetch(`${baseUrl}/api/roleplay/state?role=player&since=0`)).json();
    assert.equal(afterNinaPolls.chatStatus.playerMessageReceipt, 'seen');
    assert.match(afterNinaPolls.chatStatus.agentStatusForPlayer, /✓✓ Nina ya leyó/);

    // 4. Nina responds -> ninaMessageReceipt starts as delivered until player sends readSeq / markRead
    await fetch(`${baseUrl}/api/roleplay/yukiho-say`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actor: 'Nina', dialogue: 'Sí, aquí sigo contigo.' }),
    });
    const deliveredToPlayer = await (await fetch(`${baseUrl}/api/roleplay/agent-guide`)).json();
    assert.equal(deliveredToPlayer.chatStatus.ninaMessageReceipt, 'delivered');

    await fetch(`${baseUrl}/api/roleplay/state?role=player&since=0&readSeq=${deliveredToPlayer.lastSeq}`);
    const seenByPlayer = await (await fetch(`${baseUrl}/api/roleplay/agent-guide`)).json();
    assert.equal(seenByPlayer.chatStatus.ninaMessageReceipt, 'seen');
    assert.match(seenByPlayer.agentGuide.narratorSummary, /✓✓ Player One ya leyó/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('supports character action emotes (abrazo, beso, etc.) via /api/roleplay/emote and yukiho-say', async () => {
  const bridge = createRoleplayBridge();
  const server = createDevServer({ bridge });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const pEmote = await (await fetch(`${baseUrl}/api/roleplay/emote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        role: 'player',
        playerName: 'arkaios2026',
        emote: 'abrazo',
        label: 'Abrazo',
      }),
    })).json();
    assert.equal(pEmote.ok, true);
    assert.equal(pEmote.event.type, 'character_emote');
    assert.equal(pEmote.event.emote, 'abrazo');
    assert.equal(pEmote.event.originGender, 'masculino');

    // Origin gender enforcement still blocks wrong actor gender on emotes
    const badEmote = await fetch(`${baseUrl}/api/roleplay/emote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        role: 'yukiho',
        actor: 'Codex',
        emote: 'beso',
      }),
    });
    assert.equal(badEmote.status, 403);

    const sayWithEmote = await (await fetch(`${baseUrl}/api/roleplay/yukiho-say`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        actor: 'Nina',
        dialogue: 'Gracias por ese abrazo...',
        emote: 'abrazo',
      }),
    })).json();
    assert.equal(sayWithEmote.ok, true);
    assert.equal(sayWithEmote.event.scene.emote, 'abrazo');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('closes chapter cleanly via /api/roleplay/close-chapter, writes checkpoint file, and clears pendingTurn', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yukiho-cap-'));
  let notified = null;
  const bridge = createRoleplayBridge();
  const server = createDevServer({
    bridge,
    checkpointDir: tmpDir,
    onChapterClose: (payload) => {
      notified = payload;
    },
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const turnRes = await fetch(`${baseUrl}/api/roleplay/player-action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: 'Buenas noches Yukiho, descansa.',
        profileId: 'djklmr',
        originGender: 'masculino',
        playerLocation: 'sala',
      }),
    });
    assert.equal(turnRes.status, 200);

    const closeRes = await fetch(`${baseUrl}/api/roleplay/close-chapter`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Fin del Capítulo 1',
        summary: 'Yukiho duerme tranquila en la recámara.',
      }),
    });
    assert.equal(closeRes.status, 200);
    const closed = await closeRes.json();

    assert.equal(closed.ok, true);
    assert.equal(closed.chapter, 1);
    assert.equal(closed.title, 'Fin del Capítulo 1');
    assert.equal(closed.state.pendingTurn, null);
    assert.equal(closed.state.milestone, 'Fin del Capítulo 1');
    assert.ok(closed.savedFilename && closed.savedFilename.startsWith('checkpoint_cap1_'));
    assert.ok(closed.savedFile && fs.existsSync(closed.savedFile));

    const savedJson = JSON.parse(fs.readFileSync(closed.savedFile, 'utf8'));
    assert.equal(savedJson.schema, 'yukiho-sanctuary-checkpoint-v1');
    assert.equal(savedJson.title, 'Fin del Capítulo 1');
    assert.equal(savedJson.summary, 'Yukiho duerme tranquila en la recámara.');

    assert.ok(notified);
    assert.equal(notified.savedFilename, closed.savedFilename);

    const agentState = await (await fetch(`${baseUrl}/api/roleplay/state?role=agent`)).json();
    assert.equal(agentState.state.pendingTurn, null);
    assert.equal(agentState.state.agentGuide.characterInduction.identity.name, 'Yukiho');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('bridge loadCheckpoint restores chapter, bond, coplaySeconds, history and resists chapter-1 clobbering on syncFromBrowser', () => {
  const bridge = createRoleplayBridge();
  const cp = {
    schema: 'yukiho-sanctuary-checkpoint-v1',
    chapter: 31,
    bondPercent: 100,
    milestone: 'Fin del Capítulo 1 (Playtest)',
    statusText: 'Descansando en tu cuarto',
    location: { yukiho: 'recamara', jugador: 'sala' },
    flags: { hypothermia_halted: true, dry_clothes: true, hot_cinnamon_tea: true, deep_trust: true },
    presence: { coplaySeconds: 3675 },
    recentHistory: [
      { chapter: 30, playerChoice: 'Buenas noches', narration: 'Yukiho sonríe.', dialogue: 'Descansa.' },
    ],
  };

  const loaded = bridge.loadCheckpoint(cp);
  assert.equal(loaded.ok, true);
  assert.equal(loaded.chapter, 31);
  assert.equal(loaded.bondPercent, 100);
  assert.equal(loaded.coplaySeconds, 3675);
  assert.equal(loaded.state.location.yukiho, 'recamara');
  assert.equal(loaded.state.location.jugador, 'sala');
  assert.equal(loaded.state.recentHistory.length, 1);

  // Simulate fresh browser tab syncing chapter 1 — must NOT overwrite chapter 31
  const synced = bridge.syncFromBrowser({
    active: true,
    chapter: 1,
    bondPercent: 20,
    location: { yukiho: 'sala', jugador: 'sala' },
    recentHistory: [],
  });
  assert.equal(synced.state.chapter, 31);
  assert.equal(synced.state.bondPercent, 100);
  assert.equal(synced.state.location.yukiho, 'recamara');
  assert.equal(synced.state.recentHistory.length, 1);
  assert.equal(synced.presence.coplaySeconds, 3675);
});







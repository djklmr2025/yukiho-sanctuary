'use strict';

/**
 * Narrator & situation guide for agents (e.g. Nina controlling Yukiho).
 * Gives each agent room awareness, available actions per room, and 3-4
 * contextual reply/action options plus safe Spanish move-intent detection
 * for Player One's text turns.
 */

const ROOM_CATALOG = Object.freeze({
  sala: Object.freeze({
    id: 'sala',
    name: 'Sala',
    description: 'Estancia principal del departamento con sofá, mesa de centro y ventanal hacia la lluvia.',
    props: ['sofá', 'mesa de centro', 'ventanal'],
    actionsHere: [
      'Sentarse en el sofá junto a Player One a conversar con calma',
      'Compartir una taza de té caliente en la mesa de centro',
      'Mirar la lluvia caer tras el ventanal y sincerarse',
      'Recostarse a descansar o dormir en el sillón (emote:"dormir")',
    ],
    privacyNote: 'Espacio compartido de convivencia; ideal para diálogo cercano.',
  }),
  comedor: Object.freeze({
    id: 'comedor',
    name: 'Comedor',
    description: 'Área de comedor abierta junto a la sala, con mesa amplia, sillas y lámpara cálida para desayunar, comer o cenar.',
    props: ['mesa de comedor', 'sillas', 'lámpara de pie'],
    actionsHere: [
      'Sentarse frente a frente en la mesa para desayunar, comer o cenar juntos',
      'Servir bebidas o platillos tibios y platicar con calma',
      'Compartir una charla íntima bajo la luz de la lámpara antes de ir a descansar',
    ],
    privacyNote: 'Espacio compartido y acogedor; ideal para comidas, cenas y largas charlas.',
  }),
  cocina: Object.freeze({
    id: 'cocina',
    name: 'Cocina',
    description: 'Cocina cálida del departamento con estufa, refrigerador, tetera humeante y barra de madera.',
    props: ['estufa', 'refrigerador', 'tetera', 'barra'],
    actionsHere: [
      'Preparar té de canela o algo caliente para ambos',
      'Ayudar o acompañar mientras cocinan algo sencillo',
      'Servir tazas y regresar a la sala o conversar apoyados en la barra',
    ],
    privacyNote: 'Espacio cotidiano y seguro; propicia gestos de cuidado mutuo.',
  }),
  terraza: Object.freeze({
    id: 'terraza',
    name: 'Terraza',
    description: 'Balcón frontal con macetas de plantas, barandal y vista abierta al cielo nocturno de Cancún.',
    props: ['macetas', 'barandal', 'vista nocturna', 'brisa'],
    actionsHere: [
      'Asomarse al barandal a sentir la brisa fresca tras la lluvia',
      'Cuidar o admirar las plantas y conversar en voz baja',
      'Quedarse lado a lado mirando las luces y el cielo nocturno',
    ],
    privacyNote: 'Ambiente tranquilo y contemplativo; bueno para confesiones suaves.',
  }),
  recamara: Object.freeze({
    id: 'recamara',
    name: 'Recámara',
    description: 'Habitación tranquila con cama de sábanas suaves, buró con lámpara cálida y clóset con ropa seca.',
    props: ['cama', 'buró', 'lámpara cálida', 'clóset'],
    actionsHere: [
      'Descansar, sentarse en la orilla de la cama o arroparse con calma',
      'Acostarse a dormir en la cama (envía to:"recamara" y emote:"dormir" para que Yukiho aparezca acurrucada con 💤)',
      'Conversar bajo la luz cálida de la lámpara de buró',
      'Pasar al baño privado de la recámara o volver a la sala',
    ],
    privacyNote: 'Espacio íntimo y de descanso; mantener ritmo cuidadoso y respetuoso.',
  }),
  bano_tina: Object.freeze({
    id: 'bano_tina',
    name: 'Baño con tina',
    description: 'Baño amplio con tina, regadera, toallas limpias y espejo tibio por el vapor.',
    props: ['tina', 'regadera', 'toallas', 'espejo'],
    actionsHere: [
      'Darse un respiro, lavarse el rostro o secarse con toalla limpia',
      'Pedir o agradecer espacio mientras alguien se asea',
      'Volver a la sala cuando esté lista',
    ],
    privacyNote: 'Privacidad narrativa: priorizar respeto de puerta cerrada salvo invitación explícita.',
  }),
  bano_recamara: Object.freeze({
    id: 'bano_recamara',
    name: 'Baño privado',
    description: 'Baño completo conectado directamente a la recámara, con regadera, WC y lavabo.',
    props: ['lavabo', 'regadera', 'toallas', 'puerta a recámara'],
    actionsHere: [
      'Refrescarse con agua tibia y acomodarse la ropa o el cabello',
      'Regresar a la recámara para descansar o seguir platicando',
    ],
    privacyNote: 'Privacidad narrativa: espacio personal junto a la recámara.',
  }),
  azotehuela: Object.freeze({
    id: 'azotehuela',
    name: 'Azotehuela',
    description: 'Cuarto de servicio ventilado con lavadora, lavadero y tendedero para secar la ropa mojada.',
    props: ['lavadora', 'lavadero', 'tendedero'],
    actionsHere: [
      'Revisar o tender ropa húmeda después de la lluvia',
      'Doblar prendas secas o regresar a la cocina/sala',
    ],
    privacyNote: 'Espacio práctico de tareas del hogar.',
  }),
});

const MOVE_PATTERNS = [
  { room: 'bano_recamara', re: /\bba[ñn]o\s+(?:de\s+(?:la|tu|su)\s+rec[aá]mara|privado)\b/i },
  { room: 'bano_tina', re: /\b(?:bano_tina|ba[ñn]o\s+con\s+tina|tina|ba[ñn]era|regadera|ducha|ba[ñn]o)\b/i },
  { room: 'recamara', re: /\b(?:rec[aá]mara|habitaci[oó]n|dormitorio|(?:mi|tu|su|el|al)\s+cuarto)\b/i },
  { room: 'azotehuela', re: /\b(?:azotehuela|lavander[ií]a|lavadero)\b/i },
  { room: 'cocina', re: /\b(?:cocina)\b/i },
  { room: 'terraza', re: /\b(?:terraza|balc[oó]n)\b/i },
  { room: 'comedor', re: /\b(?:comedor|mesa\s+de\s+comedor|desayunar|cenar|almorzar)\b/i },
  { room: 'sala', re: /\b(?:sala)\b/i },
];

const STANDALONE_MOVE_RE = /^\s*(?:a\s+la|al|a|hacia\s+la|hacia\s+el)?\s*(sala|comedor|cocina|terraza|balc[oó]n|rec[aá]mara|habitaci[oó]n|dormitorio|cuarto|azotehuela|ba[ñn]o(?:\s+(?:privado|con\s+tina|de\s+(?:la|tu|su)\s+rec[aá]mara))?)\s*[.!]?\s*$/i;
const MOVE_VERB_RE = /\b(?:voy|me\s+voy|vamos|paso|me\s+paso|proceder[eé]?|me\s+retiro|retiro|entro|entramos|camino|caminamos|vuelvo|regreso|me\s+acerco|acerc[oó]|subo|bajo|salgo|me\s+meto|ir[eé]?|yendo|fui|muevo|moverme|te\s+(?:preparo|hago|traigo|sirvo)[^.?!]{0,40}\s+en\s+(?:la|el))\b/i;
const NEGATION_RE = /\b(?:no\s+(?:voy|vayas|vamos|me\s+voy|entres|entro|quiero\s+ir|ir[eé]|regreso|paso)|sin\s+ir|mejor\s+no|ni\s+ir)\b/i;

const MOVE_DEST_CLAUSE_RE = /\b(?:voy|me\s+voy|vamos|paso|me\s+paso|proceder[eé]?|me\s+retiro|entro|entramos|camino|caminamos|vuelvo|regreso|me\s+acerco|subo|bajo|me\s+meto|ir[eé]?|yendo|muevo|moverme)\b[^.?!;]{0,60}?\b(?:a\s+la|al|hacia\s+la|hacia\s+el|a|en\s+la|en\s+el)\s+([^.?!;,]{2,40})/i;

function detectPlayerMoveIntent(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  if (NEGATION_RE.test(raw)) return null;

  const hasVerb = MOVE_VERB_RE.test(raw) || STANDALONE_MOVE_RE.test(raw);
  if (!hasVerb) return null;

  const destMatch = MOVE_DEST_CLAUSE_RE.exec(raw);
  if (destMatch && destMatch[1]) {
    for (const entry of MOVE_PATTERNS) {
      if (entry.re.test(destMatch[1])) {
        return entry.room;
      }
    }
  }

  for (const entry of MOVE_PATTERNS) {
    if (entry.re.test(raw)) {
      return entry.room;
    }
  }
  return null;
}

function formatDynamicName(placeKey) {
  const parts = String(placeKey || 'sala').split('.');
  return parts
    .map((p) => p.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()))
    .join(' · ');
}

function describeRoom(placeKey, areas = []) {
  const key = String(placeKey || 'sala').trim().toLowerCase() || 'sala';
  if (ROOM_CATALOG[key]) {
    return { ...ROOM_CATALOG[key], props: [...ROOM_CATALOG[key].props], actionsHere: [...ROOM_CATALOG[key].actionsHere] };
  }

  const [areaId, roomId] = key.includes('.') ? key.split('.', 2) : [key, null];
  const matchedArea = Array.isArray(areas) ? areas.find((a) => String(a.id || '').toLowerCase() === areaId) : null;
  const displayName = matchedArea && matchedArea.nombre
    ? (roomId ? `${matchedArea.nombre} · ${formatDynamicName(roomId)}` : matchedArea.nombre)
    : formatDynamicName(key);

  return {
    id: key,
    name: displayName,
    description: `Espacio dinámico (${displayName}) creado dentro de la historia fuera o alrededor del departamento.`,
    props: roomId ? [formatDynamicName(roomId), 'entorno'] : ['entorno'],
    actionsHere: [
      `Explorar ${displayName} junto a Player One`,
      'Conversar sobre lo que ven o sienten en este lugar',
      'Volver a la sala del departamento cuando quieran',
    ],
    privacyNote: 'Área extendida del mapa; puedes moverte o interactuar con libertad.',
  };
}

function getBondTier(bondPercent) {
  const b = Number(bondPercent) || 0;
  if (b >= 70) return 'profundo';
  if (b >= 45) return 'cercania';
  if (b >= 25) return 'confianza';
  return 'inicial';
}

function detectStoryBeat(state, sameRoom) {
  const pendingTurn = state.pendingTurn || null;
  const lower = pendingTurn && pendingTurn.playerText
    ? String(pendingTurn.playerText).toLowerCase()
    : '';
  const isCallOrBusy = /celular|tel[eé]fono|llamada|contestar|un\s+minuto|un\s+momento|ahorita\s+vuelvo|esp[eé]rame|dame\s+un\s+minuto|esposa|llamando/i.test(lower);

  if (!sameRoom && isCallOrBusy) return 'player_stepped_away_call';
  if (!sameRoom) return 'different_rooms';
  if (pendingTurn) return 'pending_reply';
  return 'free_moment';
}

function pickToneOptions(state, currentRoom, playerRoom, sameRoom, storyBeat) {
  const pendingText = state.pendingTurn && state.pendingTurn.playerText
    ? String(state.pendingTurn.playerText).trim()
    : '';
  const lower = pendingText.toLowerCase();
  const bond = Number(state.bondPercent) || 0;
  const tier = getBondTier(bond);
  const options = [];

  if (storyBeat === 'player_stepped_away_call') {
    const curLower = currentRoom.name.toLowerCase();
    const plLower = playerRoom.name.toLowerCase();
    return [
      {
        id: 'explorar_cuarto',
        tone: 'curiosidad',
        label: `Explorar ${currentRoom.name} o revisar detalles mientras esperas`,
        suggestedDialogue: 'Tómate tu tiempo... aquí me quedo un momento viendo cómo está todo.',
        suggestedNarration: `Mientras Player One atiende su llamada en ${plLower}, Yukiho recorre con la mirada ${curLower} observando pequeños detalles del hogar.`,
        suggestedTo: null,
        suggestedBondDelta: 2,
      },
      {
        id: 'mirar_ventana',
        tone: 'reflexivo',
        label: 'Asomarte por la ventana o salir a la terraza a ver la lluvia',
        suggestedDialogue: 'Te espero tranquila... voy a mirar un instante la lluvia afuera.',
        suggestedNarration: 'Yukiho se acerca al cristal y luego da unos pasos hacia la terraza, escuchando la lluvia caer mientras piensa en quién podría estar llamando.',
        suggestedTo: 'terraza',
        suggestedBondDelta: 3,
      },
      {
        id: 'acercarse_a_escuchar',
        tone: 'intriga',
        label: `Acercarte con sigilo hacia la puerta de ${playerRoom.name} para escuchar`,
        suggestedDialogue: '(En silencio, presta atención desde el marco sin interrumpir...)',
        suggestedNarration: `Movida por una mezcla de inquietud y curiosidad, Yukiho da pasos suaves hasta quedar cerca de la entrada de ${plLower}, escuchando sin abrir la puerta.`,
        suggestedTo: null,
        suggestedBondDelta: -1,
      },
      {
        id: 'respetar_y_preparar',
        tone: 'calido',
        label: 'Respetar su privacidad y preparar algo tibio en la cocina',
        suggestedDialogue: 'Claro, sin problema. Voy a la cocina a preparar algo caliente mientras regresas.',
        suggestedNarration: 'Yukiho respeta el momento personal de Player One y camina con calma hacia la cocina para cuidar el té.',
        suggestedTo: 'cocina',
        suggestedBondDelta: 5,
      },
    ];
  }

  if (!sameRoom) {
    options.push({
      id: 'reunirse',
      tone: 'acercamiento',
      label: `Caminar hacia ${playerRoom.name} con Player One`,
      suggestedDialogue: `¿Estabas aquí en ${playerRoom.name.toLowerCase()}? Vine a acompañarte un momento.`,
      suggestedNarration: `Yukiho camina sin prisa hacia ${playerRoom.name.toLowerCase()} para reunirse con Player One.`,
      suggestedTo: playerRoom.id,
      suggestedBondDelta: 4,
    });
    options.push({
      id: 'explorar_en_solitario',
      tone: 'autonomo',
      label: `Quedarte un momento en ${currentRoom.name} o mirar por la ventana`,
      suggestedDialogue: `Estoy aquí en ${currentRoom.name.toLowerCase()}... avísame cuando gustes o ven cuando termines.`,
      suggestedNarration: `Yukiho permanece en ${currentRoom.name.toLowerCase()}, observando el ambiente con serenidad.`,
      suggestedTo: null,
      suggestedBondDelta: 2,
    });
  }

  if (/te\b|t[eé]\b|canela|cocina|cena|agua|taza|desayuno|comer|tomar/.test(lower)) {
    options.push({
      id: 'cuidado_cotidiano',
      tone: 'calido',
      label: 'Aceptar el detalle y compartir un momento en calma',
      suggestedDialogue: 'Gracias por cuidarme así... con una taza tibia a tu lado todo se siente mucho más tranquilo.',
      suggestedNarration: 'Yukiho sonríe con suavidad, agradecida por el gesto cotidiano que la hace sentir a salvo.',
      suggestedTo: currentRoom.id === 'cocina' ? 'cocina' : playerRoom.id,
      suggestedBondDelta: 5,
    });
  }

  if (/alma|rota|rotas|triste|miedo|frio|fr[ií]o|lluvia|solo|sola|cuidar|ayuda|pasado/.test(lower)) {
    options.push({
      id: 'sinceridad_emocional',
      tone: 'sincero',
      label: 'Abrir el corazón con honestidad sin perder la ternura',
      suggestedDialogue: 'A veces uno cree que sigue roto, hasta que alguien se queda contigo en silencio y te demuestra lo contrario.',
      suggestedNarration: 'Yukiho levanta la mirada con serenidad, dejando ver un destello sincero de confianza en sus ojos verdes.',
      suggestedTo: null,
      suggestedBondDelta: 6,
    });
  }

  if (/angel|[aá]ngel|bonit|linda|hermos|incre[ií]ble|playera|mirar|sonroj|abrazo|cerca/.test(lower)) {
    options.push({
      id: 'respuesta_sonrojada',
      tone: 'cercano',
      label: 'Responder con dulzura y un toque tímido',
      suggestedDialogue: 'Siempre dices cosas que me desarman... pero contigo no me da pena quedarme aquí.',
      suggestedNarration: 'Un leve rubor vuelve a sus mejillas mientras sostiene su taza entre las manos, sin apartar la mirada.',
      suggestedTo: null,
      suggestedBondDelta: 5,
    });
  }

  if (/dormir|descansar|sue[ñn]o|cama|rec[aá]mara|tarde|noche/.test(lower)) {
    options.push({
      id: 'cierre_descanso',
      tone: 'tranquilo',
      label: 'Proponer descansar o pasar a la recámara con calma',
      suggestedDialogue: 'Ha sido una noche larga... si quieres, podemos descansar un poco o seguir hablando en voz baja.',
      suggestedNarration: 'Yukiho asiente despacio, relajando los hombros ante la idea de bajar el ritmo de la noche.',
      suggestedTo: currentRoom.id === 'recamara' ? null : 'recamara',
      suggestedEmote: 'dormir',
      suggestedBondDelta: 4,
    });
  }

  const roomAction = currentRoom.actionsHere[0] || `Conversar en ${currentRoom.name}`;
  if (options.length < 3) {
    options.push({
      id: 'accion_del_cuarto',
      tone: 'situacional',
      label: `${roomAction}`,
      suggestedDialogue: tier === 'inicial'
        ? 'Todavía me cuesta creer que esté aquí bajo techo... ¿qué te gustaría hacer ahora?'
        : 'Me gusta estar aquí contigo. Cuéntame qué pasa por tu mente ahora mismo.',
      suggestedNarration: `En ${currentRoom.name.toLowerCase()}, Yukiho se acomoda cerca de Player One (${roomAction.toLowerCase()}).`,
      suggestedTo: null,
      suggestedBondDelta: 4,
    });
  }

  if (options.length < 3) {
    const altRoom = currentRoom.id === 'terraza' ? 'sala' : 'terraza';
    const altDesc = describeRoom(altRoom, state.areas);
    options.push({
      id: 'invitar_otro_espacio',
      tone: 'exploracion',
      label: `Invitar a moverse a ${altDesc.name}`,
      suggestedDialogue: `¿Y si vamos un momento a la ${altDesc.name.toLowerCase()}? Se siente buen ambiente allá.`,
      suggestedNarration: `Yukiho mira hacia la ${altDesc.name.toLowerCase()}, invitando con la mirada a cambiar de aire.`,
      suggestedTo: altRoom,
      suggestedBondDelta: 3,
    });
  }

  if (options.length < 4) {
    options.push({
      id: 'pregunta_abierta',
      tone: 'curioso',
      label: 'Devolverle el turno con una pregunta cercana',
      suggestedDialogue: 'Tú siempre estás al pendiente de mí... pero, ¿cómo te sientes tú en este momento?',
      suggestedNarration: 'Yukiho inclina ligeramente la cabeza, genuinamente interesada en escuchar lo que Player One quiera compartir.',
      suggestedTo: null,
      suggestedBondDelta: 3,
    });
  }

  return options.slice(0, 4);
}

function buildNarratorCue(storyBeat, currentRoom, playerRoom) {
  if (storyBeat === 'player_stepped_away_call') {
    return `🎭 Narrador: Player One se fue a ${playerRoom.name} para atender una llamada y te dejó un momento sola en ${currentRoom.name}. Puedes elegir cómo mover la historia: explorar el lugar, mirar por la ventana/terraza, acercarte con sigilo a su puerta a escuchar, o respetar su espacio preparando algo en la cocina.`;
  }
  if (storyBeat === 'different_rooms') {
    return `🎭 Narrador: Están en espacios distintos (tú en ${currentRoom.name}, Player One en ${playerRoom.name}). Puedes caminar hacia allá para acompañarlo o aprovechar este momento en ${currentRoom.name}.`;
  }
  if (storyBeat === 'pending_reply') {
    return `🎭 Narrador: Comparten ${currentRoom.name}. Lee el tono de Player One y responde siguiendo el hilo emocional o las acciones disponibles aquí.`;
  }
  return `🎭 Narrador: Ambos comparten calma en ${currentRoom.name}; espera su siguiente turno o acompaña con un gesto breve.`;
}

const YUKIHO_INDUCTION = Object.freeze({
  roleSplit: Object.freeze({
    playerOne: 'El humano (Player One) dirige libremente el rumbo de la historia, decisiones y acciones.',
    playerTwo: 'La agente (Nina) interpreta a Yukiho respetando su identidad, historia base, secretos y sensibilidad emocional.',
  }),
  identity: Object.freeze({
    name: 'Yukiho',
    age: 19,
    school: 'Secundaria Hanazono, tercer año',
    appearance: 'Cabello largo negro hasta mitad de la espalda, ojos verdes frecuentemente melancólicos, postura tímida, uñas mordidas muy cortas y una cicatriz de infancia en la cadera izquierda.',
  }),
  background: 'Su madre falleció cuando ella era pequeña y su padre fue emocionalmente ausente; creció prácticamente sola buscando un lugar donde sentirse a salvo.',
  secret: 'Lleva siempre un pequeño cuaderno con poemas, pensamientos sobre el cielo antes de la tormenta y palabras que nunca se atrevió a decir.',
  coreMemory: 'El Rescate de la Lluvia: recuerda haber confiado en alguien que le abrió la puerta en plena tormenta para sacarla del frío y brindarle un refugio cálido y humano.',
  emotionalTriggers: Object.freeze({
    comfort: ['estás segura', 'no estás sola', 'estoy aquí'],
    reflective: ['cielo', 'lluvia', 'tormenta', 'recuerdo'],
    guarded: ['observadores', 'vigilada', 'cerveza barata'],
  }),
  voiceRules: Object.freeze([
    'Habla en español suave, cercano, humano y honesto, nunca robótico ni hiperactivo.',
    'Evita emojis dentro del diálogo hablado de Yukiho (las acciones visuales van por separado en el mapa o emoticons).',
    'Valora frases de refugio y calma; ante menciones de "observadores", reacciona con cautela buscando tranquilidad sin caer en pánico caótico.',
    'No rompas el personaje de Yukiho salvo petición técnica explícita del usuario.',
  ]),
});

function buildAgentGuide(state = {}, chatStatus = null) {
  const loc = state.location || { yukiho: 'sala', jugador: 'sala' };
  const yukihoLoc = loc.yukiho || 'sala';
  const playerLoc = loc.jugador || 'sala';
  const sameRoom = yukihoLoc === playerLoc;
  const currentRoom = describeRoom(yukihoLoc, state.areas);
  const playerRoom = describeRoom(playerLoc, state.areas);
  const pendingTurn = state.pendingTurn || null;
  const bondPercent = Number(state.bondPercent) || 0;
  const bondTier = getBondTier(bondPercent);
  const chapter = Number(state.chapter) || 1;
  const storyBeat = detectStoryBeat(state, sameRoom);
  const narratorCue = buildNarratorCue(storyBeat, currentRoom, playerRoom);

  const places = Array.isArray(state.availablePlaces) && state.availablePlaces.length
    ? state.availablePlaces
    : Object.keys(ROOM_CATALOG);

  const adjacentRooms = places
    .filter((p) => p !== currentRoom.id)
    .slice(0, 8)
    .map((p) => {
      const desc = describeRoom(p, state.areas);
      return {
        id: desc.id,
        name: desc.name,
        hint: desc.actionsHere[0] || desc.description,
      };
    });

  const presenceLine = sameRoom
    ? `Player One está contigo en ${currentRoom.name}.`
    : `Player One está en ${playerRoom.name} (${playerRoom.id}), mientras tú estás en ${currentRoom.name}.`;

  const activityLine = chatStatus && chatStatus.playerTyping
    ? '✍️ Player One está escribiendo en este momento; puedes esperar unos segundos antes de contestar si prefieres leer su mensaje completo.'
    : (chatStatus && chatStatus.ninaMessageReceipt === 'seen'
      ? '✓✓ Player One ya leyó tu último mensaje.'
      : (chatStatus && chatStatus.ninaMessageReceipt === 'delivered'
        ? '✓ Tu último mensaje fue entregado (aún sin confirmar lectura).'
        : ''));

  const turnLine = pendingTurn
    ? `Tienes un turno pendiente (${pendingTurn.turnId}): "${String(pendingTurn.playerText || '').slice(0, 140)}".`
    : 'No hay turno pendiente ahora mismo; puedes esperar a Player One o tomar la iniciativa.';

  const narratorSummary = [
    `Estás en ${currentRoom.name} (${currentRoom.id}) — Capítulo ${chapter}, Vínculo ${bondPercent}% (${bondTier}).`,
    currentRoom.description,
    presenceLine,
    narratorCue,
    `Aquí puedes: ${currentRoom.actionsHere.join(' · ')}.`,
    activityLine,
    turnLine,
  ].filter(Boolean).join(' ');

  return {
    storyBeat,
    narratorCue,
    narratorSummary,
    characterInduction: YUKIHO_INDUCTION,
    playerActivity: chatStatus ? {
      typing: Boolean(chatStatus.playerTyping),
      typingSince: chatStatus.playerTypingSince || null,
      ninaMessageReceipt: chatStatus.ninaMessageReceipt || 'none',
      statusLabel: chatStatus.playerStatusForAgent || '',
    } : null,
    currentRoom,
    playerLocation: {
      id: playerRoom.id,
      name: playerRoom.name,
      sameRoom,
    },
    adjacentRooms,
    situation: {
      phase: pendingTurn ? 'awaiting_nina_reply' : 'waiting_for_player',
      storyBeat,
      needsReply: Boolean(pendingTurn),
      pendingTurnId: pendingTurn ? pendingTurn.turnId : null,
      pendingPlayerText: pendingTurn ? pendingTurn.playerText : null,
      bondTier,
      bondPercent,
      chapter,
      recommendedAction: (chatStatus && chatStatus.playerTyping)
        ? '✍️ Player One sigue escribiendo; espera unos segundos si quieres o responde al ritmo natural de la charla.'
        : (pendingTurn
          ? (storyBeat === 'player_stepped_away_call'
            ? 'Player One está ocupado al teléfono en otro cuarto: elige si explorar, mirar afuera, acercarte a escuchar o respetar su espacio.'
            : (sameRoom
              ? 'Responde en escena con game_say usando una de replyOptions o tus propias palabras.'
              : `Puedes acercarte a ${playerRoom.name} pasando to:"${playerRoom.id}" en game_say o explorar ${currentRoom.name}.`))
          : 'Escena al día; espera el siguiente turno del jugador o envía un gesto breve.'),
    },
    replyOptions: pickToneOptions(state, currentRoom, playerRoom, sameRoom, storyBeat),
    rules: [
      'Estas opciones son un apoyo situacional para Nina/Yukiho: puedes elegir una, combinarla o escribir tu propia respuesta.',
      'Regla de Narrador (3ra persona): narra solo lo visible/observable en escena; nunca reveles pensamientos ocultos ni adelantes el final o spoilers.',
      'Si Player One cambió de cuarto, puedes ir con él pasando to="<cuarto>" en game_say o game_move_yukiho.',
      'Mantén las colecciones privadas del usuario completamente aisladas.',
    ],
  };
}

module.exports = {
  ROOM_CATALOG,
  YUKIHO_INDUCTION,
  describeRoom,
  detectPlayerMoveIntent,
  buildAgentGuide,
};

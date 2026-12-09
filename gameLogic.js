// gameLogic.js
const COLORS = ['red', 'yellow', 'green', 'blue'];

// Strict stacking rank: Reverse +4 outranks normal +4
const STACK_RANK = {
  draw2: 1,
  draw4: 2,
  wild_reverse_draw4: 3,
  wild_draw6: 4,
  wild_draw10: 5,
};

function createDeck() {
  const deck = [];
  let idCounter = 1;

  const addCard = (color, type, value, count) => {
    for (let i = 0; i < count; i++) {
      deck.push({ id: `card_${idCounter++}`, color, type, value });
    }
  };

  COLORS.forEach((color) => {
    addCard(color, 'number', 0, 1);
    for (let num = 1; num <= 9; num++) {
      addCard(color, 'number', num, 2);
    }
    addCard(color, 'draw2', 2, 3);
    addCard(color, 'draw4', 4, 2);
    addCard(color, 'skip', 0, 3);
    addCard(color, 'skip_everyone', 0, 2);
    addCard(color, 'reverse', 0, 3);
    addCard(color, 'discard_all', 0, 3);
  });

  addCard('wild', 'wild_reverse_draw4', 4, 8);
  addCard('wild', 'wild_draw6', 6, 4);
  addCard('wild', 'wild_draw10', 10, 4);
  addCard('wild', 'wild_roulette', 0, 8);

  return shuffle(deck);
}

function shuffle(array) {
  const arr = [...array];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function initGame(players) {
  let deck = createDeck();

  players.forEach((p) => {
    p.hand = deck.splice(0, 7);
    p.eliminated = false;
  });

  let firstCardIndex = deck.findIndex((c) => c.type === 'number');
  if (firstCardIndex === -1) firstCardIndex = 0;
  const topCard = deck.splice(firstCardIndex, 1)[0];

  return {
    players,
    deck,
    discard: [topCard],
    currentColor: topCard.color,
    turnIndex: 0,
    direction: 1,
    pendingDrawCount: 0,
    pendingAction: null,
    hasDrawnThisTurn: false,
    winner: null,
  };
}

function drawFromDeck(state, count) {
  const drawn = [];
  for (let i = 0; i < count; i++) {
    if (state.deck.length === 0) {
      if (state.discard.length <= 1) break;
      const topCard = state.discard.pop();
      state.deck = shuffle(state.discard);
      state.discard = [topCard];
    }
    if (state.deck.length > 0) {
      drawn.push(state.deck.pop());
    }
  }
  return drawn;
}

function checkMercyElimination(state, player) {
  if (!player.eliminated && player.hand.length >= 25) {
    player.eliminated = true;
    state.deck.push(...player.hand);
    state.deck = shuffle(state.deck);
    player.hand = [];
    return true;
  }
  return false;
}

function checkWinCondition(state) {
  const activePlayers = state.players.filter((p) => !p.eliminated);
  if (activePlayers.length === 1) {
    state.winner = activePlayers[0];
    return true;
  }
  const emptyHandPlayer = activePlayers.find((p) => p.hand.length === 0);
  if (emptyHandPlayer) {
    state.winner = emptyHandPlayer;
    return true;
  }
  return false;
}

function getNextActiveIndex(state, fromIndex = state.turnIndex, steps = 1) {
  const total = state.players.length;
  let idx = fromIndex;
  let moved = 0;

  while (moved < steps) {
    idx = (idx + state.direction + total) % total;
    if (!state.players[idx].eliminated) {
      moved++;
    }
    if (state.players.filter((p) => !p.eliminated).length <= 1) break;
  }
  return idx;
}

function advanceTurn(state, steps = 1) {
  state.hasDrawnThisTurn = false;
  state.turnIndex = getNextActiveIndex(state, state.turnIndex, steps);
}

function isValidPlay(state, card) {
  const topCard = state.discard[state.discard.length - 1];

  if (state.pendingDrawCount > 0) {
    const cardRank = STACK_RANK[card.type] || 0;
    const topRank = STACK_RANK[topCard.type] || 0;
    return cardRank > 0 && cardRank >= topRank;
  }

  if (card.color === 'wild') return true;
  if (card.color === state.currentColor) return true;
  if (card.type === 'number' && topCard.type === 'number' && card.value === topCard.value) {
    return true;
  }
  if (card.type !== 'number' && card.type === topCard.type) {
    return true;
  }

  return false;
}

function playCard(state, playerId, cardId, chosenColor = null) {
  if (state.winner || state.pendingAction) {
    return { error: 'Cannot play card right now.' };
  }

  const currentPlayer = state.players[state.turnIndex];
  if (currentPlayer.id !== playerId || currentPlayer.eliminated) {
    return { error: 'Not your turn.' };
  }

  const cardIndex = currentPlayer.hand.findIndex((c) => c.id === cardId);
  if (cardIndex === -1) return { error: 'Card not in hand.' };

  const card = currentPlayer.hand[cardIndex];
  if (!isValidPlay(state, card)) {
    return { error: 'Invalid card play.' };
  }

  if (card.color === 'wild' && !COLORS.includes(chosenColor)) {
    return { error: 'You must choose a valid color for a Wild card.' };
  }

  currentPlayer.hand.splice(cardIndex, 1);
  state.discard.push(card);
  state.currentColor = card.color === 'wild' ? chosenColor : card.color;
  state.hasDrawnThisTurn = false;

  if (checkWinCondition(state)) return { success: true, state };

  let skipTurn = false;
  let keepTurn = false;

  switch (card.type) {
    case 'number':
      if (card.value === 0) {
        rotateHands(state);
      } else if (card.value === 7) {
        state.pendingAction = { type: 'CHOOSE_SWAP_TARGET', playerId: currentPlayer.id };
        return { success: true, state };
      }
      break;

    case 'skip':
      skipTurn = true;
      break;

    case 'skip_everyone':
      keepTurn = true;
      break;

    case 'reverse':
      if (state.players.filter((p) => !p.eliminated).length === 2) {
        skipTurn = true;
      } else {
        state.direction *= -1;
      }
      break;

    case 'discard_all': {
      const remaining = [];
      const discarded = [];
      currentPlayer.hand.forEach((c) => {
        if (c.color === card.color) discarded.push(c);
        else remaining.push(c);
      });
      currentPlayer.hand = remaining;
      state.discard.push(...discarded);
      if (checkWinCondition(state)) return { success: true, state };
      break;
    }

    case 'draw2':
    case 'draw4':
    case 'wild_draw6':
    case 'wild_draw10':
      state.pendingDrawCount += card.value;
      break;

    case 'wild_reverse_draw4':
      state.pendingDrawCount += 4;
      if (state.players.filter((p) => !p.eliminated).length !== 2) {
        state.direction *= -1;
      }
      break;

    case 'wild_roulette': {
      const victimIndex = getNextActiveIndex(state, state.turnIndex, 1);
      const victim = state.players[victimIndex];

      while (true) {
        const [drawn] = drawFromDeck(state, 1);
        if (!drawn) break;
        victim.hand.push(drawn);
        if (drawn.color === chosenColor) break;
      }

      checkMercyElimination(state, victim);
      if (checkWinCondition(state)) return { success: true, state };

      state.hasDrawnThisTurn = false;
      state.turnIndex = getNextActiveIndex(state, victimIndex, 1);
      return { success: true, state };
    }
  }

  if (!keepTurn) {
    advanceTurn(state, skipTurn ? 2 : 1);
  }

  return { success: true, state };
}

function resolveSwapTarget(state, playerId, targetPlayerId) {
  if (!state.pendingAction || state.pendingAction.type !== 'CHOOSE_SWAP_TARGET') {
    return { error: 'No hand swap pending.' };
  }
  if (state.pendingAction.playerId !== playerId) {
    return { error: 'Not your swap action.' };
  }

  if (!targetPlayerId || targetPlayerId === 'NONE') {
    state.pendingAction = null;
    advanceTurn(state, 1);
    return { success: true, state };
  }

  const actor = state.players.find((p) => p.id === playerId);
  const target = state.players.find((p) => p.id === targetPlayerId && !p.eliminated);

  if (!actor || !target || actor.id === target.id) {
    return { error: 'Invalid swap target.' };
  }

  const tempHand = actor.hand;
  actor.hand = target.hand;
  target.hand = tempHand;

  state.pendingAction = null;
  advanceTurn(state, 1);
  return { success: true, state };
}

function rotateHands(state) {
  const activePlayers = state.players.filter((p) => !p.eliminated);
  if (activePlayers.length <= 1) return;

  if (state.direction === 1) {
    const lastHand = activePlayers[activePlayers.length - 1].hand;
    for (let i = activePlayers.length - 1; i > 0; i--) {
      activePlayers[i].hand = activePlayers[i - 1].hand;
    }
    activePlayers[0].hand = lastHand;
  } else {
    const firstHand = activePlayers[0].hand;
    for (let i = 0; i < activePlayers.length - 1; i++) {
      activePlayers[i].hand = activePlayers[i + 1].hand;
    }
    activePlayers[activePlayers.length - 1].hand = firstHand;
  }
}

function handleDrawAction(state, playerId) {
  if (state.winner || state.pendingAction) {
    return { error: 'Cannot draw right now.' };
  }

  const player = state.players[state.turnIndex];
  if (player.id !== playerId || player.eliminated) {
    return { error: 'Not your turn.' };
  }

  if (state.pendingDrawCount > 0) {
    const penaltyCards = drawFromDeck(state, state.pendingDrawCount);
    player.hand.push(...penaltyCards);
    state.pendingDrawCount = 0;

    checkMercyElimination(state, player);
    if (!checkWinCondition(state)) {
      advanceTurn(state, 1);
    }
    return { success: true, state };
  }

  if (state.hasDrawnThisTurn) {
    advanceTurn(state, 1);
    return { success: true, state };
  }

  const [card] = drawFromDeck(state, 1);
  if (!card) {
    advanceTurn(state, 1);
    return { success: true, state };
  }

  player.hand.push(card);

  if (checkMercyElimination(state, player)) {
    if (!checkWinCondition(state)) advanceTurn(state, 1);
    return { success: true, state };
  }

  if (isValidPlay(state, card)) {
    state.hasDrawnThisTurn = true;
  } else {
    advanceTurn(state, 1);
  }

  return { success: true, state };
}

module.exports = {
  COLORS,
  createDeck,
  initGame,
  isValidPlay,
  playCard,
  resolveSwapTarget,
  handleDrawAction,
};
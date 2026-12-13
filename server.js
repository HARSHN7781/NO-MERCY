const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

// Cache all .webp cards, backgrounds, and fonts in browser memory/disk for 1 year
app.use(
  express.static(path.join(__dirname, 'public'), {
    maxAge: '365d',
    etag: true,
    immutable: true,
  })
);

// Health check endpoint for 24/7 uptime monitors
app.get('/ping', (req, res) => {
  res.status(200).send('OK');
});

const rooms = new Map();

const COLORS = ['red', 'yellow', 'green', 'blue'];
const STACK_RANK = {
  draw2: 1,
  draw4: 2,
  wild_reverse_draw4: 3,
  wild_draw6: 4,
  wild_draw10: 5,
};
const DRAW_VALUES = {
  draw2: 2,
  draw4: 4,
  wild_reverse_draw4: 4,
  wild_draw6: 6,
  wild_draw10: 10,
};

function createDeck() {
  const deck = [];
  let idCounter = 1;
  const addCard = (color, type, value = null) => {
    deck.push({ id: `c_${idCounter++}`, color, type, value });
  };

  COLORS.forEach((color) => {
    addCard(color, 'number', 0);
    for (let n = 1; n <= 9; n++) {
      addCard(color, 'number', n);
      addCard(color, 'number', n);
    }
    ['draw2', 'draw4', 'skip', 'skip_everyone', 'reverse', 'discard_all'].forEach((action) => {
      addCard(color, action);
      addCard(color, action);
    });
  });

  for (let i = 0; i < 4; i++) {
    addCard('wild', 'wild_reverse_draw4');
    addCard('wild', 'wild_draw6');
    addCard('wild', 'wild_draw10');
    addCard('wild', 'wild_roulette');
  }

  return shuffle(deck);
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function drawFromDeck(room) {
  if (room.deck.length === 0) {
    if (room.discardPile.length <= 1) return null;
    const top = room.discardPile.pop();
    room.deck = shuffle(room.discardPile);
    room.discardPile = [top];
  }
  return room.deck.pop();
}

function getNextActiveIndex(room, startIndex, step = 1) {
  const len = room.players.length;
  let idx = startIndex;
  for (let i = 0; i < len; i++) {
    idx = (idx + room.direction * step + len * 10) % len;
    if (!room.players[idx].eliminated) return idx;
  }
  return startIndex;
}

function checkEliminationAndWin(room) {
  room.players.forEach((p) => {
    if (!p.eliminated && p.hand.length >= 25) {
      p.eliminated = true;
      p.hand = [];
    }
  });

  const active = room.players.filter((p) => !p.eliminated);
  if (active.length === 1) {
    room.winner = { id: active[0].id, name: active[0].name };
  }
}

function broadcastState(room) {
  const topCard = room.discardPile[room.discardPile.length - 1];
  const turnPlayer = room.players[room.turnIndex];

  room.players.forEach((player) => {
    io.to(player.id).emit('stateUpdate', {
      myId: player.id,
      myHand: player.hand,
      topCard,
      currentColor: room.currentColor,
      pendingDrawCount: room.pendingDrawCount,
      turnPlayerId: turnPlayer ? turnPlayer.id : null,
      pendingAction: room.pendingAction,
      winner: room.winner,
      players: room.players.map((p) => ({
        id: p.id,
        name: p.name,
        cardCount: p.hand.length,
        eliminated: p.eliminated,
      })),
    });
  });
}

io.on('connection', (socket) => {
  socket.on('joinRoom', ({ roomCode, playerName }) => {
    const code = String(roomCode || '').trim().toUpperCase().slice(0, 10);
    const name = String(playerName || '').trim().replace(/[<>]/g, '').slice(0, 14);
    if (!code || !name) return;

    let room = rooms.get(code);
    if (!room) {
      room = {
        code,
        hostId: socket.id,
        players: [],
        gameStarted: false,
        deck: [],
        discardPile: [],
        currentColor: 'red',
        direction: 1,
        turnIndex: 0,
        pendingDrawCount: 0,
        pendingAction: null,
        winner: null,
      };
      rooms.set(code, room);
    }

    if (room.gameStarted) {
      return socket.emit('errorMsg', 'Game already in progress in this room.');
    }
    if (room.players.length >= 8) {
      return socket.emit('errorMsg', 'Room is full (max 8 players).');
    }

    socket.join(code);
    socket.data.roomCode = code;
    room.players.push({ id: socket.id, name, hand: [], eliminated: false });

    io.to(code).emit('lobbyUpdate', {
      roomCode: code,
      hostId: room.hostId,
      players: room.players.map((p) => ({ id: p.id, name: p.name })),
    });
  });

  socket.on('startGame', () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.hostId !== socket.id || room.players.length < 2) return;

    room.gameStarted = true;
    room.deck = createDeck();
    room.players.forEach((p) => {
      p.hand = [];
      p.eliminated = false;
      for (let i = 0; i < 7; i++) {
        p.hand.push(drawFromDeck(room));
      }
    });

    let firstCard = drawFromDeck(room);
    while (firstCard && firstCard.color === 'wild') {
      room.deck.unshift(firstCard);
      firstCard = drawFromDeck(room);
    }
    room.discardPile = [firstCard];
    room.currentColor = firstCard.color;
    room.turnIndex = 0;
    room.direction = 1;
    room.pendingDrawCount = 0;
    room.pendingAction = null;
    room.winner = null;

    broadcastState(room);
  });

  socket.on('playCard', ({ cardId, chosenColor }) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || !room.gameStarted || room.winner || room.pendingAction) return;

    const player = room.players[room.turnIndex];
    if (!player || player.id !== socket.id || player.eliminated) return;

    const cardIdx = player.hand.findIndex((c) => c.id === cardId);
    if (cardIdx === -1) return;
    const card = player.hand[cardIdx];
    const topCard = room.discardPile[room.discardPile.length - 1];

    // Validate play
    if (room.pendingDrawCount > 0) {
      const cardRank = STACK_RANK[card.type] || 0;
      const topRank = STACK_RANK[topCard.type] || 0;
      if (cardRank === 0 || cardRank < topRank) return;
    } else {
      const valid =
        card.color === 'wild' ||
        card.color === room.currentColor ||
        (card.type === 'number' && topCard.type === 'number' && card.value === topCard.value) ||
        (card.type !== 'number' && card.type === topCard.type);
      if (!valid) return;
    }

    // Remove card and place on discard pile
    player.hand.splice(cardIdx, 1);
    room.discardPile.push(card);
    room.currentColor = card.color === 'wild' ? (COLORS.includes(chosenColor) ? chosenColor : 'red') : card.color;

    // 0 Card: Pass all hands in play direction
    if (card.type === 'number' && card.value === 0) {
      const activePlayers = room.players.filter((p) => !p.eliminated);
      if (activePlayers.length > 1) {
        const hands = activePlayers.map((p) => p.hand);
        activePlayers.forEach((p, idx) => {
          const fromIdx = (idx - room.direction + activePlayers.length) % activePlayers.length;
          p.hand = hands[fromIdx];
        });
      }
    }

    // Discard All of same color
    if (card.type === 'discard_all') {
      const matching = player.hand.filter((c) => c.color === card.color);
      player.hand = player.hand.filter((c) => c.color !== card.color);
      room.discardPile.push(...matching);
    }

    // Check immediate win
    if (player.hand.length === 0) {
      room.winner = { id: player.id, name: player.name };
      return broadcastState(room);
    }

    // 7 Card: Optional Swap Hand
    if (card.type === 'number' && card.value === 7) {
      const targets = room.players.filter((p) => p.id !== player.id && !p.eliminated);
      if (targets.length > 0) {
        room.pendingAction = { type: 'CHOOSE_SWAP_TARGET', playerId: player.id };
        return broadcastState(room);
      }
    }

    // Draw stacking
    if (DRAW_VALUES[card.type]) {
      room.pendingDrawCount += DRAW_VALUES[card.type];
    }

    // Reverse / Wild Reverse +4
    if (card.type === 'reverse' || card.type === 'wild_reverse_draw4') {
      const activeCount = room.players.filter((p) => !p.eliminated).length;
      if (activeCount === 2) {
        // In 2-player game, Reverse acts as Skip
        if (card.type === 'wild_reverse_draw4') {
          // Next player still receives the +4 stack
          room.turnIndex = getNextActiveIndex(room, room.turnIndex, 1);
        }
        return broadcastState(room);
      }
      room.direction *= -1;
    }

    // Color Roulette
    if (card.type === 'wild_roulette') {
      const nextIdx = getNextActiveIndex(room, room.turnIndex, 1);
      const victim = room.players[nextIdx];
      let drawn = drawFromDeck(room);
      while (drawn && drawn.color !== room.currentColor) {
        victim.hand.push(drawn);
        drawn = drawFromDeck(room);
      }
      if (drawn) victim.hand.push(drawn);
      checkEliminationAndWin(room);
      room.turnIndex = getNextActiveIndex(room, nextIdx, 1);
      return broadcastState(room);
    }

    // Skip / Skip Everyone
    if (card.type === 'skip_everyone') {
      return broadcastState(room);
    }
    if (card.type === 'skip') {
      room.turnIndex = getNextActiveIndex(room, room.turnIndex, 2);
      return broadcastState(room);
    }

    room.turnIndex = getNextActiveIndex(room, room.turnIndex, 1);
    broadcastState(room);
  });

  socket.on('chooseSwapTarget', ({ targetPlayerId }) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || !room.pendingAction || room.pendingAction.playerId !== socket.id) return;

    const actor = room.players.find((p) => p.id === socket.id);
    if (targetPlayerId !== 'NONE') {
      const target = room.players.find((p) => p.id === targetPlayerId && !p.eliminated);
      if (actor && target) {
        const temp = actor.hand;
        actor.hand = target.hand;
        target.hand = temp;
      }
    }

    room.pendingAction = null;
    room.turnIndex = getNextActiveIndex(room, room.turnIndex, 1);
    broadcastState(room);
  });

  socket.on('drawCard', () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || !room.gameStarted || room.winner || room.pendingAction) return;

    const player = room.players[room.turnIndex];
    if (!player || player.id !== socket.id || player.eliminated) return;

    if (room.pendingDrawCount > 0) {
      for (let i = 0; i < room.pendingDrawCount; i++) {
        const c = drawFromDeck(room);
        if (c) player.hand.push(c);
      }
      room.pendingDrawCount = 0;
      checkEliminationAndWin(room);
      room.turnIndex = getNextActiveIndex(room, room.turnIndex, 1);
      return broadcastState(room);
    }

    // Draw until a playable card is drawn (No Mercy rule)
    let drawn = drawFromDeck(room);
    while (drawn) {
      player.hand.push(drawn);
      const topCard = room.discardPile[room.discardPile.length - 1];
      const playable =
        drawn.color === 'wild' ||
        drawn.color === room.currentColor ||
        (drawn.type === 'number' && topCard.type === 'number' && drawn.value === topCard.value) ||
        (drawn.type !== 'number' && drawn.type === topCard.type);
      if (playable || player.hand.length >= 25) break;
      drawn = drawFromDeck(room);
    }

    checkEliminationAndWin(room);
    if (player.eliminated) {
      room.turnIndex = getNextActiveIndex(room, room.turnIndex, 1);
    }
    broadcastState(room);
  });

  socket.on('disconnect', () => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    if (!room) return;

    const idx = room.players.findIndex((p) => p.id === socket.id);
    if (idx !== -1) {
      if (!room.gameStarted) {
        room.players.splice(idx, 1);
        if (room.players.length === 0) {
          rooms.delete(code);
        } else {
          if (room.hostId === socket.id) room.hostId = room.players[0].id;
          io.to(code).emit('lobbyUpdate', {
            roomCode: code,
            hostId: room.hostId,
            players: room.players.map((p) => ({ id: p.id, name: p.name })),
          });
        }
      } else {
        room.players[idx].eliminated = true;
        room.players[idx].hand = [];
        checkEliminationAndWin(room);
        if (room.players.every((p) => p.eliminated)) {
          rooms.delete(code);
        } else {
          if (room.turnIndex === idx) {
            room.turnIndex = getNextActiveIndex(room, room.turnIndex, 1);
          }
          broadcastState(room);
        }
      }
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`UNO No Mercy server running on port ${PORT}`));
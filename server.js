const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const game = require('./gameLogic');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

// Cache card and table PNGs for 30 days, while keeping HTML/CSS/JS always fresh
app.use('/cards', express.static('public/cards', { maxAge: '30d', immutable: true }));
app.use('/assets', express.static('public/assets', { maxAge: '30d', immutable: true }));
app.use(express.static('public', { maxAge: 0 }));

const rooms = {};

function broadcastState(roomCode) {
  const room = rooms[roomCode];
  if (!room || !room.state) return;
  const s = room.state;

  room.players.forEach((player) => {
    io.to(player.id).emit('stateUpdate', {
      myId: player.id,
      myHand: player.hand,
      players: s.players.map((p) => ({
        id: p.id,
        name: p.name,
        cardCount: p.hand.length,
        eliminated: p.eliminated,
      })),
      topCard: s.discard[s.discard.length - 1],
      currentColor: s.currentColor,
      turnPlayerId: s.players[s.turnIndex]?.id,
      direction: s.direction,
      pendingDrawCount: s.pendingDrawCount,
      pendingAction: s.pendingAction,
      winner: s.winner ? { id: s.winner.id, name: s.winner.name } : null,
    });
  });
}

io.on('connection', (socket) => {
  socket.on('joinRoom', ({ roomCode, playerName }) => {
    const code = roomCode.trim().toUpperCase();
    if (!rooms[code]) {
      rooms[code] = { hostId: socket.id, players: [], state: null };
    }
    const room = rooms[code];

    if (room.state) return socket.emit('errorMsg', 'Game already in progress.');
    if (room.players.length >= 8) return socket.emit('errorMsg', 'Room is full (max 8 players).');

    room.players.push({ id: socket.id, name: playerName.trim() || 'Player' });
    socket.join(code);
    socket.roomCode = code;

    io.to(code).emit('lobbyUpdate', {
      roomCode: code,
      hostId: room.hostId,
      players: room.players,
    });
  });

  socket.on('startGame', () => {
    const room = rooms[socket.roomCode];
    if (!room || room.hostId !== socket.id || room.players.length < 2) return;
    room.state = game.initGame(room.players);
    broadcastState(socket.roomCode);
  });

  socket.on('playCard', ({ cardId, chosenColor }) => {
    const room = rooms[socket.roomCode];
    if (!room?.state) return;
    const res = game.playCard(room.state, socket.id, cardId, chosenColor);
    if (res.error) return socket.emit('errorMsg', res.error);
    broadcastState(socket.roomCode);
  });

  socket.on('drawCard', () => {
    const room = rooms[socket.roomCode];
    if (!room?.state) return;
    const res = game.handleDrawAction(room.state, socket.id);
    if (res.error) return socket.emit('errorMsg', res.error);
    broadcastState(socket.roomCode);
  });

  socket.on('chooseSwapTarget', ({ targetPlayerId }) => {
    const room = rooms[socket.roomCode];
    if (!room?.state) return;
    const res = game.resolveSwapTarget(room.state, socket.id, targetPlayerId);
    if (res.error) return socket.emit('errorMsg', res.error);
    broadcastState(socket.roomCode);
  });

  socket.on('disconnect', () => {
    const room = rooms[socket.roomCode];
    if (!room) return;
    if (!room.state) {
      room.players = room.players.filter((p) => p.id !== socket.id);
      if (room.players.length === 0) delete rooms[socket.roomCode];
      else {
        if (room.hostId === socket.id) room.hostId = room.players[0].id;
        io.to(socket.roomCode).emit('lobbyUpdate', {
          roomCode: socket.roomCode,
          hostId: room.hostId,
          players: room.players,
        });
      }
    } else {
      const p = room.state.players.find((pl) => pl.id === socket.id);
      if (p) p.eliminated = true;
      broadcastState(socket.roomCode);
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`UNO No Mercy running on port ${PORT}`));
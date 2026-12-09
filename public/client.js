const socket = io();
let myId = null;
let pendingWildCardId = null;

const CARD_LABELS = {
  draw2: { corner: '+2', center: '+2' },
  draw4: { corner: '+4', center: '+4' },
  skip: { corner: '⊘', center: 'SKIP' },
  skip_everyone: { corner: '⊘⊘', center: 'SKIP ALL' },
  reverse: { corner: '⇄', center: 'REV' },
  discard_all: { corner: '✕ALL', center: 'DISC ALL' },
  wild_reverse_draw4: { corner: '⇄+4', center: 'REV +4' },
  wild_draw6: { corner: '+6', center: '+6' },
  wild_draw10: { corner: '+10', center: '+10' },
  wild_roulette: { corner: '◎', center: 'COLOR' },
};

// Maps RED, YELLOW, BLUE, GREEN action cards to your exact filename suffixes
const COLOR_IMAGE_MAP = {
  draw2: '+2',
  draw4: '+4',
  skip: 'SKIP',
  skip_everyone: 'ALLSKIP',
  reverse: 'REVERSE',
  discard_all: 'STACK',
};

// Maps Wild cards to your exact filenames
const WILD_IMAGE_MAP = {
  wild_reverse_draw4: '+4.png',
  wild_draw6: '+6.png',
  wild_draw10: '+10.png',
  wild_roulette: 'ROULLETE.png',
};

function getCardImagePath(card) {
  if (card.color === 'wild') {
    const fileName = WILD_IMAGE_MAP[card.type] || `${card.type.toUpperCase()}.png`;
    return `/cards/${encodeURIComponent(fileName)}`;
  }

  const colorPrefix = card.color.toUpperCase(); // RED, YELLOW, BLUE, GREEN
  if (card.type === 'number') {
    return `/cards/${colorPrefix}${card.value}.png`; // e.g., YELLOW1.png, BLUE1.png, GREEN1.png
  }
  const typeSuffix = COLOR_IMAGE_MAP[card.type] || card.type.toUpperCase();
  return `/cards/${colorPrefix}${encodeURIComponent(typeSuffix)}.png`; // e.g., YELLOW+2.png, BLUESKIP.png
}

function renderCardVisuals(cardEl, card) {
  cardEl.className = `card ${card.color} has-image`;
  const imgPath = getCardImagePath(card);

  const isNumber = card.type === 'number';
  const cornerText = isNumber ? card.value : (CARD_LABELS[card.type]?.corner || '?');
  const centerText = isNumber ? card.value : (CARD_LABELS[card.type]?.center || card.type);
  const smallClass = String(centerText).length > 3 ? 'small-text' : '';

  cardEl.innerHTML = `
    <img src="${imgPath}" alt="${card.color} ${card.type}" class="card-img"
         onerror="this.parentElement.classList.remove('has-image'); this.remove();" />
    <span class="card-corner top-left">${cornerText}</span>
    <span class="card-center ${smallClass}">${centerText}</span>
    <span class="card-corner bottom-right">${cornerText}</span>
  `;
}

// Lobby Actions
document.getElementById('join-btn').onclick = () => {
  const playerName = document.getElementById('player-name').value.trim();
  const roomCode = document.getElementById('room-code').value.trim();
  if (!playerName || !roomCode) return alert('Enter your name and a room code.');
  socket.emit('joinRoom', { roomCode, playerName });
};

document.getElementById('start-btn').onclick = () => socket.emit('startGame');

socket.on('lobbyUpdate', ({ roomCode, hostId, players }) => {
  document.getElementById('join-form').classList.add('hidden');
  document.getElementById('waiting-room').classList.remove('hidden');
  document.getElementById('display-room-code').textContent = roomCode;
  document.getElementById('player-count').textContent = players.length;

  const list = document.getElementById('player-list');
  list.innerHTML = players.map((p) => `<li>${p.name} ${p.id === hostId ? '(Host)' : ''}</li>`).join('');

  if (socket.id === hostId && players.length >= 2) {
    document.getElementById('start-btn').classList.remove('hidden');
    document.getElementById('wait-msg').classList.add('hidden');
  }
});

// Game State Updates
socket.on('stateUpdate', (state) => {
  myId = state.myId;
  document.getElementById('lobby-screen').classList.add('hidden');
  document.getElementById('game-screen').classList.remove('hidden');

  // Render Opponents
  const oppBar = document.getElementById('opponents-bar');
  oppBar.innerHTML = state.players
    .filter((p) => p.id !== myId)
    .map((p) => {
      const classes = ['opp-badge'];
      if (p.id === state.turnPlayerId) classes.push('active-turn');
      if (p.eliminated) classes.push('eliminated');
      if (p.cardCount >= 20 && !p.eliminated) classes.push('danger');
      return `<div class="${classes.join(' ')}">
        <div>${p.name}</div>
        <div>${p.eliminated ? 'OUT (25+)' : `${p.cardCount} cards`}</div>
      </div>`;
    })
    .join('');

  // Render Top Discard & Active Color
  const discardEl = document.getElementById('discard-pile');
  renderCardVisuals(discardEl, state.topCard);

  const colorLabel = document.getElementById('color-label');
  colorLabel.textContent = state.currentColor.toUpperCase();
  colorLabel.style.color = state.currentColor === 'yellow' ? '#ffcc00' : state.currentColor;

  // Stack Badge & Turn Banner
  document.getElementById('stack-badge').textContent =
    state.pendingDrawCount > 0 ? `TAKE +${state.pendingDrawCount}` : '';

  const isMyTurn = state.turnPlayerId === myId;
  const activePlayer = state.players.find((p) => p.id === state.turnPlayerId);
  document.getElementById('status-banner').textContent = isMyTurn
    ? (state.pendingDrawCount > 0 ? `YOUR TURN — Stack a Draw card or Take +${state.pendingDrawCount}!` : 'YOUR TURN!')
    : `Waiting for ${activePlayer ? activePlayer.name : '...'}`;

  // Render My Hand
  document.getElementById('my-card-count').textContent = state.myHand.length;
  const handEl = document.getElementById('my-hand');
  handEl.innerHTML = '';
  state.myHand.forEach((card) => {
    const cardDiv = document.createElement('div');
    renderCardVisuals(cardDiv, card);
    cardDiv.onclick = () => {
      if (!isMyTurn) return;
      if (card.color === 'wild') {
        pendingWildCardId = card.id;
        document.getElementById('color-modal-title').textContent =
          card.type === 'wild_roulette' ? 'Choose Color Roulette Target Color' : 'Choose Wild Color';
        document.getElementById('color-modal').classList.remove('hidden');
      } else {
        socket.emit('playCard', { cardId: card.id });
      }
    };
    handEl.appendChild(cardDiv);
  });

  // Handle Pending Action: Optional 7 Card Hand Swap
  document.getElementById('swap-modal').classList.add('hidden');
  if (state.pendingAction?.type === 'CHOOSE_SWAP_TARGET' && state.pendingAction.playerId === myId) {
    const targetsDiv = document.getElementById('swap-targets');
    targetsDiv.innerHTML = '';

    state.players
      .filter((p) => p.id !== myId && !p.eliminated)
      .forEach((p) => {
        const btn = document.createElement('button');
        btn.textContent = `Swap with ${p.name} (${p.cardCount} cards)`;
        btn.onclick = () => {
          socket.emit('chooseSwapTarget', { targetPlayerId: p.id });
          document.getElementById('swap-modal').classList.add('hidden');
        };
        targetsDiv.appendChild(btn);
      });

    const skipBtn = document.createElement('button');
    skipBtn.textContent = "Don't Swap (Keep My Hand)";
    skipBtn.style.background = '#444';
    skipBtn.style.marginTop = '6px';
    skipBtn.onclick = () => {
      socket.emit('chooseSwapTarget', { targetPlayerId: 'NONE' });
      document.getElementById('swap-modal').classList.add('hidden');
    };
    targetsDiv.appendChild(skipBtn);

    document.getElementById('swap-modal').classList.remove('hidden');
  }

  // Winner Check
  if (state.winner) {
    document.getElementById('winner-text').textContent = `${state.winner.name} Wins UNO No Mercy!`;
    document.getElementById('winner-modal').classList.remove('hidden');
  }
});

// Draw Pile Click
document.getElementById('draw-pile').onclick = () => socket.emit('drawCard');

// Color Picker Buttons
document.querySelectorAll('.color-btn').forEach((btn) => {
  btn.onclick = () => {
    const chosenColor = btn.dataset.color;
    document.getElementById('color-modal').classList.add('hidden');
    if (pendingWildCardId) {
      socket.emit('playCard', { cardId: pendingWildCardId, chosenColor });
      pendingWildCardId = null;
    }
  };
});

socket.on('errorMsg', (msg) => alert(msg));
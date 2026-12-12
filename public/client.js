const socket = io();
let myId = null;
let pendingWildCardId = null;

// Track previous state to trigger draw animations only when cards are drawn
let previousHandIds = null;
let previousOpponentCounts = new Map();

// In-memory decoded bitmap cache so cards render instantaneously with zero lag
const decodedImageCache = new Map();

const STACK_RANK = {
  draw2: 1,
  draw4: 2,
  wild_reverse_draw4: 3,
  wild_draw6: 4,
  wild_draw10: 5,
};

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

const COLOR_IMAGE_MAP = {
  draw2: '+2',
  draw4: '+4',
  skip: 'SKIP',
  skip_everyone: 'ALLSKIP',
  reverse: 'REVERSE',
  discard_all: 'STACK',
};

const WILD_IMAGE_MAP = {
  wild_reverse_draw4: '+4.png',
  wild_draw6: '+6.png',
  wild_draw10: '+10.png',
  wild_roulette: 'ROULLETE.png',
};

// Coordinates tuned to stay strictly inside the green table area below the brown rail
const ARCH_PRESETS = {
  1: [{ left: 50, top: 44 }],
  2: [{ left: 32, top: 48 }, { left: 68, top: 48 }],
  3: [{ left: 22, top: 58 }, { left: 50, top: 44 }, { left: 78, top: 58 }],
  4: [{ left: 17, top: 68 }, { left: 38, top: 47 }, { left: 62, top: 47 }, { left: 83, top: 68 }],
  5: [{ left: 14, top: 76 }, { left: 30, top: 54 }, { left: 50, top: 44 }, { left: 70, top: 54 }, { left: 86, top: 76 }],
  6: [{ left: 12, top: 82 }, { left: 25, top: 60 }, { left: 41, top: 46 }, { left: 59, top: 46 }, { left: 75, top: 60 }, { left: 88, top: 82 }],
  7: [
    { left: 10, top: 96 },
    { left: 19, top: 72 },
    { left: 31, top: 52 },
    { left: 44, top: 44 },
    { left: 56, top: 44 },
    { left: 69, top: 52 },
    { left: 81, top: 72 },
  ],
};

function preloadAndDecodeAllAssets() {
  const colors = ['RED', 'YELLOW', 'BLUE', 'GREEN'];
  const nums = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
  const actions = ['+2', '+4', 'SKIP', 'ALLSKIP', 'REVERSE', 'STACK'];
  const wilds = ['+4.png', '+6.png', '+10.png', 'ROULLETE.png', 'BACK.png'];

  const urls = ['/assets/LOGIN.png', '/assets/BASE.png', ...wilds.map((f) => `/cards/${encodeURIComponent(f)}`)];
  colors.forEach((c) => {
    nums.forEach((n) => urls.push(`/cards/${c}${n}.png`));
    actions.forEach((a) => urls.push(`/cards/${c}${encodeURIComponent(a)}.png`));
  });

  urls.forEach((src) => {
    if (decodedImageCache.has(src)) return;
    const img = new Image();
    img.decoding = 'async';
    img.src = src;
    if (img.decode) {
      img.decode()
        .then(() => decodedImageCache.set(src, img))
        .catch(() => {});
    } else {
      img.onload = () => decodedImageCache.set(src, img);
    }
  });
}

preloadAndDecodeAllAssets();

// Animate card(s) flying out of the draw pile toward a target element
function animateDrawFromPile(targetEl, count = 1, toOpponent = false) {
  const drawPileEl = document.getElementById('draw-pile');
  if (!drawPileEl || !targetEl) return;

  const startRect = drawPileEl.getBoundingClientRect();
  const endRect = targetEl.getBoundingClientRect();
  if (!startRect.width || !endRect.width) return;

  const maxCardsToAnimate = Math.min(count, 6);

  for (let i = 0; i < maxCardsToAnimate; i++) {
    setTimeout(() => {
      const flyer = document.createElement('div');
      flyer.className = 'flying-draw-card';
      flyer.style.left = `${startRect.left}px`;
      flyer.style.top = `${startRect.top}px`;
      flyer.style.transform = 'translate3d(0, 0, 0) rotate(0deg) scale(1)';
      flyer.style.opacity = '1';
      document.body.appendChild(flyer);

      // Force layout reflow so the starting position commits before transition
      void flyer.offsetWidth;

      const spreadX = (i - (maxCardsToAnimate - 1) / 2) * (toOpponent ? 6 : 22);
      const targetCenterX = endRect.left + endRect.width / 2 - startRect.width / 2 + spreadX;
      const targetCenterY = endRect.top + endRect.height / 2 - startRect.height / 2;
      const dx = targetCenterX - startRect.left;
      const dy = targetCenterY - startRect.top;
      const endScale = toOpponent ? 0.45 : 1.05;
      const endRotate = (i % 2 === 0 ? 1 : -1) * (8 + i * 3);

      flyer.style.transform = `translate3d(${dx}px, ${dy}px, 0) rotate(${endRotate}deg) scale(${endScale})`;
      flyer.style.opacity = toOpponent ? '0.15' : '0.85';

      setTimeout(() => {
        flyer.remove();
      }, 380);
    }, i * 65);
  }
}

function canPlayCard(card, state) {
  const topCard = state.topCard;
  if (!topCard) return false;

  if (state.pendingDrawCount > 0) {
    const cardRank = STACK_RANK[card.type] || 0;
    const topRank = STACK_RANK[topCard.type] || 0;
    return cardRank > 0 && cardRank >= topRank;
  }

  if (card.color === 'wild') return true;
  if (card.color === state.currentColor) return true;
  if (card.type === 'number' && topCard.type === 'number' && card.value === topCard.value) return true;
  if (card.type !== 'number' && card.type === topCard.type) return true;

  return false;
}

function getCardImagePath(card) {
  if (card.color === 'wild') {
    const fileName = WILD_IMAGE_MAP[card.type] || `${card.type.toUpperCase()}.png`;
    return `/cards/${encodeURIComponent(fileName)}`;
  }

  const colorPrefix = card.color.toUpperCase();
  if (card.type === 'number') {
    return `/cards/${colorPrefix}${card.value}.png`;
  }
  const typeSuffix = COLOR_IMAGE_MAP[card.type] || card.type.toUpperCase();
  return `/cards/${colorPrefix}${encodeURIComponent(typeSuffix)}.png`;
}

function renderCardVisuals(cardEl, card, extraClasses = []) {
  cardEl.className = ['card', card.color, 'has-image', ...extraClasses].join(' ');
  const imgPath = getCardImagePath(card);

  const isNumber = card.type === 'number';
  const cornerText = isNumber ? card.value : (CARD_LABELS[card.type]?.corner || '?');
  const centerText = isNumber ? card.value : (CARD_LABELS[card.type]?.center || card.type);
  const smallClass = String(centerText).length > 3 ? 'small-text' : '';

  cardEl.innerHTML = `
    <span class="card-corner top-left">${cornerText}</span>
    <span class="card-center ${smallClass}">${centerText}</span>
    <span class="card-corner bottom-right">${cornerText}</span>
  `;

  const cached = decodedImageCache.get(imgPath);
  const imgEl = cached ? cached.cloneNode(false) : document.createElement('img');
  imgEl.src = imgPath;
  imgEl.alt = `${card.color} ${card.type}`;
  imgEl.className = 'card-img';
  imgEl.onerror = function () {
    cardEl.classList.remove('has-image');
    imgEl.remove();
  };
  cardEl.prepend(imgEl);
}

function createHandCardElement(card, isMyTurn, state, isNewlyDrawn = false) {
  const cardDiv = document.createElement('div');
  const playable = isMyTurn && canPlayCard(card, state);
  const stateClass = isMyTurn ? (playable ? ['playable'] : ['unplayable']) : ['waiting-turn'];
  if (isNewlyDrawn) stateClass.push('newly-drawn');

  renderCardVisuals(cardDiv, card, stateClass);

  cardDiv.onclick = () => {
    if (!isMyTurn || !playable) return;
    if (card.color === 'wild') {
      pendingWildCardId = card.id;
      document.getElementById('color-modal-title').textContent =
        card.type === 'wild_roulette' ? 'Choose Color Roulette Target Color' : 'Choose Wild Color';
      document.getElementById('color-modal').classList.remove('hidden');
    } else {
      socket.emit('playCard', { cardId: card.id });
    }
  };
  return cardDiv;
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

  // Arrange Opponents in Seat Order Along the Curved Arch
  const myIndex = state.players.findIndex((p) => p.id === myId);
  const orderedOpponents = [];
  if (myIndex !== -1) {
    for (let i = 1; i < state.players.length; i++) {
      orderedOpponents.push(state.players[(myIndex + i) % state.players.length]);
    }
  } else {
    orderedOpponents.push(...state.players.filter((p) => p.id !== myId));
  }

  const archEl = document.getElementById('opponents-arch');
  const coords = ARCH_PRESETS[orderedOpponents.length] || ARCH_PRESETS[7];

  archEl.innerHTML = orderedOpponents
    .map((p, idx) => {
      const pos = coords[idx] || { left: 50, top: 46 };
      const classes = ['opp-badge'];
      if (p.id === state.turnPlayerId) classes.push('active-turn');
      if (p.eliminated) classes.push('eliminated');
      if (p.cardCount >= 20 && !p.eliminated) classes.push('danger');

      return `<div class="${classes.join(' ')}" data-player-id="${p.id}" style="left: ${pos.left}%; top: ${pos.top}%;">
        <div class="opp-name">${p.name}</div>
        <div class="opp-cards">${p.eliminated ? 'OUT (25+)' : `${p.cardCount} cards`}</div>
      </div>`;
    })
    .join('');

  // Trigger draw animation for any opponent whose card count increased (and wasn't a 7-card swap)
  if (previousOpponentCounts.size > 0) {
    orderedOpponents.forEach((p) => {
      const prevCount = previousOpponentCounts.get(p.id);
      if (typeof prevCount === 'number' && p.cardCount > prevCount) {
        const diff = p.cardCount - prevCount;
        // Skip flying animation if card counts were swapped via a 7 card
        const myPrevCount = previousHandIds ? previousHandIds.size : state.myHand.length;
        const wasSevenSwap = state.topCard?.value === 7 && Math.abs(state.myHand.length - myPrevCount) === diff;
        if (!wasSevenSwap) {
          const badgeEl = archEl.querySelector(`.opp-badge[data-player-id="${p.id}"]`);
          animateDrawFromPile(badgeEl, diff, true);
        }
      }
    });
  }
  previousOpponentCounts = new Map(orderedOpponents.map((p) => [p.id, p.cardCount]));

  // Render Top Discard & Right-Side Active Color
  const discardEl = document.getElementById('discard-pile');
  renderCardVisuals(discardEl, state.topCard);

  const colorLabel = document.getElementById('color-label');
  colorLabel.textContent = state.currentColor.toUpperCase();
  const colorHexMap = {
    red: '#ff3b30',
    yellow: '#ffcc00',
    green: '#34c759',
    blue: '#3b82f6',
  };
  colorLabel.style.color = colorHexMap[state.currentColor] || '#ffffff';

  // Stack Badge & Turn Banner
  document.getElementById('stack-badge').textContent =
    state.pendingDrawCount > 0 ? `TAKE +${state.pendingDrawCount}` : '';

  const isMyTurn = state.turnPlayerId === myId && !state.pendingAction;
  const activePlayer = state.players.find((p) => p.id === state.turnPlayerId);
  document.getElementById('status-banner').textContent = isMyTurn
    ? (state.pendingDrawCount > 0 ? `YOUR TURN — STACK OR TAKE +${state.pendingDrawCount}` : 'YOUR TURN')
    : `WAITING FOR ${activePlayer ? activePlayer.name.toUpperCase() : '...'}`;

  // Detect newly drawn cards in your hand
  const currentHandIds = new Set(state.myHand.map((c) => c.id));
  const newlyDrawnIds = new Set();
  if (previousHandIds !== null) {
    state.myHand.forEach((c) => {
      if (!previousHandIds.has(c.id)) {
        newlyDrawnIds.add(c.id);
      }
    });
  }
  previousHandIds = currentHandIds;

  // Render Hand (Single row up to 12 cards; switches to 2-stack layout at 13+ cards)
  const handCount = state.myHand.length;
  document.getElementById('my-card-count').textContent = handCount;

  const handContainerEl = document.getElementById('my-hand-container');
  const handEl = document.getElementById('my-hand');
  const fragment = document.createDocumentFragment();
  const useTwoRows = handCount >= 13;

  if (useTwoRows) {
    handContainerEl.classList.add('two-stack-mode');
    handEl.classList.add('two-rows');

    // Ensure the lower pile always has strictly more cards than the upper pile
    const splitIndex = Math.floor((handCount - 1) / 2);
    const topCards = state.myHand.slice(0, splitIndex);
    const bottomCards = state.myHand.slice(splitIndex);

    const topRow = document.createElement('div');
    topRow.className = 'hand-row top-row';
    topCards.forEach((c) => topRow.appendChild(createHandCardElement(c, isMyTurn, state, newlyDrawnIds.has(c.id))));

    const bottomRow = document.createElement('div');
    bottomRow.className = 'hand-row bottom-row';
    bottomCards.forEach((c) => bottomRow.appendChild(createHandCardElement(c, isMyTurn, state, newlyDrawnIds.has(c.id))));

    fragment.appendChild(topRow);
    fragment.appendChild(bottomRow);
  } else {
    handContainerEl.classList.remove('two-stack-mode');
    handEl.classList.remove('two-rows');

    const singleRow = document.createElement('div');
    singleRow.className = 'hand-row bottom-row';
    state.myHand.forEach((c) => singleRow.appendChild(createHandCardElement(c, isMyTurn, state, newlyDrawnIds.has(c.id))));
    fragment.appendChild(singleRow);
  }

  handEl.innerHTML = '';
  handEl.appendChild(fragment);

  // Trigger flying draw animation from draw pile into your hand when cards were drawn
  if (newlyDrawnIds.size > 0) {
    animateDrawFromPile(handEl, newlyDrawnIds.size, false);
  }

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
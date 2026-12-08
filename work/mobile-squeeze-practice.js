  const cards = ['A♦','2♦','3♦','J♣','Q♣','K♣','4♦','5♦','6♠','7♠','8♠','9♥','10♥'];
  const racks = [...root.querySelectorAll('[data-collected]')];
  const nextPair = get('[data-next]');
  const resetPair = get('[data-reset]');
  let cardIndex = 0;

  function centerSingle() {
    table.dataset.layout = 'single';
  }

  function showRevealedCard(peel,index) {
    const image = document.createElement('img');
    image.alt = suitNames[peel.value.slice(-1)] + rank(peel.value);
    image.src = deckTexture(peel.value).url;
    image.draggable = false;
    racks[index].replaceChildren(image);
  }

  function finishGroup() {
    nextPair.hidden = false;
    setStatus('兩張牌已亮開。');
  }

  function startPracticePair() {
    racks.forEach(rack => rack.replaceChildren());
    nextPair.hidden = true;
    resetPair.disabled = false;
    restorePair([cards[cardIndex],cards[(cardIndex + 1) % cards.length]]);
  }

  resetPair.addEventListener('click',startPracticePair);
  nextPair.addEventListener('click',() => {
    cardIndex = (cardIndex + 2) % cards.length;
    startPracticePair();
  });
  atlas.decode().then(() => {
    startPracticePair();
    resize.observe(table);
  },() => setStatus('牌面載入失敗'));

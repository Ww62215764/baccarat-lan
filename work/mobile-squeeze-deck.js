  function deckTexture(card, {hideIndices = false} = {}) {
    const key = hideIndices ? 'peek:' + card : card;
    if (deckTextures.has(key)) return deckTextures.get(key);
    const picture = document.createElement('canvas');
    picture.width = card ? cardWidth : 210;
    picture.height = card ? cardHeight : 298;
    const ctx = picture.getContext('2d');
    if (card) {
      const sourceX = englishRanks.indexOf(rank(card)) * cardWidth;
      const sourceY = englishSuits.indexOf(card.slice(-1)) * cardHeight;
      ctx.fillStyle = '#fff';
      if (hasNumberPips(card)) {
        ctx.fillRect(0, 0, cardWidth, cardHeight);
        const boxes = facePipBoxes(card);
        for (const [index, [left, top, right, bottom]] of artwork[card].pips.entries()) {
          const [x, y, endX, endY] = boxes[index];
          ctx.drawImage(atlas, sourceX + left, sourceY + top, right - left, bottom - top,
            x, y, endX - x, endY - y);
        }
      } else {
        drawCourtFace(ctx, sourceX, sourceY);
      }
      for (const [index, [left, top, right, bottom]] of artwork[card].indices.entries()) {
        const width = right - left;
        const height = bottom - top;
        ctx.fillRect(left, top, width, height);
        if (!hideIndices) {
          const scale = 0.78;
          const x = index === 0 ? left : right - width * scale;
          const y = index === 0 ? top : bottom - height * scale;
          ctx.drawImage(atlas, sourceX + left, sourceY + top, width, height,
            x, y, width * scale, height * scale);
        }
      }
    } else {
      drawDeckBack(ctx);
    }
    const texture = {picture, url: hideIndices ? null : picture.toDataURL()};
    deckTextures.set(key, texture);
    return texture;
  }

  function hasNumberPips(card) {
    return !['J', 'Q', 'K'].includes(rank(card));
  }

  function drawCourtFace(ctx, sourceX, sourceY) {
    // Bring the long sides of the frame out while keeping the corner artwork in place.
    for (let y = 0; y < cardHeight; y++) {
      const inset = Math.min(y, cardHeight - 1 - y);
      const t = Math.max(0, Math.min(1, (inset - 70) / 28));
      const expansion = 10 * t * t * (3 - 2 * t);
      ctx.drawImage(atlas, sourceX, sourceY + y, cardWidth, 1,
        -expansion, y, cardWidth + 2 * expansion, 1);
    }
  }

  function faceSampleGroups(card, texture) {
    if (texture.sampleGroups) return texture.sampleGroups;
    const pipProbes = [[.5,.5],[.18,.5],[.82,.5],[.5,.15],[.5,.85]];
    texture.sampleGroups = hasNumberPips(card)
      ? facePipBoxes(card).map(([left, top, right, bottom]) => pipProbes.map(([u,v]) => [
          left + (right - left) * u, top + (bottom - top) * v
        ]))
      : courtInkSamples(texture.picture);
    return texture.sampleGroups;
  }

  function courtInkSamples(picture) {
    const {data} = picture.getContext('2d').getImageData(0, 0, cardWidth, cardHeight);
    const groups = [];
    const tileSize = 30;
    for (let top = 4; top < cardHeight - 4; top += tileSize) {
      const bottom = Math.min(top + tileSize, cardHeight - 4);
      for (let left = 4; left < cardWidth - 4; left += tileSize) {
        const right = Math.min(left + tileSize, cardWidth - 4);
        const midX = (left + right - 1) / 2;
        const midY = (top + bottom - 1) / 2;
        let closest;
        let nearest = Infinity;
        for (let y = top; y < bottom; y++) {
          for (let x = left; x < right; x++) {
            const index = 4 * (y * cardWidth + x);
            const ink = Math.min(data[index], data[index + 1], data[index + 2]);
            if (data[index + 3] < 230 || ink >= 215) continue;
            const distance = (x - midX) ** 2 + (y - midY) ** 2;
            if (distance >= nearest) continue;
            nearest = distance;
            closest = [x + .5, y + .5];
          }
        }
        if (closest) groups.push([closest]);
      }
    }
    return groups;
  }

  function facePipBoxes(card) {
    const {pips} = artwork[card];
    const midX = cardWidth / 2;
    const midY = cardHeight / 2;
    // Match the wider marks and slightly inset rows of the photographed cards.
    return pips.map(([left, top, right, bottom]) => {
      const x = midX + ((left + right) / 2 - midX) * 0.92;
      const y = midY + ((top + bottom) / 2 - midY) * 0.96;
      const halfWidth = (right - left) * 0.56;
      const halfHeight = (bottom - top) * 0.49;
      return [x - halfWidth, y - halfHeight, x + halfWidth, y + halfHeight];
    });
  }

  function drawDeckBack(ctx) {
    // Borderless, two-way lattice inspired by Macau casino cards.
    const width = ctx.canvas.width;
    const height = ctx.canvas.height;
    const pitch = 8;
    ctx.fillStyle = '#8c2335';
    ctx.fillRect(0, 0, width, height);
    ctx.strokeStyle = '#e3b6aa';
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    const halfHeight = height / 2;
    const extent = Math.ceil((width + height) / (2 * pitch));
    for (let column = -extent; column <= extent; column++) {
      const x = width / 2 + column * pitch;
      ctx.moveTo(x - halfHeight, 0);
      ctx.lineTo(x + halfHeight, height);
      ctx.moveTo(x + halfHeight, 0);
      ctx.lineTo(x - halfHeight, height);
    }
    ctx.stroke();
  }


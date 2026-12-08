  function solveGripDepth(displacement,radius) {
    const arc = Math.PI * radius;
    let near = 0;
    let far = displacement + arc;
    for (let step = 0; step < 12; step += 1) {
      const depth = (near + far) / 2;
      const laid = radius * Math.sin(Math.min(Math.PI,depth / radius)) - Math.max(0,depth - arc);
      if (depth - laid < displacement) near = depth;
      else far = depth;
    }
    return (near + far) / 2;
  }

  function bendCard(peel,geometry,grab,hand,anchor,track) {
    const dx = hand.x - grab.x;
    const dy = hand.y - grab.y;
    const length = Math.hypot(dx,dy);
    if (length < 1) {
      flattenCard(peel);
      return false;
    }
    const nx = dx / length;
    const ny = dy / length;
    const projection = point => point.x * nx + point.y * ny;
    const limits = geometry.corners.map(projection);
    const start = Math.min(...limits);
    const end = Math.max(...limits);
    const span = end - start;
    const {width,height} = geometry;
    const shorter = Math.min(width,height);
    const radius = shorter * (.115 - .038 * Math.min(1,length / span));
    const contact = projection(grab);
    const stop = anchor ? Math.min(end,projection(anchor) - radius * .24) : end;
    // Moving away from a pinned point places the sheet in tension instead of sliding it.
    if (stop <= start + .5 || (anchor && projection(anchor) < contact - shorter * .05)) {
      flattenCard(peel);
      return false;
    }
    const requested = Math.min(stop,contact + solveGripDepth(length * .91,radius));
    // Ease into contact continuously, including grips placed in the center of the card.
    const pickup = 1 - Math.exp(-(length - .7) / (shorter * .20));
    const crease = start + Math.max(0,requested - start) * pickup;
    const arcLength = Math.PI * radius;
    const renderer = peel.renderer;
    renderer.faceLight = geometry.faceLightAlong(nx,ny);
    const projected = renderer.points.map(point => {
      const distance = Math.max(0,crease - projection(point));
      const angle = Math.min(Math.PI,distance / radius);
      const along = radius * Math.sin(angle) - Math.max(0,distance - arcLength);
      const shift = distance - along;
      const z = radius * (1 - Math.cos(angle));
      const perspective = 1 + z / 440;
      return {
        x:width / 2 + (point.x + shift * nx - width / 2) * perspective + z * .10,
        y:height / 2 + (point.y + shift * ny - height / 2) * perspective - z * .34,
        z,bend:Math.sin(angle)
      };
    });
    const paintOrder = renderer.triangles.map((indices,index) => {
      const [a,b,c] = indices.map(vertex => projected[vertex]);
      return {
        indices,index,a,b,c,area:cross(a,b,c),height:a.z + b.z + c.z,
        left:Math.min(a.x,b.x,c.x),right:Math.max(a.x,b.x,c.x),
        top:Math.min(a.y,b.y,c.y),bottom:Math.max(a.y,b.y,c.y)
      };
    }).sort((first,second) => first.height - second.height);
    if (renderer.gpu) paintGPU(renderer,paintOrder,projected);
    else {
      clearCard(renderer,radius);
      for (const triangle of paintOrder) drawTriangle(renderer,triangle.indices,projected);
    }
    peel.card.dataset.curl = 'bent';
    if (!track) return false;
    noteVisiblePips(renderer,geometry,paintOrder);
    const farEnough = length >= span * .84;
    const seenAll = renderer.seen.size === renderer.pipSamples.length;
    if (farEnough && seenAll && anchor) setCardHint(peel,'鬆開壓牌的手指');
    else if (farEnough && !seenAll && !anchor) setCardHint(peel,'再掀深一點，或換邊咪');
    return farEnough && seenAll && !anchor;
  }

  const table = get('.touch-pad');
  const peels = [...root.querySelectorAll('.card-slot')].map(slot => ({
    slot,
    holder:slot.querySelector('.card-holder'),
    turn:slot.querySelector('[data-turn]'),
    hint:slot.querySelector('.card-hint'),
    contacts:new Map()
  }));
  const turnTaps = new Map();
  const skipTurnClick = new WeakSet();
  let onTurn;

  function setStatus(message) {
    const status = get('[data-status]');
    if (status.textContent !== message) status.textContent = message;
  }

  function setCardHint(peel,message) {
    if (peel.hint.textContent !== message) peel.hint.textContent = message;
  }

  function stopMotion(peel) {
    cancelAnimationFrame(peel.inputFrame);
    cancelAnimationFrame(peel.returnFrame);
    clearTimeout(peel.revealTimer);
    peel.inputFrame = undefined;
  }

  function updateControls() {
    for (const peel of peels) {
      peel.turn.disabled = Boolean(peel.contacts.size || (peel.ready && !peel.revealed));
    }
    const active = peels.filter(peel => !peel.revealed);
    if (!active.length) table.dataset.layout = 'finished';
    else if (active.length === 1 && !active[0].contacts.size && active[0].card?.dataset.curl === 'flat') {
      centerSingle(active[0]);
    }
  }

  function rotateCard(peel) {
    if (peel.turn.disabled) return;
    if (peel.card) {
      stopMotion(peel);
      peel.keyboard = null;
      flattenCard(peel);
    }
    peel.rotation = (peel.rotation + 90) % 360;
    peel.holder.style.setProperty('--turn',peel.rotation + 'deg');
    setCardHint(peel,'');
    onTurn?.(peel);
  }

  function restorePair(values, parked = new Set()) {
    turnTaps.clear();
    table.dataset.layout = values.length - parked.size === 1 ? 'single' : 'pair';
    peels.forEach((peel,index) => {
      stopMotion(peel);
      peel.contacts.clear();
      Object.assign(peel,{gesture:null,keyboard:null,ready:false,revealed:false,rotation:0,
        value:values[index]});
      peel.holder.style.removeProperty('--turn');
      delete peel.slot.dataset.cleared;
      setCardHint(peel,'');
      peel.card = null;
      peel.slot.hidden = !peel.value || parked.has(index);
      if (peel.slot.hidden) {
        peel.holder.replaceChildren();
        peel.revealed = true;
        return;
      }
      const card = document.createElement('button');
      card.className = 'squeeze-card';
      card.type = 'button';
      card.dataset.squeeze = index;
      card.setAttribute('aria-label',index === 0 ? '第一張覆蓋的撲克牌' : '第二張覆蓋的撲克牌');
      card.setAttribute('aria-describedby','squeeze-lab-help');
      card.innerHTML = '<span class="peel-surface" aria-hidden="true"><canvas></canvas></span>';
      peel.holder.replaceChildren(card);
      peel.card = card;
      mountCurl(peel);
    });
    updateControls();
    setStatus('');
  }

  function revealCard(peel) {
    peel.revealed = true;
    showRevealedCard(peel,peels.indexOf(peel));
    peel.holder.replaceChildren();
    peel.slot.dataset.cleared = '';
    peel.card = null;
    setCardHint(peel,'');
    updateControls();
    if (peels.every(item => item.revealed)) finishGroup?.();
  }

  function decideReveal(peel) {
    if (peel.ready) return;
    peel.ready = true;
    peel.gesture = null;
    peel.contacts.clear();
    updateControls();
    peel.revealTimer = setTimeout(() => revealCard(peel),125);
  }

  function driveGesture(peel) {
    peel.inputFrame = undefined;
    const {gesture,contacts} = peel;
    if (!gesture || peel.ready) return;
    const driver = contacts.get(gesture.id);
    if (!driver) return;
    gesture.hand = gesture.geometry.local(driver.x,driver.y);
    const fixed = contacts.get(gesture.hold);
    gesture.anchor = fixed ? gesture.geometry.local(fixed.x,fixed.y) : null;
    if (bendCard(peel,gesture.geometry,gesture.grab,gesture.hand,gesture.anchor,true)) decideReveal(peel);
  }

  function scheduleInput(peel) {
    if (peel.inputFrame == null) peel.inputFrame = requestAnimationFrame(() => driveGesture(peel));
  }

  function releaseBend(peel,previous) {
    cancelAnimationFrame(peel.returnFrame);
    const {geometry,grab,hand,anchor} = previous;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches || Math.hypot(hand.x - grab.x,hand.y - grab.y) < 2) {
      flattenCard(peel);
      return;
    }
    let time;
    const rebound = now => {
      time ??= now;
      const elapsed = (now - time) / 1000;
      // A damped return spreads the first part of the release over a few frames.
      const t = elapsed * 27;
      const fraction = (1 + t) * Math.exp(-t);
      if (fraction < .024) {
        flattenCard(peel);
        updateControls();
        return;
      }
      const at = {x:grab.x + fraction * (hand.x - grab.x),y:grab.y + fraction * (hand.y - grab.y)};
      bendCard(peel,geometry,grab,at,anchor,false);
      peel.returnFrame = requestAnimationFrame(rebound);
    };
    peel.returnFrame = requestAnimationFrame(rebound);
  }

  function peelFor(target) {
    const card = target.closest('[data-squeeze]');
    return card ? peels[Number(card.dataset.squeeze)] : undefined;
  }

  function fitCard(peel) {
    const {width,height} = cardGeometry(peel.card);
    if (width === peel.renderer.width && height === peel.renderer.height) return;
    stopMotion(peel);
    peel.contacts.clear();
    peel.gesture = null;
    peel.keyboard = null;
    delete peel.card.dataset.dragging;
    const {seen} = peel.renderer;
    mountCurl(peel);
    peel.renderer.seen = seen;
  }

  root.addEventListener('pointerdown', event => {
    const turn = event.target.closest('[data-turn]');
    if (turn && event.button === 0 && !turn.disabled) {
      // Track each pointer separately, including a second finger while the other card is held.
      skipTurnClick.delete(turn);
      turnTaps.set(event.pointerId,{turn,x:event.clientX,y:event.clientY,
        secondary:event.pointerType === 'touch' && !event.isPrimary,cancelled:false});
      turn.setPointerCapture(event.pointerId);
      return;
    }
    const peel = peelFor(event.target);
    if (!peel || event.button !== 0 || peel.ready || peel.contacts.size === 2) return;
    if (!peel.contacts.size) fitCard(peel);
    cancelAnimationFrame(peel.returnFrame);
    const {card,contacts,gesture} = peel;
    setCardHint(peel,'');
    const geometry = cardGeometry(card);
    const grab = geometry.local(event.clientX,event.clientY);
    const prior = contacts.keys().next().value;
    contacts.set(event.pointerId,{x:event.clientX,y:event.clientY});
    card.setPointerCapture(event.pointerId);
    card.dataset.dragging = 'true';
    if (!gesture || Math.hypot(gesture.hand.x - gesture.grab.x,gesture.hand.y - gesture.grab.y) < 4) {
      peel.gesture = {geometry,id:event.pointerId,hold:prior,grab,hand:grab,anchor:null};
      flattenCard(peel);
    } else {
      gesture.hold = event.pointerId;
    }
    updateControls();
  });

  root.addEventListener('pointermove', event => {
    const tap = turnTaps.get(event.pointerId);
    if (tap && Math.hypot(event.clientX - tap.x,event.clientY - tap.y) > 12) {
      tap.cancelled = true;
    }
    const peel = peels.find(item => item.contacts.has(event.pointerId));
    if (!peel) return;
    peel.contacts.set(event.pointerId,{x:event.clientX,y:event.clientY});
    scheduleInput(peel);
  });

  function finishFinger(event) {
    const tap = turnTaps.get(event.pointerId);
    if (tap) {
      turnTaps.delete(event.pointerId);
      const rect = tap.turn.getBoundingClientRect();
      const valid = !tap.cancelled && event.type === 'pointerup' && event.clientX >= rect.left && event.clientX <= rect.right &&
          event.clientY >= rect.top && event.clientY <= rect.bottom &&
          Math.hypot(event.clientX - tap.x,event.clientY - tap.y) <= 12;
      // Primary taps use native button activation. Secondary touches may never produce a click.
      if (!valid || tap.secondary) skipTurnClick.add(tap.turn);
      if (valid && tap.secondary) rotateCard(peels[Number(tap.turn.dataset.turn)]);
      return;
    }
    const peel = peels.find(item => item.contacts.has(event.pointerId));
    if (!peel) return;
    const {gesture,contacts} = peel;
    if (gesture?.id === event.pointerId && event.type === 'pointerup') {
      cancelAnimationFrame(peel.inputFrame);
      contacts.set(event.pointerId,{x:event.clientX,y:event.clientY});
      driveGesture(peel);
    }
    contacts.delete(event.pointerId);
    if (peel.gesture && !peel.ready) {
      if (gesture.id === event.pointerId) {
        delete peel.card.dataset.dragging;
        peel.gesture = null;
        releaseBend(peel,gesture);
      } else if (gesture.hold === event.pointerId) {
        gesture.hold = undefined;
        scheduleInput(peel);
      }
    }
    updateControls();
  }
  for (const event of ['pointerup','pointercancel','lostpointercapture']) root.addEventListener(event,finishFinger);

  root.addEventListener('click', event => {
    const button = event.target.closest('[data-turn]');
    if (button && !button.disabled && !skipTurnClick.delete(button)) {
      rotateCard(peels[Number(button.dataset.turn)]);
    }
  });

  root.addEventListener('keydown', event => {
    const turn = event.target.closest('[data-turn]');
    if (turn && (event.key === 'Enter' || event.key === ' ')) skipTurnClick.delete(turn);
    const peel = peelFor(event.target);
    if (!peel || peel.gesture || peel.ready) return;
    const direction = {ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[event.key];
    if (!direction && event.key !== 'Escape') return;
    event.preventDefault();
    stopMotion(peel);
    if (!direction) {
      peel.keyboard = null;
      flattenCard(peel);
      updateControls();
      return;
    }
    const [x,y] = direction;
    const bounds = peel.card.getBoundingClientRect();
    const geometry = cardGeometry(peel.card);
    const fromX = bounds.left + bounds.width * (.5 - x * .44);
    const fromY = bounds.top + bounds.height * (.5 - y * .44);
    const step = Math.min(12,peel.keyboard?.key === event.key ? peel.keyboard.step + 1 : 1);
    peel.keyboard = {key:event.key,step};
    const distance = step * (x ? bounds.width : bounds.height) / 8;
    if (bendCard(peel,geometry,geometry.local(fromX,fromY),geometry.local(fromX + x * distance,fromY + y * distance),null,true)) {
      decideReveal(peel);
    }
  });

  const resize = new ResizeObserver(() => {
    for (const peel of peels) {
      if (!peel.card || peel.ready) continue;
      fitCard(peel);
    }
    if (peels.some(peel => peel.renderer)) updateControls();
  });


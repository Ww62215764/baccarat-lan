  function cardGeometry(card) {
    const surface = card.querySelector('.peel-surface');
    const bounds = surface.getBoundingClientRect();
    const matrix = new DOMMatrix(getComputedStyle(card).transform);
    const width = surface.clientWidth;
    const height = surface.clientHeight;
    const centerX = bounds.left + bounds.width / 2;
    const centerY = bounds.top + bounds.height / 2;
    const table = get('.touch-pad').getBoundingClientRect();
    return {
      width,height,
      corners:[{x:0,y:0},{x:width,y:0},{x:width,y:height},{x:0,y:height}],
      local: (x,y) => ({
        x:(x - centerX) * matrix.a + (y - centerY) * matrix.b + width / 2,
        y:-(x - centerX) * matrix.b + (y - centerY) * matrix.a + height / 2
      }),
      faceLightAlong: (x,y) => .024 * (x * matrix.a - y * matrix.b) +
        .032 * (x * matrix.b + y * matrix.a),
      onTable: (x,y) => {
        const pageX = centerX + (x - width / 2) * matrix.a - (y - height / 2) * matrix.b;
        const pageY = centerY + (x - width / 2) * matrix.b + (y - height / 2) * matrix.a;
        return pageX >= table.left && pageX <= table.right && pageY >= table.top && pageY <= table.bottom;
      }
    };
  }

  function createCardGPU(peel) {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl',{alpha:true,antialias:true,premultipliedAlpha:true});
    if (!gl) return null;
    const compile = (type,source) => {
      const shader = gl.createShader(type);
      gl.shaderSource(shader,source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader,gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
      return shader;
    };
    try {
      const vertex = compile(gl.VERTEX_SHADER,
        'attribute vec2 finish; attribute vec2 artwork; attribute float bend; varying vec2 uv; varying float curve;' +
        'uniform vec3 viewport; void main(){vec2 at=(finish+viewport.zz)/viewport.xy;' +
        'gl_Position=vec4(at.x*2.0-1.0,1.0-at.y*2.0,0.0,1.0);uv=artwork;curve=bend;}');
      const fragment = compile(gl.FRAGMENT_SHADER,
        'precision mediump float; varying vec2 uv; varying float curve; uniform sampler2D reverseSide; uniform sampler2D faceSide; uniform float faceLight;' +
        'void main(){ vec4 t; vec3 ink; if(gl_FrontFacing){t=texture2D(reverseSide,uv);' +
        'ink=mix(t.rgb,vec3(1.0,0.96,0.83),0.15*curve);}else{t=texture2D(faceSide,uv);' +
        'ink=t.rgb*(1.0-curve*(0.055+0.09*curve-faceLight));}gl_FragColor=vec4(ink*t.a,t.a);}');
      const program = gl.createProgram();
      gl.attachShader(program,vertex);
      gl.attachShader(program,fragment);
      gl.linkProgram(program);
      gl.deleteShader(vertex);
      gl.deleteShader(fragment);
      if (!gl.getProgramParameter(program,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
      gl.useProgram(program);
      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
      for (const [name,size,offset] of [['finish',2,0],['artwork',2,8],['bend',1,16]]) {
        const location = gl.getAttribLocation(program,name);
        gl.enableVertexAttribArray(location);
        gl.vertexAttribPointer(location,size,gl.FLOAT,false,20,offset);
      }
      const textures = ['reverseSide','faceSide'].map((name,index) => {
        const texture = gl.createTexture();
        gl.activeTexture(gl.TEXTURE0 + index);
        gl.bindTexture(gl.TEXTURE_2D,texture);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
        gl.uniform1i(gl.getUniformLocation(program,name),index);
        return texture;
      });
      gl.frontFace(gl.CW);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
      gl.clearColor(0,0,0,0);
      const viewport = gl.getUniformLocation(program,'viewport');
      const faceLightUniform = gl.getUniformLocation(program,'faceLight');
      const gpu = {canvas,gl,buffer,textures,viewport,faceLightUniform};
      canvas.dataset.renderer = 'webgl';
      canvas.addEventListener('webglcontextlost',() => {
        peel.gpu = null;
        if (peel.revealed || peel.renderer?.gpu !== gpu) return;
        const renderer = peel.renderer;
        const replacement = document.createElement('canvas');
        renderer.canvas.replaceWith(replacement);
        renderer.gpu = null;
        configureCurlCanvas(renderer,replacement);
        flattenCard(peel);
      });
      return gpu;
    } catch {
      return null;
    }
  }

  function configureCurlCanvas(renderer,canvas) {
    const {scale,pad,width,height,gpu} = renderer;
    renderer.canvas = canvas;
    canvas.width = Math.ceil((width + 2 * pad) * scale);
    canvas.height = Math.ceil((height + 2 * pad) * scale);
    Object.assign(canvas.style,{
      width:canvas.width / scale + 'px',height:canvas.height / scale + 'px',left:-pad + 'px',top:-pad + 'px'
    });
    if (gpu) {
      const {gl,textures,viewport} = gpu;
      gl.viewport(0,0,canvas.width,canvas.height);
      gl.uniform3f(viewport,canvas.width / scale,canvas.height / scale,pad);
      [renderer.back,renderer.face].forEach((picture,index) => {
        gl.activeTexture(gl.TEXTURE0 + index);
        gl.bindTexture(gl.TEXTURE_2D,textures[index]);
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,picture);
      });
    } else {
      canvas.dataset.renderer = 'canvas2d';
      renderer.ctx = canvas.getContext('2d');
      renderer.ctx.setTransform(scale,0,0,scale,pad * scale,pad * scale);
    }
  }

  function paintGPU(renderer,triangles,projected) {
    const {gpu,width,height,points,vertices} = renderer;
    const {gl,buffer} = gpu;
    let offset = 0;
    for (const triangle of triangles) {
      for (const index of triangle.indices) {
        const flat = points[index];
        const curved = projected[index];
        vertices[offset++] = curved.x;
        vertices[offset++] = curved.y;
        vertices[offset++] = flat.x / width;
        vertices[offset++] = flat.y / height;
        vertices[offset++] = curved.bend || 0;
      }
    }
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform1f(gpu.faceLightUniform,renderer.faceLight);
    gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
    gl.bufferData(gl.ARRAY_BUFFER,vertices.subarray(0,offset),gl.DYNAMIC_DRAW);
    gl.drawArrays(gl.TRIANGLES,0,offset / 5);
  }

  function mountCurl(peel) {
    const {card,value:face} = peel;
    const {width,height} = cardGeometry(card);
    const placeholder = card.querySelector('canvas');
    if (peel.gpu === undefined) peel.gpu = createCardGPU(peel);
    const gpu = peel.gpu;
    const canvas = gpu ? gpu.canvas : placeholder;
    if (canvas !== placeholder) placeholder.replaceWith(canvas);
    const pad = Math.ceil(height * .73);
    const scale = Math.min(devicePixelRatio || 1,2);
    const columns = 12;
    const rows = 17;
    const points = [];
    const triangles = [];
    for (let row = 0; row <= rows; row += 1) {
      for (let column = 0; column <= columns; column += 1) {
        points.push({x:column * width / columns,y:row * height / rows});
        if (row >= rows || column >= columns) continue;
        const topLeft = row * (columns + 1) + column;
        const bottomLeft = topLeft + columns + 1;
        triangles.push([topLeft,topLeft + 1,bottomLeft + 1],[topLeft,bottomLeft + 1,bottomLeft]);
      }
    }
    const peekingTexture = deckTexture(face,{hideIndices:true});
    const pipSamples = faceSampleGroups(face,peekingTexture).map(group => group.map(([x,y]) => ({
      x:x * width / cardWidth,
      y:y * height / cardHeight
    })));
    peel.renderer = {
      gpu,scale,pad,width,height,points,triangles,columns,rows,pipSamples,seen:new Set(),faceLight:0,
      vertices:new Float32Array(triangles.length * 15),
      face:peekingTexture.picture,back:deckTexture(null).picture
    };
    configureCurlCanvas(peel.renderer,canvas);
    flattenCard(peel);
  }

  function clearCard(renderer,lift = 0) {
    const {canvas,ctx,scale,pad,width,height} = renderer;
    ctx.clearRect(-pad,-pad,canvas.width / scale,canvas.height / scale);
    const shadow = ctx.createRadialGradient(width * .53,height * .59,0,width * .53,height * .59,height * .57 + lift * .45);
    shadow.addColorStop(0,'rgba(0, 15, 10, .31)');
    shadow.addColorStop(1,'rgba(0, 15, 10, 0)');
    ctx.fillStyle = shadow;
    ctx.fillRect(-pad,-pad,canvas.width / scale,canvas.height / scale);
  }

  function flattenCard(peel) {
    const renderer = peel.renderer;
    if (renderer.gpu) {
      const base = renderer.columns + 1;
      const last = renderer.rows * base;
      paintGPU(renderer,[
        {indices:[0,base - 1,last + base - 1]},{indices:[0,last + base - 1,last]}
      ],renderer.points);
    } else {
      clearCard(renderer);
      renderer.ctx.drawImage(renderer.back,0,0,renderer.width,renderer.height);
    }
    peel.card.dataset.curl = 'flat';
  }

  function drawTriangle(renderer,indices,projection) {
    const {ctx,width,height,points,face,back} = renderer;
    const [a,b,c] = indices.map(index => projection[index]);
    const [p,q,r] = indices.map(index => points[index]);
    const x1 = b.x - a.x;
    const x2 = c.x - a.x;
    const y1 = b.y - a.y;
    const y2 = c.y - a.y;
    const area = x1 * y2 - x2 * y1;
    if (Math.abs(area) < .035) return;
    const u1 = q.x - p.x;
    const u2 = r.x - p.x;
    const v1 = q.y - p.y;
    const v2 = r.y - p.y;
    const inverse = 1 / (u1 * v2 - u2 * v1);
    const aa = (x1 * v2 - x2 * v1) * inverse;
    const bb = (y1 * v2 - y2 * v1) * inverse;
    const cc = (x2 * u1 - x1 * u2) * inverse;
    const dd = (y2 * u1 - y1 * u2) * inverse;
    const centerX = (a.x + b.x + c.x) / 3;
    const centerY = (a.y + b.y + c.y) / 3;
    ctx.save();
    ctx.beginPath();
    for (const point of [a,b,c]) {
      const scale = .38 / (Math.hypot(point.x - centerX,point.y - centerY) || 1);
      ctx.lineTo(point.x + (point.x - centerX) * scale,point.y + (point.y - centerY) * scale);
    }
    ctx.closePath();
    ctx.clip();
    ctx.save();
    ctx.transform(aa,bb,cc,dd,a.x - aa * p.x - cc * p.y,a.y - bb * p.x - dd * p.y);
    ctx.drawImage(area > 0 ? back : face,0,0,width,height);
    ctx.restore();
    const bend = (a.bend + b.bend + c.bend) / 3;
    if (bend > .01) {
      ctx.fillStyle = area > 0 ? 'rgba(255,246,212,' + bend * .15 + ')' :
        'rgba(0,0,0,' + bend * (.055 + .09 * bend - renderer.faceLight) + ')';
      ctx.fillRect(Math.min(a.x,b.x,c.x) - 1,Math.min(a.y,b.y,c.y) - 1,
        Math.max(a.x,b.x,c.x) - Math.min(a.x,b.x,c.x) + 2,Math.max(a.y,b.y,c.y) - Math.min(a.y,b.y,c.y) + 2);
    }
    ctx.restore();
  }

  const cross = (a,b,c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);

  function sampleExposed(renderer,geometry,sample,paintOrder,positions) {
    const sx = sample.x * renderer.columns / renderer.width;
    const sy = sample.y * renderer.rows / renderer.height;
    const column = Math.floor(sx);
    const row = Math.floor(sy);
    const u = sx - column;
    const v = sy - row;
    const upper = u >= v;
    const index = (row * renderer.columns + column) * 2 + (upper ? 0 : 1);
    const order = positions[index];
    const {a,b,c,area} = paintOrder[order];
    if (area >= -.035) return false;
    const [wa,wb,wc] = upper ? [1 - u,u - v,v] : [1 - v,u,v - u];
    const point = {x:wa * a.x + wb * b.x + wc * c.x,y:wa * a.y + wb * b.y + wc * c.y};
    if (!geometry.onTable(point.x,point.y)) return false;
    for (let next = order + 1; next < paintOrder.length; next += 1) {
      const layer = paintOrder[next];
      if (Math.abs(layer.area) <= .035 || point.x < layer.left || point.x > layer.right ||
          point.y < layer.top || point.y > layer.bottom) continue;
      const sign = Math.sign(layer.area);
      if (cross(layer.a,layer.b,point) * sign > .06 &&
          cross(layer.b,layer.c,point) * sign > .06 &&
          cross(layer.c,layer.a,point) * sign > .06) return false;
    }
    return true;
  }

  function noteVisiblePips(renderer,geometry,paintOrder) {
    if (renderer.seen.size === renderer.pipSamples.length) return;
    const positions = [];
    paintOrder.forEach((layer,index) => { positions[layer.index] = index; });
    renderer.pipSamples.forEach((samples,index) => {
      if (!renderer.seen.has(index) && samples.every(sample => sampleExposed(renderer,geometry,sample,paintOrder,positions))) {
        renderer.seen.add(index);
      }
    });
  }


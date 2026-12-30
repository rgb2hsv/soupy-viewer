// WebGL2 renderer: CPU radix sort.
"use strict";

function createGlRenderer() {
  const gl = canvas.getContext("webgl2", { antialias: false, premultipliedAlpha: true, preserveDrawingBuffer: true, depth: true });
  if (!gl) return null;
  const floatTarget = !!gl.getExtension("EXT_color_buffer_float");
  const header = Shaders["gl-header"], common = Shaders["gl-common"];
  const compile = (type, id, defines) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, header + defines.map(d => `#define ${d}\n`).join("") + common + Shaders[id]);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`${id}: ${gl.getShaderInfoLog(s)}`);
    return s;
  };
  const link = (vertex, fragment, attributes = [], defines = []) => {
    const p = gl.createProgram();
    gl.attachShader(p, compile(gl.VERTEX_SHADER, vertex, defines));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fragment, defines));
    attributes.forEach((name, k) => gl.bindAttribLocation(p, k, name));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const uniform = {};
    for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) {
      const name = gl.getActiveUniform(p, i).name.replace(/\[0\]$/, "");
      uniform[name] = gl.getUniformLocation(p, name);
    }
    return { program: p, uniform };
  };
  const programs = {
    soup: link("gl-soup-vertex", "gl-soup-fragment", ["aId"]),
    splats: link("gl-splat-vertex", "gl-splat-fragment", ["aId"]),
    mesh: link("gl-mesh-vertex", "gl-mesh-fragment", ["aPosition", "aColor", "aNormal"]),
    textured: link("gl-mesh-vertex", "gl-mesh-fragment", ["aPosition", "aColor", "aNormal", "aUv"], ["TEXTURED"]),
    meshlets: link("gl-mesh-vertex", "gl-mesh-fragment", ["aPosition", "aColor", "aNormal", "aUv"], ["MESHLETS"]),
    points: link("gl-points-vertex", "gl-points-fragment", ["aPosition", "aColor", "aNormal"]),
  };
  // Both again, in any order, dithered, as opaque things are: for while the camera moves.
  const opaquePrograms = { soup: link("gl-soup-vertex", "gl-soup-fragment", ["aId"], ["OPAQUE"]), splats: link("gl-splat-vertex", "gl-splat-fragment", ["aId"], ["OPAQUE"]) };
  // The same, for the normals that Matcap and Normals blend.
  const layerPrograms = { soup: link("gl-soup-vertex", "gl-soup-fragment", ["aId"], ["LAYER"]), splats: link("gl-splat-vertex", "gl-splat-fragment", ["aId"], ["LAYER"]) };
  const shade = link("gl-resolve-vertex", "gl-shade-fragment");
  const overlayProgram = link("gl-overlay-vertex", "gl-overlay-fragment", ["aFrom", "aTo", "aColor"]);
  const resolve = link("gl-resolve-vertex", "gl-resolve-fragment"), resolveFilled = link("gl-resolve-vertex", "gl-resolve-fragment", [], ["FILL"]);
  const [seed, grow, shrink] = ["SEED", "GROW", "SHRINK"].map(d => link("gl-resolve-vertex", "gl-fill-fragment", [], [d]));
  const blur = link("gl-resolve-vertex", "gl-blur-fragment");
  // The capture's cameras: a line or a ball each instance.
  const overlay = { vao: gl.createVertexArray(), buffer: gl.createBuffer(), count: 0 };
  gl.bindVertexArray(overlay.vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, overlay.buffer);
  [[4, 0], [3, 16], [3, 28]].forEach(([size, offset], k) => {
    gl.enableVertexAttribArray(k);
    gl.vertexAttribPointer(k, size, gl.FLOAT, false, OverlayFloats * 4, offset);
    gl.vertexAttribDivisor(k, 1);
  });
  const instances = gl.createVertexArray(), idBuffer = gl.createBuffer(), empty = gl.createVertexArray();
  gl.bindVertexArray(instances);
  gl.bindBuffer(gl.ARRAY_BUFFER, idBuffer);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribIPointer(0, 1, gl.UNSIGNED_INT, 0, 0);
  gl.vertexAttribDivisor(0, 1);
  gl.bindVertexArray(null);
  let owned = { textures: [], buffers: [], arrays: [] }, scene = null, target = null;
  const stats = { sortMs: null, drawMs: null };
  let fences = []; // each passed once its draw is

  const texture = (data, width, height, internal, format, type, kind = gl.TEXTURE_2D, depth = 1) => {
    const t = gl.createTexture();
    gl.bindTexture(kind, t);
    if (kind === gl.TEXTURE_2D) gl.texImage2D(kind, 0, internal, width, height, 0, format, type, data);
    else gl.texImage3D(kind, 0, internal, width, height, depth, 0, format, type, data);
    gl.texParameteri(kind, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(kind, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(kind, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(kind, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  };

  // A mesh's, with smaller copies of it for where it's far away.
  const sharper = gl.getExtension("EXT_texture_filter_anisotropic");
  const pictureTexture = bitmap => {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    if (sharper) gl.texParameterf(gl.TEXTURE_2D, sharper.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(sharper.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
    return t;
  };

  const unpackPlainly = () => {
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  };
  // Texels of 4 floats, in a row that wraps around the texture's width, from the `from`th on: the end of a line, whole lines, and the start of one.
  const writeTexels = (t, width, from, data) => {
    gl.bindTexture(gl.TEXTURE_2D, t);
    for (let at = from, end = from + data.length / 4; at < end;) {
      const x = at % width, across = Math.min(width - x, end - at), down = x === 0 && across === width ? Math.floor((end - at) / width) : 1;
      gl.texSubImage2D(gl.TEXTURE_2D, 0, x, Math.floor(at / width), across, down, gl.RGBA, gl.FLOAT, data, (at - from) * 4);
      at += across * down;
    }
  };

  // The same of whole numbers, from the first on.
  const writeWords = (t, width, data) => {
    const down = Math.floor(data.length / width), rest = data.length - down * width;
    gl.bindTexture(gl.TEXTURE_2D, t);
    if (down) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, down, gl.RED_INTEGER, gl.UNSIGNED_INT, data, 0);
    if (rest) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, down, rest, 1, gl.RED_INTEGER, gl.UNSIGNED_INT, data, down * width);
  };

  // Far to near: a radix sort of the camera depths (the trainer sorts by its corners' mean depth: the center's).
  // The scene's springls or Gaussians that are in view, into its order: those of the leaves, or all.
  const listVisible = visible => {
    const { order, items } = scene;
    if (!visible) {
      for (let p = 0; p < scene.n; p++) order[p] = p;
      scene.shown = scene.n;
      return;
    }
    let to = 0;
    for (let k = 0; k < visible.blocks; k++) {
      const from = visible.leaves[k] * LeafSize, end = Math.min(items.length, from + LeafSize);
      for (let i = from; i < end; i++) order[to++] = items[i];
    }
    scene.shown = to;
  };
  const giveOrder = () => {
    gl.bindBuffer(gl.ARRAY_BUFFER, idBuffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, scene.order, 0, scene.shown);
  };
  const sortByDepth = (R, T) => {
    const t0 = performance.now(), n = scene.shown, c = scene.centers, keys = scene.keys, f = new Float32Array(1), u = new Uint32Array(f.buffer);
    let from = scene.order, to = scene.scratch;
    for (let i = 0; i < n; i++) {
      const p = from[i];
      f[0] = R[6] * c[p * 3] + R[7] * c[p * 3 + 1] + R[8] * c[p * 3 + 2] + T[2];
      const b = u[0];
      keys[p] = ~(b & 0x80000000 ? ~b : b | 0x80000000) >>> 0;
    }
    const count = new Uint32Array(2048);
    for (let shift = 0; shift < 32; shift += 11) {
      count.fill(0);
      for (let p = 0; p < n; p++) count[(keys[from[p]] >>> shift) & 2047]++;
      for (let i = 0, sum = 0; i < 2048; i++) { const v = count[i]; count[i] = sum; sum += v; }
      for (let p = 0; p < n; p++) to[count[(keys[from[p]] >>> shift) & 2047]++] = from[p];
      [from, to] = [to, from];
    }
    if (from !== scene.order) { scene.scratch = scene.order; scene.order = from; }
    giveOrder();
    return performance.now() - t0;
  };
  // Every uniform a program has, from the view; those it doesn't use are left out.
  const setUniforms = ({ uniform }, v) => {
    const set = (name, fn, ...args) => { if (uniform[name]) gl[fn](uniform[name], ...args); };
    set("uR", "uniformMatrix3fv", true, v.R);
    set("uT", "uniform3fv", v.T);
    set("uEye", "uniform3fv", v.eye);
    set("uLens", "uniform4fv", v.lens);
    set("uSize", "uniform2f", v.W, v.H);
    set("uDepthRange", "uniform2fv", v.depthRange);
    set("uSigma", "uniform1f", v.sigma);
    set("uExponent", "uniform1f", v.exponent);
    set("uBlur", "uniform1f", v.blur);
    set("uPictureBlur", "uniform1f", v.pictureBlur);
    set("uOpacity", "uniform1f", v.opacity);
    set("uBeyond", "uniform1f", v.beyond);
    set("uNear", "uniform1f", v.near);
    set("uOverStep", "uniform1f", v.overStep);
    set("uLineWidth", "uniform1f", v.lineWidth);
    set("uMeshletWidth", "uniform1f", v.meshletWidth);
    set("uUvCells", "uniform1f", v.uvCells);
    set("uPointRadius", "uniform1f", v.pointRadius);
    set("uShape", "uniform1i", v.pointShape);
    set("uJ", "uniform3fv", v.j);
    set("uBases", "uniform1i", v.bases);
    set("uMode", "uniform1i", v.mode);
    set("uOverflow", "uniform1i", v.overflow ? 1 : 0);
    set("uBlend", "uniform1i", v.blend ? 1 : 0);
    set("uCells", "uniform1i", v.cells ? 1 : 0);
    set("uOutline", "uniform1i", v.outline ? 1 : 0);
    set("uPartial", "uniform1i", v.partial ? 1 : 0);
    set("uHasColor", "uniform1i", v.hasColors ? 1 : 0);
    set("uLinePixels", "uniform1f", v.linePixels);
    set("uDataWidth", "uniform1i", scene && scene.dataWidth || 1);
    set("uShTexels", "uniform1i", v.shTexels);
    set("uBackground", "uniform3fv", v.background);
    set("uNormalize", "uniform1i", v.normalize ? 1 : 0);
  };
  // A whole-screen pass of a program over textures, by the names of their uniforms.
  const screenPass = (program, v, textures) => {
    gl.useProgram(program.program);
    setUniforms(program, v);
    Object.entries(textures).forEach(([name, t], i) => {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.uniform1i(program.uniform[name], i);
    });
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  // Two textures to go back and forth between, for the gaps' fill or the blur of the target, made the first time they're needed.
  const makeImage = (width, height) => {
    const t = texture(null, width, height, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT), framebuffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    return { texture: t, framebuffer };
  };
  const makePair = (width, height) => [0, 1].map(() => makeImage(width, height));
  const useScene = (program, v) => {
    gl.useProgram(program.program);
    scene.units.forEach(([kind, name, t], i) => {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(kind, t);
      if (program.uniform[name]) gl.uniform1i(program.uniform[name], i);
    });
    setUniforms(program, v);
  };
  // The uploaded springls or Gaussians, far to near, into the bound framebuffer.
  const drawBlended = (program, v, layer = 0, mean = null) => {
    useScene(program, v);
    if (mean) {
      gl.activeTexture(gl.TEXTURE0 + scene.units.length);
      gl.bindTexture(gl.TEXTURE_2D, mean);
      gl.uniform1i(program.uniform.uMean, scene.units.length);
      gl.uniform1i(program.uniform.uLayer, layer);
    }
    gl.enable(gl.DEPTH_TEST); // only against the overlay
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); // far to near: "over", premultiplied
    gl.bindVertexArray(instances);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, scene.shown);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
  };
  // Matcap or Normals of them, with their normals blended by slerp (gl-common), over what's in the target.
  const drawShaded = v => {
    const layers = target.layers || (target.layers = []), count = v.outline || v.cells ? 3 : 2;
    while (layers.length < count) {
      layers.push(makeImage(v.W, v.H));
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, target.depth);
    }
    for (let k = 0; k < count; k++) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, layers[k].framebuffer);
      gl.clearBufferfv(gl.COLOR, 0, [0, 0, 0, 0]);
      drawBlended(layerPrograms[scene.kind], v, k, layers[k === 0 ? 1 : 0].texture); // the first doesn't read it, but it can't be what's drawn to
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
    gl.bindVertexArray(empty);
    gl.enable(gl.BLEND);
    screenPass(shade, v, { uMean: layers[0].texture, uAway: layers[1].texture, uParts: layers[count === 3 ? 2 : 0].texture });
    gl.disable(gl.BLEND);
  };

  return {
    name: "WebGL2",
    maxTexture: gl.getParameter(gl.MAX_TEXTURE_SIZE),
    sorting: "CPU radix sort",
    blending: floatTarget ? "16-bit float" : "8 bits (no float targets)",
    keepsCoverage: floatTarget, // so it can ignore the background and fill gaps
    stats,
    get busy() { // with draws before
      return this.waiting > 0;
    },
    get waiting() { // how many of them
      while (fences.length && gl.clientWaitSync(fences[0], 0, 0) !== gl.TIMEOUT_EXPIRED) gl.deleteSync(fences.shift());
      return fences.length;
    },
    // When the draws so far are done.
    done() {
      const last = fences[fences.length - 1];
      return new Promise(resolve => { const look = () => { if (this.waiting && fences.includes(last)) setTimeout(look, 2); else resolve(); }; look(); });
    },
    // The scene to draw, in place of the one before it; null for none.
    upload(s) {
      owned.textures.forEach(t => gl.deleteTexture(t));
      owned.buffers.forEach(b => gl.deleteBuffer(b));
      owned.arrays.forEach(a => gl.deleteVertexArray(a));
      owned = { textures: [], buffers: [], arrays: [] };
      scene = null;
      stats.sortMs = stats.drawMs = null;
      if (!s) return;
      unpackPlainly();
      const next = { kind: s.kind, n: s.count, dataWidth: s.dataWidth, units: [] };
      if (s.kind === "mesh" || s.kind === "points" || s.kind === "meshlets") {
        // A mesh's or meshlets' corners, or a point each instance.
        const vao = gl.createVertexArray(), points = s.kind === "points";
        gl.bindVertexArray(vao);
        [[points ? s.centers : s.position, 3, gl.FLOAT, false], [s.color, 4, gl.UNSIGNED_BYTE, true], [s.normal, 4, gl.BYTE, true],
          ...(s.uv ? [[s.uv, 2, gl.FLOAT, false]] : [])].forEach(([data, size, type, normalized], k) => {
          const b = gl.createBuffer();
          gl.bindBuffer(gl.ARRAY_BUFFER, b);
          gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
          gl.enableVertexAttribArray(k);
          gl.vertexAttribPointer(k, size, type, normalized, 0, 0);
          if (points) gl.vertexAttribDivisor(k, 1);
          owned.buffers.push(b);
        });
        if (s.kind === "meshlets") {
          // The chosen meshlets' corners; the array keeps the binding.
          const b = gl.createBuffer();
          gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, b);
          gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, s.cut.indices.byteLength, gl.DYNAMIC_DRAW);
          owned.buffers.push(b);
          next.version = 0;
        }
        gl.bindVertexArray(null);
        owned.arrays.push(vao);
        next.vao = vao;
        next.corners = s.corners;
        if (s.kind === "mesh") {
          const pictures = (s.textures || []).map(t => t.bitmap ? pictureTexture(t.bitmap) : null);
          owned.textures.push(...pictures.filter(t => t));
          next.parts = (s.parts || [{ texture: -1, first: 0, count: s.corners }]).map(p => ({ ...p, picture: pictures[p.texture] || null }));
        }
      } else {
        if (s.kind === "soup") {
          const width = s.dataWidth, rowsFor = texels => Math.max(1, Math.ceil(texels / width));
          const poly = texture(null, width, rowsFor((s.capacity || s.count) * 6), gl.RGBA32F, gl.RGBA, gl.FLOAT), sh = texture(null, width, rowsFor(s.withHarmonics * 15), gl.RGBA32F, gl.RGBA, gl.FLOAT);
          writeTexels(poly, width, 0, s.poly.subarray(0, s.count * 24));
          if (s.sh) writeTexels(sh, width, 0, s.sh.subarray(0, s.withHarmonics * 60));
          // A .zsoup's pages, which come one by one, or a soup PLY's colors in half floats.
          const size = [s.atlasWidth, s.atlasHeight], layers = [gl.TEXTURE_2D_ARRAY, s.layers.length];
          const atlas = s.atlasHalf ? texture(s.atlasHalf, ...size, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, ...layers) : texture(null, ...size, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, ...layers);
          const over = texture(s.over || null, ...size, gl.RGBA16I, gl.RGBA_INTEGER, gl.SHORT, ...layers);
          // Quads' grids of opacities. What isn't in yet is 0, which is solid.
          const opacity = texture(null, width, rowsFor(s.opacityRoom || (s.opacities ? s.opacities.length : 0)), gl.R32UI, gl.RED_INTEGER, gl.UNSIGNED_INT);
          if (s.opacities) writeWords(opacity, width, s.opacities);
          s.atlasHalf = s.over = s.opacities = null;
          Object.assign(next, { poly, sh, atlas, over, opacity });
          owned.textures.push(poly, sh, atlas, over, opacity);
          next.units = [[gl.TEXTURE_2D, "uPoly", poly], [gl.TEXTURE_2D, "uSh", sh], [gl.TEXTURE_2D_ARRAY, "uAtlas", atlas], [gl.TEXTURE_2D_ARRAY, "uOver", over], [gl.TEXTURE_2D, "uTexelOpacity", opacity]];
        } else {
          const splat = texture(s.splat, s.dataWidth, s.splatRows, gl.RGBA32F, gl.RGBA, gl.FLOAT);
          const sh = texture(s.sh, s.dataWidth, s.shRows, gl.RGBA32UI, gl.RGBA_INTEGER, gl.UNSIGNED_INT);
          owned.textures.push(splat, sh);
          next.units = [[gl.TEXTURE_2D, "uSplat", splat], [gl.TEXTURE_2D, "uShHalf", sh]];
        }
        const room = s.capacity || s.count;
        Object.assign(next, { centers: s.centers, order: new Uint32Array(room), keys: new Uint32Array(room), scratch: new Uint32Array(room) });
        gl.bindBuffer(gl.ARRAY_BUFFER, idBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, next.order.byteLength, gl.DYNAMIC_DRAW);
      }
      scene = next;
    },
    // The rest of a soup that's still coming, into the room it has: springls (of the scene that was uploaded), an atlas page, harmonics
    // from a side's row on, and a page's colors past 0 to 1.
    addSpringls(s, from, to) {
      writeTexels(scene.poly, scene.dataWidth, from * 6, s.poly.subarray(from * 24, to * 24));
      scene.n = to;
    },
    // All of the springls or Gaussians, by the leaves of the tree that `visible` in what's drawn is about.
    setLeaves(items) { scene.items = items; },
    addPage(layer, bitmap) {
      unpackPlainly();
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, scene.atlas);
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, bitmap.width, bitmap.height, 1, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
    },
    addHarmonics(row, data) { writeTexels(scene.sh, scene.dataWidth, row * 15, data); },
    addOpacities(words) { writeWords(scene.opacity, scene.dataWidth, words); },
    addOver(layer, texels, width, height) {
      unpackPlainly();
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, scene.over);
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, width, height, 1, gl.RGBA_INTEGER, gl.SHORT, texels);
    },
    // Lines and balls, OverlayFloats numbers each, or null for none.
    setOverlay(data) {
      overlay.count = data ? data.length / OverlayFloats : 0;
      gl.bindBuffer(gl.ARRAY_BUFFER, overlay.buffer);
      gl.bufferData(gl.ARRAY_BUFFER, data || new Float32Array(0), gl.STATIC_DRAW);
    },
    draw(v) {
      const [r, g, b] = v.background;
      if (floatTarget && (!target || target.width !== v.W || target.height !== v.H)) {
        if (target) { gl.deleteTexture(target.texture); gl.deleteRenderbuffer(target.depth); gl.deleteFramebuffer(target.framebuffer); [...(target.fill || []), ...(target.blurred || []), ...(target.layers || [])].forEach(f => { gl.deleteTexture(f.texture); gl.deleteFramebuffer(f.framebuffer); }); }
        const t = texture(null, v.W, v.H, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT);
        const depth = gl.createRenderbuffer();
        gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
        gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, v.W, v.H);
        const framebuffer = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
        target = { width: v.W, height: v.H, texture: t, depth, framebuffer };
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, floatTarget ? target.framebuffer : null);
      gl.viewport(0, 0, v.W, v.H);
      if (floatTarget) gl.clearColor(0, 0, 0, 0); else gl.clearColor(r, g, b, 1); // on a float target the background comes at the end
      gl.clearDepth(1);
      gl.depthMask(true);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      if (overlay.count) {
        // First, and opaque, so what's in front of them covers them.
        gl.useProgram(overlayProgram.program);
        setUniforms(overlayProgram, v);
        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.LESS);
        gl.bindVertexArray(overlay.vao);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, overlay.count);
        gl.bindVertexArray(null);
        gl.disable(gl.DEPTH_TEST);
      }
      if (scene) {
        const program = programs[scene.kind];
        if (scene.order) listVisible(v.visible);
        if (v.opaque) { giveOrder(); stats.sortMs = null; } else if (scene.order) stats.sortMs = sortByDepth(v.R, v.T); // the draw's own time isn't known without timer queries
        if (scene.kind === "meshlets" || scene.kind === "points") {
          gl.useProgram(program.program);
          setUniforms(program, v);
        }
        if (scene.kind === "mesh") {
          gl.enable(gl.DEPTH_TEST);
          gl.depthFunc(gl.LESS);
          gl.bindVertexArray(scene.vao);
          for (const { picture, first, count } of scene.parts) {
            const p = picture ? programs.textured : program;
            gl.useProgram(p.program);
            setUniforms(p, v);
            if (picture) {
              gl.activeTexture(gl.TEXTURE0);
              gl.bindTexture(gl.TEXTURE_2D, picture);
              gl.uniform1i(p.uniform.uTexture, 0);
            }
            gl.drawArrays(gl.TRIANGLES, first, count);
          }
          gl.disable(gl.DEPTH_TEST);
        } else if (scene.kind === "meshlets") {
          gl.enable(gl.DEPTH_TEST);
          gl.depthFunc(gl.LESS);
          gl.bindVertexArray(scene.vao);
          if (scene.version !== v.cut.version) {
            gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, 0, v.cut.indices, 0, v.cut.corners);
            scene.version = v.cut.version;
          }
          gl.drawElements(gl.TRIANGLES, v.cut.corners, gl.UNSIGNED_INT, 0);
          gl.disable(gl.DEPTH_TEST);
        } else if (scene.kind === "points") {
          gl.enable(gl.DEPTH_TEST);
          gl.depthFunc(gl.LESS);
          gl.bindVertexArray(scene.vao);
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, scene.n);
          gl.disable(gl.DEPTH_TEST);
        } else {
          // Without float targets, the shades are blended.
          if (v.opaque) {
            useScene(opaquePrograms[scene.kind], v);
            gl.enable(gl.DEPTH_TEST);
            gl.depthFunc(gl.LESS);
            gl.bindVertexArray(instances);
            gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, scene.shown);
            gl.disable(gl.DEPTH_TEST);
          } else if (floatTarget && (v.mode === 1 || v.mode === 2)) drawShaded(v); else drawBlended(program, v);
        }
        gl.bindVertexArray(null);
      }
      if (floatTarget) {
        // Clamped to 0 to 1 only now, as the trainer's image is.
        gl.bindVertexArray(empty);
        let picture = target.texture;
        if (v.pictureBlur) {
          // Across, then down.
          const blurred = target.blurred || (target.blurred = makePair(v.W, v.H));
          gl.useProgram(blur.program);
          for (const [k, axis] of [[1, 0], [0, 1]].entries()) {
            gl.uniform2i(blur.uniform.uAxis, ...axis);
            gl.bindFramebuffer(gl.FRAMEBUFFER, blurred[k].framebuffer);
            screenPass(blur, v, { uImage: picture });
            picture = blurred[k].texture;
          }
        }
        if (v.fill) {
          const fill = target.fill || (target.fill = makePair(v.W, v.H));
          gl.bindFramebuffer(gl.FRAMEBUFFER, fill[0].framebuffer);
          screenPass(seed, v, { uImage: picture });
          for (let k = 0; k < 2 * v.fill; k++) {
            gl.bindFramebuffer(gl.FRAMEBUFFER, fill[1 - k % 2].framebuffer);
            screenPass(k < v.fill ? grow : shrink, v, { uImage: fill[k % 2].texture });
          }
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        screenPass(v.fill ? resolveFilled : resolve, v, v.fill ? { uImage: picture, uFill: target.fill[0].texture } : { uImage: picture });
        gl.bindVertexArray(null);
      }
      fences.push(gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0));
      gl.flush();
    },
  };
}

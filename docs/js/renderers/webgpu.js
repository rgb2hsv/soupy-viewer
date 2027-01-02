// WebGPU renderer: GPU radix sort.
"use strict";

// `software`: whether it may be one that runs on the CPU. WebGL2 is likely to have the graphics card even then.
async function createGpuRenderer(software) {
  if (!navigator.gpu) return null;
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
  if (!adapter || adapter.info && adapter.info.isFallbackAdapter && !software) return null;
  const timing = adapter.features.has("timestamp-query");
  // Blending in 32-bit floats where the GPU can, as the trainer composites; else 16-bit.
  const float32 = adapter.features.has("float32-blendable"), targetFormat = float32 ? "rgba32float" : "rgba16float";
  // What KTX2 textures become, best first: [name, feature, format].
  const blocks = [["bc7", "texture-compression-bc", "bc7-rgba-unorm"], ["astc", "texture-compression-astc", "astc-4x4-unorm"], ["etc2", "texture-compression-etc2", "etc2-rgba8unorm"]].filter(([, feature]) => adapter.features.has(feature));
  const device = await adapter.requestDevice({
    requiredFeatures: [...blocks.map(([, feature]) => feature), ...(timing ? ["timestamp-query"] : []), ...(float32 ? ["float32-blendable"] : [])],
    requiredLimits: { maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize, maxBufferSize: adapter.limits.maxBufferSize,
      maxTextureDimension2D: adapter.limits.maxTextureDimension2D, maxColorAttachmentBytesPerSample: adapter.limits.maxColorAttachmentBytesPerSample },
  });
  const context = canvas.getContext("webgpu");
  if (!context) return null;
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: "opaque" });
  let lost = null;
  device.lost.then(info => { lost = info.message; $("error").textContent = `The GPU was lost: ${info.message}`; });

  // Shaders that don't compile leave the pipelines invalid: catch that here and fall back to WebGL2.
  device.pushErrorScope("validation");
  const common = Shaders["gpu-common"];
  const module = (shader, defines = []) => {
    const code = (shader.includes("var<uniform> V") ? common : "") + shader, source = defines.reduce((s, d) => s.replace(new RegExp(`#ifdef ${d}\\n([\\s\\S]*?)#endif`, "g"), "$1"), code)
      .replace(/#ifdef \w+\n[\s\S]*?#endif/g, "")
      .replace(/#ifndef (\w+)\n([\s\S]*?)#endif/g, (all, d, body) => defines.includes(d) ? "" : body);
    return device.createShaderModule({ code: source });
  };
  const depthFormat = "depth32float";
  const blend = { color: { srcFactor: "one", dstFactor: "one-minus-src-alpha" }, alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" } };
  // Springls and Gaussians: far to near, "over", premultiplied; they don't write depth, and are tested only against the
  // overlay's (each at its center's), drawn before them.
  const blended = (m, more = []) => device.createRenderPipeline({
    layout: "auto",
    vertex: { module: m, entryPoint: "vertexMain" },
    fragment: { module: m, entryPoint: "fragmentMain", targets: [{ format: targetFormat, blend }, ...more] },
    primitive: { topology: "triangle-strip" },
    depthStencil: { format: depthFormat, depthWriteEnabled: false, depthCompare: "less-equal" },
  });
  const soupPipeline = blended(module(Shaders["gpu-soup"])), splatPipeline = blended(module(Shaders["gpu-splat"]));
  // Both again, in any order, dithered, as opaque things are: for while the camera moves.
  const opaque = (code, more = []) => {
    const m = module(code, [...more, "OPAQUE"]);
    return device.createRenderPipeline({
      layout: "auto",
      vertex: { module: m, entryPoint: "vertexMain" },
      fragment: { module: m, entryPoint: "fragmentMain", targets: [{ format: targetFormat }] },
      primitive: { topology: "triangle-strip" },
      depthStencil: { format: depthFormat, depthWriteEnabled: true, depthCompare: "less" },
    });
  };
  const opaquePipelines = { soup: opaque(Shaders["gpu-soup"]), splats: opaque(Shaders["gpu-splat"]) };
  // Quads with what their seams' blend needs of them, and the overlay's into the same targets, whose others it leaves alone. Each step of the blend is an entry point.
  const blendsSeams = (float32 ? 16 : 8) + 3 * 8 <= device.limits.maxColorAttachmentBytesPerSample, seamFormats = ["rgba16float", "rgba16float", "rgba16float"];
  const seamSoupPipeline = blendsSeams ? blended(module(Shaders["gpu-soup"], ["SEAMS"]), seamFormats.map(format => ({ format, blend }))) : null;
  const seamsModule = module(Shaders["gpu-seams"]), seamPipelines = {};
  for (const entryPoint of ["edges", "setup", "weights", "first", "relax", "back", "rest", "product", "across", "firstRest", "nextRest", "firstAlong", "nextAlong", "firstStep", "nextDirection", "apply",
    "correction", "gaps", "pictureMeans", "means", "farthest", "between", "fill"]) // for Fill gaps
    seamPipelines[entryPoint] = device.createComputePipeline({ layout: "auto", compute: { module: seamsModule, entryPoint } });
  // The same, for the normals that Matcap and Normals blend, and their shading.
  const layersOf = (code, more = []) => ["MEAN", "AWAY", "PARTS"].map(d => blended(module(code, [...more, "LAYER", d])));
  const layerPipelines = { soup: layersOf(Shaders["gpu-soup"]), splats: layersOf(Shaders["gpu-splat"]) };
  // Gaussians' pipelines; flat ones', 2D Gaussian Splatting's, GStex's and BBSplat's, and those of Texture-GS's, with a texture around them all, are made once there are some.
  const splatPipelines = { blended: splatPipeline, opaque: opaquePipelines.splats, layers: layerPipelines.splats };
  const otherSplats = {};
  const pipelinesAs = (code, ...own) => otherSplats[own] || (otherSplats[own] = { blended: blended(module(code, own)), opaque: opaque(code, own), layers: layersOf(code, own) });
  const shadeModule = module(Shaders["gpu-shade"]);
  const shadePipeline = device.createRenderPipeline({ layout: "auto", vertex: { module: shadeModule, entryPoint: "vertexMain" },
    fragment: { module: shadeModule, entryPoint: "fragmentMain", targets: [{ format: targetFormat, blend }] } });
  const meshModule = module(Shaders["gpu-mesh"]);
  const meshPipeline = device.createRenderPipeline({
    layout: "auto",
    vertex: { module: meshModule, entryPoint: "vertexMain", buffers: [
      { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }] },
      { arrayStride: 4, attributes: [{ shaderLocation: 1, offset: 0, format: "unorm8x4" }] },
      { arrayStride: 4, attributes: [{ shaderLocation: 2, offset: 0, format: "snorm8x4" }] }] },
    fragment: { module: meshModule, entryPoint: "fragmentMain", targets: [{ format: targetFormat }] },
    primitive: { topology: "triangle-list" },
    depthStencil: { format: depthFormat, depthWriteEnabled: true, depthCompare: "less" },
  });
  // A mesh's textured parts.
  const texturedModule = module(Shaders["gpu-mesh"], ["TEXTURED"]);
  const texturedPipeline = device.createRenderPipeline({
    layout: "auto",
    vertex: { module: texturedModule, entryPoint: "vertexMain", buffers: [
      { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }] },
      { arrayStride: 4, attributes: [{ shaderLocation: 1, offset: 0, format: "unorm8x4" }] },
      { arrayStride: 4, attributes: [{ shaderLocation: 2, offset: 0, format: "snorm8x4" }] },
      { arrayStride: 8, attributes: [{ shaderLocation: 3, offset: 0, format: "float32x2" }] }] },
    fragment: { module: texturedModule, entryPoint: "fragmentMain", targets: [{ format: targetFormat }] },
    primitive: { topology: "triangle-list" },
    depthStencil: { format: depthFormat, depthWriteEnabled: true, depthCompare: "less" },
  });
  const smooth = device.createSampler({ addressModeU: "repeat", addressModeV: "repeat", magFilter: "linear", minFilter: "linear", mipmapFilter: "linear", maxAnisotropy: 8 });
  // Meshlets: a mesh's corners with texture coordinates, drawn through the chosen meshlets' indices.
  const meshletModule = module(Shaders["gpu-mesh"], ["MESHLETS"]);
  const meshletPipeline = device.createRenderPipeline({
    layout: "auto",
    vertex: { module: meshletModule, entryPoint: "vertexMain", buffers: [
      { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }] },
      { arrayStride: 4, attributes: [{ shaderLocation: 1, offset: 0, format: "unorm8x4" }] },
      { arrayStride: 4, attributes: [{ shaderLocation: 2, offset: 0, format: "snorm8x4" }] },
      { arrayStride: 8, attributes: [{ shaderLocation: 3, offset: 0, format: "float32x2" }] }] },
    fragment: { module: meshletModule, entryPoint: "fragmentMain", targets: [{ format: targetFormat }] },
    primitive: { topology: "triangle-list" },
    depthStencil: { format: depthFormat, depthWriteEnabled: true, depthCompare: "less" },
  });
  // Points: one square each (an instance), opaque and depth-tested as meshes are.
  const pointModule = module(Shaders["gpu-points"]);
  const [pointPipeline, sizedPointPipeline] = [0, 4].map(stride => device.createRenderPipeline({
    layout: "auto",
    vertex: { module: pointModule, entryPoint: "vertexMain", buffers: [
      { arrayStride: 12, stepMode: "instance", attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }] },
      { arrayStride: 4, stepMode: "instance", attributes: [{ shaderLocation: 1, offset: 0, format: "unorm8x4" }] },
      { arrayStride: 4, stepMode: "instance", attributes: [{ shaderLocation: 2, offset: 0, format: "snorm8x4" }] },
      { arrayStride: stride, stepMode: "instance", attributes: [{ shaderLocation: 3, offset: 0, format: "float32" }] }] }, // stride 0: one for all of them
    fragment: { module: pointModule, entryPoint: "fragmentMain", targets: [{ format: targetFormat }] },
    primitive: { topology: "triangle-strip" },
    depthStencil: { format: depthFormat, depthWriteEnabled: true, depthCompare: "less" },
  }));
  // The capture's cameras: a line or a ball each instance, opaque, drawn first, so what's in front of them covers them.
  const overlayModule = module(Shaders["gpu-overlay"]);
  const overlayGroupLayout = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: {} }] });
  const overlayInto = more => device.createRenderPipeline({
    layout: device.createPipelineLayout({ bindGroupLayouts: [overlayGroupLayout] }),
    vertex: { module: overlayModule, entryPoint: "vertexMain", buffers: [
      { arrayStride: 40, stepMode: "instance", attributes: [{ shaderLocation: 0, offset: 0, format: "float32x4" },
        { shaderLocation: 1, offset: 16, format: "float32x3" }, { shaderLocation: 2, offset: 28, format: "float32x3" }] }] },
    fragment: { module: overlayModule, entryPoint: "fragmentMain", targets: [{ format: targetFormat }, ...more] },
    primitive: { topology: "triangle-strip" },
    depthStencil: { format: depthFormat, depthWriteEnabled: true, depthCompare: "less" },
  });
  const overlayPipeline = overlayInto([]), seamOverlayPipeline = blendsSeams ? overlayInto(seamFormats.map(format => ({ format, writeMask: 0 }))) : null;
  const resolver = defines => {
    const m = module(Shaders["gpu-resolve"], defines);
    return device.createRenderPipeline({ layout: "auto", vertex: { module: m, entryPoint: "vertexMain" }, fragment: { module: m, entryPoint: "fragmentMain", targets: [{ format }] } });
  };
  const resolvePipeline = resolver([]);
  const compute = (code, defines) => device.createComputePipeline({ layout: "auto", compute: { module: module(code, defines), entryPoint: "main" } });
  const radix = Shaders["gpu-radix"];
  const keysPipeline = compute(Shaders["gpu-keys"], []);
  const countPipeline = compute(radix, ["COUNT"]), scanPipeline = compute(radix, ["SCAN"]), scatterPipeline = compute(radix, ["SCATTER"]);
  const [seedPipeline, growPipeline, shrinkPipeline] = ["SEED", "GROW", "SHRINK"].map(d => compute(Shaders["gpu-fill"], [d]));
  const blurPipeline = compute(Shaders["gpu-blur"], []);
  const failure = await device.popErrorScope();
  if (failure) throw new Error(failure.message);

  const viewBuffer = device.createBuffer({ size: 256, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const querySet = timing ? device.createQuerySet({ type: "timestamp", count: 4 }) : null;
  const queryBuffer = timing ? device.createBuffer({ size: 32, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC }) : null;
  const readBuffer = timing ? device.createBuffer({ size: 32, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }) : null;
  let reading = false, drawing = 0;
  let scene = null, target = null, noRoom = false; // for what blends seams and fills gaps
  const stats = { sortMs: null, drawMs: null };
  // Models: what the pipelines have in common, and each kind of pipeline, made once a model needs it.
  const VertexStage = GPUShaderStage.VERTEX, FragmentStage = GPUShaderStage.FRAGMENT, readOnly = { type: "read-only-storage" };
  const modelLayout = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: VertexStage | FragmentStage, buffer: {} }, { binding: 1, visibility: VertexStage | FragmentStage, buffer: readOnly },
    { binding: 2, visibility: VertexStage, buffer: readOnly }, { binding: 3, visibility: VertexStage, buffer: readOnly },
    { binding: 4, visibility: FragmentStage, texture: { viewDimension: "cube" } }, { binding: 5, visibility: FragmentStage, sampler: {} }] });
  const materialLayout = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: FragmentStage, buffer: {} },
    ...[1, 2, 3, 4, 5].map(binding => ({ binding, visibility: FragmentStage, texture: {} })), ...[6, 7, 8, 9, 10].map(binding => ({ binding, visibility: FragmentStage, sampler: {} }))] });
  let environmentPipeline = null; // the last pass, over an environment map
  const modelModules = {}, modelPipelines = new Map(), smallerPipelines = {};
  // `topology`: 0 triangles, 1 lines, 2 points.
  const modelPipeline = (deforms, topology, doubleSided, flipped, through) => {
    const key = [deforms, topology, doubleSided, flipped, through].join();
    if (!modelPipelines.has(key)) {
      const m = modelModules[deforms] || (modelModules[deforms] = module(Shaders["gpu-model"], deforms ? ["DEFORM"] : []));
      modelPipelines.set(key, device.createRenderPipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: [modelLayout, materialLayout] }),
        vertex: { module: m, entryPoint: "vertexMain", buffers: [
          { arrayStride: CornerBytes, attributes: [["float32x3", 0], ["snorm16x4", 12], ["snorm16x4", 20], ["float32x4", 28], ["unorm16x4", 44]].map(([format, offset], shaderLocation) => ({ shaderLocation, offset, format })) },
          ...(deforms ? [{ arrayStride: DeformBytes, attributes: [["uint16x4", 0], ["unorm16x4", 8], ["uint32", 16]].map(([format, offset], k) => ({ shaderLocation: 5 + k, offset, format })) }] : [])] },
        fragment: { module: m, entryPoint: "fragmentMain", targets: [{ format: targetFormat, ...(through ? { blend } : {}) }] },
        primitive: { topology: ["triangle-list", "line-list", "point-list"][topology], cullMode: doubleSided || topology ? "none" : "back", frontFace: flipped ? "cw" : "ccw" },
        depthStencil: { format: depthFormat, depthWriteEnabled: !through, depthCompare: "less" },
      }));
    }
    return modelPipelines.get(key);
  };
  // A mesh's picture, or a model's image as one of its materials' textures, with its smaller levels.
  const modelTexture = ({ image, srgb }) => {
    const block = image.levels && blocks.find(([name]) => name === image.format), format = (block ? block[2] : "rgba8unorm") + (srgb ? "-srgb" : "");
    const { width, height } = image.bitmap || image, size = [width, height], usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST;
    if (block) {
      const t = device.createTexture({ size, format, usage, mipLevelCount: image.levels.length });
      image.levels.forEach((data, mipLevel) => {
        const across = Math.ceil(Math.max(1, width >> mipLevel) / 4), down = Math.ceil(Math.max(1, height >> mipLevel) / 4);
        device.queue.writeTexture({ texture: t, mipLevel }, data, { bytesPerRow: across * 16, rowsPerImage: down }, [across * 4, down * 4]);
      });
      return t;
    }
    const mipLevelCount = 1 + Math.floor(Math.log2(Math.max(width, height))), t = device.createTexture({ size, format, usage: usage | GPUTextureUsage.RENDER_ATTACHMENT, mipLevelCount });
    if (image.levels) device.queue.writeTexture({ texture: t }, image.levels[0], { bytesPerRow: width * 4 }, size);
    else device.queue.copyExternalImageToTexture({ source: image.bitmap }, { texture: t, premultipliedAlpha: false }, size);
    if (!smallerPipelines[format]) {
      const m = module(Shaders["gpu-smaller"]);
      smallerPipelines[format] = device.createRenderPipeline({ layout: "auto", vertex: { module: m, entryPoint: "vertexMain" }, fragment: { module: m, entryPoint: "fragmentMain", targets: [{ format }] } });
    }
    const p = smallerPipelines[format], linear = device.createSampler({ minFilter: "linear", magFilter: "linear" }), encoder = device.createCommandEncoder();
    const views = Array.from({ length: mipLevelCount }, (_, k) => t.createView({ baseMipLevel: k, mipLevelCount: 1 }));
    for (let k = 1; k < mipLevelCount; k++) {
      const pass = encoder.beginRenderPass({ colorAttachments: [{ view: views[k], loadOp: "clear", storeOp: "store" }] });
      pass.setPipeline(p);
      pass.setBindGroup(0, device.createBindGroup({ layout: p.getBindGroupLayout(0), entries: [{ binding: 0, resource: views[k - 1] }, { binding: 1, resource: linear }] }));
      pass.draw(3);
      pass.end();
    }
    device.queue.submit([encoder.finish()]);
    return t;
  };
  // By glTF's numbers, which are WebGL's.
  const samplerOf = ({ wrapS, wrapT, magFilter, minFilter }) => {
    const wrap = w => w === 33071 ? "clamp-to-edge" : w === 33648 ? "mirror-repeat" : "repeat", linear = [9729, 9985, 9987].includes(minFilter), between = [9986, 9987].includes(minFilter);
    return device.createSampler({ addressModeU: wrap(wrapS), addressModeV: wrap(wrapT), magFilter: magFilter === 9728 ? "nearest" : "linear", minFilter: linear ? "linear" : "nearest", mipmapFilter: between ? "linear" : "nearest",
      ...(minFilter < 9984 ? { lodMaxClamp: 0 } : {}), ...(linear && between && magFilter !== 9728 ? { maxAnisotropy: 8 } : {}) });
  };
  // An environment map, or without one, what stands in for it.
  const cubeTexture = environment => {
    const { size, levels } = environment || { size: 1, levels: [new Uint16Array(24)] };
    const t = device.createTexture({ size: [size, size, 6], format: "rgba16float", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST, mipLevelCount: levels.length });
    levels.forEach((data, mipLevel) => { const side = size >> mipLevel; device.queue.writeTexture({ texture: t, mipLevel }, data, { bytesPerRow: side * 8, rowsPerImage: side }, [side, side, 6]); });
    return t;
  };
  const uploadModel = ({ model }, next) => {
    const { owned } = next, aligned = 256, materials = new ArrayBuffer(Math.max(1, model.materials.length) * aligned);
    next.model = model;
    next.vertexBuffers = [model.corners, ...(model.deform ? [model.deform] : [])].map(data => buffer(data, GPUBufferUsage.VERTEX));
    next.pose = storage(model.pose);
    next.version = model.version;
    const morphs = storage(model.morphs), draws = storage(new Uint32Array(model.draws.flatMap(d => [d.matrixAt, d.morphAt, d.targets, d.weightsAt, d.vertices, d.topology, d.skinned ? 1 : 0, 0])));
    model.materials.forEach((m, k) => {
      new Float32Array(materials, k * aligned, 60).set(m.data);
      new Uint32Array(materials, k * aligned + 240, 3).set([model.lightsAt, model.lights.length, model.environmentAt]);
    });
    const uniforms = buffer(materials, GPUBufferUsage.UNIFORM), blank = device.createTexture({ size: [1, 1], format: "rgba8unorm", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST }), plain = device.createSampler();
    device.queue.writeTexture({ texture: blank }, new Uint8Array([255, 255, 255, 255]), {}, [1, 1]);
    const textures = model.textures.map(t => t.image ? modelTexture(t) : null), views = textures.map(t => t && t.createView()), samplers = model.textures.map(samplerOf), blankView = blank.createView();
    const cube = cubeTexture(model.environment), around = [cube.createView({ dimension: "cube" }), device.createSampler({ minFilter: "linear", magFilter: "linear", mipmapFilter: "linear" })];
    const place = buffer(new Uint32Array([model.environmentAt, 0, 0, 0]), GPUBufferUsage.UNIFORM);
    next.environment = [next.pose, ...around, place];
    owned.push(cube, place, ...next.vertexBuffers, next.pose, morphs, draws, uniforms, blank, ...textures.filter(Boolean));
    next.drawGroup = device.createBindGroup({ layout: modelLayout, entries: entries([viewBuffer, next.pose, morphs, draws, ...around]) });
    next.materialGroups = model.materials.map((m, k) => device.createBindGroup({ layout: materialLayout, entries: [{ binding: 0, resource: { buffer: uniforms, offset: k * aligned, size: aligned } },
      ...m.textures.map((t, i) => ({ binding: 1 + i, resource: t >= 0 && views[t] || blankView })), ...m.textures.map((t, i) => ({ binding: 6 + i, resource: t >= 0 ? samplers[t] : plain }))] }));
    model.draws.forEach((d, k) => { d.index = k; });
  };
  const drawModel = (pass, v) => {
    const { model } = scene, { solid, through } = orderDraws(model, v);
    pass.setBindGroup(0, scene.drawGroup);
    scene.vertexBuffers.forEach((vb, k) => pass.setVertexBuffer(k, vb));
    let pipeline = null, material = -1;
    for (const [list, blends] of [[solid, false], [through, true]]) for (const d of list) {
      const p = modelPipeline(Boolean(model.deform), d.topology, model.materials[d.material].doubleSided, mirrored(model, d), blends);
      if (p !== pipeline) pass.setPipeline(pipeline = p);
      if (d.material !== material) pass.setBindGroup(1, scene.materialGroups[material = d.material]);
      pass.draw(d.count, 1, d.first, d.index);
    }
  };
  const buffer = (data, usage) => {
    const b = device.createBuffer({ size: Math.max(16, Math.ceil(data.byteLength / 4) * 4), usage: usage | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(b, 0, data);
    return b;
  };
  const storage = data => buffer(data, GPUBufferUsage.STORAGE);
  const entries = list => list.map((resource, binding) => ({ binding, resource: resource instanceof GPUTextureView || resource instanceof GPUSampler ? resource : { buffer: resource } }));
  const group = (pipeline, list, index = 0) => device.createBindGroup({ layout: pipeline.getBindGroupLayout(index), entries: entries(list) });
  const overlayGroup = device.createBindGroup({ layout: overlayGroupLayout, entries: entries([viewBuffer]) });
  const workTexture = (width, height) => device.createTexture({ size: [width, height], format: "rgba16float", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT });
  const makePair = (width, height) => [0, 1].map(() => workTexture(width, height));
  const spare = t => t.spare || (t.spare = makePair(t.width, t.height));
  // A target's blurred picture, across and then down, to be used in its place: made the first time it's needed.
  const blurAxes = [[1, 0], [0, 1]].map(axis => buffer(new Int32Array([...axis, 0, 0]), GPUBufferUsage.UNIFORM));
  const makeBlurred = t => {
    const textures = makePair(t.width, t.height), [a, b] = textures.map(x => x.createView());
    return { width: t.width, height: t.height, textures, view: b, across: group(blurPipeline, [blurAxes[0], t.view, a]), down: group(blurPipeline, [blurAxes[1], a, b]),
      group: group(resolvePipeline, [viewBuffer, b]) };
  };
  // The blend of a target's seams and the fill of its gaps, which end up where its blurred picture does, so that the blur can go on from there. The blur's textures are the
  // largest level's d, and the spare ones are the two directions, then the correction and which gaps to fill. Made the first time it's needed.
  const seamSettings = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const makeSolver = t => {
    const blurred = t.blurred || (t.blurred = makeBlurred(t)), [led, done] = blurred.textures.map(x => x.createView()), [kept, direction] = spare(t).map(x => x.createView());
    const textures = [], make = (w, h) => { const x = workTexture(w, h); textures.push(x); return x.createView(); }, levels = [];
    for (let w = t.width, h = t.height; levels.length < 8; w = w + 1 >> 1, h = h + 1 >> 1) {
      levels.push({ w, h, d: levels.length ? [make(w, h), make(w, h)] : [led, done], side: make(w, h), weights: make(w, h) });
      if (Math.min(w, h) < 4) break;
    }
    const across = Math.ceil(t.width / 16), down = Math.ceil(t.height / 16), last = levels.length - 1, [full] = levels;
    const parts = device.createBuffer({ size: across * down * 16, usage: GPUBufferUsage.STORAGE }), steps = device.createBuffer({ size: 64, usage: GPUBufferUsage.STORAGE });
    // Resources by the shader's names for them.
    const bindings = { a: 0, b: 1, c: 2, next: 3, nextToo: 4, e: 5, parts: 6, steps: 7, S: 8 };
    let passes = [];
    const run = (name, x, y, resources) => {
      const pipeline = seamPipelines[name], entries = Object.entries(resources).map(([k, r]) => ({ binding: bindings[k], resource: r instanceof GPUBuffer ? { buffer: r } : r }));
      passes.push({ pipeline, group: device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries }), x, y });
    };
    const over = (name, l, resources) => run(name, Math.ceil(l.w / 8), Math.ceil(l.h / 8), resources);
    // From the largest level to the smallest and back, each ending in d[0], and the largest beginning with it if it `goesOn`.
    const cycle = (side, goesOn = false) => {
      const sideOf = k => k ? levels[k].side : side;
      const relax = (k, from) => over("relax", levels[k], { a: levels[k].d[from], b: sideOf(k), c: levels[k].weights, next: levels[k].d[1 - from] });
      levels.forEach((l, k) => {
        if (goesOn && !k) { relax(0, 0); relax(0, 1); } else over("first", l, { a: sideOf(k), b: l.weights, next: l.d[0] });
        if (k < last) over("rest", levels[k + 1], { a: l.d[0], b: sideOf(k), c: l.weights, next: levels[k + 1].side });
      });
      for (let n = 0; n < 6; n++) relax(last, n % 2);
      for (let k = last - 1; k >= 0; k--) {
        const l = levels[k];
        over("back", l, { a: l.d[0], b: sideOf(k), c: l.weights, e: levels[k + 1].d[0], next: l.d[1] });
        relax(k, 1);
      }
    };
    const halveWeights = () => { for (let k = 0; k < last; k++) over("weights", levels[k + 1], { a: levels[k].weights, next: levels[k + 1].weights }); };
    const solver = { textures, buffers: [parts, steps], views: [full.side, full.weights, direction], across: group(blurPipeline, [blurAxes[0], done, led]), fills: new Map() };
    // What takes the seams out, as far as the two directions. `rest` is a texture for what the first step leaves of the right side, and the second direction goes where the
    // right side was.
    const rest = direction, second = full.side;
    if (blendsSeams) {
      over("edges", full, { a: t.view, b: full.side, c: full.weights, e: direction, next: led, nextToo: done, S: seamSettings });
      over("setup", full, { a: led, b: done, next: full.side, nextToo: full.weights, S: seamSettings });
      halveWeights();
      cycle(full.side);
      run("product", across, down, { a: full.side, b: led, parts });
      run("firstRest", 1, 1, { parts, steps });
      run("across", across, down, { a: led, b: full.weights, next: done, parts });
      run("firstAlong", 1, 1, { parts, steps });
      over("firstStep", full, { a: led, b: done, c: full.side, next: kept, nextToo: rest, steps });
      cycle(rest);
      run("product", across, down, { a: rest, b: led, parts });
      run("nextRest", 1, 1, { parts, steps });
      over("nextDirection", full, { a: led, b: kept, next: second, steps });
      run("across", across, down, { a: second, b: full.weights, next: led, parts });
      run("nextAlong", 1, 1, { parts, steps });
      solver.blend = passes;
      passes = [];
      over("apply", full, { a: t.view, b: kept, c: second, next: done, steps });
      solver.apply = passes; // where no gaps are filled
      passes = [];
      over("correction", full, { a: kept, b: second, next: direction, steps });
      solver.correct = passes; // where they are
    }
    // What fills the gaps up to twice `radius` wide, of the target's picture or, `early`, of one that's blurred already, where the correction would be.
    solver.fill = (radius, early) => {
      const key = `${radius} ${early}`, a = early ? direction : t.view, made = solver.fills.get(key);
      if (made) return made;
      passes = [];
      over("gaps", full, { a, b: direction, next: full.side, nextToo: full.weights, S: seamSettings });
      halveWeights();
      // The sides have the means until the first cycle.
      for (let k = 0; k < last; k++) over(k ? "means" : "pictureMeans", levels[k + 1], k ? { a: levels[k].side, next: levels[k + 1].side } : { a, b: direction, next: levels[1].side, S: seamSettings });
      if (last) over("farthest", levels[last], { a: levels[last].side, next: levels[last].d[0] });
      for (let k = last - 1; k >= 0; k--) over("between", levels[k], { a: levels[k].side, b: levels[k + 1].d[0], next: levels[k].d[0] });
      for (let n = 0; n < 2; n++) cycle(full.side, n > 0 || last > 0);
      // Growing and shrinking take as many steps each, so which gaps to fill ends up where it began.
      const x = Math.ceil(t.width / 8), y = Math.ceil(t.height / 8), turns = pipeline => [group(pipeline, [kept, full.side]), group(pipeline, [full.side, kept])], grow = turns(growPipeline), shrink = turns(shrinkPipeline);
      passes.push({ pipeline: seedPipeline, group: group(seedPipeline, [a, kept]), x, y });
      for (let k = 0; k < 2 * radius; k++) passes.push(k < radius ? { pipeline: growPipeline, group: grow[k % 2], x, y } : { pipeline: shrinkPipeline, group: shrink[k % 2], x, y });
      over("fill", full, { a, b: direction, c: led, e: kept, next: done, S: seamSettings });
      if (solver.fills.size > 8) solver.fills.clear(); // the slider was dragged
      solver.fills.set(key, passes);
      return passes;
    };
    return solver;
  };
  // A target's layers for the normals: a texture each, and the shading of what's in them, made the first time they're needed.
  const makeLayers = (t, count) => {
    const textures = Array.from({ length: count }, () => device.createTexture({ size: [t.width, t.height], format: targetFormat, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING }));
    const views = textures.map(x => x.createView());
    return { textures, views, means: { soup: group(layerPipelines.soup[1], [views[0]], 1), splats: new Map() }, // splats: by their pipelines
      shade: group(shadePipeline, [viewBuffer, views[0], views[1], views[count - 1]]) };
  };
  const meanGroup = (pipelines, { means, views }) => {
    if (!means.splats.has(pipelines)) means.splats.set(pipelines, group(pipelines.layers[1], [views[0]], 1));
    return means.splats.get(pipelines);
  };
  let overlay = null;

  // A radix sort of the depths of up to `room` centers: its passes, and where the order ends up (values[0], after 8 passes). add() gives
  // it centers[from] to centers[to], and from then on it has all those before `to`; reorder() puts them in the order of a tree's leaves,
  // and choose() picks the leaves to sort, or all of them.
  const makeSort = (room, owned) => {
    const made = (size, usage) => { const b = device.createBuffer({ size: Math.max(16, size), usage }); owned.push(b); return b; };
    const centerBuffer = made(room * 16, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
    const keys = [0, 1].map(() => made(room * 4, GPUBufferUsage.STORAGE));
    const values = [0, 1].map(() => made(room * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC));
    const counts = made(Math.ceil(room / 256) * 16 * 4, GPUBufferUsage.STORAGE);
    const leafBuffer = made(Math.ceil(room / 256) * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
    const params = [], passes = [], every = Uint32Array.from({ length: Math.ceil(room / 256) }, (_, k) => k);
    let has = 0, chosen = null; // how many centers there are, and the leaves it was last given
    for (let pass = 0; pass < 8; pass++) {
      params.push(made(16, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST));
      const from = pass % 2, to = 1 - from;
      passes.push({
        count: group(countPipeline, [params[pass], counts, keys[from]]),
        scan: group(scanPipeline, [params[pass], counts]),
        scatter: group(scatterPipeline, [params[pass], counts, keys[from], values[from], keys[to], values[to]]),
      });
    }
    return {
      n: 0, across: 1, down: 0, passes, sorted: values[0], keysGroup: group(keysPipeline, [viewBuffer, centerBuffer, keys[0], values[0], leafBuffer]),
      add(centers, from, to) {
        this.write(centers, from, to, i => i);
        has = to;
      },
      reorder(centers, items) { this.write(centers, 0, items.length, i => items[i]); },
      write(centers, from, to, itemAt) {
        const four = new Float32Array((to - from) * 4), own = new Uint32Array(four.buffer);
        for (let i = from, o = 0; i < to; i++, o += 4) {
          const p = itemAt(i);
          for (let a = 0; a < 3; a++) four[o + a] = centers[p * 3 + a];
          own[o + 3] = p;
        }
        device.queue.writeBuffer(centerBuffer, from * 16, four);
      },
      choose(visible) {
        const leaves = visible ? visible.leaves : every, blocks = visible ? visible.blocks : Math.ceil(has / 256), n = visible ? visible.count : has;
        if (!chosen || chosen.length !== blocks || chosen.some((leaf, k) => leaf !== leaves[k])) {
          chosen = leaves.slice(0, blocks);
          if (blocks) device.queue.writeBuffer(leafBuffer, 0, chosen);
        }
        if (n === this.n) return;
        this.n = n;
        this.across = Math.max(1, Math.min(blocks, 65535));
        this.down = Math.ceil(blocks / this.across);
        params.forEach((b, pass) => device.queue.writeBuffer(b, 0, new Uint32Array([n, pass * 4, blocks, this.across])));
      },
    };
  };

  return {
    name: "WebGPU",
    compressed: blocks.map(([name]) => name), // what decodeKtx2 may make
    maxTexture: device.limits.maxTextureDimension2D,
    sorting: "GPU radix sort",
    blending: float32 ? "32-bit float" : "16-bit float",
    keepsCoverage: true, // so it can ignore the background and fill gaps
    blendsSeams,
    stats,
    get busy() { return drawing > 0; }, // with draws before
    get waiting() { return drawing; }, // how many of them
    // When the draws so far are done.
    done: () => device.queue.onSubmittedWorkDone().catch(() => {}),
    // The scene to draw, in place of the one before it; null for none.
    upload(s) {
      if (scene) for (const b of scene.owned) b.destroy();
      scene = null;
      stats.sortMs = stats.drawMs = null;
      if (!s) return;
      const owned = [], next = { kind: s.kind, owned };
      if (s.kind === "model") uploadModel(s, next);
      else if (s.kind === "mesh") {
        next.vertexBuffers = [s.position, s.color, s.normal, ...(s.uv ? [s.uv] : [])].map(data => buffer(data, GPUBufferUsage.VERTEX));
        const pictures = (s.textures || []).map(t => t.bitmap ? modelTexture({ image: t }) : null), plain = group(meshPipeline, [viewBuffer]);
        owned.push(...next.vertexBuffers, ...pictures.filter(t => t));
        next.parts = (s.parts || [{ texture: -1, first: 0, count: s.corners }]).map(({ texture, first, count }) => pictures[texture]
          ? { first, count, pipeline: texturedPipeline, group: group(texturedPipeline, [viewBuffer, pictures[texture].createView(), smooth]) } : { first, count, pipeline: meshPipeline, group: plain });
      } else if (s.kind === "meshlets") {
        next.vertexBuffers = [s.position, s.color, s.normal, s.uv].map(data => buffer(data, GPUBufferUsage.VERTEX));
        next.indexBuffer = device.createBuffer({ size: Math.max(16, s.cut.indices.byteLength), usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
        next.version = 0;
        owned.push(...next.vertexBuffers, next.indexBuffer);
        next.drawGroup = group(meshletPipeline, [viewBuffer]);
      } else if (s.kind === "points") {
        next.count = s.count;
        next.vertexBuffers = [buffer(s.centers, GPUBufferUsage.VERTEX), buffer(s.color, GPUBufferUsage.VERTEX), buffer(s.normal, GPUBufferUsage.VERTEX), buffer(s.radii || new Float32Array([1]), GPUBufferUsage.VERTEX)];
        owned.push(...next.vertexBuffers);
        next.pipeline = s.radii ? sizedPointPipeline : pointPipeline;
        next.drawGroup = group(next.pipeline, [viewBuffer]);
      } else {
        // A soup that's still coming has room for all of itself.
        next.centers = s.centers;
        next.sort = makeSort(s.capacity || s.count, owned);
        next.sort.add(s.centers, 0, s.count);
        if (s.kind === "soup") {
          const room = (size, data) => {
            const b = device.createBuffer({ size: Math.max(16, size), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
            if (data) device.queue.writeBuffer(b, 0, data);
            return b;
          };
          const quads = s.capacity || s.count, poly = room(quads * (s.lattice ? 128 : 96), s.poly.subarray(0, s.count * 24)), sh = room(Math.max(1, s.withHarmonics) * 240, s.sh && s.sh.subarray(0, s.withHarmonics * 60));
          // The cells' own sizes come after all of the springls.
          next.lattice = s.lattice ? quads : 0;
          if (s.lattice) device.queue.writeBuffer(poly, quads * 96, s.lattice.subarray(0, s.count * 8));
          // A .zsoup's pages, which come one by one, or a soup PLY's colors in half floats.
          const size = [s.atlasWidth, s.atlasHeight, s.layers.length], layout = { bytesPerRow: s.atlasWidth * 8, rowsPerImage: s.atlasHeight };
          const atlas = device.createTexture({ size, format: s.atlasHalf ? "rgba16float" : "rgba8unorm", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT });
          const over = device.createTexture({ size, format: "rgba16sint", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
          if (s.atlasHalf) device.queue.writeTexture({ texture: atlas }, s.atlasHalf, layout, size);
          if (s.over) device.queue.writeTexture({ texture: over }, s.over, layout, size);
          // Quads' grids of opacities. What isn't in yet is 0, which is solid.
          const opacity = room((s.opacityRoom || (s.opacities ? s.opacities.length : 0)) * 4, s.opacities);
          s.atlasHalf = s.over = s.opacities = null;
          owned.push(poly, sh, atlas, over, opacity);
          Object.assign(next, { poly, sh, atlas, over, opacity });
          const list = [viewBuffer, poly, sh, next.sort.sorted, atlas.createView({ dimension: "2d-array" }), over.createView({ dimension: "2d-array" }), opacity];
          next.drawGroup = group(soupPipeline, list);
          next.opaqueGroup = group(opaquePipelines.soup, list);
          next.seamGroup = blendsSeams ? group(seamSoupPipeline, list) : null;
          next.layerGroups = layerPipelines.soup.map(p => group(p, list));
        } else {
          const splat = storage(s.splat.subarray(0, s.count * 16)), sh = storage(s.sh.subarray(0, s.count * s.shTexels * 4));
          owned.push(splat, sh);
          const list = [viewBuffer, splat, sh, next.sort.sorted], pipelines = next.splatPipelines = s.flat ? pipelinesAs(Shaders["gpu-splat"], "FLAT", s.billboards ? "BILLBOARD" : s.texels ? "TEXTURED" : "DISC") : s.texels ? pipelinesAs(Shaders["gpu-splat"], "WRAPPED") : splatPipelines;
          if (s.texels) {
            if (s.texels.byteLength > device.limits.maxStorageBufferBindingSize) throw new Error(`${s.name} has ${s.texelCount.toLocaleString()} texels, more than WebGPU takes on this graphics card`);
            const texels = storage(s.texels);
            owned.push(texels);
            list.push(texels);
          }
          next.drawGroup = group(pipelines.blended, list);
          next.opaqueGroup = group(pipelines.opaque, list);
          next.layerGroups = pipelines.layers.map(p => group(p, list));
        }
      }
      scene = next;
    },
    // The rest of a soup that's still coming, into the room it has: springls (of the scene that was uploaded), an atlas page, harmonics
    // from a side's row on, and a page's colors past 0 to 1.
    addSpringls(s, from, to) {
      device.queue.writeBuffer(scene.poly, from * 96, s.poly, from * 24, (to - from) * 24);
      if (s.lattice) device.queue.writeBuffer(scene.poly, scene.lattice * 96 + from * 32, s.lattice, from * 8, (to - from) * 8);
      scene.sort.add(s.centers, from, to);
    },
    // All of the springls or Gaussians, by the leaves of the tree that `visible` in what's drawn is about.
    setLeaves(items) { scene.sort.reorder(scene.centers, items); },
    addPage(layer, bitmap) {
      device.queue.copyExternalImageToTexture({ source: bitmap }, { texture: scene.atlas, origin: [0, 0, layer], premultipliedAlpha: false }, [bitmap.width, bitmap.height]);
    },
    addHarmonics(row, data) { device.queue.writeBuffer(scene.sh, row * 240, data); },
    addOpacities(words) { device.queue.writeBuffer(scene.opacity, 0, words); },
    addOver(layer, texels, width, height) {
      device.queue.writeTexture({ texture: scene.over, origin: [0, 0, layer] }, texels, { bytesPerRow: width * 8, rowsPerImage: height }, [width, height, 1]);
    },
    // Lines and balls, OverlayFloats numbers each, or null for none.
    setOverlay(data) {
      if (overlay) overlay.buffer.destroy();
      overlay = data && data.length ? { buffer: buffer(data, GPUBufferUsage.VERTEX), count: data.length / OverlayFloats } : null;
    },
    // The last draw's order, far to near (for checking the sort).
    async order() {
      if (!scene || !scene.sort) return null;
      if (!scene.sort.n) return new Uint32Array(0);
      const n = scene.sort.n, b = device.createBuffer({ size: n * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      const e = device.createCommandEncoder();
      e.copyBufferToBuffer(scene.sort.sorted, 0, b, 0, n * 4);
      device.queue.submit([e.finish()]);
      await b.mapAsync(GPUMapMode.READ);
      const o = new Uint32Array(b.getMappedRange().slice(0));
      b.destroy();
      return o;
    },
    draw(v) {
      if (lost) return;
      if (!target || target.width !== v.W || target.height !== v.H) {
        if (target) {
          target.texture.destroy();
          target.depth.destroy();
          for (const made of [target.layers, target.blurred, target.solver]) if (made) made.textures.forEach(t => t.destroy());
          for (const made of [...(target.spare || []), ...(target.solver ? target.solver.buffers : [])]) made.destroy();
        }
        const texture = device.createTexture({ size: [v.W, v.H], format: targetFormat, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
        const depth = device.createTexture({ size: [v.W, v.H], format: depthFormat, usage: GPUTextureUsage.RENDER_ATTACHMENT });
        target = { width: v.W, height: v.H, texture, depth, view: texture.createView(), depthView: depth.createView(),
          group: group(resolvePipeline, [viewBuffer, texture.createView()]) };
      }
      // Without room for it, the picture is drawn with its seams and gaps from the next frame on.
      if ((v.seams || v.fill) && !target.solver && !noRoom) {
        device.pushErrorScope("out-of-memory");
        target.solver = makeSolver(target);
        device.popErrorScope().then(e => { if (e) { noRoom = dirty = true; this.blendsSeams = false; } });
      }
      const solver = noRoom ? null : target.solver, seams = v.seams ? solver : null, fills = v.fill ? solver : null;
      if (seams || fills) device.queue.writeBuffer(seamSettings, 0, new Float32Array([1 / v.seamReach ** 2, 1 / v.seamHold ** 2, v.seams, seams ? 1 : 0]));
      if (scene && scene.sort) scene.sort.choose(v.visible);
      const f = new Float32Array(64), u = new Uint32Array(f.buffer);
      f.set([v.R[0], v.R[1], v.R[2], 0, v.R[3], v.R[4], v.R[5], 0, v.R[6], v.R[7], v.R[8], 0, ...v.T, 0, ...v.eye, 0, ...v.lens,
        v.W, v.H, v.sigma, v.exponent, v.blur, v.opacity, v.beyond, v.bases, ...v.j, v.mode,
        v.overflow ? 1 : 0, v.cells ? 1 : 0, v.outline ? 1 : 0, v.hasColors || v.partial ? 1 : 0, v.depthRange[0], v.depthRange[1], v.near, v.overStep]);
      u.set([scene && scene.sort ? scene.sort.n : 0, scene && scene.sort ? scene.sort.across : 0, v.shTexels, v.blend ? 1 : 0], 44);
      f[48] = v.lineWidth;
      f[49] = v.pointRadius;
      f[50] = v.pointShape;
      f[51] = v.linePixels;
      f[52] = v.meshletWidth;
      f[53] = v.uvCells;
      f[54] = v.opaque ? 1 : 0;
      f[55] = scene && scene.lattice || 0;
      f.set([...v.background, v.normalize ? 1 : 0, ...v.lineColor, v.centered ? 1 : 0], 56);
      device.queue.writeBuffer(viewBuffer, 0, f);
      if (v.cut && scene.version !== v.cut.version) {
        device.queue.writeBuffer(scene.indexBuffer, 0, v.cut.indices, 0, v.cut.corners);
        scene.version = v.cut.version;
      }
      if (scene && scene.model && scene.version !== scene.model.version) {
        device.queue.writeBuffer(scene.pose, 0, scene.model.pose);
        scene.version = scene.model.version;
      }
      const encoder = device.createCommandEncoder();
      const listed = scene && scene.sort && scene.sort.n ? scene.sort : null, sort = v.opaque ? null : listed;
      if (listed) {
        const p = encoder.beginComputePass(timing && sort ? { timestampWrites: { querySet, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } } : {});
        p.setPipeline(keysPipeline);
        p.setBindGroup(0, listed.keysGroup);
        p.dispatchWorkgroups(listed.across, listed.down);
        if (sort) for (const q of sort.passes) { // unsorted, the keys' own order will do
          p.setPipeline(countPipeline);
          p.setBindGroup(0, q.count);
          p.dispatchWorkgroups(sort.across, sort.down);
          p.setPipeline(scanPipeline);
          p.setBindGroup(0, q.scan);
          p.dispatchWorkgroups(1);
          p.setPipeline(scatterPipeline);
          p.setBindGroup(0, q.scatter);
          p.dispatchWorkgroups(sort.across, sort.down);
        }
        p.end();
      }
      const shaded = sort && (v.mode === 1 || v.mode === 2); // from the normals, blended by slerp (gpu-common)
      const pass = encoder.beginRenderPass({
        colorAttachments: [target.view, ...(seams ? seams.views : [])].map(view => ({ view, clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: "clear", storeOp: "store" })), // the background comes at the end
        depthStencilAttachment: { view: target.depthView, depthClearValue: 1, depthLoadOp: "clear", depthStoreOp: shaded ? "store" : "discard" },
        ...(timing ? { timestampWrites: { querySet, beginningOfPassWriteIndex: 2, ...(shaded ? {} : { endOfPassWriteIndex: 3 }) } } : {}),
      });
      if (overlay) {
        pass.setPipeline(seams ? seamOverlayPipeline : overlayPipeline);
        pass.setBindGroup(0, overlayGroup);
        pass.setVertexBuffer(0, overlay.buffer);
        pass.draw(4, overlay.count);
      }
      if (scene) {
        if (scene.kind === "model") drawModel(pass, v);
        else if (scene.kind === "mesh") {
          scene.vertexBuffers.forEach((vb, k) => pass.setVertexBuffer(k, vb));
          for (const p of scene.parts) {
            pass.setPipeline(p.pipeline);
            pass.setBindGroup(0, p.group);
            pass.draw(p.count, 1, p.first);
          }
        } else if (scene.kind === "meshlets") {
          pass.setPipeline(meshletPipeline);
          pass.setBindGroup(0, scene.drawGroup);
          scene.vertexBuffers.forEach((vb, k) => pass.setVertexBuffer(k, vb));
          pass.setIndexBuffer(scene.indexBuffer, "uint32");
          pass.drawIndexed(v.cut.corners);
        } else if (scene.kind === "points") {
          pass.setPipeline(scene.pipeline);
          pass.setBindGroup(0, scene.drawGroup);
          scene.vertexBuffers.forEach((vb, k) => pass.setVertexBuffer(k, vb));
          pass.draw(4, scene.count);
        } else if (!listed) { // none in view
        } else if (v.opaque) {
          pass.setPipeline(scene.kind === "soup" ? opaquePipelines.soup : scene.splatPipelines.opaque);
          pass.setBindGroup(0, scene.opaqueGroup);
          pass.draw(4, listed.n);
        } else if (!shaded) {
          pass.setPipeline(seams ? seamSoupPipeline : scene.kind === "soup" ? soupPipeline : scene.splatPipelines.blended);
          pass.setBindGroup(0, seams ? scene.seamGroup : scene.drawGroup);
          pass.draw(4, sort.n);
        }
      }
      pass.end();
      if (shaded) {
        const count = v.outline || v.cells ? 3 : 2;
        if (target.layers && target.layers.textures.length < count) { target.layers.textures.forEach(t => t.destroy()); target.layers = null; }
        const layers = target.layers || (target.layers = makeLayers(target, count));
        for (let k = 0; k < count; k++) {
          const p = encoder.beginRenderPass({
            colorAttachments: [{ view: layers.views[k], clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: "clear", storeOp: "store" }],
            depthStencilAttachment: { view: target.depthView, depthLoadOp: "load", depthStoreOp: "store" }, // the overlay's
          });
          p.setPipeline((scene.kind === "soup" ? layerPipelines.soup : scene.splatPipelines.layers)[k]);
          p.setBindGroup(0, scene.layerGroups[k]);
          if (k === 1) p.setBindGroup(1, scene.kind === "soup" ? layers.means.soup : meanGroup(scene.splatPipelines, layers));
          p.draw(4, sort.n);
          p.end();
        }
        const p = encoder.beginRenderPass({ colorAttachments: [{ view: target.view, loadOp: "load", storeOp: "store" }],
          ...(timing ? { timestampWrites: { querySet, endOfPassWriteIndex: 3 } } : {}) });
        p.setPipeline(shadePipeline);
        p.setBindGroup(0, layers.shade);
        p.draw(3);
        p.end();
      }
      let picture = target;
      const run = passes => {
        const p = encoder.beginComputePass();
        for (const { pipeline, group, x, y } of passes) { p.setPipeline(pipeline); p.setBindGroup(0, group); p.dispatchWorkgroups(x, y); }
        p.end();
      };
      const x = Math.ceil(v.W / 8), y = Math.ceil(v.H / 8);
      if (v.pictureBlur) for (const b of blurAxes) device.queue.writeBuffer(b, 8, new Float32Array([v.pictureBlur]));
      // What's dithered covers all of a pixel or none of it, until it's blurred. So only then are there gaps to tell from it.
      const early = !!(v.pictureBlur && v.opaque && fills);
      if (early) run((fills.early || (fills.early = [target.blurred.across, group(blurPipeline, [blurAxes[1], target.blurred.textures[0].createView(), spare(target)[1].createView()])]))
        .map(group => ({ pipeline: blurPipeline, group, x, y })));
      if (seams || fills) {
        run([...(seams ? seams.blend : []), ...(seams ? fills ? seams.correct : seams.apply : []), ...(fills ? fills.fill(v.fill, early) : [])]);
        picture = target.blurred;
      }
      if (v.pictureBlur && !early) {
        picture = target.blurred || (target.blurred = makeBlurred(target));
        run([seams || fills ? solver.across : picture.across, picture.down].map(group => ({ pipeline: blurPipeline, group, x, y })));
      }
      const resolve = encoder.beginRenderPass({ colorAttachments: [{ view: context.getCurrentTexture().createView(), loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 1 } }] });
      if (v.environment) {
        resolve.setPipeline(environmentPipeline || (environmentPipeline = resolver(["ENVIRONMENT"])));
        resolve.setBindGroup(0, group(environmentPipeline, [viewBuffer, picture.view, ...scene.environment]));
      } else {
        resolve.setPipeline(resolvePipeline);
        resolve.setBindGroup(0, picture.group);
      }
      resolve.draw(3);
      resolve.end();
      const readNow = timing && !reading && scene;
      if (readNow) {
        encoder.resolveQuerySet(querySet, 0, 4, queryBuffer, 0);
        encoder.copyBufferToBuffer(queryBuffer, 0, readBuffer, 0, 32);
      }
      device.queue.submit([encoder.finish()]);
      drawing++;
      device.queue.onSubmittedWorkDone().catch(() => {}).then(() => { drawing--; });
      if (readNow) {
        reading = true;
        const sorted = !!sort;
        readBuffer.mapAsync(GPUMapMode.READ).then(() => {
          const t = new BigInt64Array(readBuffer.getMappedRange());
          stats.sortMs = sorted ? Number(t[1] - t[0]) / 1e6 : null;
          stats.drawMs = Number(t[3] - t[2]) / 1e6;
          readBuffer.unmap();
          reading = false;
          showStats();
        }).catch(() => { reading = false; });
      }
    },
  };
}

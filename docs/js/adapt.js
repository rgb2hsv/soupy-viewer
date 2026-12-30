// Adapting: while the camera moves or a model plays, a scene that takes too long to draw is drawn with less, and in full again once it stops.
"use strict";

const Budget = 1000 / 30; // what a frame may take, in milliseconds, while the camera moves
const Settled = 150;      // the camera has stopped if it hasn't moved for this long, in milliseconds, though it's still held
// What can be left out, in this order, each on top of those before it: sorting (the depth buffer decides what's in front, and
// what's see-through is dithered) and the harmonics, then pixels, then the blend between texels and the colors past 0 to 1. `of`
// says which kinds of scene have it; the others are opaque already, so for them it's only pixels.
const Savings = [{ opaque: true, of: ["soup", "splats"], says: "depth buffer, no harmonics" }, { opaque: true, of: ["see-through model"], says: "depth buffer" }, { scale: 0.75 }, { scale: 0.5 }, { plain: true, of: ["soup"], says: "plain colors" }, { scale: 0.35 }];
const FullQuality = { opaque: false, plain: false, scale: 1, says: "full" };

// Decides from what frames take, given to took(), what `quality` the next one is drawn with.
function createAdapter(kind = "soup") {
  let savings, used, next, times, tried, changedAt, retry, quality;
  const median = a => [...a].sort((x, y) => x - y)[a.length >> 1];
  const change = now => {
    const on = used.map(u => savings[u.at]), scale = Math.min(1, ...on.map(s => s.scale || 1));
    quality = used.length ? { opaque: on.some(s => s.opaque), plain: on.some(s => s.plain), scale,
      says: [...on.map(s => s.says), scale < 1 && `${Math.round(scale * 100)}% size`].filter(Boolean).join(", ") } : FullQuality;
    times = [];
    changedAt = now;
  };
  const reset = kind => { savings = Savings.filter(s => !s.of || s.of.includes(kind)); used = []; next = 0; tried = null; retry = 5000; change(0); };
  reset(kind);
  return {
    get quality() { return quality; },
    reset, // for a kind of scene
    // A frame of `drawn` quality took `ms`.
    took(drawn, ms, now) {
      if (drawn !== quality) return; // from before a change
      times.push(ms);
      // The first after a change makes its textures too. One that takes several times too long is enough to tell.
      const counted = times.slice(1);
      if (counted.length < (ms > 4 * Budget ? 1 : 4)) return;
      const typical = median(counted.slice(-15));
      if (tried) {
        // The last saving is kept only if it helped: it doesn't if something else has the GPU, or the time goes elsewhere.
        const { before } = tried;
        tried = null;
        if (typical > 0.93 * before) { used.pop(); change(now); return; }
        used[used.length - 1].ratio = before / typical;
      }
      if (typical > Budget) {
        if (next < savings.length) {
          used.push({ at: next++, ratio: 1 });
          tried = { before: typical };
          change(now);
        } else if (now - changedAt > retry) { // those that didn't help may by now
          retry *= 2;
          next = used.length ? used[used.length - 1].at + 1 : 0;
          changedAt = now;
        }
      } else if (used.length && counted.length >= 10 && now - changedAt > 1000 && typical * used[used.length - 1].ratio < 0.7 * Budget) {
        next = used.pop().at; // there's time for it again
        change(now);
      }
    },
  };
}
const adapter = createAdapter();
// What a scene counts as there: a model without see-through materials has nothing to dither.
const seesThrough = s => s.kind === "model" && s.model.draws.some(d => s.model.materials[d.material].mode === 2);
const adaptsAs = s => s && (seesThrough(s) ? "see-through model" : s.kind);

// Whether the camera is on the move: something moves it (a drag, keys, Orbit or the wheel), and it isn't just being held still.
const motion = { was: "", movedAt: -Infinity, wheeledAt: -Infinity };
function cameraMoves(now) {
  const c = camera, is = [c.yaw, c.pitch, c.distance, c.fov, ...c.target, ...c.up].join();
  if (is !== motion.was) { motion.was = is; motion.movedAt = now; }
  const driven = drag || held.size || settings.spin && (scene || capture) || now - motion.wheeledAt < Settled;
  return !!driven && now - motion.movedAt < Settled;
}
const adapts = now => {
  const moves = cameraMoves(now);
  return settings.adapt && scene && (moves || plays());
};

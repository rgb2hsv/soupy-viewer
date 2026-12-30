#include "model.hpp"

#include "scene.hpp"
#include "view.hpp"

#include <cstring>
#include <limits>

namespace soupy
{
Mat4 operator*(const Mat4 &a, const Mat4 &b)
{
    Mat4 out;
    for (size_t c = 0; c < 4; c++) for (size_t r = 0; r < 4; r++) out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    return out;
}
Mat4 matrixOf(const Vec3 &t, const Quat &q, const Vec3 &s)
{
    const auto [x, y, z, w] = q;
    return {(1 - 2 * (y * y + z * z)) * s[0], 2 * (x * y + z * w) * s[0], 2 * (x * z - y * w) * s[0], 0,
        2 * (x * y - z * w) * s[1], (1 - 2 * (x * x + z * z)) * s[1], 2 * (y * z + x * w) * s[1], 0,
        2 * (x * z + y * w) * s[2], 2 * (y * z - x * w) * s[2], (1 - 2 * (x * x + y * y)) * s[2], 0,
        t[0], t[1], t[2], 1};
}

// A channel's value at a time, held before its first and after its last.
static void sampleChannel(const Model::Channel &c, double time, std::vector<double> &out)
{
    using Kind = Model::Channel::Kind;
    const std::vector<float> &times = *c.times, &values = *c.values;
    const size_t last = times.size() - 1, size = c.size, each = c.kind == Kind::Cubic ? 3 * size : size, middle = c.kind == Kind::Cubic ? size : 0;
    out.resize(size);
    const auto at = [&](size_t k, size_t i) { return double(values[k * each + middle + i]); };
    const auto held = [&](size_t k) { for (size_t i = 0; i < size; i++) out[i] = at(k, i); };
    if (time <= times[0]) return held(0);
    if (time >= times[last]) return held(last);
    size_t low = 0, high = last;
    while (high - low > 1) {
        const size_t k = (low + high) / 2;
        (times[k] <= time ? low : high) = k;
    }
    if (c.kind == Kind::Step) return held(low);
    const double span = double(times[high]) - times[low], u = span > 0 ? (time - times[low]) / span : 0;
    const bool turns = c.path == Model::Channel::Path::Rotation;
    if (c.kind == Kind::Cubic) {
        const double uu = u * u, uuu = uu * u;
        for (size_t i = 0; i < size; i++)
            out[i] = (2 * uuu - 3 * uu + 1) * at(low, i) + (uuu - 2 * uu + u) * span * values[low * each + 2 * size + i] + (3 * uu - 2 * uuu) * at(high, i) + (uuu - uu) * span * values[high * each + i];
    } else if (turns) {
        double cosine = 0;
        for (size_t i = 0; i < 4; i++) cosine += at(low, i) * at(high, i);
        const double turn = cosine < 0 ? -1 : 1, angle = std::acos(std::min(1.0, std::abs(cosine))), s = std::sin(angle); // the short way around
        const double from = s > 1e-4 ? std::sin((1 - u) * angle) / s : 1 - u, to = turn * (s > 1e-4 ? std::sin(u * angle) / s : u);
        for (size_t i = 0; i < 4; i++) out[i] = from * at(low, i) + to * at(high, i);
    } else for (size_t i = 0; i < size; i++) out[i] = at(low, i) + (at(high, i) - at(low, i)) * u;
    if (turns) {
        const double l = std::sqrt(out[0] * out[0] + out[1] * out[1] + out[2] * out[2] + out[3] * out[3]);
        if (l > 0) for (double &v : out) v /= l;
    }
}

void poseModel(Model &m, const Model::Clip *clip, double time)
{
    using Path = Model::Channel::Path;
    struct Moved {
        Vec3 t, s;
        Quat r;
        const std::vector<double> *weights = nullptr;
        bool any = false;
    };
    std::map<uint32_t, Moved> moved;
    std::vector<std::vector<double>> sampled(clip ? clip->channels.size() : 0);
    for (size_t k = 0; k < sampled.size(); k++) {
        const Model::Channel &c = clip->channels[k];
        std::vector<double> &v = sampled[k];
        sampleChannel(c, time, v);
        const Model::Node &n = m.nodes[c.node];
        Moved &own = moved.try_emplace(c.node, Moved{n.t, n.s, n.r}).first->second;
        if (c.path == Path::Weights) own.weights = &v;
        else own.any = true;
        if (c.path == Path::Translation) own.t = {v[0], v[1], v[2]};
        if (c.path == Path::Scale) own.s = {v[0], v[1], v[2]};
        if (c.path == Path::Rotation) own.r = {v[0], v[1], v[2], v[3]};
    }
    const auto rows = [&](size_t at, const Mat4 &a) {
        for (size_t r = 0; r < 3; r++) for (size_t c = 0; c < 4; c++) m.pose[(at + r) * 4 + c] = float(a[c * 4 + r]);
    };
    m.world.resize(m.nodes.size());
    for (const uint32_t i : m.order) {
        const Model::Node &n = m.nodes[i];
        const auto found = moved.find(i);
        const Moved *own = found == moved.end() ? nullptr : &found->second;
        const Mat4 local = own && own->any ? matrixOf(own->t, own->r, own->s) : n.matrix ? *n.matrix : matrixOf(n.t, n.r, n.s);
        m.world[i] = n.parent < 0 ? local : m.world[size_t(n.parent)] * local;
        rows(size_t(i) * 3, m.world[i]);
        float *const weights = m.pose.data() + size_t(m.lightsAt - m.weightTexels + n.weightsAt) * 4;
        for (size_t k = 0; k < n.weights.size(); k++) weights[k] = own && own->weights ? float((*own->weights)[k]) : n.weights[k];
    }
    for (const Model::Skin &s : m.skins)
        for (size_t k = 0; k < s.joints.size(); k++) {
            const Mat4 &joint = m.world[s.joints[k]];
            if (s.inverse.empty()) {
                rows(s.matrixAt + k * 3, joint);
                continue;
            }
            Mat4 inverse;
            std::copy_n(s.inverse.begin() + std::ptrdiff_t(k * 16), 16, inverse.begin());
            rows(s.matrixAt + k * 3, joint * inverse);
        }
    for (size_t k = 0; k < m.lights.size(); k++) {
        // They shine along their nodes' -z.
        const Model::Light &l = m.lights[k];
        const Mat4 &a = m.world[l.node];
        const double z = length({a[8], a[9], a[10]}), by = z > 0 ? -1 / z : -1;
        const double texels[16] = {a[12], a[13], a[14], double(l.type), a[8] * by, a[9] * by, a[10] * by, l.range, l.color[0], l.color[1], l.color[2], 0, l.cone[0], l.cone[1], 0, 0};
        for (size_t c = 0; c < 16; c++) m.pose[(m.lightsAt + 4 * k) * 4 + c] = float(texels[c]);
    }
    m.version++;
}

void poseIfMoved(Model &m, const Model::Clip *clip, double time)
{
    if (m.version && m.posedClip == clip && (!clip || m.posedTime == time)) return;
    poseModel(m, clip, time);
    m.posedClip = clip;
    m.posedTime = time;
}

// Where a corner of a draw is in the pose, as the vertex shader has it.
static Vec3 placeCorner(const Model &m, const Model::Draw &d, size_t corner)
{
    float f[3];
    std::memcpy(f, &m.corners[corner * CornerBytes], sizeof f);
    Vec3 p{f[0], f[1], f[2]}, out{};
    struct {
        uint16_t joints[4], weights[4];
        uint32_t vertex;
    } e{};
    static_assert(sizeof e == DeformBytes);
    if (!m.deform.empty()) std::memcpy(&e, &m.deform[corner * DeformBytes], sizeof e);
    for (size_t t = 0; t < d.targets; t++) {
        const double w = m.pose[size_t(d.weightsAt) * 4 + t];
        const float *add = &m.morphs[(d.morphAt + (t * d.vertices + e.vertex) * 3) * 4];
        if (w != 0) for (size_t a = 0; a < 3; a++) p[a] += w * add[a];
    }
    const auto add = [&](size_t at, double w) {
        for (size_t r = 0; r < 3; r++) {
            const float *const row = &m.pose[(at + r) * 4];
            out[r] += w * (row[0] * p[0] + row[1] * p[1] + row[2] * p[2] + row[3]);
        }
    };
    if (!d.skinned) add(d.matrixAt, 1);
    else for (size_t k = 0; k < 4; k++) if (e.weights[k]) add(d.matrixAt + 3 * size_t(e.joints[k]), e.weights[k] / 65535.0);
    return out;
}

// Model::Draw::pulls.
static void findPulls(Model &m)
{
    for (Model::Draw &d : m.draws) if (d.skinned) {
        const size_t every = std::max<size_t>(1, d.count / 3000), n = (d.count + every - 1) / every;
        std::map<uint32_t, std::array<double, 4>> sums;
        for (size_t k = 0; k < d.count; k += every) {
            float p[3];
            uint16_t e[8];
            std::memcpy(p, &m.corners[(d.first + k) * CornerBytes], sizeof p);
            std::memcpy(e, &m.deform[(d.first + k) * DeformBytes], sizeof e);
            for (size_t j = 0; j < 4; j++) if (e[4 + j]) {
                const double w = e[4 + j] / 65535.0 / double(n);
                std::array<double, 4> &sum = sums[e[j]];
                for (size_t a = 0; a < 3; a++) sum[a] += w * p[a];
                sum[3] += w;
            }
        }
        d.pulls.clear();
        for (const auto &[joint, sum] : sums) d.pulls.push_back({d.matrixAt + 3 * joint, sum});
    }
}

// The size of a model's box, by some of its corners as it's posed.
static double sizeOf(const Model &m)
{
    constexpr double Most = std::numeric_limits<double>::infinity();
    Vec3 low{Most, Most, Most}, high{-Most, -Most, -Most};
    size_t total = 0;
    for (const Model::Draw &d : m.draws) total += d.count;
    const size_t every = std::max<size_t>(1, total / 20000);
    for (const Model::Draw &d : m.draws) for (size_t k = 0; k < d.count; k += every) {
        const Vec3 p = placeCorner(m, d, d.first + k);
        if (std::isfinite(p[0]) && std::isfinite(p[1]) && std::isfinite(p[2])) for (size_t a = 0; a < 3; a++) low[a] = std::min(low[a], p[a]), high[a] = std::max(high[a], p[a]);
    }
    return low[0] <= high[0] ? length(high - low) : 0;
}

// As it is when its first clip starts; or if it's tiny then, as one that grows from nothing is, as it is at its largest.
void measureModel(Scene &s)
{
    Model &m = *s.model;
    findPulls(m);
    const Model::Clip *const clip = m.clips.empty() ? nullptr : &m.clips[0];
    double at = 0;
    if (clip && clip->duration > 0) {
        std::array<double, 9> sizes{};
        for (size_t k = 0; k < 9; k++) {
            poseModel(m, clip, clip->duration * double(k) / 8);
            sizes[k] = sizeOf(m);
        }
        const auto most = std::max_element(sizes.begin(), sizes.end());
        if (sizes[0] < 0.1 * *most) at = clip->duration * double(most - sizes.begin()) / 8;
    }
    poseModel(m, clip, at);
    constexpr double Most = std::numeric_limits<double>::infinity();
    Vec3 low{Most, Most, Most}, high{-Most, -Most, -Most}, q{};
    std::vector<double> edges;
    size_t total = 0, seen = 0;
    for (const Model::Draw &d : m.draws) total += d.count;
    const size_t every = 3 * std::max<size_t>(1, total / 600000), some = std::max<size_t>(1, total / every / 20000);
    for (const Model::Draw &d : m.draws)
        for (size_t k = 0; k < d.count; k += every)
            for (size_t c = 0; c < std::min<size_t>(3, d.count - k); c++) {
                const Vec3 p = placeCorner(m, d, d.first + k + c);
                if (!std::isfinite(p[0]) || !std::isfinite(p[1]) || !std::isfinite(p[2])) continue;
                for (size_t a = 0; a < 3; a++) low[a] = std::min(low[a], p[a]), high[a] = std::max(high[a], p[a]);
                if (c == 0 && seen++ % some == 0) for (const double v : p) s.centers.push_back(float(v));
                if (c == 1 && d.topology == 0) edges.push_back(length(p - q));
                q = p;
            }
    if (s.centers.empty()) throw std::runtime_error(s.name + " has no corner that's anywhere");
    s.count = s.capacity = uint32_t(s.centers.size() / 3);
    const double size = length(high - low);
    s.bounds = Bounds{low, high, (low + high) * 0.5, size > 0 ? size : 1};
    double edge = 0;
    if (!edges.empty()) {
        const auto middle = edges.begin() + std::ptrdiff_t(edges.size() / 2);
        std::nth_element(edges.begin(), middle, edges.end());
        edge = *middle;
    }
    s.feature = edge > 0 ? edge : s.bounds->size / 100;
}

DrawOrder orderDraws(const Model &m, const View &v)
{
    DrawOrder out;
    for (const Model::Draw &d : m.draws) (v.mode == 0 && !v.opaque && m.materials[d.material].mode == 2 ? out.through : out.solid).push_back(&d);
    std::stable_sort(out.solid.begin(), out.solid.end(), [](const auto *a, const auto *b) { return a->material < b->material; });
    std::vector<std::pair<double, const Model::Draw *>> far;
    for (const Model::Draw *d : out.through) {
        double z = v.T[2];
        const auto add = [&](size_t at, double x, double y, double zz, double w) {
            for (size_t r = 0; r < 3; r++) {
                const float *const row = &m.pose[(at + r) * 4];
                z += v.R[6 + r] * (row[0] * x + row[1] * y + row[2] * zz + row[3] * w);
            }
        };
        if (!d->skinned) add(d->matrixAt, d->center[0], d->center[1], d->center[2], 1);
        else for (const Model::Draw::Pull &p : d->pulls) add(p.matrixAt, p.sum[0], p.sum[1], p.sum[2], p.sum[3]);
        far.emplace_back(std::isfinite(z) ? z : 0, d);
    }
    std::stable_sort(far.begin(), far.end(), [](const auto &a, const auto &b) { return a.first > b.first; });
    for (size_t k = 0; k < far.size(); k++) out.through[k] = far[k].second;
    return out;
}

bool seesThrough(const Scene &s)
{
    return s.model && std::any_of(s.model->draws.begin(), s.model->draws.end(), [&](const auto &d) { return s.model->materials[d.material].mode == 2; });
}

bool mirrored(const Model &m, const Model::Draw &d)
{
    const auto row = [&](size_t r) { const float *const p = &m.pose[(d.matrixAt + r) * 4]; return Vec3{p[0], p[1], p[2]}; };
    return dot(row(0), cross(row(1), row(2))) < 0;
}
} // namespace soupy

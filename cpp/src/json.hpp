#pragma once
// JSON, read by cereal's copy of RapidJSON.
#include "bytes.hpp"

// What RapidJSON asserts, such as a value's type, is a file's mistake here.
#define CEREAL_RAPIDJSON_ASSERT(x) ((x) ? static_cast<void>(0) : throw std::runtime_error("The JSON isn't laid out as expected"))
#define CEREAL_RAPIDJSON_ASSERT_THROWS 1
#define CEREAL_RAPIDJSON_HAS_STDSTRING 1
// Visual Studio 2026's compiler (19.50) leaves out a shift when it optimizes StrtodDiyFp, and most numbers of 17 digits are then read wrong:
// 1.0000000000000002 as 1.5. So those functions aren't optimized there. The test `logic` reads such numbers.
#if defined(_MSC_VER) && _MSC_VER >= 1950 && !defined(__clang__)
#include <cereal/external/rapidjson/rapidjson.h>
#include <climits>
#include <intrin.h>
#include <limits>
#pragma optimize("", off)
#include <cereal/external/rapidjson/internal/strtod.h>
#pragma optimize("", on)
#endif
#include <cereal/external/rapidjson/document.h>
#include <cereal/external/rapidjson/error/en.h>
#include <cereal/external/rapidjson/stringbuffer.h>
#include <cereal/external/rapidjson/writer.h>

namespace soupy
{
using Json = rapidjson::Value;

inline rapidjson::Document parseJson(ByteSpan bytes, const std::string &name)
{
    if (bytes.size() >= 3 && bytes[0] == 0xef && bytes[1] == 0xbb && bytes[2] == 0xbf) bytes = bytes.subspan(3); // a byte order mark
    rapidjson::Document d;
    d.Parse<rapidjson::kParseFullPrecisionFlag | rapidjson::kParseIterativeFlag>(reinterpret_cast<const char *>(bytes.data()), bytes.size());
    if (d.HasParseError()) throw std::runtime_error(name + " isn't valid JSON: " + rapidjson::GetParseError_En(d.GetParseError()) + format(" (at byte %zu)", d.GetErrorOffset()));
    return d;
}
// A member of an object, or null if it hasn't one or that's null.
inline const Json *member(const Json &o, const char *key)
{
    if (!o.IsObject()) return nullptr;
    const auto m = o.FindMember(key);
    return m == o.MemberEnd() || m->value.IsNull() ? nullptr : &m->value;
}
inline const Json &need(const Json &o, const char *key)
{
    const Json *m = member(o, key);
    if (!m) throw std::runtime_error(std::string("The JSON has no ") + key);
    return *m;
}
inline double numberOf(const Json &v, const char *key)
{
    if (!v.IsNumber()) throw std::runtime_error(std::string("The JSON's ") + key + " isn't a number");
    return v.GetDouble();
}
inline double number(const Json &o, const char *key) { return numberOf(need(o, key), key); }
inline double number(const Json &o, const char *key, double other)
{
    const Json *m = member(o, key);
    return m && m->IsNumber() ? m->GetDouble() : other;
}
// A whole number of 0 or more, up to 2^53.
inline uint64_t whole(const Json &o, const char *key)
{
    const double v = number(o, key);
    if (!(v >= 0 && v <= 9007199254740992.0 && v == std::floor(v))) throw std::runtime_error(std::string("The JSON's ") + key + " isn't a whole number");
    return uint64_t(v);
}
inline std::string text(const Json &o, const char *key)
{
    const Json &v = need(o, key);
    if (!v.IsString()) throw std::runtime_error(std::string("The JSON's ") + key + " isn't a string");
    return {v.GetString(), v.GetStringLength()};
}
// Whether it's there and true, or a number but 0.
inline bool truthy(const Json &o, const char *key)
{
    const Json *m = member(o, key);
    return m && (m->IsBool() ? m->GetBool() : m->IsNumber() ? m->GetDouble() != 0 : true);
}
inline bool numbers(const Json &v, size_t n)
{
    return v.IsArray() && v.Size() == n && std::all_of(v.Begin(), v.End(), [](const Json &c) { return c.IsNumber(); });
}
inline Vec3 vec3(const Json &v) { return {v[0].GetDouble(), v[1].GetDouble(), v[2].GetDouble()}; }
inline std::string written(const Json &v)
{
    rapidjson::StringBuffer out;
    rapidjson::Writer<rapidjson::StringBuffer> writer(out);
    v.Accept(writer);
    return out.GetString();
}
} // namespace soupy

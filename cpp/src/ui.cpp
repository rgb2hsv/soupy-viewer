#include "ui.hpp"

#include "font.h"

#include <GLFW/glfw3.h>
#include <imgui_impl_glfw.h>
#include <imgui_impl_vulkan.h>

#include <cstring>

namespace soupy
{
namespace fs = std::filesystem;

namespace
{
// The page's colors (docs/css/soupy.css).
constexpr ImU32 rgb(uint32_t hex, float alpha = 1) { return IM_COL32(hex >> 16 & 255, hex >> 8 & 255, hex & 255, int(alpha * 255 + 0.5f)); }
constexpr ImU32 Back = rgb(0x0f1115), Pane = rgb(0x171a20), Raised = rgb(0x20242c), Line = rgb(0xffffff, .07f), LineStrong = rgb(0xffffff, .12f), Text = rgb(0xe6e8ec), Dim = rgb(0x8a92a0),
    Faint = rgb(0x5d6472), Accent = rgb(0x6ea8ff), AccentSoft = rgb(0x6ea8ff, .14f), Fail = rgb(0xf2626f);
ImVec4 four(ImU32 c) { return ImGui::ColorConvertU32ToFloat4(c); }

// The page's icons, as lines on a 16 x 16 square: M starts another line, and z closes one.
constexpr const char *IconOut = "M9.5 2.5 13.5 2.5 13.5 6.5M13.5 2.5 9 7M6.5 13.5 2.5 13.5 2.5 9.5M2.5 13.5 7 9", *IconIn = "M13 7 9 7 9 3M9 7 13.5 2.5M3 9 7 9 7 13M7 9 2.5 13.5",
    *IconWire = "M8 2 14 13 2 13zM5 7.5 11 7.5 8 13z",
    *IconOrbit = "M10.5 11.2 8 11.5 4.5 11.1 2.2 9.8 1.5 8 2.2 6.2 4.5 4.9 8 4.5 11.5 4.9 13.8 6.2 14.5 8 13.9 9.4 12.7 10.3M8.8 9.3 10.7 11.2 9 13.2",
    *IconFrustum = "M6 3.5 14.5 3.5 14.5 12.5 6 12.5zM6 3.5 1.5 8 6 12.5", *IconReset = "M2 5.5 2 2 5.5 2M10.5 2 14 2 14 5.5M14 10.5 14 14 10.5 14M5.5 14 2 14 2 10.5M8 6.4 9.6 8 8 9.6 6.4 8z",
    *IconSave = "M8 2 8 9.5M4.8 6.5 8 9.7 11.2 6.5M2.5 11 2.5 13.5 13.5 13.5 13.5 11", *IconFolder = "M1.5 3.5 5.5 3.5 7 5 14.5 5 14.5 13 1.5 13zM1.5 7 14.5 7";
void drawIcon(ImDrawList *list, const char *path, ImVec2 at, float size, ImU32 color)
{
    const float k = size / 16;
    std::vector<ImVec2> points;
    const auto finish = [&](bool closed) {
        if (points.size() > 1) list->AddPolyline(points.data(), int(points.size()), color, 1.3f * k, closed ? ImDrawFlags_Closed : 0);
        points.clear();
    };
    for (const char *p = path; *p;) {
        if (*p == 'M') finish(false), p++;
        else if (*p == 'z') finish(true), p++;
        else if (*p == ' ') p++;
        else {
            char *end;
            const float x = std::strtof(p, &end), y = std::strtof(end, &end);
            points.push_back({at.x + x * k, at.y + y * k});
            p = end;
        }
    }
    finish(false);
}
// A polygon soup: a bowl of ramen with loose polygons in it, as the page's icon.
void drawBadge(ImDrawList *list, ImVec2 at, float size)
{
    const float k = size / 32;
    const auto p = [&](float x, float y) { return ImVec2(at.x + (x - 1) * k, at.y + (y - 1) * k); };
    list->AddCircleFilled(p(15.5f, 16.5f), 14 * k, rgb(0xe5483d), 48);
    list->AddCircleFilled(p(15.5f, 16.5f), 12.3f * k, rgb(0xfff3dc), 48);
    list->AddCircleFilled(p(15.5f, 16.5f), 11.2f * k, rgb(0xf0a03a), 48);
    const std::array<std::array<float, 3>, 3> waves = {{{6.5f, 12.5f, 4.5f}, {5.5f, 17, 5}, {6.5f, 21.5f, 4.5f}}};
    for (const auto &[x, y, half] : waves) {
        std::vector<ImVec2> wave;
        for (int i = 0; i <= 32; i++) wave.push_back(p(x + half * 4 * float(i) / 32, y - 1.25f * std::sin(float(i) / 32 * 4 * float(Pi))));
        list->AddPolyline(wave.data(), int(wave.size()), rgb(0xffe9a8), 1.5f * k);
    }
    const std::array<std::pair<uint32_t, float>, 2> sticks = {{{0x15171c, 2.7f}, {0xe0ad74, 1.5f}}};
    for (const auto &[color, width] : sticks) {
        list->AddLine(p(20.5f, 16.5f), p(30, 5), rgb(color), width * k);
        list->AddLine(p(22.5f, 18), p(31.3f, 7.8f), rgb(color), width * k);
    }
    const auto shape = [&](std::vector<ImVec2> corners, uint32_t color) {
        for (ImVec2 &c : corners) c = p(c.x, c.y);
        list->AddConvexPolyFilled(corners.data(), int(corners.size()), rgb(color));
        list->AddPolyline(corners.data(), int(corners.size()), rgb(0x15171c), .9f * k, ImDrawFlags_Closed);
    };
    shape({{5.8f, 11.5f}, {12.2f, 7.5f}, {14.8f, 13.8f}, {8, 16.5f}}, 0x67c8ff);
    shape({{15.3f, 6.5f}, {22, 9.5f}, {17, 15.5f}}, 0x62d9a0);
    shape({{6.5f, 18.5f}, {12.2f, 16.5f}, {15.2f, 20.5f}, {12.3f, 25.5f}, {7.8f, 24}}, 0xb18cff);
    shape({{16.8f, 18}, {23.5f, 19.5f}, {21.5f, 25.5f}, {15.3f, 25.8f}}, 0xff9ccb);
}
// As much of a text as fits, ending in … if it isn't all of it.
std::string fitted(const std::string &text, float width)
{
    if (ImGui::CalcTextSize(text.c_str()).x <= width) return text;
    std::string s = text;
    while (!s.empty() && ImGui::CalcTextSize((s + "…").c_str()).x > width) {
        while (!s.empty() && (s.back() & 0xc0) == 0x80) s.pop_back(); // all of a character
        if (!s.empty()) s.pop_back();
    }
    return s + "…";
}
// Where a row's right end is, in the window's coordinates.
float rightEnd() { return ImGui::GetCursorPosX() + ImGui::GetContentRegionAvail().x; }
VkDescriptorSet setOf(ImTextureID id) { return reinterpret_cast<VkDescriptorSet>(id); }
} // namespace

Ui::Ui(GLFWwindow *w, Gpu &g, Viewer &v) : window(w), gpu(g), viewer(v)
{
    ImGui::CreateContext();
    ImGuiIO &io = ImGui::GetIO();
    io.IniFilename = nullptr;
    io.LogFilename = nullptr;
    io.Fonts->AddFontFromMemoryCompressedTTF(SoupyFont_compressed_data, int(SoupyFont_compressed_size));
    ImGui_ImplGlfw_InitForVulkan(window, true);
    ImGui_ImplVulkan_InitInfo info{};
    info.ApiVersion = VK_API_VERSION_1_3;
    info.Instance = gpu.instance;
    info.PhysicalDevice = gpu.physical;
    info.Device = gpu.device;
    info.QueueFamily = gpu.family;
    info.Queue = gpu.queue;
    info.DescriptorPoolSize = 64;
    info.MinImageCount = 2;
    info.ImageCount = 8; // how many frames' buffers it keeps: more than wait for the GPU at once
    info.UseDynamicRendering = true;
    const VkFormat format = gpu.presents() ? gpu.swapchain.format : VK_FORMAT_R8G8B8A8_UNORM;
    VkPipelineRenderingCreateInfo &rendering = info.PipelineInfoMain.PipelineRenderingCreateInfo;
    rendering.sType = VK_STRUCTURE_TYPE_PIPELINE_RENDERING_CREATE_INFO;
    rendering.colorAttachmentCount = 1;
    rendering.pColorAttachmentFormats = &format;
    info.CheckVkResultFn = [](VkResult r) {
        if (r < 0) vkCheck(r, "Drawing the window");
    };
    if (!ImGui_ImplVulkan_Init(&info)) throw std::runtime_error("The window's drawing didn't start");
    folder = textOf(fs::current_path());
}

Ui::~Ui()
{
    try {
        gpu.flush();
    } catch (const std::exception &e) {
        std::fprintf(stderr, "%s\n", e.what());
    }
    if (texture) ImGui_ImplVulkan_RemoveTexture(setOf(texture));
    for (const ImTextureID t : sliceTextures) if (t) ImGui_ImplVulkan_RemoveTexture(setOf(t));
    ImGui_ImplVulkan_Shutdown();
    ImGui_ImplGlfw_Shutdown();
    ImGui::DestroyContext();
}

void Ui::frame()
{
    if (settling) settling--;
    while (gpu.inFlight() > 3) gpu.waitOne(1000); // so that what's shown isn't far behind the input
    gpu.poll();
    if (viewer.pump(12)) stir();
    ImGui_ImplVulkan_NewFrame();
    ImGui_ImplGlfw_NewFrame();
    restyle();
    ImGui::NewFrame();
    layOut();
    ImGui::Render();

    viewer.step(nowMs(), held, fast, dragging);
    if (viewer.renderer.canvas && viewer.renderer.canvas != shownCanvas) {
        const ImTextureID before = texture;
        if (before) gpu.retire([before, kept = shownCanvas] { ImGui_ImplVulkan_RemoveTexture(setOf(before)); });
        shownCanvas = viewer.renderer.canvas;
        texture = reinterpret_cast<ImTextureID>(ImGui_ImplVulkan_AddTexture(shownCanvas->view, VK_IMAGE_LAYOUT_SHADER_READ_ONLY_OPTIMAL));
        // The view was laid out before this was drawn.
        if (!before) stir();
        else
            for (ImDrawList *list : ImGui::GetDrawData()->CmdLists)
                for (ImDrawCmd &c : list->CmdBuffer)
                    if (!c.TexRef._TexData && c.TexRef._TexID == before) c.TexRef = ImTextureRef(texture);
    }

    showSlices();

    const auto render = [&](VkImageView to, uint32_t width, uint32_t height) {
        gpu.beginRendering({to, width, height, true, nullptr, false, {15 / 255.f, 17 / 255.f, 21 / 255.f, 1}});
        ImGui_ImplVulkan_RenderDrawData(ImGui::GetDrawData(), gpu.cmd());
        gpu.endRendering();
    };
    if (!gpu.presents()) {
        int width, height;
        glfwGetFramebufferSize(window, &width, &height);
        if (!offscreen || offscreen->width != uint32_t(width) || offscreen->height != uint32_t(height))
            offscreen = gpu.image(uint32_t(width), uint32_t(height), VK_FORMAT_R8G8B8A8_UNORM, VK_IMAGE_USAGE_COLOR_ATTACHMENT_BIT | VK_IMAGE_USAGE_TRANSFER_SRC_BIT);
        gpu.become(*offscreen, VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL, true);
        render(offscreen->view, offscreen->width, offscreen->height);
        gpu.submit();
        return;
    }
    const auto acquired = gpu.acquire();
    if (!acquired) return gpu.submit();
    gpu.turnShown(*acquired, false);
    render(gpu.swapchain.views[acquired->index], gpu.swapchain.extent.width, gpu.swapchain.extent.height);
    gpu.turnShown(*acquired, true);
    gpu.present(*acquired);
}

// The renderer's slices, for the panel to show from the next frame on.
void Ui::showSlices()
{
    for (size_t k = 0; k < 3; k++) {
        const ImagePtr &now = viewer.renderer.slices[k];
        if (now == shownSlices[k]) continue;
        if (const ImTextureID before = sliceTextures[k]) gpu.retire([before, kept = shownSlices[k]] { ImGui_ImplVulkan_RemoveTexture(setOf(before)); });
        shownSlices[k] = now;
        sliceTextures[k] = now ? reinterpret_cast<ImTextureID>(ImGui_ImplVulkan_AddTexture(now->view, VK_IMAGE_LAYOUT_SHADER_READ_ONLY_OPTIMAL)) : 0;
        stir();
    }
}

Image Ui::picture()
{
    if (!offscreen) return {};
    return {offscreen->width, offscreen->height, gpu.read(*offscreen)};
}

void Ui::drop(int count, const char **paths)
{
    stir();
    viewer.openAll({paths, paths + count});
}

// ---------- Widgets ----------
void Ui::remember(const char *name)
{
    const ImVec2 a = ImGui::GetItemRectMin(), b = ImGui::GetItemRectMax();
    places[name] = {a.x, a.y, b.x, b.y};
}
void Ui::tip(const std::string &text) const
{
    if (text.empty() || !ImGui::IsItemHovered(ImGuiHoveredFlags_ForTooltip | ImGuiHoveredFlags_AllowWhenDisabled)) return;
    ImGui::BeginTooltip();
    ImGui::PushTextWrapPos(320 * u);
    ImGui::TextUnformatted(text.c_str());
    ImGui::PopTextWrapPos();
    ImGui::EndTooltip();
}
void Ui::heading(const char *text)
{
    std::string upper = text;
    for (char &c : upper) c = char(std::toupper(static_cast<unsigned char>(c)));
    ImGui::PushFont(nullptr, 11);
    ImGui::PushStyleColor(ImGuiCol_Text, Faint);
    ImGui::TextUnformatted(upper.c_str());
    ImGui::PopStyleColor();
    ImGui::PopFont();
    ImGui::Dummy({0, u});
}
void Ui::endSection()
{
    ImGui::Dummy({0, 5 * u});
    const ImVec2 at = ImGui::GetCursorScreenPos(), pane = ImGui::GetWindowPos();
    ImGui::GetWindowDrawList()->AddLine({pane.x, at.y}, {pane.x + ImGui::GetWindowWidth(), at.y}, Line, std::max(1.f, u));
    ImGui::Dummy({0, 5 * u});
}
// A row's: its control comes after it, at the right.
void Ui::label(const char *text, const char *about, bool dim)
{
    ImGui::AlignTextToFramePadding();
    ImGui::PushStyleColor(ImGuiCol_Text, dim ? rgb(0xe6e8ec, .45f) : Text);
    ImGui::TextUnformatted(text);
    ImGui::PopStyleColor();
    if (about) tip(about);
    ImGui::SameLine();
}
bool Ui::check(const char *text, const char *about, bool &value, bool disabled, bool dim)
{
    ImGui::PushID(text);
    label(text, about, dim);
    ImGui::PushStyleVar(ImGuiStyleVar_FramePadding, ImVec2(1.5f * u, 1.5f * u));
    ImGui::SetCursorPosX(rightEnd() - ImGui::GetFrameHeight());
    ImGui::SetCursorPosY(ImGui::GetCursorPosY() + 3 * u);
    ImGui::BeginDisabled(disabled);
    const bool changed = ImGui::Checkbox("##check", &value);
    ImGui::EndDisabled();
    ImGui::PopStyleVar();
    remember(text);
    if (about) tip(about);
    ImGui::PopID();
    if (changed) viewer.redraw();
    return changed;
}
bool Ui::slider(const char *text, const char *about, double &value, double low, double high, double step, const std::string &shown)
{
    ImGui::PushID(text);
    label(text, about);
    const float right = rightEnd(), output = std::max(34 * u, ImGui::CalcTextSize(shown.c_str()).x), width = std::min(130 * u, right - output - 8 * u - ImGui::GetCursorPosX());
    ImGui::SetCursorPosX(right - output - 8 * u - width);
    ImGui::SetNextItemWidth(width);
    float v = float(value);
    ImGui::PushStyleVar(ImGuiStyleVar_FramePadding, ImVec2(0, 1.5f * u));
    ImGui::SetCursorPosY(ImGui::GetCursorPosY() + 3 * u);
    bool changed = ImGui::SliderFloat("##slider", &v, float(low), float(high), "", ImGuiSliderFlags_AlwaysClamp | ImGuiSliderFlags_NoInput);
    ImGui::PopStyleVar();
    remember(text);
    if (about) tip(about);
    if (changed) {
        const double to = std::clamp(low + std::round((v - low) / step) * step, low, high), clean = std::round(to * 1e9) / 1e9;
        changed = clean != value;
        value = clean;
    }
    ImGui::SameLine();
    ImGui::SetCursorPosX(right - ImGui::CalcTextSize(shown.c_str()).x);
    ImGui::AlignTextToFramePadding();
    ImGui::PushStyleColor(ImGuiCol_Text, Dim);
    ImGui::TextUnformatted(shown.c_str());
    ImGui::PopStyleColor();
    ImGui::PopID();
    if (changed) viewer.redraw();
    return changed;
}
bool Ui::menu(const char *text, const char *about, int &at, const std::vector<std::string> &options, bool dim)
{
    ImGui::PushID(text);
    label(text, about, dim);
    const float width = 128 * u;
    ImGui::SetCursorPosX(rightEnd() - width);
    ImGui::SetNextItemWidth(width);
    bool changed = false;
    const bool open = ImGui::BeginCombo("##menu", options[size_t(at)].c_str());
    remember(text);
    if (!open && about) tip(about);
    if (open) {
        for (int k = 0; k < int(options.size()); k++) {
            if (ImGui::Selectable(options[size_t(k)].c_str(), k == at) && k != at) at = k, changed = true;
            remember((std::string(text) + "/" + options[size_t(k)]).c_str());
        }
        ImGui::EndCombo();
    }
    ImGui::PopID();
    if (changed) viewer.redraw();
    return changed;
}
std::optional<std::array<double, 3>> Ui::color(const char *text, const char *about, const std::array<double, 3> &now, bool disabled)
{
    std::optional<std::array<double, 3>> out;
    float shown[3] = {float(now[0]), float(now[1]), float(now[2])};
    ImGui::PushID(text);
    label(text, about);
    ImGui::SetCursorPosX(rightEnd() - 44 * u);
    ImGui::BeginDisabled(disabled);
    if (ImGui::ColorButton("##color", {shown[0], shown[1], shown[2], 1}, ImGuiColorEditFlags_NoTooltip, {44 * u, 24 * u})) ImGui::OpenPopup("pick");
    ImGui::EndDisabled();
    remember(text);
    if (about) tip(about);
    if (ImGui::BeginPopup("pick")) {
        ImGui::SetNextItemWidth(200 * u);
        if (ImGui::ColorPicker3("##pick", shown, ImGuiColorEditFlags_NoSidePreview | ImGuiColorEditFlags_NoSmallPreview | ImGuiColorEditFlags_DisplayHex)) {
            out.emplace();
            for (size_t c = 0; c < 3; c++) (*out)[c] = std::round(shown[c] * 255) / 255.0;
            viewer.redraw();
        }
        ImGui::EndPopup();
    }
    ImGui::PopID();
    return out;
}
// Names and values, and what more there is to say of each.
void Ui::rows(const char *id, const std::vector<std::array<std::string, 3>> &list)
{
    ImGui::PushID(id);
    const float width = ImGui::GetContentRegionAvail().x, gap = 12 * u;
    for (const auto &[name, value, more] : list) {
        const float left = ImGui::CalcTextSize(name.c_str()).x, room = width - left - gap, start = ImGui::GetCursorPosX();
        const std::string shown = fitted(value, room);
        ImGui::BeginGroup();
        ImGui::PushStyleColor(ImGuiCol_Text, Dim);
        ImGui::TextUnformatted(name.c_str());
        ImGui::PopStyleColor();
        ImGui::SameLine();
        ImGui::SetCursorPosX(start + width - ImGui::CalcTextSize(shown.c_str()).x);
        ImGui::TextUnformatted(shown.c_str());
        ImGui::EndGroup();
        tip(more.empty() ? shown != value ? value : "" : more);
    }
    ImGui::PopID();
}
// A flat button of the toolbar: in the accent color while it's on, and only its icon where it's narrow.
bool Ui::tool(const char *id, const char *icon, const char *text, const char *about, bool on)
{
    const bool words = text && !compact;
    const float height = 28 * u, pad = (text ? 10 : 7) * u, size = 14 * u;
    ImGui::PushFont(nullptr, 12);
    const ImVec2 extent = words ? ImGui::CalcTextSize(text) : ImVec2(0, 0), at = ImGui::GetCursorScreenPos();
    const float width = 2 * pad + size + (words ? 6 * u + extent.x : 0);
    const bool pressed = ImGui::InvisibleButton(id, {width, height});
    remember(id);
    ImDrawList *list = ImGui::GetWindowDrawList();
    if (on || ImGui::IsItemHovered()) list->AddRectFilled(at, {at.x + width, at.y + height}, on ? AccentSoft : Raised, 7 * u);
    const ImU32 color = on ? Accent : text ? Text : ImGui::IsItemHovered() ? Text : Dim;
    drawIcon(list, icon, {at.x + pad, at.y + (height - size) / 2}, size, color);
    if (words) list->AddText({at.x + pad + size + 6 * u, at.y + (height - extent.y) / 2}, color, text);
    ImGui::PopFont();
    tip(about);
    ImGui::SameLine(0, 2 * u);
    return pressed;
}

// ---------- The window ----------
// Before a frame begins, which takes its text's size from the style.
void Ui::restyle()
{
    // A pixel of the page, as the screen is set to: where the window system scales what it's given, that's ImGui's own unit.
    float scale = 1, across = 1;
    glfwGetWindowContentScale(window, &scale, &across);
    int width = 1, height = 1, pixels = 1;
    glfwGetWindowSize(window, &width, &height);
    glfwGetFramebufferSize(window, &pixels, &height);
    const float unit = width > 0 && pixels > 0 ? std::max(0.5f, scale * float(width) / float(pixels)) : u;
    if (unit == u) return;
    u = unit;
    ImGuiStyle &s = ImGui::GetStyle();
    s = ImGuiStyle();
    ImGui::StyleColorsDark(&s);
    s.WindowPadding = {16, 12};
    s.FramePadding = {8, 4.5f};
    s.ItemSpacing = {8, 5};
    s.ItemInnerSpacing = {6, 4};
    s.WindowRounding = s.ChildRounding = 12;
    s.FrameRounding = 7;
    s.PopupRounding = 8;
    s.GrabRounding = 7;
    s.GrabMinSize = 13;
    s.ScrollbarSize = 9;
    s.ScrollbarRounding = 9;
    s.WindowBorderSize = s.FrameBorderSize = s.PopupBorderSize = 1;
    s.WindowMinSize = {8, 8};
    s.HoverDelayNormal = 0.6f;
    s.HoverStationaryDelay = 0.2f;
    s.ScaleAllSizes(u);
    s.FontSizeBase = 13;
    s.FontScaleDpi = u;
    const auto set = [&](std::initializer_list<ImGuiCol> which, ImU32 color) {
        for (const ImGuiCol c : which) s.Colors[c] = four(color);
    };
    set({ImGuiCol_Text}, Text);
    set({ImGuiCol_TextDisabled}, Dim);
    set({ImGuiCol_WindowBg, ImGuiCol_PopupBg, ImGuiCol_TitleBg, ImGuiCol_TitleBgActive}, Pane);
    set({ImGuiCol_ChildBg, ImGuiCol_ScrollbarBg, ImGuiCol_BorderShadow}, 0);
    set({ImGuiCol_Border}, LineStrong);
    set({ImGuiCol_FrameBg}, Back);
    set({ImGuiCol_FrameBgHovered, ImGuiCol_FrameBgActive, ImGuiCol_HeaderHovered, ImGuiCol_ButtonHovered, ImGuiCol_ButtonActive}, Raised);
    set({ImGuiCol_Button}, 0);
    set({ImGuiCol_Header, ImGuiCol_HeaderActive, ImGuiCol_TextSelectedBg}, AccentSoft);
    set({ImGuiCol_CheckMark, ImGuiCol_SliderGrab, ImGuiCol_SliderGrabActive}, Accent);
    set({ImGuiCol_ScrollbarGrab}, rgb(0x343a46));
    set({ImGuiCol_ScrollbarGrabHovered, ImGuiCol_ScrollbarGrabActive}, rgb(0x465062));
    set({ImGuiCol_ModalWindowDimBg}, rgb(0, .5f));
}

void Ui::layOut()
{
    const ImGuiIO &io = ImGui::GetIO();
    // The keys that are down, unless they're being typed.
    held.clear();
    fast = io.KeyShift;
    if (!io.WantTextInput && !io.KeyCtrl && !io.KeyAlt && !io.KeySuper)
        for (const auto &[key, name] : {std::pair{ImGuiKey_W, 'w'}, {ImGuiKey_A, 'a'}, {ImGuiKey_S, 's'}, {ImGuiKey_D, 'd'}, {ImGuiKey_Q, 'q'}, {ImGuiKey_E, 'e'}})
            if (ImGui::IsKeyDown(key)) held += name;

    const float pad = panelShown ? 10 * u : 0, W = io.DisplaySize.x, H = io.DisplaySize.y;
    if (panelShown) panel();
    const float left = panelShown ? 340 * u : 0;
    ImGui::SetNextWindowPos({left, pad});
    ImGui::SetNextWindowSize({std::max(W - left - pad, 60 * u), std::max(H - 2 * pad, 60 * u)});
    ImGui::PushStyleVar(ImGuiStyleVar_WindowPadding, ImVec2(0, 0));
    ImGui::PushStyleVar(ImGuiStyleVar_WindowRounding, 0);
    if (!panelShown) ImGui::PushStyleVar(ImGuiStyleVar_WindowBorderSize, 0);
    ImGui::Begin("Viewer", nullptr, ImGuiWindowFlags_NoDecoration | ImGuiWindowFlags_NoMove | ImGuiWindowFlags_NoSavedSettings | ImGuiWindowFlags_NoBringToFrontOnFocus | ImGuiWindowFlags_NoScrollWithMouse);
    ImGui::PopStyleVar(panelShown ? 2 : 3);
    const ImVec2 at = ImGui::GetWindowPos(), size = ImGui::GetWindowSize();
    toolbar(size.x);
    const float bar = 41 * u, edge = panelShown ? std::max(1.f, u) : 0;
    canvas({at.x + edge, at.y + bar}, {size.x - 2 * edge, size.y - bar - edge});
    ImGui::End();
    browser();
}

void Ui::toolbar(float width)
{
    compact = width < 520 * u;
    ImDrawList *list = ImGui::GetWindowDrawList();
    const ImVec2 at = ImGui::GetWindowPos();
    ImGui::PushClipRect(at, {at.x + width, at.y + 40 * u}, true);
    ImGui::SetCursorPos({6 * u, 6 * u});
    if (tool("toggle", panelShown ? IconOut : IconIn, nullptr, panelShown ? "Hide the panel" : "Show the panel")) panelShown = !panelShown, viewer.redraw(), stir();
    if (!compact) {
        const ImVec2 p = ImGui::GetCursorScreenPos();
        list->AddLine({p.x + 6 * u, p.y + 5 * u}, {p.x + 6 * u, p.y + 23 * u}, LineStrong, std::max(1.f, u));
        ImGui::Dummy({13 * u, 28 * u});
        ImGui::SameLine(0, 2 * u);
    }
    const Scene *s = viewer.scene.get();
    ImGui::PushFont(nullptr, 12);
    if (!compact) {
        ImGui::SetCursorPosY(12.5f * u);
        ImGui::TextDisabled("Shading");
        tip("What the scene's surfaces are colored by");
        ImGui::SameLine(0, 8 * u);
    }
    ImGui::SetCursorPosY(8 * u);
    ImGui::SetNextItemWidth((compact ? 84 : 124) * u);
    ImGui::PushStyleVar(ImGuiStyleVar_FramePadding, ImVec2(7 * u, 4 * u));
    const bool open = ImGui::BeginCombo("##mode", modeName(viewer.settings.mode, s));
    remember("mode");
    if (open) {
        for (const int m : modesOf(s)) {
            if (ImGui::Selectable(modeName(m, s), m == viewer.settings.mode)) viewer.setMode(m);
            remember((std::string("mode/") + modeName(m, s)).c_str());
        }
        ImGui::EndCombo();
    } else tip("What the scene's surfaces are colored by");
    ImGui::PopStyleVar();
    ImGui::PopFont();
    ImGui::SameLine(0, 10 * u);
    // Shading is at the left, the buttons at the right.
    float rest = 0;
    ImGui::PushFont(nullptr, 12);
    for (const char *t : {"Polys", "Orbit", "Frustums", "Reset view", "Save PNG"})
        if ((viewer.cameras || t != std::string_view("Frustums")) && (!viewer.volume() || t != std::string_view("Polys"))) rest += 34 * u + (compact ? 0 : 6 * u + ImGui::CalcTextSize(t).x) + 2 * u;
    ImGui::PopFont();
    ImGui::SetCursorPos({std::max(ImGui::GetCursorPosX(), width - rest - 5 * u), 6 * u});
    const char *wire = !s ? "" : s->kind == Kind::Soup ? "Outline each quad" : s->kind == Kind::Splats ? "Outline each Gaussian's 2σ ellipse" : s->kind == Kind::Mesh ? "Draw the polygons' edges"
        : s->kind == Kind::Points ? "Draw a ring around each point" : "Draw the triangles' edges";
    if (!viewer.volume() && tool("outline", IconWire, "Polys", wire, viewer.settings.outline)) viewer.settings.outline = !viewer.settings.outline, viewer.redraw();
    if (tool("spin", IconOrbit, "Orbit", "Turn the camera around the up axis. With a capture's cameras: around the point they look at and their plane's normal, from their typical distance and pitch", viewer.settings.spin))
        viewer.spinByHand(!viewer.settings.spin);
    if (viewer.cameras && tool("frustums", IconFrustum, "Frustums", "Show the capture's cameras: each one's image, a little in front of its center, with a triangle over its top edge. Click a camera's center, the blue ball, to see the scene as its photo does", viewer.settings.frustums)) {
        viewer.showFrustums(!viewer.settings.frustums);
        viewer.showCapture();
    }
    if (tool("reset", IconReset, "Reset view", "Frame the scene again, or go back to the command line's camera")) viewer.reset();
    if (tool("save", IconSave, "Save PNG", "Save the view as a PNG")) save();
    ImGui::NewLine();
    list->AddLine({at.x, at.y + 40.5f * u}, {at.x + width, at.y + 40.5f * u}, Line, std::max(1.f, u));
    ImGui::PopClipRect();
}

// The view, as an image: drawn now, in full. Never over another file.
void Ui::save()
{
    try {
        std::string name = viewer.scene ? viewer.scene->name : "view";
        for (const char *end : {".zsoup", ".ply", ".zply", ".spz", ".2dgs", ".gstex", ".texgs", ".bbsplat", ".mlod", ".vdb", ".glb", ".gltf"}) if (endsWith(lower(name), end)) name.resize(name.size() - std::strlen(end));
        fs::path to = pathOf(saveFolder) / pathOf(name + ".png");
        for (int k = 1; fs::exists(to); k++) to = pathOf(saveFolder) / pathOf(name + " (" + std::to_string(k) + ").png");
        savePng(textOf(to), viewer.snapshot());
        note("Saved " + textOf(fs::absolute(to).lexically_normal()));
    } catch (const std::exception &e) {
        note(std::string("It wasn't saved: ") + e.what());
    }
}

void Ui::canvas(ImVec2 at, ImVec2 size)
{
    const ImGuiIO &io = ImGui::GetIO();
    ImDrawList *list = ImGui::GetWindowDrawList();
    list->AddRectFilled(at, {at.x + size.x, at.y + size.y}, Back);
    const float ratio = io.DisplayFramebufferScale.x * u; // the screen's pixels to one of the page's
    viewer.setBox(size.x / u, size.y / u, ratio);
    const ImVec2 shown(float(viewer.shown[0]) * u, float(viewer.shown[1]) * u);
    const auto whole = [&](float v) { return std::floor(v * io.DisplayFramebufferScale.x + 0.5f) / io.DisplayFramebufferScale.x; }; // where a pixel starts
    const ImVec2 from(whole(at.x + (size.x - shown.x) / 2), whole(at.y + (size.y - shown.y) / 2));
    if (texture) list->AddImage(ImTextureRef(texture), from, {from.x + shown.x, from.y + shown.y});
    places["canvas"] = {from.x, from.y, from.x + shown.x, from.y + shown.y};

    ImGui::SetCursorScreenPos(at);
    ImGui::InvisibleButton("view", {std::max(1.f, size.x), std::max(1.f, size.y)}, ImGuiButtonFlags_MouseButtonLeft | ImGuiButtonFlags_MouseButtonRight | ImGuiButtonFlags_MouseButtonMiddle);
    const ImVec2 mouse = io.MousePos;
    const auto over = [&] { return viewer.photoAt((mouse.x - from.x) / u, (mouse.y - from.y) / u); };
    if (ImGui::IsItemActivated()) {
        dragging = true;
        moved = false;
        panning = io.MouseClicked[1] || io.MouseClicked[2] || io.KeyShift;
        dragFrom = mouse;
    }
    if (dragging) {
        // A few pixels are still a click, not a drag.
        const float dx = (mouse.x - dragFrom.x) / u, dy = (mouse.y - dragFrom.y) / u;
        if (ImGui::IsMousePosValid(&mouse) && (moved ? dx != 0 || dy != 0 : std::hypot(dx, dy) >= 4)) {
            moved = true;
            dragFrom = mouse;
            if (panning) viewer.panBy(dx, dy);
            else viewer.orbitBy(dx, dy);
        }
        if (!ImGui::IsItemActive()) {
            dragging = false;
            if (!moved && io.MouseReleased[0]) if (const auto photo = over()) viewer.viewPhoto(*photo);
        }
    } else if (ImGui::IsItemHovered()) {
        if (const auto photo = over()) {
            ImGui::SetMouseCursor(ImGuiMouseCursor_Hand);
            ImGui::SetTooltip("%s: click to see the scene as this photo does", viewer.capture()->list[*photo].name.c_str());
        }
    }
    // A notch of the wheel is 100 of a browser's pixels.
    if (ImGui::IsItemHovered() && io.MouseWheel != 0) viewer.zoomBy(std::exp(-0.1 * io.MouseWheel));

    if (viewer.progress.shown) progress(at, size);
    else if (!viewer.scene && !viewer.cameras) {
        const char *hint = "Drop a .zsoup, a .mlod, a soup, gsplat, mesh (with its textures) or point cloud .ply or .zply, a gsplat .spz, .2dgs, .gstex or .texgs, a glTF .glb or .gltf, an OpenVDB .vdb, or a cameras.json or OpenCV calibration .yml, anywhere in the window, or open one from the panel";
        ImGui::PushFont(nullptr, 14);
        const float wrap = std::min(size.x - 48 * u, 720 * u);
        const ImVec2 extent = ImGui::CalcTextSize(hint, nullptr, false, wrap);
        list->AddText(nullptr, 0, {at.x + (size.x - extent.x) / 2, at.y + (size.y - extent.y) / 2}, Dim, hint, nullptr, wrap);
        ImGui::PopFont();
    }
    legend(at, {size.x, size.y - attribution(at, size)});
    if (nowMs() - notedAt < 5000) {
        const std::string text = fitted(noted, size.x - 60 * u);
        const ImVec2 extent = ImGui::CalcTextSize(text.c_str()), corner(at.x + (size.x - extent.x) / 2 - 12 * u, at.y + 14 * u), end(corner.x + extent.x + 24 * u, corner.y + extent.y + 14 * u);
        list->AddRectFilled(corner, end, rgb(0x171a20, .85f), 12 * u);
        list->AddRect(corner, end, LineStrong, 12 * u);
        list->AddText({corner.x + 12 * u, corner.y + 7 * u}, Text, text.c_str());
    }
}

// The file's name, the stage, and a bar that fills as bytes arrive (or slides while a stage can't say how far it is).
void Ui::progress(ImVec2 at, ImVec2 size)
{
    ImDrawList *list = ImGui::GetWindowDrawList();
    const auto &p = viewer.progress;
    const float width = std::min(420 * u, size.x - 48 * u), height = 58 * u, inner = width - 32 * u;
    const ImVec2 from(at.x + (size.x - width) / 2, at.y + (size.y - height) / 2), end(from.x + width, from.y + height);
    list->AddRectFilled(from, end, rgb(0x171a20, .75f), 12 * u);
    list->AddRect(from, end, LineStrong, 12 * u);
    ImGui::PushFont(nullptr, 12);
    const float right = ImGui::CalcTextSize(p.text.c_str()).x;
    list->AddText({from.x + 16 * u, from.y + 14 * u}, Text, fitted(p.name, inner - right - 12 * u).c_str());
    list->AddText({end.x - 16 * u - right, from.y + 14 * u}, Dim, p.text.c_str());
    ImGui::PopFont();
    const ImVec2 bar(from.x + 16 * u, from.y + 38 * u);
    list->AddRectFilled(bar, {bar.x + inner, bar.y + 6 * u}, Raised, 3 * u);
    list->PushClipRect(bar, {bar.x + inner, bar.y + 6 * u}, true);
    if (p.fraction >= 0) list->AddRectFilled(bar, {bar.x + inner * float(std::min(1.0, p.fraction)), bar.y + 6 * u}, Accent, 3 * u);
    else {
        const float t = float(std::fmod(nowMs(), 1100) / 1100), ease = t * t * (3 - 2 * t), x = bar.x + inner * (-0.3f + 1.32f * ease);
        list->AddRectFilled({x, bar.y}, {x + 0.3f * inner, bar.y + 6 * u}, Accent, 3 * u);
    }
    list->PopClipRect();
}

// Who made the scene, at the bottom right, in white with a blurry black outline. It's over the picture, not in it, so Save PNG leaves it out.
// Gives the height it takes from what else is at the bottom.
float Ui::attribution(ImVec2 at, ImVec2 size)
{
    const std::string text = viewer.attribution();
    if (text.empty()) return 0;
    ImGui::PushFont(nullptr, 11);
    ImFont *font = ImGui::GetFont();
    const float high = ImGui::GetFontSize(), wide = std::max(60 * u, size.x - 17 * u);
    std::vector<std::pair<const char *, const char *>> lines;
    for (const char *from = text.data(), *end = from + text.size(); from < end;) {
        const char *to = std::min(font->CalcWordWrapPosition(high, from, end, wide), end);
        if (to == from && *to != '\n') to = end; // not even a letter fits
        lines.push_back({from, to});
        for (from = to; from < end && *from == ' ';) from++;
        if (from < end && *from == '\n') from++;
    }
    ImDrawList *list = ImGui::GetWindowDrawList();
    const float line = std::round(1.35f * high), right = at.x + size.x - 5 * u, top = at.y + size.y - 3 * u - line * float(lines.size());
    // The blur is the text in faint black, over and over, less so the farther from where it is.
    const auto each = [&](float dx, float dy, ImU32 color) {
        for (size_t k = 0; k < lines.size(); k++) {
            const auto [from, to] = lines[k];
            list->AddText({std::round(right - ImGui::CalcTextSize(from, to).x) + dx, std::round(top + line * float(k)) + dy}, color, from, to);
        }
    };
    const float step = std::max(1.f, std::round(u));
    for (int y = -3; y <= 3; y++)
        for (int x = -3; x <= 3; x++)
            if (const int away = x * x + y * y; away <= 10) each(float(x) * step, float(y) * step, rgb(0x000000, 0.22f * std::exp(-float(away) / 5)));
    each(0, 0, rgb(0xffffff));
    ImGui::PopFont();
    places["attribution"] = {right - wide, top, right, top + line * float(lines.size())};
    return line * float(lines.size()) - 5 * u; // the legend is 8 over it, as it is over the edge
}

// What the colors of a qsoup's views (the shaders' quadView) or a glTF's mean, at the bottom of the picture.
void Ui::legend(ImVec2 at, ImVec2 size)
{
    Scene *s = viewer.scene.get();
    const int mode = s && (s->kind == Kind::Soup || s->kind == Kind::Model) ? viewer.settings.mode : 0;
    if (mode < 5) return;
    static const std::vector<uint32_t> Turbo = {0x4662d7, 0x36aaf9, 0x1ae4b6, 0x72fe5e, 0xc8ef34, 0xfaba39, 0xf66b19, 0xca2a04, 0x7a0403};
    std::vector<std::pair<uint32_t, std::string>> swatches;
    std::string title;
    std::vector<uint32_t> bar;
    std::vector<std::string> marks;
    switch (mode) {
    case QuadViews::DoubleSided: swatches = {{0xf28c26, "Each side has its own colors"}, {0x4073b3, "Both sides show the same colors"}}; break;
    case QuadViews::ViewDependent: swatches = {{0xf2598c, "Color changes with the view"}, {0x4d5966, "Same color from everywhere"}}; break;
    case QuadViews::GridSize:
        title = "Color cells along a side";
        bar = Turbo;
        marks = {"1", "2", "4", "8", "16", "32"};
        break;
    case QuadViews::TexelOpacity:
        title = "Share of the quad's opacity";
        bar = {0xd91a1a, 0xffd94d, 0xffffff};
        marks = {"0", "½", "1"};
        swatches = {{0x335980, "No opacity grid"}};
        break;
    case ModelViews::Metallic: title = "Metallic", marks = {"0", "1"}; break;
    case ModelViews::Roughness: title = "Roughness", marks = {"0, a mirror", "1"}; break;
    case ModelViews::Occlusion: title = "Light from around that gets there", marks = {"0", "1"}; break;
    case ModelViews::Opacity: title = "Opacity", marks = {"0", "1"}; break;
    case ModelViews::Uvs: swatches = {{0xff0000, "u, from 0 to 1"}, {0x00ff00, "v, from 0 to 1"}}; break;
    case ModelViews::BaseColor:
    case ModelViews::Specular:
    case ModelViews::Emissive:
    case ModelViews::NormalMap: return; // they show the colors themselves
    default:
        title = "Quad area, in square scene units";
        bar = Turbo;
        for (const double a : areaRange(*s)) marks.push_back(format("%.1e", std::exp(a)));
    }
    if (bar.empty()) bar = {0x000000, 0xffffff};
    ImGui::PushFont(nullptr, 12);
    // Next to each other, and on more lines where there's no room for that.
    struct Part {
        float width, height;
        std::function<void(ImDrawList *, float, float)> draw;
    };
    const float line = ImGui::GetTextLineHeight(), gap = 14 * u, pad = 12 * u, barWidth = std::min(180 * u, size.x - 4 * pad);
    std::vector<Part> parts;
    if (!title.empty()) {
        parts.push_back({ImGui::CalcTextSize(title.c_str()).x, line, [&](ImDrawList *list, float x, float y) { list->AddText({x, y}, Text, title.c_str()); }});
        parts.push_back({barWidth, 2 * line + 4 * u, [&](ImDrawList *list, float x, float y) {
            const float step = barWidth / float(bar.size() - 1), top = y + (line - 8 * u) / 2;
            for (size_t k = 0; k + 1 < bar.size(); k++) {
                const ImU32 from = rgb(bar[k]), to = rgb(bar[k + 1]);
                list->AddRectFilledMultiColor({x + step * float(k), top}, {x + step * float(k + 1), top + 8 * u}, from, to, to, from);
            }
            for (size_t k = 0; k < marks.size(); k++) { // under the bar, the ends at its ends
                const float w = ImGui::CalcTextSize(marks[k].c_str()).x;
                list->AddText({x + (barWidth - w) * float(k) / float(marks.size() - 1), y + line + 4 * u}, Dim, marks[k].c_str());
            }
        }});
    }
    for (const auto &swatch : swatches)
        parts.push_back({18 * u + ImGui::CalcTextSize(swatch.second.c_str()).x, line, [&](ImDrawList *list, float x, float y) {
            const float top = y + (line - 12 * u) / 2;
            list->AddRectFilled({x, top}, {x + 12 * u, top + 12 * u}, rgb(swatch.first), 3 * u);
            list->AddText({x + 18 * u, y}, Text, swatch.second.c_str());
        }});
    struct Row {
        size_t end;
        float width, height;
    };
    std::vector<Row> lines;
    float width = 0, height = 0;
    for (size_t k = 0; k < parts.size(); k++) {
        if (lines.empty() || lines.back().width + gap + parts[k].width > size.x - 4 * pad) lines.push_back({k, -gap, 0});
        lines.back() = {k + 1, lines.back().width + gap + parts[k].width, std::max(lines.back().height, parts[k].height)};
    }
    for (const Row &l : lines) width = std::max(width, l.width), height += l.height + 6 * u;
    height += 8 * u;
    const ImVec2 from(at.x + (size.x - width) / 2 - pad, at.y + size.y - 14 * u - height), end(from.x + width + 2 * pad, from.y + height);
    ImDrawList *list = ImGui::GetWindowDrawList();
    list->AddRectFilled(from, end, rgb(0x171a20, .85f), 12 * u);
    list->AddRect(from, end, LineStrong, 12 * u);
    float y = from.y + 7 * u;
    size_t k = 0;
    for (const Row &l : lines) {
        for (float x = from.x + pad + (width - l.width) / 2; k < l.end; k++) {
            parts[k].draw(list, x, y);
            x += parts[k].width + gap;
        }
        y += l.height + 6 * u;
    }
    ImGui::PopFont();
}

// ---------- The panel ----------
void Ui::panel()
{
    ImGui::SetNextWindowPos({10 * u, 10 * u});
    ImGui::SetNextWindowSize({320 * u, std::max(60 * u, ImGui::GetIO().DisplaySize.y - 20 * u)});
    ImGui::PushStyleVar(ImGuiStyleVar_WindowPadding, ImVec2(0, 0));
    ImGui::PushStyleVar(ImGuiStyleVar_WindowRounding, 0);
    ImGui::Begin("Panel", nullptr, ImGuiWindowFlags_NoDecoration | ImGuiWindowFlags_NoMove | ImGuiWindowFlags_NoSavedSettings);
    ImGui::PopStyleVar(2);
    ImDrawList *list = ImGui::GetWindowDrawList();
    const ImVec2 at = ImGui::GetWindowPos();
    drawBadge(list, {at.x + 16 * u, at.y + 8 * u}, 40 * u);
    ImGui::PushFont(nullptr, 15);
    list->AddText({at.x + 66 * u, at.y + 10 * u}, Text, "Soupy Viewer");
    ImGui::PopFont();
    ImGui::PushFont(nullptr, 12);
    list->AddText({at.x + 66 * u, at.y + 30 * u}, Dim, "soups, gsplats, meshes, points, glTF, VDB");
    ImGui::PopFont();
    list->AddLine({at.x, at.y + 56.5f * u}, {at.x + 320 * u, at.y + 56.5f * u}, Line, std::max(1.f, u));
    ImGui::SetCursorPos({0, 57 * u});
    ImGui::PushStyleVar(ImGuiStyleVar_WindowPadding, ImVec2(16 * u, 10 * u));
    ImGui::BeginChild("Sections", {0, -4 * u}, ImGuiChildFlags_AlwaysUseWindowPadding);
    ImGui::PopStyleVar();
    fileSection();
    displaySection();
    if (viewer.volume()) volumeSection();
    if (viewer.clip()) animationSection();
    if (viewer.scene && viewer.scene->kind == Kind::Meshlets) lodSection();
    if (viewer.cameras) captureSection();
    cameraSection();
    statsSection();
    ImGui::PushFont(nullptr, 12);
    ImGui::PushStyleColor(ImGuiCol_Text, Dim);
    ImGui::TextUnformatted("Drag: orbit, shift-drag: pan, scroll: zoom\nWASD move, Q E down, up, Shift faster");
    ImGui::PopStyleColor();
    ImGui::PopFont();
    ImGui::EndChild();
    ImGui::End();
}

void Ui::fileSection()
{
    heading("File");
    const char *text = "Open .zsoup, .ply, .spz, .mlod, .glb, .vdb, .json…";
    ImGui::PushFont(nullptr, 11.5f);
    const float room = ImGui::GetContentRegionAvail().x;
    if (ImGui::Button("##open", {room, 28 * u})) browse();
    remember("open");
    const ImVec2 at = ImGui::GetItemRectMin(), extent = ImGui::CalcTextSize(text);
    const float x = at.x + std::max(4 * u, (room - extent.x - 20 * u) / 2);
    drawIcon(ImGui::GetWindowDrawList(), IconFolder, {x, at.y + 7 * u}, 14 * u, Text);
    ImGui::GetWindowDrawList()->AddText({x + 20 * u, at.y + (28 * u - extent.y) / 2}, Text, text);
    ImGui::PopFont();
    tip("Open a .zsoup, .ply, .zply, .spz, .2dgs, .gstex, .texgs, .bbsplat, .mlod, .vdb, .glb or .gltf, or a capture's cameras.json or OpenCV calibration .yml");
    if (!viewer.examples.empty()) {
        ImGui::Dummy({0, 2 * u});
        heading("Or example");
        // A row for each example, with a toggle between its encodings; the open one is in the accent color.
        const float height = 32 * u;
        ImGui::PushStyleColor(ImGuiCol_ChildBg, Back);
        ImGui::PushStyleVar(ImGuiStyleVar_ChildRounding, 7 * u);
        ImGui::PushStyleVar(ImGuiStyleVar_WindowPadding, ImVec2(0, 0));
        ImGui::PushStyleVar(ImGuiStyleVar_ItemSpacing, ImVec2(0, 0));
        ImGui::BeginChild("Examples", {0, std::min(176 * u, height * float(viewer.examples.size()) + 2 * u)}, ImGuiChildFlags_Borders);
        ImDrawList *list = ImGui::GetWindowDrawList();
        const float width = ImGui::GetContentRegionAvail().x;
        const auto pressed = viewer.pressed;
        for (size_t k = 0; k < viewer.examples.size(); k++) {
            const Example &e = viewer.examples[k];
            const ImVec2 row = ImGui::GetCursorScreenPos();
            if (pressed.first == e.metadata) list->AddRectFilled(row, {row.x + width, row.y + height}, Raised);
            if (k) list->AddLine(row, {row.x + width, row.y}, Line, std::max(1.f, u));
            ImGui::PushFont(nullptr, 11.5f);
            std::vector<std::string> names = e.encodings;
            float all = 0;
            for (std::string &n : names) {
                if (!n.empty()) n[0] = char(std::toupper(static_cast<unsigned char>(n[0])));
                all += ImGui::CalcTextSize(n.c_str()).x + 16 * u;
            }
            float x = row.x + width - all - 5 * u;
            const float left = x;
            for (size_t i = 0; i < names.size(); i++) {
                const float w = ImGui::CalcTextSize(names[i].c_str()).x + 16 * u, top = row.y + 5 * u, bottom = row.y + height - 5 * u;
                const bool on = pressed.first == e.metadata && pressed.second == e.encodings[i];
                ImGui::SetCursorScreenPos({x, top});
                // The open one's, or the one that's coming, closes it.
                if (ImGui::InvisibleButton((e.metadata + "/" + e.encodings[i]).c_str(), {w, bottom - top})) {
                    if (on) viewer.clear();
                    else viewer.openExample(e.metadata, e.encodings[i]);
                }
                remember((e.metadata + "/" + e.encodings[i]).c_str());
                const ImDrawFlags corners = (i == 0 ? ImDrawFlags_RoundCornersLeft : 0) | (i + 1 == names.size() ? ImDrawFlags_RoundCornersRight : 0);
                if (on || ImGui::IsItemHovered()) list->AddRectFilled({x, top}, {x + w, bottom}, on ? AccentSoft : Raised, 7 * u, corners ? corners : ImDrawFlags_RoundCornersNone);
                if (i) list->AddLine({x, top}, {x, bottom}, LineStrong, std::max(1.f, u));
                list->AddText({x + 8 * u, (top + bottom - ImGui::GetTextLineHeight()) / 2}, on ? Accent : Text, names[i].c_str());
                x += w;
            }
            list->AddRect({left, row.y + 5 * u}, {x, row.y + height - 5 * u}, LineStrong, 7 * u);
            ImGui::PopFont();
            list->AddText({row.x + 10 * u, row.y + (height - ImGui::GetTextLineHeight()) / 2}, Text, fitted(e.name, left - row.x - 18 * u).c_str());
            ImGui::SetCursorScreenPos({row.x, row.y});
            ImGui::Dummy({width, height});
        }
        ImGui::EndChild();
        ImGui::PopStyleVar(3);
        ImGui::PopStyleColor();
    }
    if (!viewer.error.empty()) {
        ImGui::PushStyleColor(ImGuiCol_Text, Fail);
        ImGui::PushTextWrapPos(0);
        ImGui::TextUnformatted(viewer.error.c_str());
        ImGui::PopTextWrapPos();
        ImGui::PopStyleColor();
    }
    // What the file says, and how long it took: to decode, or for one that's drawn as it comes, all of it once it's there.
    if (const Scene *s = viewer.scene.get()) {
        std::vector<std::array<std::string, 3>> list;
        for (const auto &[k, v] : s->rows) list.push_back({k, v, ""});
        if (s->decodeMs >= 0) list.push_back({"Decoded in", format("%.0f ms", s->decodeMs), ""});
        if (s->loadMs >= 0) list.push_back({"Loaded in", format("%.1f s", s->loadMs / 1000), ""});
        ImGui::Dummy({0, 2 * u});
        rows("info", list);
    }
    endSection();
}

void Ui::displaySection()
{
    heading("Display");
    Settings &s = viewer.settings;
    const Scene *scene = viewer.scene.get();
    const bool none = !scene, soup = none || scene->kind == Kind::Soup, splats = none || scene->kind == Kind::Splats, points = none || scene->kind == Kind::Points, meshlets = none || scene->kind == Kind::Meshlets;
    const bool plain = s.mode != 0; // what only the colors use is dim in other shadings
    if (meshlets) check("Outline meshlets", "The edges around each meshlet, two and a half times as wide as the wireframe's", s.meshletOutline);
    if (!viewer.volume()) slider("Line width", "The wireframe's width in world units, from a hundredth to three times the scene's typical quad, Gaussian, edge or point spacing", s.lineWidth, -2, 0.5, 0.05,
        scene ? precise(viewer.lineWidth(), 2) : "—");
    if (viewer.volume()) {
        // Its own settings are in the section after this one.
    } else if (const auto c = color("Line color", "The color of the lines that Polys draws", viewer.lineColor())) viewer.setLineColor(*c);
    if (points) {
        menu("Point shape", "Disc: a round disc facing the camera at each point. Cone: a right cone under each point, its tip the point and pointing toward the camera's plane, as deep as it is wide: where neighbors overlap, they meet along lines (the nearer reaching further), as in a Voronoi diagram. Sphere: a ball around each point, its depth displaced per pixel, so neighbors meet where their spheres intersect. Surfel: a disc that lies in the surface, across its point's normal; one without a normal faces the camera",
            s.pointShape, {"Disc", "Cone", "Sphere", "Surfel"});
        slider("Point size", "A typical point's diameter in world units, from a tenth to ten times the file's own or, if it has no radii, the points' spacing (estimated from their number and the scene's size)", s.pointSize, -1, 1, 0.05,
            scene ? precise(2 * viewer.pointRadius(), 2) : "—");
    }
    if (soup) check("Outline cells", nullptr, s.cells);
    if (soup || splats) {
        check("View-dependent color", nullptr, s.harmonics, false, plain);
        std::vector<std::string> degrees = {"0 (none)"};
        for (int d = 1; scene && d <= scene->shDegree; d++) degrees.push_back(std::to_string(d));
        int degree = std::clamp(s.degree, 0, int(degrees.size()) - 1);
        if (menu("Harmonics degree", nullptr, degree, degrees, plain)) s.degree = degree;
    }
    if (soup) check("Colors past 0 to 1", nullptr, s.overflow, false, plain);
    if (soup || splats) {
        slider("Opacity", nullptr, s.opacity, 0, 2, 0.01, format("%.2f", s.opacity));
        if (none || !scene->flat) slider("Blur (px²)", nullptr, s.blur, 0, 2, 0.05, format("%.2f", s.blur)); // flat splats have a least size instead
    }
    if (soup) {
        check("Ignore background", "Divide the quads' color by how much of the pixel they cover, so the background shows only where there are none. Off, they show over the background: over black, as they were trained", s.normalize);
        double fill = s.fill;
        if (slider("Fill gaps", "Fill the gaps between quads up to about twice this many of the screen's pixels wide with the colors around them. The scene's outer edges stay where they are. 0 is off, and so are Polys and Outline cells",
                fill, 0, 64, 1, format("%d px", s.fill)))
            s.fill = int(fill);
        double seams = s.seams;
        ImGui::BeginDisabled(plain);
        if (slider("Blend seams", "While the camera is still, blend the steps of color between quads, the smaller the more of them. Ones as large as this, out of 255, without the harmonics too are taken for real edges and stay, as do each quad's own colors. 0 is off, and so are the other shadings, Polys and Outline cells",
                seams, 0, 64, 1, s.seams ? std::to_string(s.seams) : "off"))
            s.seams = int(seams);
        ImGui::EndDisabled();
    }
    const bool map = viewer.hasEnvironment();
    if (const auto c = color("Background", nullptr, s.background, map && s.environment)) s.background = *c;
    if (map) check("Environment map", "Show the environment map that the file has behind it, in place of the background's color. It lights the model either way", s.environment);
    endSection();
}

// How a grid is drawn, and its slices: each across an axis, flat, over the slider that moves it here and in the view.
void Ui::volumeSection()
{
    heading("Volume");
    Settings &s = viewer.settings;
    const Volume &v = *viewer.volume();
    if (v.grids.size() > 1) {
        std::vector<std::string> names;
        for (const Volume::Grid &g : v.grids) names.push_back(g.name);
        int at = int(v.current);
        if (menu("Grid", "The file's grids", at, names)) viewer.setGrid(size_t(at));
    }
    const Volume::Grid &g = v.grid();
    int by = s.fog ? 1 : 0;
    if (menu("Render", "Surface: where the distances are 0, or densities reach a value. Fog: how much there is along the view, in the grid's own colors for it", by, {"Surface", "Fog"})) viewer.setFog(by == 1);
    if (s.fog) slider("Density", "How much the fog hides what's behind it, from a hundredth to a hundred times the usual", s.density, -2, 2, 0.05, precise(std::pow(10, s.density), 2) + "×");
    else if (!g.distance) slider("Surface at", "The density at the surface", s.surfaceAt, 0, 1, 0.01, precise(viewer.surfaceValue(), 2));
    check("Slices in 3D", g.distance ? "The slices below, in the view too: blue in front of the surface, red behind it, yellow at it, and like glass where there are no values" : "The slices below, in the view too, colored by density, and like glass where there are no values", s.slices);
    const auto swatch = [&](ImU32 color, const std::string &text) {
        const float size = 11 * u, line = ImGui::GetTextLineHeight(), wide = size + 5 * u + ImGui::CalcTextSize(text.c_str()).x;
        if (ImGui::GetCursorPosX() > ImGui::GetCursorStartPos().x && ImGui::GetCursorPosX() + wide > rightEnd()) ImGui::NewLine();
        const ImVec2 at = ImGui::GetCursorScreenPos();
        ImDrawList *list = ImGui::GetWindowDrawList();
        list->AddRectFilled({at.x, at.y + (line - size) / 2}, {at.x + size, at.y + (line + size) / 2}, color, 2 * u);
        list->AddText({at.x + size + 5 * u, at.y}, Dim, text.c_str());
        ImGui::Dummy({wide, line});
        ImGui::SameLine(0, 10 * u);
    };
    if (g.weights != Volume::None) {
        int colors = s.byWeight ? 1 : 0;
        if (menu("Slice colors", "What the slices in the view are colored by: the distances, or how often each voxel was seen", colors, {"Distance", "Weight"}, !s.slices)) s.byWeight = colors == 1;
    }
    ImGui::PushFont(nullptr, 11.5f);
    if (s.slices && g.distance && !s.byWeight) {
        swatch(rgb(0x286edc), "in front");
        swatch(rgb(0xd73c2d), "behind");
        swatch(rgb(0xffd728), "surface");
        swatch(rgb(0x9ec7eb, .3f), "no data");
        ImGui::NewLine();
    }
    ImGui::PopFont();

    static constexpr const char *Axes[] = {"X", "Y", "Z"};
    const Vec3 across = g.bounds.high - g.bounds.low;
    // As wide as the panel, each with its slider beneath, and drawn at just that size.
    const float left = ImGui::GetCursorPosX(), most = rightEnd() - left;
    viewer.renderer.sliceSize = uint32_t(std::clamp(std::lround(most * ImGui::GetIO().DisplayFramebufferScale.x), 64l, 2048l));
    for (size_t k = 0; k < 3; k++) {
        const auto [a, b] = sliceAxes(k);
        const double longer = std::max(across[a], across[b]);
        const float width = std::max(4 * u, most * float(across[a] / longer)), height = std::max(4 * u, most * float(across[b] / longer));
        const std::string axes = std::string(Axes[a]) + " right, " + Axes[b] + " up";
        ImGui::PushID(int(k));
        ImGui::Text("%s = %s", Axes[k], precise(viewer.slicePlace()[k], 3).c_str());
        ImGui::PushFont(nullptr, 11.5f);
        ImGui::SameLine();
        ImGui::SetCursorPosX(left + most - ImGui::CalcTextSize(axes.c_str()).x);
        ImGui::TextDisabled("%s", axes.c_str());
        ImGui::PopFont();
        ImGui::SetCursorPosX(left + (most - width) / 2);
        if (sliceTextures[k]) ImGui::Image(ImTextureRef(sliceTextures[k]), {width, height});
        else ImGui::Dummy({width, height});
        remember((std::string("Slice picture ") + Axes[k]).c_str());
        ImGui::SetNextItemWidth(most);
        ImGui::PushStyleVar(ImGuiStyleVar_FramePadding, ImVec2(0, 1.5f * u));
        float at = float(s.sliceAt[k]);
        if (ImGui::SliderFloat("##slice", &at, 0, 1, "", ImGuiSliderFlags_AlwaysClamp | ImGuiSliderFlags_NoInput)) s.sliceAt[k] = at, viewer.redraw();
        ImGui::PopStyleVar();
        remember((std::string("Slice ") + Axes[k]).c_str());
        ImGui::Dummy({0, 4 * u});
        ImGui::PopID();
    }
    ImGui::PushFont(nullptr, 11.5f);
    ImGui::TextDisabled("%s", g.octree ? "Octree depth, and cells across at each" : "Blocks of the grid's tree");
    const std::vector<std::string> names = depthNames(g);
    for (size_t k = 0; k < names.size(); k++) swatch(rgb(DepthColors[std::min(k, DepthColors.size() - 1)]), names[k]);
    ImGui::NewLine();
    ImGui::PopFont();
    endSection();
}

void Ui::animationSection()
{
    heading("Animation");
    Playback &p = viewer.playback;
    const std::vector<Model::Clip> &clips = viewer.scene->model->clips;
    std::vector<std::string> names;
    for (const Model::Clip &c : clips) names.push_back(c.name);
    int at = p.clip;
    if (menu("Clip", nullptr, at, names)) viewer.setClip(at);
    const double duration = viewer.clip()->duration;
    double time = p.time;
    if (slider("Time", format("Of %.1f s", duration).c_str(), time, 0, std::max(duration, 1e-3), std::max(duration, 1e-3) / 1000, format("%.1f s", p.time))) viewer.setTime(time);
    slider("Speed", nullptr, p.speed, 0, 3, 0.1, format("%.1f×", p.speed));
    ImGui::Dummy({0, u});
    if (ImGui::Button(p.playing ? "Pause###play" : "Play###play", {64 * u, 0})) p.playing = !p.playing;
    remember("play");
    tip("Play or pause the animation");
    endSection();
}

void Ui::lodSection()
{
    heading("Level of detail");
    Settings &s = viewer.settings;
    const Scene &scene = *viewer.scene;
    if (scene.levels > 1) {
        int by = s.lodAuto ? 0 : 1;
        if (menu("Meshlets", "Automatic: the coarsest meshlets whose error is within the threshold on the screen. Fixed level: one level's meshlets, and those below it that nothing coarser replaces", by, {"Automatic", "Fixed level"})) {
            s.lodAuto = by == 0;
            if (s.lodAuto) s.lodSweep = false;
        }
        if (s.lodAuto) {
            double power = std::log10(s.lodError);
            if (slider("Error", "The largest simplification error on the screen, in pixels", power, -1, 1.8, 0.05, precise(s.lodError, 2) + " px")) s.lodError = std::pow(10, power);
        } else {
            double level = s.lodLevel;
            if (slider("Level", "0 is full detail", level, 0, scene.levels - 1, 1, format("%u of %u", s.lodLevel, scene.levels - 1))) viewer.setLevel(uint32_t(level));
        }
        if (check("Sweep levels", "Step through the levels, finest to coarsest and back, one a second", s.lodSweep) && s.lodSweep) {
            s.lodAuto = false;
            viewer.setLevel(s.lodLevel);
        }
        if (s.lodAuto) check("Freeze LOD camera", "Keep choosing meshlets for the camera as it is now, to look at them from elsewhere", viewer.frozen);
    }
    check("UV grid", scene.hasUvs ? "A grid over the texture coordinates, in place of the wireframe" : "This file has no texture coordinates", s.uvGrid, !scene.hasUvs);
    if (scene.hasUvs && s.uvGrid) {
        double power = std::log2(s.uvCells);
        if (slider("Grid cells", "The grid's cells across one unit of the texture coordinates", power, 0, 8, 0.25, format("%.0f", s.uvCells))) s.uvCells = std::pow(2, power);
    }
    rows("drawn", {{"Drawn", grouped(scene.cut.meshlets) + " meshlets, " + grouped(scene.cut.corners / 3) + " triangles", ""}});
    endSection();
}

void Ui::captureSection()
{
    heading("Capture cameras");
    const Metadata &m = *viewer.cameras;
    const Capture &c = *m.capture;
    std::vector<std::array<std::string, 3>> list = {{"File", m.name, m.name}};
    if (m.scene) list.push_back({"Scene", *m.scene, "The file it's the metadata of"});
    list.push_back({"Cameras", grouped(c.list.size()), grouped(c.ranges) + " with near and far planes"});
    list.push_back({"Distance", precise(c.distance, 4), "The cameras' median distance from the point they look at, which Orbit keeps"});
    list.push_back({"Pitch", format("%.1f°", c.pitch * 180 / Pi), "The cameras' median angle above the plane they look along, which Orbit keeps"});
    rows("capture", list);
    Settings &s = viewer.settings;
    if (c.ranges && check("Near to far planes", "Each camera from its near to its far plane, if it has them", s.depthFrustums)) viewer.showCapture();
    if (slider("Frustum size", "How far in front of its center each camera's image is, in world units", s.frustumSize, -1.5, 1, 0.05, precise(viewer.frustumDepth(), 2))) viewer.showCapture();
    if (check("Show orbit", "The circle Orbit follows (hidden while it turns)", s.orbitPath)) viewer.showCapture();
    ImGui::Dummy({0, u});
    const bool remove = ImGui::Button("Remove cameras");
    remember("Remove cameras");
    tip("Take the cameras away, and leave the scene");
    endSection();
    if (remove) viewer.setCapture(nullptr);
}

void Ui::cameraSection()
{
    heading("Camera");
    Settings &s = viewer.settings;
    if (slider("Field of view", nullptr, viewer.camera.fov, 10, 120, 1, format("%.0f°", viewer.camera.fov))) viewer.leaveFixed();
    std::vector<std::string> axes = {"-y", "y", "z", "-z"}, names = {"−y (COLMAP)", "+y", "+z", "−z"};
    if (viewer.cameras) axes.push_back("capture"), names.push_back(viewer.capture()->pose ? "Scene's up (metadata)" : "Capture's normal");
    int up = int(std::find(axes.begin(), axes.end(), s.up) - axes.begin());
    if (menu("Up axis", nullptr, up, names)) viewer.setUp(axes[size_t(up)]);
    slider("Orbit speed", nullptr, s.spinSpeed, -90, 90, 1, format("%.0f°/s", s.spinSpeed));
    const std::array<double, 3> scales = {1, 0.5, 2};
    int scale = int(std::find(scales.begin(), scales.end(), s.scale) - scales.begin());
    if (menu("Resolution", nullptr, scale, {"Screen", "Half", "Double"})) viewer.setScale(scales[size_t(scale)]);
    if (check("Adapt while moving", "If the graphics card can't draw 30 frames a second while the camera moves or a model plays: dither quads, Gaussians and a model's see-through parts by the depth buffer instead of sorting and blending them, without view-dependent color, and dither fog with fewer steps, then draw fewer pixels, then plainer colors. Once it stops, everything is drawn", s.adapt))
        viewer.setAdapt(s.adapt);
    endSection();
}

void Ui::statsSection()
{
    heading("Stats");
    if (nowMs() - statsAt > 250) { // not so often that it can't be read
        statsAt = nowMs();
        const Renderer &r = viewer.renderer;
        const auto ms = [](const std::optional<double> &v) { return v ? format("%.2f ms", *v) : std::string("—"); };
        stats = {{"Renderer", "Vulkan", gpu.properties.deviceName}, {"Graphics card", gpu.properties.deviceName, ""}, {"Depth sort", "GPU radix sort", ""}, {"Blending", "16-bit float", ""}, {"Canvas", format("%u × %u", viewer.W, viewer.H), ""},
            {"Sort (GPU)", ms(r.sortMs), ""}, {"Draw (GPU)", ms(r.drawMs), ""}, {"Redraws", format("%.0f /s", viewer.redraws), ""}};
        if (viewer.scene && viewer.inView) stats.push_back({"Drawn", grouped(*viewer.inView) + " of " + grouped(viewer.scene->count), ""});
        if (viewer.scene) stats.push_back({"Drawn with", viewer.drawnWith, ""});
    }
    rows("stats", stats);
    endSection();
}

// ---------- Picking files ----------
void Ui::browse()
{
    readFolder(folder);
    openBrowser = true;
    stir();
}

void Ui::readFolder(const std::string &path)
{
    static const std::vector<std::string> Kinds = {".zsoup", ".ply", ".zply", ".spz", ".2dgs", ".gstex", ".texgs", ".bbsplat", ".mlod", ".vdb", ".glb", ".gltf", ".json", ".yml", ".yaml"};
    try {
        std::vector<Entry> found;
        const fs::path at = fs::canonical(pathOf(path));
        for (const auto &e : fs::directory_iterator(at, fs::directory_options::skip_permission_denied)) {
            const std::string name = textOf(e.path().filename());
            std::error_code failed;
            const bool isFolder = e.is_directory(failed);
            if (name.empty() || name[0] == '.') continue;
            if (!isFolder && std::none_of(Kinds.begin(), Kinds.end(), [&](const std::string &k) { return endsWith(lower(name), k); })) continue;
            found.push_back({name, isFolder, isFolder ? 0 : e.file_size(failed)});
        }
        std::sort(found.begin(), found.end(), [](const Entry &a, const Entry &b) { return a.folder != b.folder ? a.folder : lower(a.name) != lower(b.name) ? lower(a.name) < lower(b.name) : a.name < b.name; });
        entries = std::move(found);
        folder = textOf(at);
        folderError.clear();
        picked.clear();
    } catch (const std::exception &) {
        folderError = "That folder can't be read";
    }
    folderText.assign(folder.begin(), folder.end());
    folderText.resize(std::max<size_t>(4096, folder.size() + 1024), '\0');
}

void Ui::browser()
{
    if (std::exchange(openBrowser, false)) ImGui::OpenPopup("Open");
    const ImVec2 screen = ImGui::GetIO().DisplaySize;
    ImGui::SetNextWindowSize({std::min(640 * u, screen.x - 20 * u), std::min(460 * u, screen.y - 20 * u)}, ImGuiCond_Appearing);
    ImGui::SetNextWindowPos({screen.x / 2, screen.y / 2}, ImGuiCond_Appearing, {0.5f, 0.5f});
    if (!ImGui::BeginPopupModal("Open", nullptr, ImGuiWindowFlags_NoSavedSettings)) return;
    std::string go;
    if (ImGui::Button("Up")) go = textOf(pathOf(folder).parent_path());
    remember("browser/up");
    ImGui::SameLine();
    ImGui::SetNextItemWidth(-1);
    if (ImGui::InputText("##folder", folderText.data(), folderText.size(), ImGuiInputTextFlags_EnterReturnsTrue)) {
        const std::string typed = folderText.data();
        std::error_code failed;
        if (fs::is_regular_file(pathOf(typed), failed) || isUrl(typed)) {
            viewer.openAll({typed});
            ImGui::CloseCurrentPopup();
        } else go = typed;
    }
    remember("browser/path");
    bool open = false;
    ImGui::BeginChild("Files", {0, -40 * u}, ImGuiChildFlags_Borders);
    for (const Entry &e : entries) {
        ImGui::PushID(e.name.c_str());
        const ImVec2 at = ImGui::GetCursorScreenPos();
        const bool on = picked.contains(e.name);
        if (ImGui::Selectable("##entry", on, ImGuiSelectableFlags_AllowDoubleClick | ImGuiSelectableFlags_NoAutoClosePopups)) {
            if (e.folder) go = textOf(pathOf(folder) / pathOf(e.name));
            else if (on && ImGui::IsMouseDoubleClicked(0)) picked = {e.name}, open = true; // both clicks on it: the first may have opened a folder
            else if (!ImGui::GetIO().KeyCtrl) picked = {e.name}; // with Ctrl, one more, such as the scene's cameras
            else if (on) picked.erase(e.name);
            else picked.insert(e.name);
        }
        remember(("browser/" + e.name).c_str());
        ImDrawList *list = ImGui::GetWindowDrawList();
        if (e.folder) drawIcon(list, IconFolder, at, 14 * u, Dim);
        list->AddText({at.x + 20 * u, at.y}, Text, e.name.c_str());
        if (!e.folder) {
            const std::string size = megabytes(double(e.bytes));
            list->AddText({at.x + ImGui::GetContentRegionAvail().x - ImGui::CalcTextSize(size.c_str()).x, at.y}, Dim, size.c_str());
        }
        ImGui::PopID();
    }
    if (entries.empty()) ImGui::TextDisabled("There are no files here that Soupy opens");
    ImGui::EndChild();
    ImGui::PushStyleColor(ImGuiCol_Text, folderError.empty() ? Dim : Fail);
    ImGui::AlignTextToFramePadding();
    ImGui::TextUnformatted(folderError.empty() ? "Ctrl-click picks more, such as a scene and its cameras" : folderError.c_str());
    ImGui::PopStyleColor();
    ImGui::SameLine();
    ImGui::SetCursorPosX(rightEnd() - 158 * u);
    if (ImGui::Button("Cancel", {75 * u, 0}) || ImGui::IsKeyPressed(ImGuiKey_Escape)) ImGui::CloseCurrentPopup();
    remember("browser/cancel");
    ImGui::SameLine();
    ImGui::BeginDisabled(picked.empty());
    open = ImGui::Button("Open", {75 * u, 0}) || open;
    remember("browser/open");
    ImGui::EndDisabled();
    if (open) {
        std::vector<std::string> places;
        for (const std::string &name : picked) places.push_back(textOf(pathOf(folder) / pathOf(name)));
        viewer.openAll(places);
        ImGui::CloseCurrentPopup();
    }
    if (!go.empty()) readFolder(go);
    ImGui::EndPopup();
}
} // namespace soupy

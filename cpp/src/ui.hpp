#pragma once
// The window: the page's panel, toolbar and view, in Dear ImGui.
#include "viewer.hpp"

#include <imgui.h>

struct GLFWwindow;

namespace soupy
{
class Ui
{
  public:
    // Draws in `window`; where the GPU has no surface, to a picture of its size.
    Ui(GLFWwindow *window, Gpu &gpu, Viewer &viewer);
    ~Ui();
    Ui(const Ui &) = delete;
    // One frame: the input, the panel, what's moving in the scene, and showing them.
    void frame();
    // Whether the next one should follow without waiting for input.
    bool lively() const { return settling > 0 || viewer.lively(); }
    void stir() { settling = 3; } // ImGui takes a few frames to show what an input does
    Image picture();              // the whole window, where there's no surface
    void drop(int count, const char **paths);
    void resized() { gpu.resized(); }
    void browse();                // the box to pick files in
    bool panelShown = true;
    std::string saveFolder = "."; // for Save PNG
    std::string folder;           // the one that the box to pick files in shows
    // Where widgets were last, by their names, in ImGui's units (for the tests).
    std::map<std::string, std::array<float, 4>> places;

  private:
    void restyle();
    void layOut();
    void panel();
    void fileSection();
    void displaySection();
    void lodSection();
    void animationSection();
    void volumeSection();
    void showSlices();
    void captureSection();
    void cameraSection();
    void statsSection();
    void toolbar(float width);
    void canvas(ImVec2 at, ImVec2 size);
    float attribution(ImVec2 at, ImVec2 size);
    void legend(ImVec2 at, ImVec2 size);
    void progress(ImVec2 at, ImVec2 size);
    void browser();
    void readFolder(const std::string &path);
    void save();
    void note(const std::string &text) { noted = text, notedAt = nowMs(); }

    void heading(const char *text);
    void endSection();
    void label(const char *text, const char *tip, bool dim = false);
    bool check(const char *text, const char *tip, bool &value, bool disabled = false, bool dim = false);
    bool slider(const char *text, const char *tip, double &value, double low, double high, double step, const std::string &shown);
    bool menu(const char *text, const char *tip, int &at, const std::vector<std::string> &options, bool dim = false);
    // The color that was picked, if one was.
    std::optional<std::array<double, 3>> color(const char *text, const char *tip, const std::array<double, 3> &now, bool disabled = false);
    void rows(const char *id, const std::vector<std::array<std::string, 3>> &list);
    bool tool(const char *id, const char *icon, const char *text, const char *tip, bool on = false);
    void tip(const std::string &text) const;
    void remember(const char *name);

    GLFWwindow *window;
    Gpu &gpu;
    Viewer &viewer;
    float u = 0; // one of the page's pixels, in ImGui's units
    int settling = 3;
    bool compact = false;
    ImagePtr shownCanvas, offscreen;
    ImTextureID texture = 0;
    std::array<ImagePtr, 3> shownSlices; // a grid's, and their textures
    std::array<ImTextureID, 3> sliceTextures{};
    std::string held;
    bool fast = false, dragging = false, panning = false, moved = false;
    ImVec2 dragFrom{};
    std::string noted;
    double notedAt = -1e9, statsAt = -1e9;
    std::vector<std::array<std::string, 3>> stats;
    struct Entry {
        std::string name;
        bool folder;
        uintmax_t bytes;
    };
    std::string folderError;
    std::vector<char> folderText;
    std::vector<Entry> entries;
    std::set<std::string> picked;
    bool openBrowser = false;
};
} // namespace soupy

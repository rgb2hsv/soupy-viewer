#pragma once
// A GLFW window, for the GPU to present to.
#include "gpu.hpp"

struct GLFWwindow;

namespace soupy
{
std::shared_ptr<const Presenter> presenterOf(GLFWwindow *window);
} // namespace soupy

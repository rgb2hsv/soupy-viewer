#include "window.hpp"

#include <GLFW/glfw3.h>

namespace soupy
{
std::shared_ptr<const Presenter> presenterOf(GLFWwindow *window)
{
    auto p = std::make_shared<Presenter>();
    uint32_t count = 0;
    const char **names = glfwGetRequiredInstanceExtensions(&count);
    if (!names) throw std::runtime_error("This window system can't show what Vulkan draws");
    p->extensions.assign(names, names + count);
    p->surface = [window](VkInstance instance) {
        VkSurfaceKHR surface = VK_NULL_HANDLE;
        VK_CHECK(glfwCreateWindowSurface(instance, window, nullptr, &surface));
        return surface;
    };
    p->size = [window] {
        int width = 0, height = 0;
        glfwGetFramebufferSize(window, &width, &height);
        return std::array{uint32_t(width), uint32_t(height)};
    };
    return p;
}
} // namespace soupy

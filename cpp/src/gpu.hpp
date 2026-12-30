#pragma once
// Vulkan 1.3: a device, what's on it, and batches of commands. Its instance, device and swapchain are set up as meshlet-viewer's are
// (github.com/rgb2hsv/meshlet-viewer, MIT). Used from one thread, but for staged().
#include "util.hpp"

#include <volk.h>

#include <deque>
#include <map>
#include <memory>
#include <mutex>
#include <optional>

namespace soupy
{
void vkCheck(VkResult result, const char *what);
#define VK_CHECK(call) ::soupy::vkCheck((call), #call)

class Gpu;

// Freed once the commands so far are done.
struct GpuBuffer {
    Gpu &gpu;
    VkBuffer buffer = VK_NULL_HANDLE;
    VkDeviceMemory memory = VK_NULL_HANDLE;
    VkDeviceSize size = 0;
    void *mapped = nullptr;
    explicit GpuBuffer(Gpu &g) : gpu(g) {}
    GpuBuffer(const GpuBuffer &) = delete;
    ~GpuBuffer();
};
struct GpuImage {
    Gpu &gpu;
    VkImage image = VK_NULL_HANDLE;
    VkDeviceMemory memory = VK_NULL_HANDLE;
    VkImageView view = VK_NULL_HANDLE;
    VkFormat format = VK_FORMAT_UNDEFINED;
    VkImageLayout layout = VK_IMAGE_LAYOUT_UNDEFINED;
    uint32_t width = 0, height = 0, layers = 1, levels = 1;
    explicit GpuImage(Gpu &g) : gpu(g) {}
    GpuImage(const GpuImage &) = delete;
    ~GpuImage();
};
// Where a buffer is: the card's own memory, or the computer's, mapped, to write once and copy from or to read back.
enum class Memory { Card, Upload, Readback };
using BufferPtr = std::shared_ptr<GpuBuffer>;
using ImagePtr = std::shared_ptr<GpuImage>;

// What a binding is given: nothing for one its shader doesn't use.
struct Resource {
    const GpuBuffer *buffer = nullptr;
    const GpuImage *image = nullptr;
    VkSampler sampler = VK_NULL_HANDLE;
    Resource() = default;
    Resource(const BufferPtr &b) : buffer(b.get()) {}
    Resource(const ImagePtr &i, VkSampler s = VK_NULL_HANDLE) : image(i.get()), sampler(s) {}
};
enum class Binding { None, Uniform, Storage, Sampled, StorageImage, Textured }; // Textured: with its sampler

// How a texture is read between and past its texels.
struct Sampling {
    bool smooth = true, smoothSmaller = true, blends = true, levels = true; // up close, from afar, between levels, and whether it has those
    VkSamplerAddressMode u = VK_SAMPLER_ADDRESS_MODE_REPEAT, v = VK_SAMPLER_ADDRESS_MODE_REPEAT;
    bool slanted = false; // sharper where it's seen from the side (anisotropic)
    auto operator<=>(const Sampling &) const = default;
};

struct Pipeline {
    VkDevice device = VK_NULL_HANDLE;
    VkPipeline pipeline = VK_NULL_HANDLE;
    VkPipelineLayout layout = VK_NULL_HANDLE;
    VkDescriptorSetLayout set = VK_NULL_HANDLE;
    VkPipelineBindPoint point = VK_PIPELINE_BIND_POINT_GRAPHICS;
    VkShaderStageFlags stages = 0;
    std::vector<Binding> bindings;
    Pipeline() = default;
    Pipeline(Pipeline &&other) noexcept { *this = std::move(other); }
    Pipeline &operator=(Pipeline &&other) noexcept;
    ~Pipeline();
};
struct Shader {
    const uint32_t *code;
    size_t bytes;
    template <size_t N>
    Shader(const uint32_t (&words)[N]) : code(words), bytes(N * 4)
    {
    }
};
struct VertexInput {
    uint32_t stride;
    std::vector<std::pair<VkFormat, uint32_t>> attributes; // and offsets; locations count up over all of the inputs
};
struct Drawing {
    Shader vertex, fragment;
    std::vector<Binding> bindings;
    VkFormat target;
    bool strip = false, blended = false, depth = false;
    std::vector<VertexInput> inputs;
    bool instanced = false;
    uint32_t pushBytes = 0;
    std::optional<VkPrimitiveTopology> topology; // else triangles, or a strip of them
    uint32_t targets = 1; // how many it draws to, all of the same format
    bool culls = false;                          // which side faces, and which isn't drawn, are said while drawing: face()
};

struct Swapchain {
    VkSwapchainKHR handle = VK_NULL_HANDLE;
    VkFormat format = VK_FORMAT_B8G8R8A8_UNORM;
    VkExtent2D extent{};
    uint32_t minImageCount = 2;
    std::vector<VkImage> images;
    std::vector<VkImageView> views;
    std::vector<VkSemaphore> rendered; // one an image
};

// A window to show what's drawn in, for the program that has one: here there's no window system.
struct Presenter {
    std::vector<const char *> extensions; // the instance's
    std::function<VkSurfaceKHR(VkInstance)> surface;
    std::function<std::array<uint32_t, 2>()> size; // in pixels
};

class Gpu
{
  public:
    struct Options {
        std::shared_ptr<const Presenter> window; // null: nothing to present to
        bool validation = false;
        std::string named;            // part of the device's name, or empty for the best one
    };
    explicit Gpu(const Options &options);
    ~Gpu();
    Gpu(const Gpu &) = delete;

    BufferPtr buffer(VkDeviceSize size, VkBufferUsageFlags usage, Memory memory = Memory::Card);
    ImagePtr image(uint32_t width, uint32_t height, VkFormat format, VkImageUsageFlags usage, uint32_t layers = 0, uint32_t levels = 1, bool cube = false); // layers: 0 for one that isn't an array
    VkSampler sampler(const Sampling &how); // kept until the end
    Pipeline compute(const Shader &shader, std::vector<Binding> bindings, uint32_t pushBytes = 0);
    Pipeline graphics(const Drawing &drawing);

    // The commands of the open batch, begun if there's none.
    VkCommandBuffer cmd();
    // Hands the open batch to the GPU. `wait` and `signal` are the swapchain's.
    void submit(VkSemaphore wait = VK_NULL_HANDLE, VkSemaphore signal = VK_NULL_HANDLE);
    // Whether the open batch has anything: commands, or something to free.
    bool pending() const { return open != nullptr; }
    // Called once the open batch is done, with its first timestamps' milliseconds from 0 (NaN for those that weren't taken).
    using Times = std::array<double, 4>;
    void whenDone(std::function<void(const Times &)> fn);
    void timestamp(uint32_t which);
    // Ends the batches that are done. With `wait`, all of them.
    void poll(bool wait = false);
    // Waits for the oldest batch, if there is one, for up to so many milliseconds.
    void waitOne(double ms);
    void flush() { submit(); poll(true); }
    size_t inFlight() const { return batches.size(); }

    // Everything before happens before everything after.
    void barrier();
    void computeBarrier();
    void write(const GpuBuffer &to, VkDeviceSize offset, const void *data, VkDeviceSize bytes);
    // What's to go to the card, copied to where it takes it from. Any thread may make one, and let go of it; the rest of this is for the thread that
    // made the Gpu.
    BufferPtr staged(const void *data, VkDeviceSize bytes);
    template <class T> BufferPtr staged(const std::vector<T> &data) { return staged(data.data(), data.size() * sizeof(T)); }
    void copy(const GpuBuffer &from, const GpuBuffer &to, VkDeviceSize offset, VkDeviceSize bytes);
    // The start of a layer, or of one of its smaller levels, from texels in rows as long as what's written.
    void copy(const GpuBuffer &from, VkDeviceSize at, GpuImage &to, uint32_t layer, uint32_t width, uint32_t height, uint32_t level = 0);
    // The smaller levels, from the largest.
    void mipmaps(GpuImage &i);
    void zero(const GpuBuffer &b);
    void zero(GpuImage &i);
    void become(GpuImage &image, VkImageLayout layout, bool discard = false);
    std::vector<uint8_t> read(const GpuBuffer &from, VkDeviceSize bytes);
    std::vector<uint8_t> read(GpuImage &from); // of 4 bytes a texel

    void bind(const Pipeline &p, std::initializer_list<Resource> resources);
    void push(const Pipeline &p, const void *data, uint32_t bytes);
    void face(bool clockwise, bool bothSides); // which way around a triangle's front is, for pipelines that cull
    struct Target {
        VkImageView color;
        uint32_t width, height;
        bool clear = true;
        const GpuImage *depth = nullptr;
        bool clearDepth = true;
        std::array<float, 4> background{};
        std::vector<VkImageView> more{}; // after the first color, for pipelines that draw to several: they start at 0
    };
    void beginRendering(const Target &t);
    void endRendering();

    // The swapchain's next image, or none if there's nothing to draw to now. present() shows it.
    struct Acquired {
        uint32_t index;
        VkSemaphore acquired;
    };
    std::optional<Acquired> acquire();
    void present(const Acquired &a);
    void resized() { stale = true; }
    bool presents() const { return surface != VK_NULL_HANDLE; }
    // What was acquired, to be drawn to, or once it was, to be shown.
    void turnShown(const Acquired &a, bool drawn);

    // Frees a buffer's or image's handles once the open batch is done.
    void retire(std::function<void()> free);

    VkInstance instance = VK_NULL_HANDLE;
    VkPhysicalDevice physical = VK_NULL_HANDLE;
    VkDevice device = VK_NULL_HANDLE;
    VkQueue queue = VK_NULL_HANDLE;
    uint32_t family = 0;
    VkPhysicalDeviceProperties properties{};
    bool readsBc7 = false;
    Swapchain swapchain;

  private:
    struct Batch {
        VkCommandPool pool = VK_NULL_HANDLE;
        VkCommandBuffer commands = VK_NULL_HANDLE;
        VkFence fence = VK_NULL_HANDLE;
        VkQueryPool queries = VK_NULL_HANDLE;
        uint32_t taken = 0; // timestamps, a bit each
        std::vector<std::function<void()>> retired;
        std::vector<std::function<void(const Times &)>> done;
    };
    void createInstance(bool validation);
    void pickDevice(const std::string &named);
    void createDevice();
    void createSwapchain();
    void destroyViews();
    void finish(std::unique_ptr<Batch> b);
    uint32_t memoryType(uint32_t bits, Memory memory) const;
    VkDeviceMemory allocate(const VkMemoryRequirements &need, Memory memory);

    std::shared_ptr<const Presenter> window;
    VkDebugUtilsMessengerEXT messenger = VK_NULL_HANDLE;
    VkSurfaceKHR surface = VK_NULL_HANDLE;
    std::unique_ptr<Batch> open;
    std::deque<std::unique_ptr<Batch>> batches;
    std::vector<std::unique_ptr<Batch>> spare;
    std::vector<VkSemaphore> semaphores; // free ones
    std::map<Sampling, VkSampler> samplers;
    bool anisotropic = false;
    bool stale = false, timed = false;
    const std::thread::id owner = std::this_thread::get_id();
    std::mutex mutex;
    std::vector<std::function<void()>> strays; // retired by other threads
};
} // namespace soupy

#include "gpu.hpp"
#include "pool.hpp"

#include <cstring>
#include <limits>

namespace soupy
{
void vkCheck(VkResult result, const char *what)
{
    if (result == VK_SUCCESS) return;
    if (result == VK_ERROR_OUT_OF_DEVICE_MEMORY) throw std::runtime_error("The graphics card is out of memory");
    if (result == VK_ERROR_DEVICE_LOST) throw std::runtime_error("The GPU was lost");
    throw std::runtime_error(format("%s failed (%d)", what, int(result)));
}

GpuBuffer::~GpuBuffer()
{
    if (!buffer && !memory) return;
    gpu.retire([device = gpu.device, b = buffer, m = memory] {
        vkDestroyBuffer(device, b, nullptr);
        vkFreeMemory(device, m, nullptr);
    });
}
GpuImage::~GpuImage()
{
    if (!image && !memory) return;
    gpu.retire([device = gpu.device, i = image, v = view, m = memory] {
        vkDestroyImageView(device, v, nullptr);
        vkDestroyImage(device, i, nullptr);
        vkFreeMemory(device, m, nullptr);
    });
}
Pipeline &Pipeline::operator=(Pipeline &&o) noexcept
{
    std::swap(device, o.device);
    std::swap(pipeline, o.pipeline);
    std::swap(layout, o.layout);
    std::swap(set, o.set);
    std::swap(point, o.point);
    std::swap(stages, o.stages);
    std::swap(bindings, o.bindings);
    return *this;
}
Pipeline::~Pipeline()
{
    if (!device) return;
    vkDestroyPipeline(device, pipeline, nullptr);
    vkDestroyPipelineLayout(device, layout, nullptr);
    vkDestroyDescriptorSetLayout(device, set, nullptr);
}

// ---------- Setup ----------
namespace
{
VKAPI_ATTR VkBool32 VKAPI_CALL debugCallback(VkDebugUtilsMessageSeverityFlagBitsEXT severity, VkDebugUtilsMessageTypeFlagsEXT, const VkDebugUtilsMessengerCallbackDataEXT *data, void *)
{
    std::fprintf(stderr, "[vulkan %s] %s\n", severity & VK_DEBUG_UTILS_MESSAGE_SEVERITY_ERROR_BIT_EXT ? "ERROR" : "WARNING", data->pMessage);
    return VK_FALSE;
}
bool hasLayer(const char *name)
{
    uint32_t count = 0;
    vkEnumerateInstanceLayerProperties(&count, nullptr);
    std::vector<VkLayerProperties> layers(count);
    vkEnumerateInstanceLayerProperties(&count, layers.data());
    return std::any_of(layers.begin(), layers.end(), [&](const auto &l) { return !std::strcmp(l.layerName, name); });
}
bool hasExtension(VkPhysicalDevice device, const char *name)
{
    uint32_t count = 0;
    vkEnumerateDeviceExtensionProperties(device, nullptr, &count, nullptr);
    std::vector<VkExtensionProperties> extensions(count);
    vkEnumerateDeviceExtensionProperties(device, nullptr, &count, extensions.data());
    return std::any_of(extensions.begin(), extensions.end(), [&](const auto &e) { return !std::strcmp(e.extensionName, name); });
}
} // namespace

Gpu::Gpu(const Options &options) : window(options.window)
{
    if (volkInitialize() != VK_SUCCESS) throw std::runtime_error("This viewer needs Vulkan, whose loader (libvulkan) isn't here");
    createInstance(options.validation);
    if (window) surface = window->surface(instance);
    pickDevice(options.named);
    createDevice();
    if (window) createSwapchain();
}

Gpu::~Gpu()
{
    if (device) {
        try {
            do flush();
            while (open || !batches.empty());
        } catch (const std::exception &e) {
            std::fprintf(stderr, "%s\n", e.what());
        }
        vkDeviceWaitIdle(device);
        for (const auto &b : spare) {
            vkDestroyQueryPool(device, b->queries, nullptr);
            vkDestroyFence(device, b->fence, nullptr);
            vkDestroyCommandPool(device, b->pool, nullptr);
        }
        for (const VkSemaphore s : semaphores) vkDestroySemaphore(device, s, nullptr);
        for (const auto &[how, s] : samplers) vkDestroySampler(device, s, nullptr);
        destroyViews();
        if (swapchain.handle) vkDestroySwapchainKHR(device, swapchain.handle, nullptr);
        vkDestroyDevice(device, nullptr);
    }
    if (surface) vkDestroySurfaceKHR(instance, surface, nullptr);
    if (messenger) vkDestroyDebugUtilsMessengerEXT(instance, messenger, nullptr);
    if (instance) vkDestroyInstance(instance, nullptr);
}

void Gpu::createInstance(bool validation)
{
    const char *layer = "VK_LAYER_KHRONOS_validation";
    if (validation && !hasLayer(layer)) {
        std::fprintf(stderr, "%s isn't installed: going on without it\n", layer);
        validation = false;
    }
    std::vector<const char *> extensions;
    if (window) extensions = window->extensions;
    if (validation) extensions.push_back(VK_EXT_DEBUG_UTILS_EXTENSION_NAME);
    VkApplicationInfo app{VK_STRUCTURE_TYPE_APPLICATION_INFO};
    app.pApplicationName = "soupy";
    app.apiVersion = VK_API_VERSION_1_3;
    VkInstanceCreateInfo info{VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO};
    info.pApplicationInfo = &app;
    info.enabledExtensionCount = uint32_t(extensions.size());
    info.ppEnabledExtensionNames = extensions.data();
    info.enabledLayerCount = validation;
    info.ppEnabledLayerNames = &layer;
    VK_CHECK(vkCreateInstance(&info, nullptr, &instance));
    volkLoadInstanceOnly(instance);
    if (!validation) return;
    VkDebugUtilsMessengerCreateInfoEXT m{VK_STRUCTURE_TYPE_DEBUG_UTILS_MESSENGER_CREATE_INFO_EXT};
    m.messageSeverity = VK_DEBUG_UTILS_MESSAGE_SEVERITY_WARNING_BIT_EXT | VK_DEBUG_UTILS_MESSAGE_SEVERITY_ERROR_BIT_EXT;
    m.messageType = VK_DEBUG_UTILS_MESSAGE_TYPE_GENERAL_BIT_EXT | VK_DEBUG_UTILS_MESSAGE_TYPE_VALIDATION_BIT_EXT | VK_DEBUG_UTILS_MESSAGE_TYPE_PERFORMANCE_BIT_EXT;
    m.pfnUserCallback = debugCallback;
    VK_CHECK(vkCreateDebugUtilsMessengerEXT(instance, &m, nullptr, &messenger));
}

void Gpu::pickDevice(const std::string &named)
{
    uint32_t count = 0;
    VK_CHECK(vkEnumeratePhysicalDevices(instance, &count, nullptr));
    std::vector<VkPhysicalDevice> devices(count);
    VK_CHECK(vkEnumeratePhysicalDevices(instance, &count, devices.data()));
    int best = -1;
    for (const VkPhysicalDevice candidate : devices) {
        VkPhysicalDeviceProperties p;
        vkGetPhysicalDeviceProperties(candidate, &p);
        if (p.apiVersion < VK_API_VERSION_1_3 || (window && !hasExtension(candidate, VK_KHR_SWAPCHAIN_EXTENSION_NAME)) || !hasExtension(candidate, VK_KHR_PUSH_DESCRIPTOR_EXTENSION_NAME)) continue;
        if (!named.empty() && lower(p.deviceName).find(lower(named)) == std::string::npos) continue;
        uint32_t families = 0;
        vkGetPhysicalDeviceQueueFamilyProperties(candidate, &families, nullptr);
        std::vector<VkQueueFamilyProperties> f(families);
        vkGetPhysicalDeviceQueueFamilyProperties(candidate, &families, f.data());
        for (uint32_t i = 0; i < families; i++) {
            VkBool32 presents = VK_TRUE;
            if (window) vkGetPhysicalDeviceSurfaceSupportKHR(candidate, i, surface, &presents);
            constexpr VkQueueFlags Both = VK_QUEUE_GRAPHICS_BIT | VK_QUEUE_COMPUTE_BIT;
            if ((f[i].queueFlags & Both) != Both || !presents) continue;
            const int score = p.deviceType == VK_PHYSICAL_DEVICE_TYPE_DISCRETE_GPU ? 3 : p.deviceType == VK_PHYSICAL_DEVICE_TYPE_INTEGRATED_GPU ? 2 : p.deviceType == VK_PHYSICAL_DEVICE_TYPE_CPU ? 0 : 1;
            if (score > best) best = score, physical = candidate, family = i, properties = p, timed = f[i].timestampValidBits > 0 && p.limits.timestampPeriod > 0;
            break;
        }
    }
    if (!physical) throw std::runtime_error(std::string("No graphics card here has Vulkan 1.3 with push descriptors") + (named.empty() ? "" : " and \"" + named + "\" in its name"));
}

void Gpu::createDevice()
{
    const float priority = 1;
    VkDeviceQueueCreateInfo q{VK_STRUCTURE_TYPE_DEVICE_QUEUE_CREATE_INFO};
    q.queueFamilyIndex = family;
    q.queueCount = 1;
    q.pQueuePriorities = &priority;
    // What makes textures look better or take less, where there is any.
    VkPhysicalDeviceFeatures has{}, uses{};
    vkGetPhysicalDeviceFeatures(physical, &has);
    uses.samplerAnisotropy = anisotropic = has.samplerAnisotropy;
    uses.textureCompressionBC = readsBc7 = has.textureCompressionBC;
    VkPhysicalDeviceVulkan13Features features{VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_VULKAN_1_3_FEATURES};
    features.shaderDemoteToHelperInvocation = VK_TRUE; // every card with 1.3 has these
    features.dynamicRendering = VK_TRUE;
    features.synchronization2 = VK_TRUE;
    features.maintenance4 = VK_TRUE;
    std::vector<const char *> extensions = {VK_KHR_PUSH_DESCRIPTOR_EXTENSION_NAME};
    if (window) extensions.push_back(VK_KHR_SWAPCHAIN_EXTENSION_NAME);
    VkDeviceCreateInfo info{VK_STRUCTURE_TYPE_DEVICE_CREATE_INFO};
    info.pNext = &features;
    info.queueCreateInfoCount = 1;
    info.pQueueCreateInfos = &q;
    info.enabledExtensionCount = uint32_t(extensions.size());
    info.ppEnabledExtensionNames = extensions.data();
    info.pEnabledFeatures = &uses;
    VK_CHECK(vkCreateDevice(physical, &info, nullptr, &device));
    volkLoadDevice(device);
    vkGetDeviceQueue(device, family, 0, &queue);
}

// ---------- The swapchain ----------
void Gpu::destroyViews()
{
    for (const VkImageView v : swapchain.views) vkDestroyImageView(device, v, nullptr);
    for (const VkSemaphore s : swapchain.rendered) vkDestroySemaphore(device, s, nullptr);
    swapchain.views.clear();
    swapchain.rendered.clear();
}

void Gpu::createSwapchain()
{
    VkSurfaceCapabilitiesKHR caps;
    VK_CHECK(vkGetPhysicalDeviceSurfaceCapabilitiesKHR(physical, surface, &caps));
    uint32_t count = 0;
    vkGetPhysicalDeviceSurfaceFormatsKHR(physical, surface, &count, nullptr);
    std::vector<VkSurfaceFormatKHR> formats(count);
    vkGetPhysicalDeviceSurfaceFormatsKHR(physical, surface, &count, formats.data());
    if (formats.empty()) throw std::runtime_error("The window has no formats to draw in");
    VkSurfaceFormatKHR chosen = formats[0];
    for (const VkSurfaceFormatKHR &f : formats)
        if ((f.format == VK_FORMAT_B8G8R8A8_UNORM || f.format == VK_FORMAT_R8G8B8A8_UNORM) && f.colorSpace == VK_COLOR_SPACE_SRGB_NONLINEAR_KHR) {
            chosen = f;
            break;
        }
    const auto [width, height] = window->size();
    VkExtent2D extent = caps.currentExtent;
    if (extent.width == UINT32_MAX) {
        extent.width = std::clamp(width, caps.minImageExtent.width, caps.maxImageExtent.width);
        extent.height = std::clamp(height, caps.minImageExtent.height, caps.maxImageExtent.height);
    }
    stale = !extent.width || !extent.height; // minimized: until it isn't
    if (stale) return;
    uint32_t images = std::max(caps.minImageCount + 1, 3u);
    if (caps.maxImageCount) images = std::min(images, caps.maxImageCount);
    const VkSwapchainKHR old = swapchain.handle;
    VkSwapchainCreateInfoKHR info{VK_STRUCTURE_TYPE_SWAPCHAIN_CREATE_INFO_KHR};
    info.surface = surface;
    info.minImageCount = images;
    info.imageFormat = chosen.format;
    info.imageColorSpace = chosen.colorSpace;
    info.imageExtent = extent;
    info.imageArrayLayers = 1;
    info.imageUsage = VK_IMAGE_USAGE_COLOR_ATTACHMENT_BIT;
    info.preTransform = caps.currentTransform;
    info.compositeAlpha = caps.supportedCompositeAlpha & VK_COMPOSITE_ALPHA_OPAQUE_BIT_KHR ? VK_COMPOSITE_ALPHA_OPAQUE_BIT_KHR : VK_COMPOSITE_ALPHA_INHERIT_BIT_KHR;
    info.presentMode = VK_PRESENT_MODE_FIFO_KHR;
    info.clipped = VK_TRUE;
    info.oldSwapchain = old;
    VkSwapchainKHR made = VK_NULL_HANDLE;
    VK_CHECK(vkCreateSwapchainKHR(device, &info, nullptr, &made));
    destroyViews();
    if (old) vkDestroySwapchainKHR(device, old, nullptr);
    swapchain.handle = made;
    swapchain.format = chosen.format;
    swapchain.extent = extent;
    swapchain.minImageCount = std::max(2u, caps.minImageCount);
    VK_CHECK(vkGetSwapchainImagesKHR(device, made, &count, nullptr));
    swapchain.images.resize(count);
    VK_CHECK(vkGetSwapchainImagesKHR(device, made, &count, swapchain.images.data()));
    for (const VkImage image : swapchain.images) {
        VkImageViewCreateInfo view{VK_STRUCTURE_TYPE_IMAGE_VIEW_CREATE_INFO};
        view.image = image;
        view.viewType = VK_IMAGE_VIEW_TYPE_2D;
        view.format = chosen.format;
        view.subresourceRange = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 1, 0, 1};
        VK_CHECK(vkCreateImageView(device, &view, nullptr, &swapchain.views.emplace_back()));
        const VkSemaphoreCreateInfo semaphore{VK_STRUCTURE_TYPE_SEMAPHORE_CREATE_INFO};
        VK_CHECK(vkCreateSemaphore(device, &semaphore, nullptr, &swapchain.rendered.emplace_back()));
    }
}

std::optional<Gpu::Acquired> Gpu::acquire()
{
    for (int tries = 0; tries < 2; tries++) {
        if (stale) {
            VK_CHECK(vkDeviceWaitIdle(device));
            createSwapchain();
            if (stale) return {};
        }
        if (semaphores.empty()) {
            const VkSemaphoreCreateInfo info{VK_STRUCTURE_TYPE_SEMAPHORE_CREATE_INFO};
            VK_CHECK(vkCreateSemaphore(device, &info, nullptr, &semaphores.emplace_back()));
        }
        Acquired a{0, semaphores.back()};
        const VkResult result = vkAcquireNextImageKHR(device, swapchain.handle, UINT64_MAX, a.acquired, VK_NULL_HANDLE, &a.index);
        if (result == VK_ERROR_OUT_OF_DATE_KHR) {
            stale = true;
            continue;
        }
        if (result == VK_SUBOPTIMAL_KHR) stale = true; // after this one
        else VK_CHECK(result);
        semaphores.pop_back();
        return a;
    }
    return {};
}

void Gpu::turnShown(const Acquired &a, bool drawn)
{
    VkImageMemoryBarrier2 b{VK_STRUCTURE_TYPE_IMAGE_MEMORY_BARRIER_2};
    b.srcStageMask = b.dstStageMask = VK_PIPELINE_STAGE_2_ALL_COMMANDS_BIT;
    b.srcAccessMask = VK_ACCESS_2_MEMORY_WRITE_BIT;
    b.dstAccessMask = VK_ACCESS_2_MEMORY_READ_BIT | VK_ACCESS_2_MEMORY_WRITE_BIT;
    b.oldLayout = drawn ? VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL : VK_IMAGE_LAYOUT_UNDEFINED;
    b.newLayout = drawn ? VK_IMAGE_LAYOUT_PRESENT_SRC_KHR : VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL;
    b.srcQueueFamilyIndex = b.dstQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED;
    b.image = swapchain.images[a.index];
    b.subresourceRange = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 1, 0, 1};
    VkDependencyInfo d{VK_STRUCTURE_TYPE_DEPENDENCY_INFO};
    d.imageMemoryBarrierCount = 1;
    d.pImageMemoryBarriers = &b;
    vkCmdPipelineBarrier2(cmd(), &d);
}

void Gpu::present(const Acquired &a)
{
    whenDone([this, s = a.acquired](const Times &) { semaphores.push_back(s); });
    const VkSemaphore rendered = swapchain.rendered[a.index];
    submit(a.acquired, rendered);
    VkPresentInfoKHR info{VK_STRUCTURE_TYPE_PRESENT_INFO_KHR};
    info.waitSemaphoreCount = 1;
    info.pWaitSemaphores = &rendered;
    info.swapchainCount = 1;
    info.pSwapchains = &swapchain.handle;
    info.pImageIndices = &a.index;
    const VkResult result = vkQueuePresentKHR(queue, &info);
    if (result == VK_ERROR_OUT_OF_DATE_KHR || result == VK_SUBOPTIMAL_KHR) stale = true;
    else VK_CHECK(result);
}

// ---------- Memory ----------
uint32_t Gpu::memoryType(uint32_t bits, Memory memory) const
{
    const VkMemoryPropertyFlags flags = memory == Memory::Card ? VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT : VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT;
    // What's better, if there is any: the card's own memory is scarce, and reading what isn't cached is many times slower.
    const auto better = [&](VkMemoryPropertyFlags has) {
        return memory == Memory::Upload ? !(has & VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT) : memory == Memory::Readback ? (has & VK_MEMORY_PROPERTY_HOST_CACHED_BIT) != 0 : true;
    };
    VkPhysicalDeviceMemoryProperties m;
    vkGetPhysicalDeviceMemoryProperties(physical, &m);
    for (const bool strict : {true, false})
        for (uint32_t i = 0; i < m.memoryTypeCount; i++) {
            const VkMemoryPropertyFlags has = m.memoryTypes[i].propertyFlags;
            if ((bits & 1u << i) && (has & flags) == flags && (!strict || better(has))) return i;
        }
    throw std::runtime_error("The graphics card has no memory of a kind that's needed");
}

VkDeviceMemory Gpu::allocate(const VkMemoryRequirements &need, Memory kind)
{
    VkMemoryAllocateInfo info{VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO};
    info.allocationSize = need.size;
    info.memoryTypeIndex = memoryType(need.memoryTypeBits, kind);
    VkDeviceMemory memory = VK_NULL_HANDLE;
    VkResult result = vkAllocateMemory(device, &info, nullptr, &memory);
    if (result == VK_ERROR_OUT_OF_DEVICE_MEMORY && std::this_thread::get_id() == owner) { // what's to be freed may be enough
        flush();
        result = vkAllocateMemory(device, &info, nullptr, &memory);
    }
    VK_CHECK(result);
    return memory;
}

BufferPtr Gpu::buffer(VkDeviceSize size, VkBufferUsageFlags usage, Memory memory)
{
    auto b = std::make_shared<GpuBuffer>(*this);
    b->size = std::max<VkDeviceSize>(16, (size + 3) / 4 * 4);
    if (usage & VK_BUFFER_USAGE_STORAGE_BUFFER_BIT && b->size > properties.limits.maxStorageBufferRange)
        throw std::runtime_error("The scene has more in it than this graphics card can use at once (" + megabytes(double(b->size)) + " in one buffer)");
    VkBufferCreateInfo info{VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO};
    info.size = b->size;
    info.usage = usage | VK_BUFFER_USAGE_TRANSFER_DST_BIT;
    VK_CHECK(vkCreateBuffer(device, &info, nullptr, &b->buffer));
    VkMemoryRequirements need;
    vkGetBufferMemoryRequirements(device, b->buffer, &need);
    b->memory = allocate(need, memory);
    VK_CHECK(vkBindBufferMemory(device, b->buffer, b->memory, 0));
    if (memory != Memory::Card) VK_CHECK(vkMapMemory(device, b->memory, 0, VK_WHOLE_SIZE, 0, &b->mapped));
    return b;
}

ImagePtr Gpu::image(uint32_t width, uint32_t height, VkFormat format, VkImageUsageFlags usage, uint32_t layers, uint32_t levels, bool cube)
{
    if (std::max(width, height) > properties.limits.maxImageDimension2D || layers > properties.limits.maxImageArrayLayers)
        throw std::runtime_error(soupy::format("A texture of %u × %u × %u is larger than this graphics card has", width, height, std::max(1u, layers)));
    auto i = std::make_shared<GpuImage>(*this);
    i->format = format;
    i->width = width;
    i->height = height;
    i->layers = std::max(1u, layers);
    i->levels = levels;
    VkImageCreateInfo info{VK_STRUCTURE_TYPE_IMAGE_CREATE_INFO};
    info.flags = cube ? VK_IMAGE_CREATE_CUBE_COMPATIBLE_BIT : 0;
    info.imageType = VK_IMAGE_TYPE_2D;
    info.format = format;
    info.extent = {width, height, 1};
    info.mipLevels = levels;
    info.arrayLayers = i->layers;
    info.samples = VK_SAMPLE_COUNT_1_BIT;
    info.usage = usage;
    VK_CHECK(vkCreateImage(device, &info, nullptr, &i->image));
    VkMemoryRequirements need;
    vkGetImageMemoryRequirements(device, i->image, &need);
    i->memory = allocate(need, Memory::Card);
    VK_CHECK(vkBindImageMemory(device, i->image, i->memory, 0));
    VkImageViewCreateInfo view{VK_STRUCTURE_TYPE_IMAGE_VIEW_CREATE_INFO};
    view.image = i->image;
    view.viewType = cube ? VK_IMAGE_VIEW_TYPE_CUBE : layers ? VK_IMAGE_VIEW_TYPE_2D_ARRAY : VK_IMAGE_VIEW_TYPE_2D;
    view.format = format;
    view.subresourceRange = {VkImageAspectFlags(format == VK_FORMAT_D32_SFLOAT ? VK_IMAGE_ASPECT_DEPTH_BIT : VK_IMAGE_ASPECT_COLOR_BIT), 0, levels, 0, i->layers};
    VK_CHECK(vkCreateImageView(device, &view, nullptr, &i->view));
    return i;
}

VkSampler Gpu::sampler(const Sampling &how)
{
    VkSampler &made = samplers[how];
    if (made) return made;
    VkSamplerCreateInfo info{VK_STRUCTURE_TYPE_SAMPLER_CREATE_INFO};
    info.magFilter = how.smooth ? VK_FILTER_LINEAR : VK_FILTER_NEAREST;
    info.minFilter = how.smoothSmaller ? VK_FILTER_LINEAR : VK_FILTER_NEAREST;
    info.mipmapMode = how.blends ? VK_SAMPLER_MIPMAP_MODE_LINEAR : VK_SAMPLER_MIPMAP_MODE_NEAREST;
    info.addressModeU = how.u;
    info.addressModeV = how.v;
    info.addressModeW = VK_SAMPLER_ADDRESS_MODE_CLAMP_TO_EDGE;
    info.maxLod = how.levels ? VK_LOD_CLAMP_NONE : 0.25f; // so that minFilter still counts
    info.anisotropyEnable = anisotropic && how.slanted && how.smooth && how.smoothSmaller && how.blends && how.levels;
    info.maxAnisotropy = std::min(8.f, properties.limits.maxSamplerAnisotropy);
    VK_CHECK(vkCreateSampler(device, &info, nullptr, &made));
    return made;
}

// ---------- Batches ----------
VkCommandBuffer Gpu::cmd()
{
    if (open) return open->commands;
    if (spare.empty()) {
        auto b = std::make_unique<Batch>();
        VkCommandPoolCreateInfo pool{VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO};
        pool.flags = VK_COMMAND_POOL_CREATE_TRANSIENT_BIT;
        pool.queueFamilyIndex = family;
        VK_CHECK(vkCreateCommandPool(device, &pool, nullptr, &b->pool));
        VkCommandBufferAllocateInfo allocate{VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO};
        allocate.commandPool = b->pool;
        allocate.level = VK_COMMAND_BUFFER_LEVEL_PRIMARY;
        allocate.commandBufferCount = 1;
        VK_CHECK(vkAllocateCommandBuffers(device, &allocate, &b->commands));
        const VkFenceCreateInfo fence{VK_STRUCTURE_TYPE_FENCE_CREATE_INFO};
        VK_CHECK(vkCreateFence(device, &fence, nullptr, &b->fence));
        if (timed) {
            VkQueryPoolCreateInfo queries{VK_STRUCTURE_TYPE_QUERY_POOL_CREATE_INFO};
            queries.queryType = VK_QUERY_TYPE_TIMESTAMP;
            queries.queryCount = 4;
            VK_CHECK(vkCreateQueryPool(device, &queries, nullptr, &b->queries));
        }
        spare.push_back(std::move(b));
    }
    open = std::move(spare.back());
    spare.pop_back();
    VkCommandBufferBeginInfo begin{VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO};
    begin.flags = VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT;
    VK_CHECK(vkBeginCommandBuffer(open->commands, &begin));
    if (timed) vkCmdResetQueryPool(open->commands, open->queries, 0, 4);
    return open->commands;
}

void Gpu::submit(VkSemaphore wait, VkSemaphore signal)
{
    if (!open) return;
    VK_CHECK(vkEndCommandBuffer(open->commands));
    VkCommandBufferSubmitInfo commands{VK_STRUCTURE_TYPE_COMMAND_BUFFER_SUBMIT_INFO};
    commands.commandBuffer = open->commands;
    VkSemaphoreSubmitInfo before{VK_STRUCTURE_TYPE_SEMAPHORE_SUBMIT_INFO}, after = before;
    before.semaphore = wait;
    before.stageMask = VK_PIPELINE_STAGE_2_COLOR_ATTACHMENT_OUTPUT_BIT;
    after.semaphore = signal;
    after.stageMask = VK_PIPELINE_STAGE_2_ALL_COMMANDS_BIT;
    VkSubmitInfo2 info{VK_STRUCTURE_TYPE_SUBMIT_INFO_2};
    info.commandBufferInfoCount = 1;
    info.pCommandBufferInfos = &commands;
    info.waitSemaphoreInfoCount = wait ? 1 : 0;
    info.pWaitSemaphoreInfos = &before;
    info.signalSemaphoreInfoCount = signal ? 1 : 0;
    info.pSignalSemaphoreInfos = &after;
    VK_CHECK(vkQueueSubmit2(queue, 1, &info, open->fence));
    batches.push_back(std::move(open));
}

void Gpu::whenDone(std::function<void(const Times &)> fn)
{
    cmd();
    open->done.push_back(std::move(fn));
}
void Gpu::retire(std::function<void()> free)
{
    try {
        if (std::this_thread::get_id() != owner) {
            std::lock_guard lock(mutex);
            strays.push_back(std::move(free));
            return;
        }
        cmd();
        open->retired.push_back(std::move(free));
    } catch (const std::exception &e) { // from a destructor: better leaked than ended
        std::fprintf(stderr, "%s\n", e.what());
    }
}
void Gpu::timestamp(uint32_t which)
{
    cmd();
    if (!timed) return;
    vkCmdWriteTimestamp2(open->commands, VK_PIPELINE_STAGE_2_ALL_COMMANDS_BIT, open->queries, which);
    open->taken |= 1u << which;
}

void Gpu::finish(std::unique_ptr<Batch> b)
{
    Times times;
    times.fill(std::numeric_limits<double>::quiet_NaN());
    for (uint32_t k = 0; k < 4; k++) {
        uint64_t t = 0;
        if (b->taken >> k & 1 && vkGetQueryPoolResults(device, b->queries, k, 1, sizeof t, &t, sizeof t, VK_QUERY_RESULT_64_BIT) == VK_SUCCESS) times[k] = double(t) * properties.limits.timestampPeriod / 1e6;
    }
    for (const auto &free : b->retired) free();
    const auto done = std::move(b->done);
    b->retired.clear();
    b->done.clear();
    b->taken = 0;
    VK_CHECK(vkResetFences(device, 1, &b->fence));
    VK_CHECK(vkResetCommandPool(device, b->pool, 0));
    spare.push_back(std::move(b));
    for (const auto &fn : done) fn(times);
}

void Gpu::poll(bool wait)
{
    std::vector<std::function<void()>> others;
    {
        std::lock_guard lock(mutex);
        others.swap(strays);
    }
    for (auto &free : others) retire(std::move(free));
    while (!batches.empty()) {
        const VkResult result = wait ? vkWaitForFences(device, 1, &batches.front()->fence, VK_TRUE, UINT64_MAX) : vkGetFenceStatus(device, batches.front()->fence);
        if (result == VK_NOT_READY) return;
        VK_CHECK(result);
        auto b = std::move(batches.front());
        batches.pop_front();
        finish(std::move(b));
    }
}
void Gpu::waitOne(double ms)
{
    if (batches.empty()) return;
    const VkResult result = vkWaitForFences(device, 1, &batches.front()->fence, VK_TRUE, uint64_t(ms * 1e6));
    if (result != VK_TIMEOUT) VK_CHECK(result);
    poll();
}

// ---------- Commands ----------
static void memoryBarrier(VkCommandBuffer c, VkPipelineStageFlags2 from, VkAccessFlags2 wrote, VkPipelineStageFlags2 to, VkAccessFlags2 uses)
{
    VkMemoryBarrier2 b{VK_STRUCTURE_TYPE_MEMORY_BARRIER_2};
    b.srcStageMask = from;
    b.srcAccessMask = wrote;
    b.dstStageMask = to;
    b.dstAccessMask = uses;
    VkDependencyInfo d{VK_STRUCTURE_TYPE_DEPENDENCY_INFO};
    d.memoryBarrierCount = 1;
    d.pMemoryBarriers = &b;
    vkCmdPipelineBarrier2(c, &d);
}
void Gpu::barrier()
{
    memoryBarrier(cmd(), VK_PIPELINE_STAGE_2_ALL_COMMANDS_BIT, VK_ACCESS_2_MEMORY_WRITE_BIT, VK_PIPELINE_STAGE_2_ALL_COMMANDS_BIT, VK_ACCESS_2_MEMORY_READ_BIT | VK_ACCESS_2_MEMORY_WRITE_BIT);
}
void Gpu::computeBarrier()
{
    memoryBarrier(cmd(), VK_PIPELINE_STAGE_2_COMPUTE_SHADER_BIT, VK_ACCESS_2_SHADER_WRITE_BIT, VK_PIPELINE_STAGE_2_COMPUTE_SHADER_BIT, VK_ACCESS_2_SHADER_READ_BIT | VK_ACCESS_2_SHADER_WRITE_BIT);
}

void Gpu::become(GpuImage &i, VkImageLayout layout, bool discard)
{
    VkImageMemoryBarrier2 b{VK_STRUCTURE_TYPE_IMAGE_MEMORY_BARRIER_2};
    b.srcStageMask = b.dstStageMask = VK_PIPELINE_STAGE_2_ALL_COMMANDS_BIT;
    b.srcAccessMask = VK_ACCESS_2_MEMORY_WRITE_BIT;
    b.dstAccessMask = VK_ACCESS_2_MEMORY_READ_BIT | VK_ACCESS_2_MEMORY_WRITE_BIT;
    b.oldLayout = discard ? VK_IMAGE_LAYOUT_UNDEFINED : i.layout;
    b.newLayout = layout;
    b.srcQueueFamilyIndex = b.dstQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED;
    b.image = i.image;
    b.subresourceRange = {VkImageAspectFlags(i.format == VK_FORMAT_D32_SFLOAT ? VK_IMAGE_ASPECT_DEPTH_BIT : VK_IMAGE_ASPECT_COLOR_BIT), 0, i.levels, 0, i.layers};
    VkDependencyInfo d{VK_STRUCTURE_TYPE_DEPENDENCY_INFO};
    d.imageMemoryBarrierCount = 1;
    d.pImageMemoryBarriers = &b;
    vkCmdPipelineBarrier2(cmd(), &d);
    i.layout = layout;
}

void Gpu::write(const GpuBuffer &to, VkDeviceSize offset, const void *data, VkDeviceSize bytes)
{
    if (!bytes) return;
    if (offset + bytes > to.size) throw std::runtime_error("More was written than a buffer holds");
    barrier();
    if (bytes <= 65536 && bytes % 4 == 0 && offset % 4 == 0) vkCmdUpdateBuffer(cmd(), to.buffer, offset, bytes, data);
    else copy(*staged(data, bytes), to, offset, bytes);
    barrier();
}

BufferPtr Gpu::staged(const void *data, VkDeviceSize bytes)
{
    const BufferPtr b = buffer(bytes, VK_BUFFER_USAGE_TRANSFER_SRC_BIT, Memory::Upload);
    parallelFor(size_t(bytes), [&](size_t from, size_t to) { std::memcpy(static_cast<uint8_t *>(b->mapped) + from, static_cast<const uint8_t *>(data) + from, to - from); }, size_t(4) << 20);
    return b;
}
void Gpu::copy(const GpuBuffer &from, const GpuBuffer &to, VkDeviceSize offset, VkDeviceSize bytes)
{
    if (!bytes) return;
    if (offset + bytes > to.size || bytes > from.size) throw std::runtime_error("More was written than a buffer holds");
    barrier();
    const VkBufferCopy copy{0, offset, bytes};
    vkCmdCopyBuffer(cmd(), from.buffer, to.buffer, 1, &copy);
    barrier();
}
void Gpu::copy(const GpuBuffer &from, VkDeviceSize at, GpuImage &to, uint32_t layer, uint32_t width, uint32_t height, uint32_t level)
{
    const VkImageLayout after = to.layout;
    become(to, VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL);
    VkBufferImageCopy copy{};
    copy.bufferOffset = at;
    copy.imageSubresource = {VK_IMAGE_ASPECT_COLOR_BIT, level, layer, 1};
    copy.imageExtent = {width, height, 1};
    vkCmdCopyBufferToImage(cmd(), from.buffer, to.image, VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL, 1, &copy);
    become(to, after == VK_IMAGE_LAYOUT_UNDEFINED ? VK_IMAGE_LAYOUT_SHADER_READ_ONLY_OPTIMAL : after);
}

void Gpu::mipmaps(GpuImage &i)
{
    become(i, VK_IMAGE_LAYOUT_GENERAL);
    for (uint32_t k = 1; k < i.levels; k++) {
        const auto side = [&](uint32_t of, uint32_t level) { return int32_t(std::max(1u, of >> level)); };
        VkImageBlit blit{};
        blit.srcSubresource = {VK_IMAGE_ASPECT_COLOR_BIT, k - 1, 0, i.layers};
        blit.dstSubresource = {VK_IMAGE_ASPECT_COLOR_BIT, k, 0, i.layers};
        blit.srcOffsets[1] = {side(i.width, k - 1), side(i.height, k - 1), 1};
        blit.dstOffsets[1] = {side(i.width, k), side(i.height, k), 1};
        vkCmdBlitImage(cmd(), i.image, VK_IMAGE_LAYOUT_GENERAL, i.image, VK_IMAGE_LAYOUT_GENERAL, 1, &blit, VK_FILTER_LINEAR);
        barrier();
    }
    become(i, VK_IMAGE_LAYOUT_SHADER_READ_ONLY_OPTIMAL);
}

void Gpu::zero(const GpuBuffer &b)
{
    barrier();
    vkCmdFillBuffer(cmd(), b.buffer, 0, VK_WHOLE_SIZE, 0);
    barrier();
}
void Gpu::zero(GpuImage &i)
{
    become(i, VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL, true);
    const VkClearColorValue none{};
    const VkImageSubresourceRange all{VK_IMAGE_ASPECT_COLOR_BIT, 0, i.levels, 0, i.layers};
    vkCmdClearColorImage(cmd(), i.image, VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL, &none, 1, &all);
    become(i, VK_IMAGE_LAYOUT_SHADER_READ_ONLY_OPTIMAL);
}

std::vector<uint8_t> Gpu::read(const GpuBuffer &from, VkDeviceSize bytes)
{
    const BufferPtr to = buffer(bytes, 0, Memory::Readback);
    barrier();
    const VkBufferCopy copy{0, 0, bytes};
    if (bytes) vkCmdCopyBuffer(cmd(), from.buffer, to->buffer, 1, &copy);
    barrier();
    flush();
    const auto *p = static_cast<const uint8_t *>(to->mapped);
    return {p, p + bytes};
}
std::vector<uint8_t> Gpu::read(GpuImage &from)
{
    const VkDeviceSize bytes = VkDeviceSize(from.width) * from.height * 4;
    const BufferPtr to = buffer(bytes, 0, Memory::Readback);
    const VkImageLayout before = from.layout;
    become(from, VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL);
    VkBufferImageCopy copy{};
    copy.imageSubresource = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 0, 1};
    copy.imageExtent = {from.width, from.height, 1};
    vkCmdCopyImageToBuffer(cmd(), from.image, VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL, to->buffer, 1, &copy);
    become(from, before);
    barrier();
    flush();
    const auto *p = static_cast<const uint8_t *>(to->mapped);
    return {p, p + bytes};
}

// ---------- Pipelines ----------
static VkDescriptorType typeOf(Binding b)
{
    switch (b) {
    case Binding::Uniform: return VK_DESCRIPTOR_TYPE_UNIFORM_BUFFER;
    case Binding::Sampled: return VK_DESCRIPTOR_TYPE_SAMPLED_IMAGE;
    case Binding::StorageImage: return VK_DESCRIPTOR_TYPE_STORAGE_IMAGE;
    case Binding::Textured: return VK_DESCRIPTOR_TYPE_COMBINED_IMAGE_SAMPLER;
    default: return VK_DESCRIPTOR_TYPE_STORAGE_BUFFER;
    }
}
static void layOut(VkDevice device, Pipeline &p, std::vector<Binding> bindings, uint32_t pushBytes)
{
    const VkShaderStageFlags stages = p.point == VK_PIPELINE_BIND_POINT_COMPUTE ? VK_SHADER_STAGE_COMPUTE_BIT : VK_SHADER_STAGE_VERTEX_BIT | VK_SHADER_STAGE_FRAGMENT_BIT;
    p.device = device;
    p.stages = stages;
    p.bindings = std::move(bindings);
    std::vector<VkDescriptorSetLayoutBinding> list;
    for (size_t k = 0; k < p.bindings.size(); k++) if (p.bindings[k] != Binding::None) list.push_back({uint32_t(k), typeOf(p.bindings[k]), 1, stages, nullptr});
    VkDescriptorSetLayoutCreateInfo set{VK_STRUCTURE_TYPE_DESCRIPTOR_SET_LAYOUT_CREATE_INFO};
    set.flags = VK_DESCRIPTOR_SET_LAYOUT_CREATE_PUSH_DESCRIPTOR_BIT_KHR;
    set.bindingCount = uint32_t(list.size());
    set.pBindings = list.data();
    VK_CHECK(vkCreateDescriptorSetLayout(device, &set, nullptr, &p.set));
    const VkPushConstantRange range{stages, 0, pushBytes};
    VkPipelineLayoutCreateInfo layout{VK_STRUCTURE_TYPE_PIPELINE_LAYOUT_CREATE_INFO};
    layout.setLayoutCount = 1;
    layout.pSetLayouts = &p.set;
    layout.pushConstantRangeCount = pushBytes ? 1 : 0;
    layout.pPushConstantRanges = &range;
    VK_CHECK(vkCreatePipelineLayout(device, &layout, nullptr, &p.layout));
}
namespace
{
struct Module {
    VkDevice device;
    VkShaderModule module = VK_NULL_HANDLE;
    Module(VkDevice d, const Shader &s) : device(d)
    {
        VkShaderModuleCreateInfo info{VK_STRUCTURE_TYPE_SHADER_MODULE_CREATE_INFO};
        info.codeSize = s.bytes;
        info.pCode = s.code;
        VK_CHECK(vkCreateShaderModule(d, &info, nullptr, &module));
    }
    Module(const Module &) = delete;
    ~Module() { vkDestroyShaderModule(device, module, nullptr); }
    VkPipelineShaderStageCreateInfo stage(VkShaderStageFlagBits which) const
    {
        VkPipelineShaderStageCreateInfo s{VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO};
        s.stage = which;
        s.module = module;
        s.pName = "main";
        return s;
    }
};
} // namespace

Pipeline Gpu::compute(const Shader &shader, std::vector<Binding> bindings, uint32_t pushBytes)
{
    Pipeline p;
    p.point = VK_PIPELINE_BIND_POINT_COMPUTE;
    layOut(device, p, std::move(bindings), pushBytes);
    const Module module(device, shader);
    VkComputePipelineCreateInfo info{VK_STRUCTURE_TYPE_COMPUTE_PIPELINE_CREATE_INFO};
    info.stage = module.stage(VK_SHADER_STAGE_COMPUTE_BIT);
    info.layout = p.layout;
    VK_CHECK(vkCreateComputePipelines(device, VK_NULL_HANDLE, 1, &info, nullptr, &p.pipeline));
    return p;
}

Pipeline Gpu::graphics(const Drawing &d)
{
    Pipeline p;
    layOut(device, p, d.bindings, d.pushBytes);
    const Module vertex(device, d.vertex), fragment(device, d.fragment);
    const VkPipelineShaderStageCreateInfo stages[] = {vertex.stage(VK_SHADER_STAGE_VERTEX_BIT), fragment.stage(VK_SHADER_STAGE_FRAGMENT_BIT)};
    std::vector<VkVertexInputBindingDescription> buffers;
    std::vector<VkVertexInputAttributeDescription> attributes;
    for (const VertexInput &in : d.inputs) {
        for (const auto &[format, offset] : in.attributes) attributes.push_back({uint32_t(attributes.size()), uint32_t(buffers.size()), format, offset});
        buffers.push_back({uint32_t(buffers.size()), in.stride, d.instanced ? VK_VERTEX_INPUT_RATE_INSTANCE : VK_VERTEX_INPUT_RATE_VERTEX});
    }
    VkPipelineVertexInputStateCreateInfo input{VK_STRUCTURE_TYPE_PIPELINE_VERTEX_INPUT_STATE_CREATE_INFO};
    input.vertexBindingDescriptionCount = uint32_t(buffers.size());
    input.pVertexBindingDescriptions = buffers.data();
    input.vertexAttributeDescriptionCount = uint32_t(attributes.size());
    input.pVertexAttributeDescriptions = attributes.data();
    VkPipelineInputAssemblyStateCreateInfo assembly{VK_STRUCTURE_TYPE_PIPELINE_INPUT_ASSEMBLY_STATE_CREATE_INFO};
    assembly.topology = d.topology ? *d.topology : d.strip ? VK_PRIMITIVE_TOPOLOGY_TRIANGLE_STRIP : VK_PRIMITIVE_TOPOLOGY_TRIANGLE_LIST;
    VkPipelineViewportStateCreateInfo viewport{VK_STRUCTURE_TYPE_PIPELINE_VIEWPORT_STATE_CREATE_INFO};
    viewport.viewportCount = viewport.scissorCount = 1;
    VkPipelineRasterizationStateCreateInfo raster{VK_STRUCTURE_TYPE_PIPELINE_RASTERIZATION_STATE_CREATE_INFO};
    raster.lineWidth = 1;
    raster.frontFace = VK_FRONT_FACE_COUNTER_CLOCKWISE;
    VkPipelineMultisampleStateCreateInfo samples{VK_STRUCTURE_TYPE_PIPELINE_MULTISAMPLE_STATE_CREATE_INFO};
    samples.rasterizationSamples = VK_SAMPLE_COUNT_1_BIT;
    // Quads and Gaussians: far to near, "over", premultiplied; they don't write depth, and are tested only against the
    // overlay's (each at its center's), drawn before them.
    VkPipelineDepthStencilStateCreateInfo depth{VK_STRUCTURE_TYPE_PIPELINE_DEPTH_STENCIL_STATE_CREATE_INFO};
    depth.depthTestEnable = d.depth;
    depth.depthWriteEnable = d.depth && !d.blended;
    depth.depthCompareOp = d.blended ? VK_COMPARE_OP_LESS_OR_EQUAL : VK_COMPARE_OP_LESS;
    VkPipelineColorBlendAttachmentState blend{};
    blend.blendEnable = d.blended;
    blend.srcColorBlendFactor = blend.srcAlphaBlendFactor = VK_BLEND_FACTOR_ONE;
    blend.dstColorBlendFactor = blend.dstAlphaBlendFactor = VK_BLEND_FACTOR_ONE_MINUS_SRC_ALPHA;
    blend.colorWriteMask = VK_COLOR_COMPONENT_R_BIT | VK_COLOR_COMPONENT_G_BIT | VK_COLOR_COMPONENT_B_BIT | VK_COLOR_COMPONENT_A_BIT;
    VkPipelineColorBlendStateCreateInfo blending{VK_STRUCTURE_TYPE_PIPELINE_COLOR_BLEND_STATE_CREATE_INFO};
    const std::vector<VkPipelineColorBlendAttachmentState> blends(d.targets, blend);
    blending.attachmentCount = d.targets;
    blending.pAttachments = blends.data();
    const VkDynamicState dynamics[] = {VK_DYNAMIC_STATE_VIEWPORT, VK_DYNAMIC_STATE_SCISSOR, VK_DYNAMIC_STATE_CULL_MODE, VK_DYNAMIC_STATE_FRONT_FACE};
    VkPipelineDynamicStateCreateInfo dynamic{VK_STRUCTURE_TYPE_PIPELINE_DYNAMIC_STATE_CREATE_INFO};
    dynamic.dynamicStateCount = d.culls ? 4 : 2;
    dynamic.pDynamicStates = dynamics;
    VkPipelineRenderingCreateInfo rendering{VK_STRUCTURE_TYPE_PIPELINE_RENDERING_CREATE_INFO};
    const std::vector<VkFormat> formats(d.targets, d.target);
    rendering.colorAttachmentCount = d.targets;
    rendering.pColorAttachmentFormats = formats.data();
    rendering.depthAttachmentFormat = d.depth ? VK_FORMAT_D32_SFLOAT : VK_FORMAT_UNDEFINED;
    VkGraphicsPipelineCreateInfo info{VK_STRUCTURE_TYPE_GRAPHICS_PIPELINE_CREATE_INFO};
    info.pNext = &rendering;
    info.stageCount = 2;
    info.pStages = stages;
    info.pVertexInputState = &input;
    info.pInputAssemblyState = &assembly;
    info.pViewportState = &viewport;
    info.pRasterizationState = &raster;
    info.pMultisampleState = &samples;
    info.pDepthStencilState = &depth;
    info.pColorBlendState = &blending;
    info.pDynamicState = &dynamic;
    info.layout = p.layout;
    VK_CHECK(vkCreateGraphicsPipelines(device, VK_NULL_HANDLE, 1, &info, nullptr, &p.pipeline));
    return p;
}

void Gpu::bind(const Pipeline &p, std::initializer_list<Resource> resources)
{
    const VkCommandBuffer c = cmd();
    vkCmdBindPipeline(c, p.point, p.pipeline);
    std::array<VkDescriptorBufferInfo, 16> buffers;
    std::array<VkDescriptorImageInfo, 16> images;
    std::array<VkWriteDescriptorSet, 16> writes;
    uint32_t n = 0, binding = 0;
    for (const Resource &r : resources) {
        const uint32_t own = binding++;
        if (own >= p.bindings.size() || p.bindings[own] == Binding::None) continue;
        VkWriteDescriptorSet &w = writes[n];
        w = {VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET};
        w.dstBinding = own;
        w.descriptorCount = 1;
        w.descriptorType = typeOf(p.bindings[own]);
        if (r.buffer) {
            buffers[n] = {r.buffer->buffer, 0, VK_WHOLE_SIZE};
            w.pBufferInfo = &buffers[n];
        } else {
            images[n] = {r.sampler, r.image->view, r.image->layout};
            w.pImageInfo = &images[n];
        }
        n++;
    }
    vkCmdPushDescriptorSetKHR(c, p.point, p.layout, 0, n, writes.data());
}
void Gpu::push(const Pipeline &p, const void *data, uint32_t bytes) { vkCmdPushConstants(cmd(), p.layout, p.stages, 0, bytes, data); }
void Gpu::face(bool clockwise, bool bothSides)
{
    vkCmdSetFrontFace(cmd(), clockwise ? VK_FRONT_FACE_CLOCKWISE : VK_FRONT_FACE_COUNTER_CLOCKWISE);
    vkCmdSetCullMode(cmd(), bothSides ? VK_CULL_MODE_NONE : VK_CULL_MODE_BACK_BIT);
}

void Gpu::beginRendering(const Target &t)
{
    VkRenderingAttachmentInfo color{VK_STRUCTURE_TYPE_RENDERING_ATTACHMENT_INFO}, depth = color;
    color.imageView = t.color;
    color.imageLayout = VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL;
    color.loadOp = t.clear ? VK_ATTACHMENT_LOAD_OP_CLEAR : VK_ATTACHMENT_LOAD_OP_LOAD;
    color.storeOp = VK_ATTACHMENT_STORE_OP_STORE;
    std::copy(t.background.begin(), t.background.end(), color.clearValue.color.float32);
    if (t.depth) {
        depth.imageView = t.depth->view;
        depth.imageLayout = VK_IMAGE_LAYOUT_DEPTH_ATTACHMENT_OPTIMAL;
        depth.loadOp = t.clearDepth ? VK_ATTACHMENT_LOAD_OP_CLEAR : VK_ATTACHMENT_LOAD_OP_LOAD;
        depth.storeOp = VK_ATTACHMENT_STORE_OP_STORE;
        depth.clearValue.depthStencil = {1, 0};
    }
    std::vector<VkRenderingAttachmentInfo> colors{color};
    for (const VkImageView view : t.more) {
        colors.push_back(color);
        colors.back().imageView = view;
        colors.back().loadOp = VK_ATTACHMENT_LOAD_OP_CLEAR;
        colors.back().clearValue = {};
    }
    VkRenderingInfo info{VK_STRUCTURE_TYPE_RENDERING_INFO};
    info.renderArea = {{0, 0}, {t.width, t.height}};
    info.layerCount = 1;
    info.colorAttachmentCount = uint32_t(colors.size());
    info.pColorAttachments = colors.data();
    info.pDepthAttachment = t.depth ? &depth : nullptr;
    const VkCommandBuffer c = cmd();
    vkCmdBeginRendering(c, &info);
    // Up is up, as in WebGPU.
    const VkViewport viewport{0, float(t.height), float(t.width), -float(t.height), 0, 1};
    vkCmdSetViewport(c, 0, 1, &viewport);
    vkCmdSetScissor(c, 0, 1, &info.renderArea);
}
void Gpu::endRendering() { vkCmdEndRendering(cmd()); }
} // namespace soupy

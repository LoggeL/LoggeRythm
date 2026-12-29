// Vulkan compute runtime for the RoFormer graph. Each context owns one
// command buffer; commands are recorded once, then replayed for each chunk.
#include <array>
#include <cstdint>
#include <cstring>
#include <stdexcept>
#include <string>
#include <vector>
#include <vulkan/vulkan.h>

namespace {
constexpr unsigned bindings = 8, max_sets = 320, max_queries = 2 * max_sets;
void require(bool ok, const char *what) {
    if (!ok)
        throw std::runtime_error(what);
}
void check(VkResult r, const char *what) {
    if (r != VK_SUCCESS)
        throw std::runtime_error(std::string(what) + ": Vulkan " + std::to_string(int(r)));
}
#define VKCALL(expr) check((expr), #expr)
struct Memory {
    VkBuffer buf{};
    VkDeviceMemory mem{};
    size_t bytes = 0;
    void *addr = nullptr;
};
// The C ABI never transfers ownership of Vulkan objects to the caller.
// Handles are indexes into these arrays. init() is separate so a partially
// created context is destroyed on *any* initialization failure.
struct Device {
    VkInstance instance{};
    VkPhysicalDevice physical{};
    VkPhysicalDeviceProperties props{};
    VkPhysicalDeviceMemoryProperties mem_props{};
    VkDevice device{};
    uint32_t family = 0;
    VkQueue queue{};
    VkCommandPool pool{};
    VkCommandBuffer cmd{};
    VkDescriptorSetLayout desc{};
    VkPipelineLayout layout{};
    VkDescriptorPool descriptors{};
    VkQueryPool queries{};
    VkFence fence{};
    std::vector<Memory> mem;
    std::vector<VkPipeline> shaders;
    uint32_t measured = 0;
    bool recording = false, profile = false, executable = false;
    std::string info;
    Device() = default;
    Device(const Device &) = delete;
    Device &operator=(const Device &) = delete;
    ~Device() {
        if (device) {
            vkDeviceWaitIdle(device);
            if (fence)
                vkDestroyFence(device, fence, nullptr);
            if (queries)
                vkDestroyQueryPool(device, queries, nullptr);
            if (pool)
                vkDestroyCommandPool(device, pool, nullptr);
            if (descriptors)
                vkDestroyDescriptorPool(device, descriptors, nullptr);
            for (auto p : shaders)
                vkDestroyPipeline(device, p, nullptr);
            if (layout)
                vkDestroyPipelineLayout(device, layout, nullptr);
            if (desc)
                vkDestroyDescriptorSetLayout(device, desc, nullptr);
            for (auto &b : mem) {
                if (b.addr)
                    vkUnmapMemory(device, b.mem);
                if (b.buf)
                    vkDestroyBuffer(device, b.buf, nullptr);
                if (b.mem)
                    vkFreeMemory(device, b.mem, nullptr);
            }
            vkDestroyDevice(device, nullptr);
        }
        if (instance)
            vkDestroyInstance(instance, nullptr);
    }
    void init() {
        const char *ext = VK_KHR_COOPERATIVE_MATRIX_EXTENSION_NAME;
        VkApplicationInfo app{VK_STRUCTURE_TYPE_APPLICATION_INFO};
        app.pApplicationName = "LoggeRythm Karaoke";
        app.apiVersion = VK_API_VERSION_1_3;
        VkInstanceCreateInfo ci{VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO};
        ci.pApplicationInfo = &app;
        VKCALL(vkCreateInstance(&ci, nullptr, &instance));
        uint32_t n = 0;
        VKCALL(vkEnumeratePhysicalDevices(instance, &n, nullptr));
        require(n, "No visible Vulkan device");
        std::vector<VkPhysicalDevice> gpu(n);
        VKCALL(vkEnumeratePhysicalDevices(instance, &n, gpu.data()));
        for (auto g : gpu) {
            vkGetPhysicalDeviceProperties(g, &props);
            if (props.vendorID == 0x1002 && props.deviceType == VK_PHYSICAL_DEVICE_TYPE_INTEGRATED_GPU) {
                physical = g;
                break;
            }
        }
        require(physical, "An integrated AMD Vulkan device is required");
        info = props.deviceName;
        vkGetPhysicalDeviceMemoryProperties(physical, &mem_props);
        require(props.apiVersion >= VK_API_VERSION_1_3, "Vulkan 1.3 required");
        auto &limits = props.limits;
        require(limits.maxPerStageDescriptorStorageBuffers >= bindings &&
                    limits.maxDescriptorSetStorageBuffers >= bindings,
                "Not enough storage bindings");
        require(limits.maxPushConstantsSize >= 64, "Insufficient push constant support");
        require(limits.maxComputeWorkGroupInvocations >= 512 && limits.maxComputeWorkGroupSize[0] >= 512 &&
                    limits.maxComputeWorkGroupSize[1] >= 4 && limits.maxComputeSharedMemorySize >= 16384,
                "Insufficient compute workgroup capacity");
        VkPhysicalDeviceSubgroupProperties ops{VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_SUBGROUP_PROPERTIES};
        VkPhysicalDeviceSubgroupSizeControlProperties sub{
            VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_SUBGROUP_SIZE_CONTROL_PROPERTIES};
        VkPhysicalDeviceDriverProperties driver{VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_DRIVER_PROPERTIES};
        driver.pNext = &sub;
        sub.pNext = &ops;
        VkPhysicalDeviceProperties2 p{VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_PROPERTIES_2};
        p.pNext = &driver;
        vkGetPhysicalDeviceProperties2(physical, &p);
        const auto stages = VK_SUBGROUP_FEATURE_BASIC_BIT | VK_SUBGROUP_FEATURE_ARITHMETIC_BIT |
                            VK_SUBGROUP_FEATURE_SHUFFLE_BIT;
        require((ops.supportedStages & VK_SHADER_STAGE_COMPUTE_BIT) &&
                    (ops.supportedOperations & stages) == stages && sub.maxComputeWorkgroupSubgroups >= 16,
                "Required compute subgroup operations unavailable");
        require(driver.driverID == VK_DRIVER_ID_MESA_RADV, "The RDNA3 shader layout requires Mesa RADV");
        info += " " + std::string(driver.driverName) + " " + driver.driverInfo +
                " wave=" + std::to_string(sub.minSubgroupSize) + ".." + std::to_string(sub.maxSubgroupSize);
        require(sub.minSubgroupSize <= 32 && sub.maxSubgroupSize >= 32 &&
                    (sub.requiredSubgroupSizeStages & VK_SHADER_STAGE_COMPUTE_BIT),
                "Wave32 unavailable");
        uint32_t ec = 0;
        VKCALL(vkEnumerateDeviceExtensionProperties(physical, nullptr, &ec, nullptr));
        std::vector<VkExtensionProperties> exts(ec);
        VKCALL(vkEnumerateDeviceExtensionProperties(physical, nullptr, &ec, exts.data()));
        bool have = false;
        for (auto &e : exts)
            if (!std::strcmp(e.extensionName, ext))
                have = true;
        require(have, "Vulkan driver does not expose VK_KHR_cooperative_matrix");
        auto get = (PFN_vkGetPhysicalDeviceCooperativeMatrixPropertiesKHR)vkGetInstanceProcAddr(
            instance, "vkGetPhysicalDeviceCooperativeMatrixPropertiesKHR");
        require(get != nullptr, "Missing matrix property query");
        uint32_t count = 0;
        VKCALL(get(physical, &count, nullptr));
        std::vector<VkCooperativeMatrixPropertiesKHR> modes(
            count, {VK_STRUCTURE_TYPE_COOPERATIVE_MATRIX_PROPERTIES_KHR});
        VKCALL(get(physical, &count, modes.data()));
        bool f16 = false;
        for (auto &m : modes) {
            if (m.scope == VK_SCOPE_SUBGROUP_KHR && m.MSize == 16 && m.NSize == 16 && m.KSize == 16 &&
                m.AType == VK_COMPONENT_TYPE_FLOAT16_KHR && m.BType == m.AType &&
                m.CType == VK_COMPONENT_TYPE_FLOAT32_KHR && m.ResultType == m.CType &&
                !m.saturatingAccumulation)
                f16 = true;
        }
        require(f16, "Driver does not support 16x16x16 FP16 matrix products with FP32 accumulation");
        VkPhysicalDeviceCooperativeMatrixFeaturesKHR mx{
            VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_COOPERATIVE_MATRIX_FEATURES_KHR};
        VkPhysicalDeviceVulkan13Features vk13{VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_VULKAN_1_3_FEATURES};
        VkPhysicalDeviceVulkan12Features vk12{VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_VULKAN_1_2_FEATURES};
        VkPhysicalDeviceVulkan11Features vk11{VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_VULKAN_1_1_FEATURES};
        VkPhysicalDeviceFeatures2 caps{VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_FEATURES_2};
        caps.pNext = &vk11;
        vk11.pNext = &vk12;
        vk12.pNext = &vk13;
        vk13.pNext = &mx;
        vkGetPhysicalDeviceFeatures2(physical, &caps);
        require(mx.cooperativeMatrix && vk12.vulkanMemoryModel && vk12.shaderFloat16 &&
                    vk11.storageBuffer16BitAccess && vk13.subgroupSizeControl && vk13.computeFullSubgroups,
                "Required shader capabilities are missing");
        mx = {VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_COOPERATIVE_MATRIX_FEATURES_KHR};
        vk13 = {VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_VULKAN_1_3_FEATURES};
        vk12 = {VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_VULKAN_1_2_FEATURES};
        vk11 = {VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_VULKAN_1_1_FEATURES};
        vk11.pNext = &vk12;
        vk12.pNext = &vk13;
        vk13.pNext = &mx;
        mx.cooperativeMatrix = vk12.vulkanMemoryModel = vk12.shaderFloat16 = vk11.storageBuffer16BitAccess =
            vk13.subgroupSizeControl = vk13.computeFullSubgroups = VK_TRUE;
        uint32_t countq = 0;
        vkGetPhysicalDeviceQueueFamilyProperties(physical, &countq, nullptr);
        std::vector<VkQueueFamilyProperties> families(countq);
        vkGetPhysicalDeviceQueueFamilyProperties(physical, &countq, families.data());
        family = countq;
        for (uint32_t i = 0; i < countq; i++)
            if ((families[i].queueFlags & VK_QUEUE_COMPUTE_BIT) && families[i].timestampValidBits == 64) {
                family = i;
                if (!(families[i].queueFlags & VK_QUEUE_GRAPHICS_BIT))
                    break;
            }
        require(family < countq, "No compute queue with 64-bit timestamps");
        float priority = .35f;
        VkDeviceQueueCreateInfo qci{VK_STRUCTURE_TYPE_DEVICE_QUEUE_CREATE_INFO};
        qci.queueFamilyIndex = family;
        qci.queueCount = 1;
        qci.pQueuePriorities = &priority;
        VkDeviceCreateInfo devci{VK_STRUCTURE_TYPE_DEVICE_CREATE_INFO};
        devci.pNext = &vk11;
        devci.queueCreateInfoCount = 1;
        devci.pQueueCreateInfos = &qci;
        devci.ppEnabledExtensionNames = &ext;
        devci.enabledExtensionCount = 1;
        VKCALL(vkCreateDevice(physical, &devci, nullptr, &device));
        vkGetDeviceQueue(device, family, 0, &queue);
        VkCommandPoolCreateInfo pc{VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO};
        pc.flags = VK_COMMAND_POOL_CREATE_RESET_COMMAND_BUFFER_BIT;
        pc.queueFamilyIndex = family;
        VKCALL(vkCreateCommandPool(device, &pc, nullptr, &pool));
        VkCommandBufferAllocateInfo ac{VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO};
        ac.commandPool = pool;
        ac.commandBufferCount = 1;
        ac.level = VK_COMMAND_BUFFER_LEVEL_PRIMARY;
        VKCALL(vkAllocateCommandBuffers(device, &ac, &cmd));
        std::array<VkDescriptorSetLayoutBinding, bindings> b{};
        for (unsigned i = 0; i < b.size(); i++)
            b[i] = {i, VK_DESCRIPTOR_TYPE_STORAGE_BUFFER, 1, VK_SHADER_STAGE_COMPUTE_BIT, nullptr};
        VkDescriptorSetLayoutCreateInfo di{VK_STRUCTURE_TYPE_DESCRIPTOR_SET_LAYOUT_CREATE_INFO};
        di.bindingCount = bindings;
        di.pBindings = b.data();
        VKCALL(vkCreateDescriptorSetLayout(device, &di, nullptr, &desc));
        VkPipelineLayoutCreateInfo li{VK_STRUCTURE_TYPE_PIPELINE_LAYOUT_CREATE_INFO};
        li.setLayoutCount = 1;
        li.pSetLayouts = &desc;
        const VkPushConstantRange range{VK_SHADER_STAGE_COMPUTE_BIT, 0, 64};
        li.pushConstantRangeCount = 1;
        li.pPushConstantRanges = &range;
        VKCALL(vkCreatePipelineLayout(device, &li, nullptr, &layout));
        VkDescriptorPoolSize ps{VK_DESCRIPTOR_TYPE_STORAGE_BUFFER, max_sets * bindings};
        VkDescriptorPoolCreateInfo dp{VK_STRUCTURE_TYPE_DESCRIPTOR_POOL_CREATE_INFO};
        dp.maxSets = max_sets;
        dp.poolSizeCount = 1;
        dp.pPoolSizes = &ps;
        VKCALL(vkCreateDescriptorPool(device, &dp, nullptr, &descriptors));
        VkQueryPoolCreateInfo qc{VK_STRUCTURE_TYPE_QUERY_POOL_CREATE_INFO};
        qc.queryType = VK_QUERY_TYPE_TIMESTAMP;
        qc.queryCount = max_queries;
        VKCALL(vkCreateQueryPool(device, &qc, nullptr, &queries));
        VkFenceCreateInfo fc{VK_STRUCTURE_TYPE_FENCE_CREATE_INFO};
        VKCALL(vkCreateFence(device, &fc, nullptr, &fence));
    }
    int buffer(size_t size, int kind) {
        require(!recording && !executable && size && size <= props.limits.maxStorageBufferRange,
                "Invalid storage buffer request");
        mem.emplace_back();
        Memory &b = mem.back();
        b.bytes = size;
        VkBufferCreateInfo bi{VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO};
        bi.size = size;
        bi.usage = VK_BUFFER_USAGE_STORAGE_BUFFER_BIT | VK_BUFFER_USAGE_TRANSFER_DST_BIT |
                   VK_BUFFER_USAGE_TRANSFER_SRC_BIT;
        bi.sharingMode = VK_SHARING_MODE_EXCLUSIVE;
        VKCALL(vkCreateBuffer(device, &bi, nullptr, &b.buf));
        VkMemoryRequirements req{};
        vkGetBufferMemoryRequirements(device, b.buf, &req);
        VkMemoryAllocateInfo ai{VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO};
        ai.memoryTypeIndex = UINT32_MAX;
        ai.allocationSize = req.size;
        // This is an APU. Use coherent mapped storage, favoring cached
        // memory for host reads and local memory for compute-only tensors.
        const auto host = VK_MEMORY_PROPERTY_HOST_COHERENT_BIT | VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT;
        int best = -1;
        for (uint32_t i = 0; i < mem_props.memoryTypeCount; i++) {
            if (!((1u << i) & req.memoryTypeBits))
                continue;
            const auto flags = mem_props.memoryTypes[i].propertyFlags;
            if ((flags & host) != host)
                continue;
            int value = (flags & VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT) ? 2 : 0;
            if (flags & VK_MEMORY_PROPERTY_HOST_CACHED_BIT)
                value += (kind == 1 ? 4 : -1);
            if (value > best || ai.memoryTypeIndex == UINT32_MAX) {
                ai.memoryTypeIndex = i;
                best = value;
            }
        }
        require(ai.memoryTypeIndex != UINT32_MAX, "Need coherent host-visible storage");
        VKCALL(vkAllocateMemory(device, &ai, nullptr, &b.mem));
        VKCALL(vkBindBufferMemory(device, b.buf, b.mem, 0));
        VKCALL(vkMapMemory(device, b.mem, 0, size, 0, &b.addr));
        return int(mem.size()) - 1;
    }
    int kernel(const uint32_t *spv, size_t bytes) {
        require(spv && bytes >= 20 && bytes % 4 == 0 && spv[0] == 0x07230203, "Invalid SPIR-V");
        VkShaderModuleCreateInfo sm{VK_STRUCTURE_TYPE_SHADER_MODULE_CREATE_INFO};
        sm.codeSize = bytes;
        sm.pCode = spv;
        VkShaderModule module{};
        VKCALL(vkCreateShaderModule(device, &sm, nullptr, &module));
        VkPipelineShaderStageRequiredSubgroupSizeCreateInfo size{
            VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_REQUIRED_SUBGROUP_SIZE_CREATE_INFO};
        size.requiredSubgroupSize = 32;
        VkComputePipelineCreateInfo pc{VK_STRUCTURE_TYPE_COMPUTE_PIPELINE_CREATE_INFO};
        pc.layout = layout;
        pc.stage.sType = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO;
        pc.stage.stage = VK_SHADER_STAGE_COMPUTE_BIT;
        pc.stage.module = module;
        pc.stage.pName = "main";
        pc.stage.pNext = &size;
        pc.stage.flags = VK_PIPELINE_SHADER_STAGE_CREATE_REQUIRE_FULL_SUBGROUPS_BIT;
        shaders.emplace_back();
        auto result = vkCreateComputePipelines(device, VK_NULL_HANDLE, 1, &pc, nullptr, &shaders.back());
        vkDestroyShaderModule(device, module, nullptr);
        check(result, "create compute pipeline");
        return int(shaders.size()) - 1;
    }
    void barrier(VkAccessFlags from, VkAccessFlags to, VkPipelineStageFlags src, VkPipelineStageFlags dst) {
        VkMemoryBarrier m{VK_STRUCTURE_TYPE_MEMORY_BARRIER};
        m.srcAccessMask = from;
        m.dstAccessMask = to;
        vkCmdPipelineBarrier(cmd, src, dst, 0, 1, &m, 0, nullptr, 0, nullptr);
    }
    void begin(bool measure) {
        require(!recording, "Already recording");
        executable = false;
        VKCALL(vkResetCommandBuffer(cmd, 0));
        VKCALL(vkResetDescriptorPool(device, descriptors, 0));
        VkCommandBufferBeginInfo begin{VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO};
        VKCALL(vkBeginCommandBuffer(cmd, &begin));
        recording = true;
        profile = measure;
        measured = 0;
        if (profile)
            vkCmdResetQueryPool(cmd, queries, 0, max_queries);
        barrier(VK_ACCESS_HOST_WRITE_BIT, VK_ACCESS_SHADER_READ_BIT, VK_PIPELINE_STAGE_HOST_BIT,
                VK_PIPELINE_STAGE_COMPUTE_SHADER_BIT);
    }
    int dispatch(int shader, const int *ids, unsigned n, const uint32_t *params, uint32_t x, uint32_t y,
                 uint32_t z) {
        require(recording && ids && params && n && n <= bindings && measured + 2 <= max_queries,
                "Invalid dispatch");
        require(x && y && z && x <= props.limits.maxComputeWorkGroupCount[0] &&
                    y <= props.limits.maxComputeWorkGroupCount[1] &&
                    z <= props.limits.maxComputeWorkGroupCount[2],
                "Invalid compute grid");
        auto pipe = shaders.at(shader);
        VkDescriptorSetAllocateInfo alloc{VK_STRUCTURE_TYPE_DESCRIPTOR_SET_ALLOCATE_INFO};
        alloc.descriptorPool = descriptors;
        alloc.descriptorSetCount = 1;
        alloc.pSetLayouts = &desc;
        VkDescriptorSet set{};
        VKCALL(vkAllocateDescriptorSets(device, &alloc, &set));
        std::array<VkDescriptorBufferInfo, bindings> info{};
        std::array<VkWriteDescriptorSet, bindings> writes{};
        for (uint32_t i = 0; i < n; i++) {
            auto &b = mem.at(ids[i]);
            info[i] = {b.buf, 0, b.bytes};
            VkWriteDescriptorSet &w = writes[i];
            w.sType = VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET;
            w.dstSet = set;
            w.dstBinding = i;
            w.descriptorCount = 1;
            w.descriptorType = VK_DESCRIPTOR_TYPE_STORAGE_BUFFER;
            w.pBufferInfo = &info[i];
        }
        vkUpdateDescriptorSets(device, n, writes.data(), 0, nullptr);
        // Successive kernels share workspace buffers and the FP32 residual.
        barrier(VK_ACCESS_SHADER_WRITE_BIT, VK_ACCESS_SHADER_READ_BIT | VK_ACCESS_SHADER_WRITE_BIT,
                VK_PIPELINE_STAGE_COMPUTE_SHADER_BIT, VK_PIPELINE_STAGE_COMPUTE_SHADER_BIT);
        vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, pipe);
        vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, layout, 0, 1, &set, 0, nullptr);
        vkCmdPushConstants(cmd, layout, VK_SHADER_STAGE_COMPUTE_BIT, 0, 64, params);
        if (profile)
            vkCmdWriteTimestamp(cmd, VK_PIPELINE_STAGE_BOTTOM_OF_PIPE_BIT, queries, measured++);
        vkCmdDispatch(cmd, x, y, z);
        if (profile)
            vkCmdWriteTimestamp(cmd, VK_PIPELINE_STAGE_BOTTOM_OF_PIPE_BIT, queries, measured++);
        return int(measured) / 2;
    }
    void end() {
        require(recording, "Begin before end");
        barrier(VK_ACCESS_SHADER_WRITE_BIT, VK_ACCESS_HOST_READ_BIT, VK_PIPELINE_STAGE_COMPUTE_SHADER_BIT,
                VK_PIPELINE_STAGE_HOST_BIT);
        VKCALL(vkEndCommandBuffer(cmd));
        recording = false;
        executable = true;
    }
    void run(double *elapsed, unsigned n) {
        require(executable && n == measured / 2 && (elapsed || !n), "Program or profiling state mismatch");
        VkSubmitInfo submit{VK_STRUCTURE_TYPE_SUBMIT_INFO};
        submit.commandBufferCount = 1;
        submit.pCommandBuffers = &cmd;
        VKCALL(vkResetFences(device, 1, &fence));
        VKCALL(vkQueueSubmit(queue, 1, &submit, fence));
        VKCALL(vkWaitForFences(device, 1, &fence, VK_TRUE, 60000000000ull));
        if (measured) {
            std::vector<uint64_t> t(measured);
            VKCALL(vkGetQueryPoolResults(device, queries, 0, measured, t.size() * sizeof(t[0]), t.data(),
                                         sizeof(t[0]), VK_QUERY_RESULT_64_BIT));
            for (unsigned i = 0; i < n; i++)
                elapsed[i] = (t[2 * i + 1] - t[2 * i]) * (double(props.limits.timestampPeriod) * 1e-9);
        }
    }
};
thread_local std::string err;
template <typename Fun> int checked(Fun f) {
    try {
        return f();
    } catch (const std::exception &e) {
        err = e.what();
        return -1;
    }
}
} // namespace
extern "C" {
const char *lgr_error() {
    return err.c_str();
}
Device *lgr_open() {
    Device *d = nullptr;
    try {
        d = new Device();
        d->init();
        return d;
    } catch (const std::exception &e) {
        err = (d ? d->info : std::string()) + " " + e.what();
        delete d;
        return nullptr;
    }
}
const char *lgr_name(Device *d) {
    return d->info.c_str();
}
void lgr_close(Device *d) {
    delete d;
}
int lgr_buffer(Device *d, size_t n, int kind) {
    return checked([&] { return d->buffer(n, kind); });
}
int lgr_copy(Device *d, unsigned id, void *raw, size_t n, int from_gpu) {
    return checked([&] {
        auto &m = d->mem.at(id);
        require(raw && n && n <= m.bytes, "Invalid copy");
        if (from_gpu) {
            std::memcpy(raw, m.addr, n);
        } else {
            std::memcpy(m.addr, raw, n);
        }
        return 0;
    });
}
int lgr_kernel(Device *d, const uint32_t *s, size_t n) {
    return checked([&] { return d->kernel(s, n); });
}
int lgr_begin(Device *d, int profile) {
    return checked([&] {
        d->begin(profile);
        return 0;
    });
}
int lgr_add(Device *d, int shader, const int *ids, unsigned n, const uint32_t *params, unsigned x, unsigned y,
            unsigned z) {
    return checked([&] { return d->dispatch(shader, ids, n, params, x, y, z); });
}
int lgr_end(Device *d) {
    return checked([&] {
        d->end();
        return 0;
    });
}
int lgr_run(Device *d, double *result, unsigned n) {
    return checked([&] {
        d->run(result, n);
        return 0;
    });
}
}

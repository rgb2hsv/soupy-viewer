cmake_minimum_required(VERSION 3.22)
project(soupy VERSION 0.1.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)
if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
    set(CMAKE_BUILD_TYPE Release CACHE STRING "Build type" FORCE)
endif()
if(CMAKE_CXX_COMPILER_ID STREQUAL "MSVC")
    add_compile_options($<$<COMPILE_LANGUAGE:C,CXX>:/MP>) # else Visual Studio's builds compile a target's files one at a time
endif()
option(SOUPY_APP "Build the desktop program, not only the library that draws (soupy::render)" ${PROJECT_IS_TOP_LEVEL})
option(SOUPY_TESTS "Build the tests" ${PROJECT_IS_TOP_LEVEL})
set(SOUPY_SANITIZE "" CACHE STRING "Sanitizers for Soupy's own code and what it links, such as thread or address,undefined")
if(SOUPY_SANITIZE)
    if(MSVC)
        message(FATAL_ERROR "SOUPY_SANITIZE is for GCC and Clang")
    endif()
    add_compile_options(-fsanitize=${SOUPY_SANITIZE} -g)
    add_link_options(-fsanitize=${SOUPY_SANITIZE})
endif()

find_package(Threads REQUIRED)
set(EXTERNAL_DIR ${CMAKE_CURRENT_SOURCE_DIR}/external)
set(NEEDED cereal glslang libwebp meshoptimizer stb volk vulkan-headers zlib)
if(SOUPY_APP)
    list(APPEND NEEDED argparse glfw imgui)
endif()
foreach(needed ${NEEDED})
    file(GLOB found ${EXTERNAL_DIR}/${needed}/*)
    if(NOT found)
        message(FATAL_ERROR "external/${needed} is missing; run: git submodule update --init cpp/external")
    endif()
endforeach()

# --- Dependencies, wired as meshlet-viewer does (github.com/rgb2hsv/meshlet-viewer, MIT) ------------------------------
set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)

# volk loads libvulkan.so.1 as it runs: no Vulkan SDK is needed.
add_subdirectory(${EXTERNAL_DIR}/vulkan-headers EXCLUDE_FROM_ALL)
set(VOLK_PULL_IN_VULKAN OFF CACHE BOOL "" FORCE)
set(VOLK_INSTALL OFF CACHE BOOL "" FORCE)
add_subdirectory(${EXTERNAL_DIR}/volk EXCLUDE_FROM_ALL)
target_link_libraries(volk PUBLIC Vulkan::Headers)

# The shaders' compiler, for the build.
set(ENABLE_OPT OFF CACHE BOOL "" FORCE)
set(ENABLE_HLSL OFF CACHE BOOL "" FORCE)
set(ENABLE_GLSLANG_BINARIES ON CACHE BOOL "" FORCE)
set(GLSLANG_TESTS OFF CACHE BOOL "" FORCE)
set(GLSLANG_ENABLE_INSTALL OFF CACHE BOOL "" FORCE)
set(BUILD_EXTERNAL OFF CACHE BOOL "" FORCE)
add_subdirectory(${EXTERNAL_DIR}/glslang EXCLUDE_FROM_ALL)

# Only what decompresses. (Its own CMakeLists.txt renames a header in its folder.)
set(ZLIB_DIR ${EXTERNAL_DIR}/zlib)
add_library(inflate STATIC EXCLUDE_FROM_ALL ${ZLIB_DIR}/adler32.c ${ZLIB_DIR}/crc32.c ${ZLIB_DIR}/inffast.c ${ZLIB_DIR}/inflate.c ${ZLIB_DIR}/inftrees.c ${ZLIB_DIR}/zutil.c)
target_include_directories(inflate SYSTEM PUBLIC ${ZLIB_DIR})

# Only its decoder.
foreach(part ANIM_UTILS CWEBP DWEBP GIF2WEBP IMG2WEBP VWEBP WEBPINFO WEBPMUX LIBWEBPMUX EXTRAS)
    set(WEBP_BUILD_${part} OFF CACHE BOOL "" FORCE)
endforeach()
add_subdirectory(${EXTERNAL_DIR}/libwebp EXCLUDE_FROM_ALL)

# Only its decoders.
set(MESHOPT_DIR ${EXTERNAL_DIR}/meshoptimizer/src)
add_library(meshopt STATIC EXCLUDE_FROM_ALL ${MESHOPT_DIR}/allocator.cpp ${MESHOPT_DIR}/indexcodec.cpp ${MESHOPT_DIR}/vertexcodec.cpp ${MESHOPT_DIR}/vertexfilter.cpp)
target_include_directories(meshopt SYSTEM PUBLIC ${MESHOPT_DIR})

# KTX2's textures: Basis Universal's transcoder, for BC7 and plain pixels, and its Zstandard.
set(BASISU_DIR ${CMAKE_CURRENT_SOURCE_DIR}/vendored/basisu)
add_library(basisu STATIC EXCLUDE_FROM_ALL ${BASISU_DIR}/transcoder/basisu_transcoder.cpp ${BASISU_DIR}/zstd/zstddeclib.c)
target_include_directories(basisu SYSTEM PUBLIC ${BASISU_DIR}/transcoder)
foreach(format ASTC ATC DXT1 DXT5A ETC2_EAC_A8 ETC2_EAC_RG11 FXT1 PVRTC1 PVRTC2)
    target_compile_definitions(basisu PRIVATE BASISD_SUPPORT_${format}=0)
endforeach()
if(MSVC)
    target_compile_options(basisu PRIVATE /w)
else()
    target_compile_options(basisu PRIVATE -w -fno-strict-aliasing)
endif()

# --- Generated headers: the shaders as SPIR-V, and the font -----------------------------------------------------------
set(GENERATED ${CMAKE_CURRENT_BINARY_DIR}/generated)
file(MAKE_DIRECTORY ${GENERATED})
set(SHADER_DIR ${CMAKE_CURRENT_SOURCE_DIR}/shaders)
file(GLOB SHADER_INCLUDES CONFIGURE_DEPENDS ${SHADER_DIR}/*.glsl)
set(SHADER_HEADERS)
set(SHADER_LIST "#pragma once\n#include <cstdint>\n")

# shader(<source> <name> [defines...]): the stage is the source's extension
function(shader source name)
    get_filename_component(stage ${source} LAST_EXT)
    string(SUBSTRING ${stage} 1 -1 stage)
    set(defines)
    foreach(d ${ARGN})
        list(APPEND defines -D${d})
    endforeach()
    add_custom_command(OUTPUT ${GENERATED}/${name}.h
        COMMAND glslang-standalone -V --quiet --target-env vulkan1.3 -S ${stage} ${defines} -I${SHADER_DIR} --vn ${name} -o ${GENERATED}/${name}.h ${SHADER_DIR}/${source}
        DEPENDS ${SHADER_DIR}/${source} ${SHADER_INCLUDES} glslang-standalone
        COMMENT "Compiling ${source} as ${name}" VERBATIM)
    set(SHADER_HEADERS ${SHADER_HEADERS} ${GENERATED}/${name}.h PARENT_SCOPE)
    set(SHADER_LIST "${SHADER_LIST}#include \"${name}.h\"\n" PARENT_SCOPE)
endfunction()

foreach(stage vert frag)
    string(REPLACE "vert" "Vert" s ${stage})
    string(REPLACE "frag" "Frag" s ${s})
    foreach(kind soup splats)
        string(REPLACE "soup" "kSoup" name ${kind})
        string(REPLACE "splats" "kSplats" name ${name})
        shader(${kind}.${stage} ${name}${s})
        shader(${kind}.${stage} ${name}${s}Opaque OPAQUE)
        shader(${kind}.${stage} ${name}${s}Mean LAYER MEAN)
        shader(${kind}.${stage} ${name}${s}Away LAYER AWAY)
        shader(${kind}.${stage} ${name}${s}Parts LAYER PARTS)
    endforeach()
    shader(mesh.${stage} kMesh${s})
    shader(mesh.${stage} kTextured${s} TEXTURED)
    shader(mesh.${stage} kMeshlet${s} MESHLETS)
    shader(points.${stage} kPoints${s})
    shader(overlay.${stage} kOverlay${s})
    shader(model.${stage} kModel${s})
endforeach()
shader(model.vert kModelVertDeform DEFORM)
shader(screen.vert kScreenVert)
shader(shade.frag kShadeFrag)
shader(resolve.frag kResolveFrag)
shader(resolve.frag kResolveFragFill FILL)
shader(resolve.frag kResolveFragEnvironment ENVIRONMENT)
shader(keys.comp kKeysComp)
shader(radix.comp kRadixCount COUNT)
shader(radix.comp kRadixScan SCAN)
shader(radix.comp kRadixScatter SCATTER)
shader(fill.comp kFillSeed SEED)
shader(fill.comp kFillGrow GROW)
shader(fill.comp kFillShrink SHRINK)
shader(blur.comp kBlurComp)
file(GENERATE OUTPUT ${GENERATED}/shaders.hpp CONTENT "${SHADER_LIST}")

# --- Soupy ------------------------------------------------------------------------------------------------------------
# What reads files and draws them, without a window. Its API is include/soupy/soupy.hpp; the rest of its headers, in src, are for the program and the tests.
add_library(soupy_render STATIC
    src/adapt.cpp src/bvh.cpp src/bytes.cpp src/capture.cpp src/gpu.cpp src/image.cpp src/model.cpp src/pool.cpp src/process.cpp src/renderer.cpp src/scene.cpp src/soupy.cpp src/util.cpp
    src/viewer.cpp src/zip.cpp
    src/formats/cameras.cpp src/formats/gltf.cpp src/formats/ktx2.cpp src/formats/load.cpp src/formats/mesh_ply.cpp src/formats/mlod.cpp src/formats/ply.cpp src/formats/soup_ply.cpp
    src/formats/splats.cpp src/formats/textures.cpp src/formats/zsoup.cpp
    ${SHADER_HEADERS})
add_library(soupy::render ALIAS soupy_render)
target_compile_features(soupy_render PUBLIC cxx_std_20)
target_include_directories(soupy_render PUBLIC include PRIVATE src ${GENERATED})
target_include_directories(soupy_render SYSTEM PRIVATE ${EXTERNAL_DIR}/stb ${EXTERNAL_DIR}/cereal/include ${EXTERNAL_DIR}/libwebp/src)
target_link_libraries(soupy_render PRIVATE volk::volk Threads::Threads webpdecoder inflate meshopt basisu)
set(OURS soupy_render)
# With the headers in src.
add_library(soupy_inside INTERFACE)
target_include_directories(soupy_inside INTERFACE src)
target_link_libraries(soupy_inside INTERFACE soupy_render volk::volk Threads::Threads)

if(SOUPY_APP)
    set(ARGPARSE_INSTALL OFF CACHE BOOL "" FORCE)
    set(ARGPARSE_BUILD_TESTS OFF CACHE BOOL "" FORCE)
    set(ARGPARSE_BUILD_SAMPLES OFF CACHE BOOL "" FORCE)
    add_subdirectory(${EXTERNAL_DIR}/argparse EXCLUDE_FROM_ALL)

    set(GLFW_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
    set(GLFW_BUILD_TESTS OFF CACHE BOOL "" FORCE)
    set(GLFW_BUILD_DOCS OFF CACHE BOOL "" FORCE)
    set(GLFW_INSTALL OFF CACHE BOOL "" FORCE)
    add_subdirectory(${EXTERNAL_DIR}/glfw EXCLUDE_FROM_ALL)

    set(IMGUI_DIR ${EXTERNAL_DIR}/imgui)
    add_library(imgui STATIC EXCLUDE_FROM_ALL
        ${IMGUI_DIR}/imgui.cpp ${IMGUI_DIR}/imgui_draw.cpp ${IMGUI_DIR}/imgui_tables.cpp ${IMGUI_DIR}/imgui_widgets.cpp
        ${IMGUI_DIR}/backends/imgui_impl_glfw.cpp ${IMGUI_DIR}/backends/imgui_impl_vulkan.cpp)
    target_include_directories(imgui SYSTEM PUBLIC ${IMGUI_DIR} ${IMGUI_DIR}/backends)
    target_compile_definitions(imgui PUBLIC IMGUI_IMPL_VULKAN_USE_VOLK GLFW_INCLUDE_NONE IMGUI_DISABLE_DEMO_WINDOWS)
    target_link_libraries(imgui PUBLIC glfw volk::volk)

    add_executable(embed_font EXCLUDE_FROM_ALL ${IMGUI_DIR}/misc/fonts/binary_to_compressed_c.cpp)
    set(FONT ${IMGUI_DIR}/misc/fonts/Roboto-Medium.ttf)
    add_custom_command(OUTPUT ${GENERATED}/font.h
        COMMAND ${CMAKE_COMMAND} -DTOOL=$<TARGET_FILE:embed_font> -DFONT=${FONT} -DOUT=${GENERATED}/font.h -P ${CMAKE_CURRENT_SOURCE_DIR}/cmake/embed_font.cmake
        DEPENDS embed_font ${FONT} ${CMAKE_CURRENT_SOURCE_DIR}/cmake/embed_font.cmake COMMENT "Embedding the font" VERBATIM)

    # The window: the panel, the toolbar and the view.
    add_library(soupy_ui STATIC src/ui.cpp src/window.cpp ${GENERATED}/font.h)
    target_include_directories(soupy_ui PRIVATE ${GENERATED})
    target_link_libraries(soupy_ui PUBLIC soupy_inside imgui glfw)

    add_executable(soupy src/main.cpp)
    target_compile_definitions(soupy PRIVATE SOUPY_EXAMPLES="${CMAKE_CURRENT_SOURCE_DIR}/../docs/examples")
    target_link_libraries(soupy PRIVATE soupy_ui argparse::argparse)
    list(APPEND OURS soupy_ui soupy)
endif()

if(SOUPY_TESTS)
    enable_testing()
    set(TESTS formats logic render library)
    if(SOUPY_APP)
        list(APPEND TESTS ui)
    endif()
    foreach(name ${TESTS})
        add_executable(test_${name} tests/${name}.cpp)
        if(name STREQUAL "library") # built as another program would be: with only the library and its own header
            target_link_libraries(test_${name} PRIVATE soupy::render)
        else()
            target_compile_definitions(test_${name} PRIVATE SOUPY_FIXTURES="${CMAKE_CURRENT_SOURCE_DIR}/../tests")
            target_include_directories(test_${name} SYSTEM PRIVATE ${EXTERNAL_DIR}/cereal/include)
            target_link_libraries(test_${name} PRIVATE soupy_inside inflate)
        endif()
        add_test(NAME ${name} COMMAND test_${name})
        set_tests_properties(${name} PROPERTIES SKIP_RETURN_CODE 77)
        list(APPEND OURS test_${name})
    endforeach()
    if(SOUPY_APP)
        target_link_libraries(test_ui PRIVATE soupy_ui)
    endif()
endif()

foreach(target ${OURS})
    if(MSVC)
        target_compile_options(${target} PRIVATE /W4 /utf-8 /permissive- /Zc:__cplusplus /EHsc)
        target_compile_definitions(${target} PRIVATE NOMINMAX WIN32_LEAN_AND_MEAN _CRT_SECURE_NO_WARNINGS)
    else()
        target_compile_options(${target} PRIVATE -Wall -Wextra -Wsign-compare -Wno-missing-field-initializers)
    endif()
endforeach()

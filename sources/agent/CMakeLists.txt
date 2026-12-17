cmake_minimum_required(VERSION 3.16)

project(volta VERSION 0.1.0 LANGUAGES CXX)

include(GNUInstallDirs)

set(VOLTA_CONFIG_PATH "/etc/volta/agent.conf" CACHE FILEPATH
    "Default system agent configuration path")

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

if(CMAKE_CXX_COMPILER_ID STREQUAL "GNU" AND CMAKE_CXX_COMPILER_VERSION VERSION_LESS "13.0")
    message(FATAL_ERROR "GCC 13+ required (found ${CMAKE_CXX_COMPILER_VERSION})")
endif()

# Release and RelWithDebInfo only. dpkg-buildflags prints a shell string;
# SHELL: splits it. -O* is dropped because the build type already sets it.
if(UNIX AND NOT APPLE AND
   (CMAKE_BUILD_TYPE STREQUAL "Release" OR CMAKE_BUILD_TYPE STREQUAL "RelWithDebInfo"))
    set(_debian_cxxflags_result 1)
    set(_debian_cppflags_result 1)
    set(_debian_ldflags_result 1)
    find_program(DPKG_BUILDFLAGS_EXECUTABLE dpkg-buildflags)
    if(DPKG_BUILDFLAGS_EXECUTABLE)
        execute_process(
            COMMAND "${DPKG_BUILDFLAGS_EXECUTABLE}" --get CXXFLAGS
            OUTPUT_VARIABLE _debian_cxxflags
            OUTPUT_STRIP_TRAILING_WHITESPACE
            RESULT_VARIABLE _debian_cxxflags_result
        )
        execute_process(
            COMMAND "${DPKG_BUILDFLAGS_EXECUTABLE}" --get CPPFLAGS
            OUTPUT_VARIABLE _debian_cppflags
            OUTPUT_STRIP_TRAILING_WHITESPACE
            RESULT_VARIABLE _debian_cppflags_result
        )
        execute_process(
            COMMAND "${DPKG_BUILDFLAGS_EXECUTABLE}" --get LDFLAGS
            OUTPUT_VARIABLE _debian_ldflags
            OUTPUT_STRIP_TRAILING_WHITESPACE
            RESULT_VARIABLE _debian_ldflags_result
        )
    endif()

    if(DPKG_BUILDFLAGS_EXECUTABLE AND
       _debian_cxxflags_result EQUAL 0 AND
       _debian_cppflags_result EQUAL 0 AND
       _debian_ldflags_result EQUAL 0)
        message(STATUS "Using dpkg-buildflags for compiler/linker hardening")
        string(REGEX REPLACE "(^| )-O(0|1|2|3|s|g|fast)( |$)" " " _debian_cxxflags
               "${_debian_cxxflags}")
    else()
        message(STATUS "dpkg-buildflags unavailable; using baseline hardening flags")
        set(_debian_cxxflags
            "-D_FORTIFY_SOURCE=2 -fstack-protector-strong -Wformat -Werror=format-security")
        set(_debian_cppflags "")
        set(_debian_ldflags "-Wl,-z,relro")
    endif()

    string(STRIP "${_debian_cxxflags} ${_debian_cppflags}" _debian_compile)
    string(STRIP "${_debian_ldflags} -Wl,-z,now" _debian_link)
    add_compile_options("SHELL:${_debian_compile}")
    add_link_options("SHELL:${_debian_link}")
endif()

# --- Dependencies ---
# Nix/vcpkg provides a protobuf config package, while Debian ships the
# FindProtobuf module instead. Support both without changing imported targets.
find_package(protobuf CONFIG QUIET)
if(NOT protobuf_FOUND)
    find_package(Protobuf REQUIRED)
endif()
find_package(gRPC CONFIG REQUIRED)
find_package(fmt CONFIG REQUIRED)
find_package(tomlplusplus CONFIG REQUIRED)
find_package(spdlog CONFIG REQUIRED)
find_package(Threads REQUIRED)

# --- Proto / gRPC code generation ---
set(PROTO_DIR ${CMAKE_SOURCE_DIR}/../proto)

get_target_property(GRPC_CPP_PLUGIN gRPC::grpc_cpp_plugin LOCATION)

set(PROTO_FILES
    ${PROTO_DIR}/volta.proto
    ${PROTO_DIR}/types/metric.proto
    ${PROTO_DIR}/types/transport.proto
    ${PROTO_DIR}/types/agent.proto
)

set(PROTO_SRCS "")
set(PROTO_HDRS "")

foreach(PROTO_FILE ${PROTO_FILES})
    get_filename_component(PROTO_NAME ${PROTO_FILE} NAME_WE)
    get_filename_component(PROTO_SUBDIR ${PROTO_FILE} DIRECTORY)
    file(RELATIVE_PATH PROTO_REL ${PROTO_DIR} ${PROTO_SUBDIR})

    set(OUT_DIR "${CMAKE_CURRENT_BINARY_DIR}/${PROTO_REL}")
    file(MAKE_DIRECTORY ${OUT_DIR})

    list(APPEND PROTO_SRCS "${OUT_DIR}/${PROTO_NAME}.pb.cc")
    list(APPEND PROTO_SRCS "${OUT_DIR}/${PROTO_NAME}.grpc.pb.cc")
    list(APPEND PROTO_HDRS "${OUT_DIR}/${PROTO_NAME}.pb.h")
    list(APPEND PROTO_HDRS "${OUT_DIR}/${PROTO_NAME}.grpc.pb.h")

    add_custom_command(
        OUTPUT
            "${OUT_DIR}/${PROTO_NAME}.pb.cc"
            "${OUT_DIR}/${PROTO_NAME}.pb.h"
            "${OUT_DIR}/${PROTO_NAME}.grpc.pb.cc"
            "${OUT_DIR}/${PROTO_NAME}.grpc.pb.h"
        COMMAND protobuf::protoc
        ARGS
            --cpp_out="${CMAKE_CURRENT_BINARY_DIR}"
            --grpc_out="${CMAKE_CURRENT_BINARY_DIR}"
            --plugin=protoc-gen-grpc="${GRPC_CPP_PLUGIN}"
            -I "${PROTO_DIR}"
            "${PROTO_FILE}"
        DEPENDS "${PROTO_FILE}" gRPC::grpc_cpp_plugin
        COMMENT "Generating C++ code from ${PROTO_FILE}..."
    )
endforeach()

add_library(volta_proto STATIC ${PROTO_SRCS} ${PROTO_HDRS})

target_include_directories(volta_proto PUBLIC ${CMAKE_CURRENT_BINARY_DIR})

target_link_libraries(volta_proto PUBLIC
    protobuf::libprotobuf
    gRPC::grpc++
    gRPC::grpc++_reflection
)

# --- Agent library (shared by volta and volta_tests) ---
file(GLOB_RECURSE AGENT_LIB_SOURCES CONFIGURE_DEPENDS "src/*.cc")
list(FILTER AGENT_LIB_SOURCES EXCLUDE REGEX ".*/main\\.cc$")

# OBJECT so collector self-registration always links in
# see https://github.com/monvit/volta/issues/52
add_library(volta_lib OBJECT)
target_sources(volta_lib PRIVATE ${AGENT_LIB_SOURCES})

target_compile_options(volta_lib PRIVATE -std=c++20)

if(CMAKE_BUILD_TYPE STREQUAL "Debug")
    message(STATUS "Debug build - adding DEBUG macro")
    target_compile_definitions(volta_lib PUBLIC DEBUG)
endif()

target_include_directories(volta_lib PUBLIC
    src
    ${CMAKE_SOURCE_DIR}/libs/include/nvidia
)

target_link_libraries(volta_lib PUBLIC
    volta_proto
    Threads::Threads
    fmt::fmt
    tomlplusplus::tomlplusplus
    spdlog::spdlog
    ${CMAKE_DL_LIBS}
)

target_compile_definitions(volta_lib PUBLIC
    NVML_NO_UNVERSIONED_FUNC_DEFS
    VOLTA_SYSTEM_CONFIG_PATH="${VOLTA_CONFIG_PATH}"
)

# --- Agent executable ---
add_executable(volta src/main.cc)
set_target_properties(volta PROPERTIES OUTPUT_NAME voltad)
target_link_libraries(volta PRIVATE volta_lib)

install(TARGETS volta RUNTIME DESTINATION ${CMAKE_INSTALL_BINDIR})
file(REMOVE "${CMAKE_CURRENT_BINARY_DIR}/volta")
file(CREATE_LINK voltad "${CMAKE_CURRENT_BINARY_DIR}/volta" SYMBOLIC)
install(PROGRAMS "${CMAKE_CURRENT_BINARY_DIR}/volta"
    DESTINATION ${CMAKE_INSTALL_BINDIR})
install(FILES ${CMAKE_SOURCE_DIR}/agent.example.conf
    DESTINATION ${CMAKE_INSTALL_DATADIR}/volta
)

configure_file(systemd/volta-agent.service.in
               ${CMAKE_CURRENT_BINARY_DIR}/volta-agent.service @ONLY)
install(FILES ${CMAKE_CURRENT_BINARY_DIR}/volta-agent.service
    DESTINATION lib/systemd/system
)
install(FILES systemd/volta.sysusers.conf
    DESTINATION lib/sysusers.d
    RENAME volta.conf
)

# --- Config file ---
if(NOT EXISTS ${CMAKE_SOURCE_DIR}/agent.conf)
    if(EXISTS ${CMAKE_SOURCE_DIR}/agent.example.conf)
        message(STATUS "agent.conf not found - copying from agent.example.conf")
        file(COPY ${CMAKE_SOURCE_DIR}/agent.example.conf
             DESTINATION ${CMAKE_CURRENT_BINARY_DIR})
        file(RENAME ${CMAKE_CURRENT_BINARY_DIR}/agent.example.conf
                    ${CMAKE_CURRENT_BINARY_DIR}/agent.conf)
    else()
        message(WARNING "Neither agent.conf nor agent.example.conf found")
    endif()
else()
    add_custom_command(
        TARGET volta POST_BUILD
        COMMAND ${CMAKE_COMMAND} -E copy_if_different
            ${CMAKE_SOURCE_DIR}/agent.conf
            ${CMAKE_CURRENT_BINARY_DIR}/agent.conf
        COMMENT "Copying agent.conf to build directory"
    )
endif()

# --- Unit tests ---
include(CTest)
if(BUILD_TESTING)
    find_package(GTest CONFIG REQUIRED)

    add_executable(volta_tests)
    target_sources(volta_tests PRIVATE
        tests/series_buffer_test.cc
        tests/config_resolution_test.cc
        tests/control_command_test.cc
        tests/control_socket_test.cc
        tests/exporter_test.cc
        tests/nvml_collector_test.cc
    )
    target_link_libraries(volta_tests PRIVATE
        volta_lib
        GTest::gtest_main
    )

    include(GoogleTest)
    gtest_discover_tests(volta_tests)
endif()

# --- Formatting ---
find_program(CLANG_FORMAT_EXE clang-format)

if(CLANG_FORMAT_EXE)
    add_custom_target(format
        COMMAND find src tests -name "*.cc" -o -name "*.h" | xargs ${CLANG_FORMAT_EXE} -i -style=Google
        WORKING_DIRECTORY ${CMAKE_SOURCE_DIR}
        COMMENT "Running clang-format on agent sources..."
        VERBATIM
    )
    add_custom_target(check-format
        COMMAND find src tests -name "*.cc" -o -name "*.h" | xargs ${CLANG_FORMAT_EXE} --dry-run --Werror -style=Google
        WORKING_DIRECTORY ${CMAKE_SOURCE_DIR}
        COMMENT "Checking agent source formatting..."
        VERBATIM
    )
else()
    message(WARNING "clang-format not found - 'make format' unavailable")
endif()

# TODO: find rocm_smi and oneapi level_zero
# TODO: find PMU (libpfm)

# --- Debian package ---
set(VOLTA_PACKAGE_VERSION "${PROJECT_VERSION}" CACHE STRING
    "Upstream version to use in the Debian package")
set(VOLTA_PACKAGE_DISTRO_TAG "" CACHE STRING
    "Distribution tag for the Debian package (for example, ubuntu24.04 or deb13)")

# Default the distro tag from the build environment, while allowing packaging
# wrappers to pass an explicit target distro when cross-building.
if(NOT VOLTA_PACKAGE_DISTRO_TAG)
    set(_volta_os_id "")
    set(_volta_os_version "")
    if(EXISTS "/etc/os-release")
        file(STRINGS "/etc/os-release" _volta_os_id_line REGEX "^ID=")
        file(STRINGS "/etc/os-release" _volta_os_version_line REGEX "^VERSION_ID=")
        string(REGEX REPLACE "^ID=\"?([^\"]*)\"?$" "\\1"
               _volta_os_id "${_volta_os_id_line}")
        string(REGEX REPLACE "^VERSION_ID=\"?([^\"]*)\"?$" "\\1"
               _volta_os_version "${_volta_os_version_line}")
    endif()
    if(_volta_os_id STREQUAL "debian")
        set(_volta_os_id "deb")
    endif()
    if(_volta_os_id AND _volta_os_version)
        set(VOLTA_PACKAGE_DISTRO_TAG "${_volta_os_id}${_volta_os_version}")
    else()
        set(VOLTA_PACKAGE_DISTRO_TAG "linux")
        message(WARNING
            "Could not detect a distro tag; pass -DVOLTA_PACKAGE_DISTRO_TAG explicitly")
    endif()
endif()

if(NOT VOLTA_PACKAGE_VERSION MATCHES "^[0-9][A-Za-z0-9.+~]*$")
    message(FATAL_ERROR
        "VOLTA_PACKAGE_VERSION must be a Debian-compatible upstream version (got '${VOLTA_PACKAGE_VERSION}')")
endif()
if(NOT VOLTA_PACKAGE_DISTRO_TAG MATCHES "^[a-z0-9][a-z0-9.+]*$")
    message(FATAL_ERROR
        "VOLTA_PACKAGE_DISTRO_TAG must contain lowercase letters, digits, dots, or plus signs (got '${VOLTA_PACKAGE_DISTRO_TAG}')")
endif()

file(MAKE_DIRECTORY "${CMAKE_CURRENT_BINARY_DIR}/debian-control")

set(CPACK_GENERATOR "DEB")
set(CPACK_PACKAGE_NAME "volta-agent")
set(CPACK_PACKAGE_VENDOR "Volta")
set(CPACK_PACKAGE_CONTACT "Filip Wolinski-Nagorko <fil.wolinski@gmail.com>")
set(CPACK_PACKAGE_DESCRIPTION_SUMMARY "Volta system monitoring agent and CLI")
set(CPACK_PACKAGE_DESCRIPTION
    "Volta collects system and hardware metrics and sends them to a configured Volta server.")
set(CPACK_PACKAGE_HOMEPAGE_URL "https://github.com/monvit/volta")
set(CPACK_PACKAGE_VERSION "${VOLTA_PACKAGE_VERSION}")
set(CPACK_DEBIAN_PACKAGE_RELEASE "1~${VOLTA_PACKAGE_DISTRO_TAG}")
set(CPACK_DEBIAN_PACKAGE_HOMEPAGE "${CPACK_PACKAGE_HOMEPAGE_URL}")
set(CPACK_DEBIAN_PACKAGE_DESCRIPTION "${CPACK_PACKAGE_DESCRIPTION}")
set(CPACK_DEBIAN_FILE_NAME "DEB-DEFAULT")
set(CPACK_DEBIAN_PACKAGE_MAINTAINER "${CPACK_PACKAGE_CONTACT}")
set(CPACK_STRIP_FILES ON)
set(CPACK_DEBIAN_PACKAGE_SECTION "utils")
set(CPACK_DEBIAN_PACKAGE_PRIORITY "optional")
if(CMAKE_SYSTEM_PROCESSOR MATCHES "^(x86_64|amd64)$")
    set(CPACK_DEBIAN_PACKAGE_ARCHITECTURE "amd64")
elseif(CMAKE_SYSTEM_PROCESSOR MATCHES "^(aarch64|arm64)$")
    set(CPACK_DEBIAN_PACKAGE_ARCHITECTURE "arm64")
elseif(CMAKE_SYSTEM_PROCESSOR MATCHES "^i[3-6]86$")
    set(CPACK_DEBIAN_PACKAGE_ARCHITECTURE "i386")
elseif(CMAKE_SYSTEM_PROCESSOR MATCHES "^(armv7l|armv7)$")
    set(CPACK_DEBIAN_PACKAGE_ARCHITECTURE "armhf")
endif()
set(CPACK_DEBIAN_PACKAGE_SHLIBDEPS ON)
set(CPACK_DEBIAN_PACKAGE_DEPENDS "systemd, adduser")
foreach(script IN ITEMS postinst prerm postrm)
    configure_file(packaging/debian/${script}.in
                   "${CMAKE_CURRENT_BINARY_DIR}/debian-control/${script}" @ONLY)
endforeach()
set(CPACK_DEBIAN_PACKAGE_CONTROL_EXTRA
    "${CMAKE_CURRENT_BINARY_DIR}/debian-control/postinst"
    "${CMAKE_CURRENT_BINARY_DIR}/debian-control/prerm"
    "${CMAKE_CURRENT_BINARY_DIR}/debian-control/postrm")
include(CPack)

# --- Scripts ---
find_program(GIT_EXE git)
if(GIT_EXE)
    execute_process(
        COMMAND ${GIT_EXE} rev-parse --show-toplevel
        WORKING_DIRECTORY ${CMAKE_SOURCE_DIR}
        OUTPUT_VARIABLE GIT_ROOT
        OUTPUT_STRIP_TRAILING_WHITESPACE
    )
    if(IS_DIRECTORY ${GIT_ROOT}/.git)
        configure_file(
            ${GIT_ROOT}/scripts/hooks/pre-commit
            ${GIT_ROOT}/.git/hooks/pre-commit
            COPYONLY
        )
        file(CHMOD ${GIT_ROOT}/.git/hooks/pre-commit
             PERMISSIONS OWNER_READ OWNER_WRITE OWNER_EXECUTE)
        message(STATUS "Git pre-commit hook installed")
    endif()
endif()

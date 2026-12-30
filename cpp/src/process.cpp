#include "process.hpp"

#include <stdexcept>

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#else
#include <cerrno>
#include <cstring>

#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <spawn.h>
#include <sys/wait.h>
#include <unistd.h>
extern char **environ;
#endif

namespace soupy
{
#ifdef _WIN32
struct Process::Handles {
    HANDLE process = nullptr, output = nullptr;
    ~Handles()
    {
        if (output) CloseHandle(output);
        if (!process) return;
        TerminateProcess(process, 1); // which does nothing to one that's over
        CloseHandle(process);
    }
};

static std::wstring wide(const std::string &s)
{
    std::wstring out(size_t(MultiByteToWideChar(CP_UTF8, 0, s.data(), int(s.size()), nullptr, 0)), L'\0');
    MultiByteToWideChar(CP_UTF8, 0, s.data(), int(s.size()), out.data(), int(out.size()));
    return out;
}
// As CommandLineToArgvW and the C runtime take a command line apart again.
static std::string quoted(const std::string &argument)
{
    std::string out = "\"";
    size_t slashes = 0;
    for (const char c : argument) {
        if (c == '"') out.append(slashes + 1, '\\');
        slashes = c == '\\' ? slashes + 1 : 0;
        out += c;
    }
    return out.append(slashes, '\\') + "\"";
}

Process::Process(const std::vector<std::string> &command) : own(std::make_unique<Handles>())
{
    std::string line;
    for (const std::string &a : command) line += (line.empty() ? "" : " ") + quoted(a);
    SECURITY_ATTRIBUTES inherited{sizeof(SECURITY_ATTRIBUTES), nullptr, TRUE};
    HANDLE end = nullptr;
    if (!CreatePipe(&own->output, &end, &inherited, 1 << 20)) throw std::runtime_error("no pipe");
    SetHandleInformation(own->output, HANDLE_FLAG_INHERIT, 0);
    const HANDLE nothing = CreateFileW(L"NUL", GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, &inherited, OPEN_EXISTING, 0, nullptr);
    STARTUPINFOW start{};
    start.cb = sizeof start;
    start.dwFlags = STARTF_USESTDHANDLES;
    start.hStdInput = start.hStdError = nothing;
    start.hStdOutput = end;
    PROCESS_INFORMATION made{};
    std::wstring text = wide(line);
    const BOOL ok = CreateProcessW(nullptr, text.data(), nullptr, nullptr, TRUE, CREATE_NO_WINDOW, nullptr, nullptr, &start, &made);
    CloseHandle(end);
    if (nothing != INVALID_HANDLE_VALUE) CloseHandle(nothing);
    if (!ok) throw std::runtime_error("Windows' error " + std::to_string(GetLastError()));
    CloseHandle(made.hThread);
    own->process = made.hProcess;
}

bool Process::read(void *out, size_t n, int ms, size_t &got)
{
    // Pipes like this one can't be waited for.
    for (int waited = 0;; waited += 5) {
        DWORD ready = 0;
        if (!PeekNamedPipe(own->output, nullptr, 0, nullptr, &ready, nullptr)) { // its other end is closed, and all it had is read
            got = 0;
            return true;
        }
        if (ready) {
            DWORD count = 0;
            if (!ReadFile(own->output, out, DWORD(n < ready ? n : ready), &count, nullptr)) throw std::runtime_error("Windows' error " + std::to_string(GetLastError()));
            got = count;
            return true;
        }
        if (waited >= ms) return false;
        Sleep(5);
    }
}

int Process::wait()
{
    DWORD code = 1;
    WaitForSingleObject(own->process, INFINITE);
    GetExitCodeProcess(own->process, &code);
    return int(code);
}
#else
struct Process::Handles {
    pid_t child = -1;
    int output = -1;
    ~Handles()
    {
        if (output >= 0) close(output);
        if (child <= 0) return;
        kill(child, SIGTERM);
        waitpid(child, nullptr, 0);
    }
};

Process::Process(const std::vector<std::string> &command) : own(std::make_unique<Handles>())
{
    int out[2];
    if (pipe(out)) throw std::runtime_error(std::strerror(errno));
    for (const int end : out) fcntl(end, F_SETFD, FD_CLOEXEC);
    own->output = out[0];
    std::vector<char *> args;
    for (const std::string &a : command) args.push_back(const_cast<char *>(a.c_str()));
    args.push_back(nullptr);
    posix_spawn_file_actions_t actions;
    posix_spawn_file_actions_init(&actions);
    posix_spawn_file_actions_adddup2(&actions, out[1], 1);
    posix_spawn_file_actions_addopen(&actions, 2, "/dev/null", O_WRONLY, 0);
    const int failed = posix_spawnp(&own->child, args[0], &actions, nullptr, args.data(), environ);
    posix_spawn_file_actions_destroy(&actions);
    close(out[1]);
    if (!failed) return;
    own->child = -1;
    throw std::runtime_error(std::strerror(failed));
}

bool Process::read(void *out, size_t n, int ms, size_t &got)
{
    for (;;) {
        pollfd ready{own->output, POLLIN, 0};
        const int polled = poll(&ready, 1, ms);
        if (polled == 0) return false;
        const auto r = polled < 0 ? -1 : ::read(own->output, out, n);
        if (r >= 0) {
            got = size_t(r);
            return true;
        }
        if (errno != EINTR) throw std::runtime_error(std::strerror(errno));
    }
}

int Process::wait()
{
    int status = 0;
    const bool ended = own->child > 0 && waitpid(own->child, &status, 0) == own->child;
    own->child = -1;
    return ended && WIFEXITED(status) ? WEXITSTATUS(status) : -1;
}
#endif
Process::~Process() = default; // the handles know how
} // namespace soupy

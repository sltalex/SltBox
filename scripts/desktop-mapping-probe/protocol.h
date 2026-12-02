#pragma once
#include <windows.h>
#include <cwchar>

// Research-only protocol. No production settings or arbitrary file operations.
constexpr DWORD kMagic = 0x444D5031;
constexpr UINT kTimer = 7391;
enum Command : LONG { Hide = 1, Refresh = 2, Restore = 3, Detach = 4, Probe = 5 };
struct Shared {
    DWORD magic, size, owner, token;
    HWND desktop;
    HHOOK hook;
    wchar_t path[MAX_PATH];
    volatile LONG command, requested, completed, hr, stage;
    volatile LONG present, excluded, attached, detached, retained, refs;
};
inline UINT ProbeMessage() { return RegisterWindowMessageW(L"DeskBox.DesktopMappingProbe.Command.v1"); }
inline void MapName(wchar_t (&name)[128], DWORD owner, DWORD token) {
    swprintf_s(name, L"Local\\DeskBox.DesktopMappingProbe.%lu.%lu", owner, token);
}

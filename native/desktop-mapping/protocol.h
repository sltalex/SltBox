#pragma once
#include <windows.h>
#include <cwchar>

constexpr DWORD kMagic = 0x444D5032;
constexpr UINT kTimer = 7392;
enum Command : LONG { Add = 1, Remove = 2, Clear = 3, Detach = 4, Probe = 5, Refresh = 6, Contains = 7 };
struct Shared {
    DWORD magic, size, owner, token;
    HWND desktop;
    HHOOK hook;
    wchar_t path[32768];
    volatile LONG command, requested, completed, hr, attached;
};
inline UINT CommandMessage() { return RegisterWindowMessageW(L"DeskBox.DesktopMapping.Command.v2"); }
inline void MapName(wchar_t (&name)[128], DWORD owner, DWORD token) {
    swprintf_s(name, L"Local\\DeskBox.DesktopMapping.%lu.%lu", owner, token);
}

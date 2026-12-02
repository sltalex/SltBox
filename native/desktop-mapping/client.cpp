#include "protocol.h"
#include <new>

namespace {
struct Client {
    HANDLE map = nullptr;
    Shared* data = nullptr;
    HHOOK hook = nullptr;
    HMODULE module = nullptr;
};
HRESULT Send(Client* client, Command command, const wchar_t* path = L"") {
    if (!client || !client->data || !IsWindow(client->data->desktop)) return HRESULT_FROM_WIN32(ERROR_INVALID_WINDOW_HANDLE);
    if (client->data->requested != client->data->completed) return HRESULT_FROM_WIN32(ERROR_BUSY);
    if (wcslen(path) >= _countof(client->data->path)) return E_INVALIDARG;
    wcscpy_s(client->data->path, path); client->data->command = command;
    LONG sequence = InterlockedIncrement(&client->data->requested);
    if (!PostMessageW(client->data->desktop, CommandMessage(), client->data->owner, client->data->token)) return HRESULT_FROM_WIN32(GetLastError());
    ULONGLONG started = GetTickCount64();
    while (InterlockedCompareExchange(&client->data->completed, 0, 0) != sequence) {
        if (GetTickCount64() - started > 5000) return HRESULT_FROM_WIN32(ERROR_TIMEOUT);
        Sleep(5);
    }
    return client->data->hr;
}
void Release(Client* client) {
    if (client->hook) UnhookWindowsHookEx(client->hook);
    if (client->data) UnmapViewOfFile(client->data);
    if (client->map) CloseHandle(client->map);
    if (client->module) FreeLibrary(client->module);
    delete client;
}
}

extern "C" __declspec(dllexport) HRESULT __cdecl db_mapping_open(void** result) {
    if (!result) return E_POINTER;
    *result = nullptr;
    auto client = new(std::nothrow) Client();
    if (!client) return E_OUTOFMEMORY;
    HWND desktop = nullptr;
    EnumWindows([](HWND hwnd, LPARAM value) -> BOOL {
        HWND view = FindWindowExW(hwnd, nullptr, L"SHELLDLL_DefView", nullptr);
        if (view) { *reinterpret_cast<HWND*>(value) = view; return FALSE; }
        return TRUE;
    }, reinterpret_cast<LPARAM>(&desktop));
    DWORD pid = 0, shell = 0;
    DWORD thread = GetWindowThreadProcessId(desktop, &pid); GetWindowThreadProcessId(GetShellWindow(), &shell);
    if (!desktop || !thread || pid != shell) { Release(client); return E_NOINTERFACE; }
    DWORD owner = GetCurrentProcessId(), token = GetTickCount() ^ GetCurrentThreadId();
    wchar_t name[128]; MapName(name, owner, token);
    client->map = CreateFileMappingW(INVALID_HANDLE_VALUE, nullptr, PAGE_READWRITE, 0, sizeof(Shared), name);
    if (!client->map || GetLastError() == ERROR_ALREADY_EXISTS) { Release(client); return E_FAIL; }
    client->data = static_cast<Shared*>(MapViewOfFile(client->map, FILE_MAP_ALL_ACCESS, 0, 0, sizeof(Shared)));
    if (!client->data) { Release(client); return E_FAIL; }
    ZeroMemory(client->data, sizeof(Shared));
    client->data->magic = kMagic; client->data->size = sizeof(Shared); client->data->owner = owner;
    client->data->token = token; client->data->desktop = desktop;
    if (!GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS, reinterpret_cast<LPCWSTR>(&db_mapping_open), &client->module)) {
        Release(client); return E_FAIL;
    }
    auto proc = reinterpret_cast<HOOKPROC>(GetProcAddress(client->module, "DeskBoxMappingHook"));
    client->hook = SetWindowsHookExW(WH_GETMESSAGE, proc, client->module, thread);
    if (!client->hook) { Release(client); return HRESULT_FROM_WIN32(GetLastError()); }
    client->data->hook = client->hook;
    HRESULT hr = Send(client, Probe);
    if (FAILED(hr)) { Send(client, Detach); Release(client); return hr; }
    *result = client; return S_OK;
}
extern "C" __declspec(dllexport) HRESULT __cdecl db_mapping_command(void* client, int command, const wchar_t* path) {
    if (command < Add || command > Contains || command == Detach) return E_INVALIDARG;
    return Send(static_cast<Client*>(client), static_cast<Command>(command), path ? path : L"");
}
extern "C" __declspec(dllexport) HRESULT __cdecl db_mapping_close(void* value) {
    auto client = static_cast<Client*>(value);
    if (!client) return S_OK;
    HRESULT hr = Send(client, Detach);
    if (FAILED(hr) && IsWindow(client->data->desktop)) return hr; // Keep recovery ownership until confirmed.
    Release(client); return S_OK;
}

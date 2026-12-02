#include "protocol.h"
#include <shlobj.h>
#include <shlwapi.h>
#include <exdisp.h>
#include <servprov.h>
#include <vector>
#include <string>
#include <new>

namespace {
struct Member {
    std::wstring path;
    PIDLIST_RELATIVE pidl = nullptr;
    POINT position{};
    bool havePosition = false;
    FILE_ID_INFO identity{};
};
bool Identity(const wchar_t* path, FILE_ID_INFO& identity) {
    HANDLE file = CreateFileW(path, FILE_READ_ATTRIBUTES, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
        nullptr, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, nullptr);
    if (file == INVALID_HANDLE_VALUE) return false;
    bool ok = GetFileInformationByHandleEx(file, FileIdInfo, &identity, sizeof(identity)) != FALSE;
    CloseHandle(file); return ok;
}

class Filter final : public IShellFolderViewCB, public IFolderFilter {
    LONG refs = 1;
public:
    std::vector<Member> members;
    IShellFolderViewCB* original = nullptr;
    IFolderFilter* previous = nullptr;
    ~Filter() {
        for (auto& member : members) CoTaskMemFree(member.pidl);
        if (previous) previous->Release();
        if (original) original->Release();
    }
    HRESULT STDMETHODCALLTYPE QueryInterface(REFIID iid, void** out) override {
        if (!out) return E_POINTER;
        *out = nullptr;
        if (iid == IID_IUnknown || iid == IID_IShellFolderViewCB) *out = static_cast<IShellFolderViewCB*>(this);
        else if (iid == IID_IFolderFilter) *out = static_cast<IFolderFilter*>(this);
        else return original ? original->QueryInterface(iid, out) : E_NOINTERFACE;
        AddRef(); return S_OK;
    }
    ULONG STDMETHODCALLTYPE AddRef() override { return InterlockedIncrement(&refs); }
    ULONG STDMETHODCALLTYPE Release() override { LONG n = InterlockedDecrement(&refs); if (!n) delete this; return n; }
    HRESULT STDMETHODCALLTYPE MessageSFVCB(UINT msg, WPARAM w, LPARAM l) override {
        return original ? original->MessageSFVCB(msg, w, l) : E_NOTIMPL;
    }
    HRESULT STDMETHODCALLTYPE ShouldShow(IShellFolder* folder, PCIDLIST_ABSOLUTE parent, PCUITEMID_CHILD item) override {
        if (previous) { HRESULT hr = previous->ShouldShow(folder, parent, item); if (hr != S_OK) return hr; }
        if (!item || members.empty()) return S_OK;
        STRRET display{}; PWSTR path = nullptr;
        HRESULT named = folder->GetDisplayNameOf(item, SHGDN_FORPARSING, &display);
        if (SUCCEEDED(named)) named = StrRetToStrW(&display, item, &path);
        FILE_ID_INFO candidate{};
        bool identified = SUCCEEDED(named) && path && Identity(path, candidate);
        CoTaskMemFree(path);
        for (const auto& member : members) {
            // File identity survives rename. A replacement at the same name
            // must be shown, even while the controller is reconciling records.
            if (identified && !memcmp(&candidate, &member.identity, sizeof(candidate))) return S_FALSE;
        }
        return S_OK;
    }
    HRESULT STDMETHODCALLTYPE GetEnumFlags(IShellFolder* folder, PCIDLIST_ABSOLUTE parent, HWND* hwnd, DWORD* flags) override {
        return previous ? previous->GetEnumFlags(folder, parent, hwnd, flags) : E_NOTIMPL;
    }
};

struct State {
    HANDLE mapping = nullptr, owner = nullptr;
    Shared* data = nullptr;
    IShellView* view = nullptr;
    IFolderView* folderView = nullptr;
    IShellFolderView* objects = nullptr;
    IShellFolder* folder = nullptr;
    Filter* filter = nullptr;
    HWND window = nullptr;
    bool installed = false, busy = false;
};
State* current = nullptr; // All view and callback work stays on the desktop STA.
HMODULE module = nullptr;
constexpr wchar_t windowClass[] = L"DeskBox.DesktopMapping.Recovery.v2";
constexpr wchar_t ownerProperty[] = L"DeskBox.DesktopMapping.Owner.v2";

HRESULT AcquireView(IShellView** result) {
    IShellWindows* windows = nullptr; IDispatch* dispatch = nullptr;
    IServiceProvider* provider = nullptr; IShellBrowser* browser = nullptr;
    HRESULT hr = CoCreateInstance(CLSID_ShellWindows, nullptr, CLSCTX_ALL, IID_PPV_ARGS(&windows));
    VARIANT empty{}, location{}; location.vt = VT_I4; location.lVal = CSIDL_DESKTOP; long hwnd = 0;
    if (SUCCEEDED(hr)) hr = windows->FindWindowSW(&location, &empty, SWC_DESKTOP, &hwnd, SWFO_NEEDDISPATCH, &dispatch);
    if (SUCCEEDED(hr) && !dispatch) hr = E_NOINTERFACE;
    if (SUCCEEDED(hr)) hr = dispatch->QueryInterface(IID_PPV_ARGS(&provider));
    if (SUCCEEDED(hr)) hr = provider->QueryService(SID_STopLevelBrowser, IID_PPV_ARGS(&browser));
    if (SUCCEEDED(hr)) hr = browser->QueryActiveShellView(result);
    if (browser) browser->Release(); if (provider) provider->Release();
    if (dispatch) dispatch->Release(); if (windows) windows->Release();
    return hr;
}

bool Present(State* s, PCUIDLIST_RELATIVE target) {
    int count = 0;
    if (FAILED(s->folderView->ItemCount(SVGIO_ALLVIEW, &count))) return false;
    for (int i = 0; i < count; ++i) {
        PITEMID_CHILD item = nullptr;
        if (SUCCEEDED(s->folderView->Item(i, &item))) {
            bool same = item && ILIsEqual(item, target); CoTaskMemFree(item);
            if (same) return true;
        }
    }
    return false;
}

HRESULT Restore(State* s, Member& member) {
    if (GetFileAttributesW(member.path.c_str()) == INVALID_FILE_ATTRIBUTES || Present(s, member.pidl)) return S_OK;
    UINT index = 0;
    HRESULT hr = s->objects->AddObject(member.pidl, &index);
    if (SUCCEEDED(hr) && member.havePosition) {
        PCUITEMID_CHILD children[] = {member.pidl};
        hr = s->folderView->SelectAndPositionItems(1, children, &member.position, SVSI_POSITIONITEM);
    }
    return hr;
}

HRESULT RemoveMember(State* s, const wchar_t* path) {
    auto& members = s->filter->members;
    for (auto it = members.begin(); it != members.end(); ++it) {
        if (_wcsicmp(it->path.c_str(), path)) continue;
        Member removed = std::move(*it); members.erase(it);
        HRESULT hr = Restore(s, removed);
        if (FAILED(hr)) { members.push_back(std::move(removed)); return hr; }
        CoTaskMemFree(removed.pidl); return S_OK;
    }
    return S_OK;
}

HRESULT ClearMembers(State* s) {
    while (s->filter && !s->filter->members.empty()) {
        std::wstring path = s->filter->members.back().path;
        HRESULT hr = RemoveMember(s, path.c_str());
        if (FAILED(hr)) return hr;
    }
    return S_OK;
}

HRESULT AddMember(State* s, const wchar_t* path) {
    for (const auto& member : s->filter->members) if (!_wcsicmp(member.path.c_str(), path)) return S_OK;
    // Only match a child actually owned by the desktop view. Never synthesize
    // nested filesystem PIDLs, which would hide a different namespace item.
    Member member; member.path = path;
    if (!Identity(path, member.identity)) return HRESULT_FROM_WIN32(ERROR_FILE_NOT_FOUND);
    int count = 0; HRESULT hr = s->folderView->ItemCount(SVGIO_ALLVIEW, &count);
    for (int i = 0; SUCCEEDED(hr) && i < count; ++i) {
        PITEMID_CHILD item = nullptr; hr = s->folderView->Item(i, &item);
        if (FAILED(hr)) break;
        STRRET display{}; PWSTR text = nullptr;
        HRESULT named = s->folder->GetDisplayNameOf(item, SHGDN_FORPARSING, &display);
        if (SUCCEEDED(named)) named = StrRetToStrW(&display, item, &text);
        bool match = SUCCEEDED(named) && text && !_wcsicmp(text, path);
        CoTaskMemFree(text);
        if (match) { member.pidl = item; break; }
        CoTaskMemFree(item);
    }
    if (FAILED(hr)) return hr;
    if (!member.pidl) {
        bool alreadyFiltered = false;
        for (const auto& existing : s->filter->members)
            if (!memcmp(&existing.identity, &member.identity, sizeof(member.identity))) { alreadyFiltered = true; break; }
        if (!alreadyFiltered) return HRESULT_FROM_WIN32(ERROR_NOT_FOUND);
        PIDLIST_ABSOLUTE absolute = nullptr;
        hr = SHParseDisplayName(path, nullptr, &absolute, 0, nullptr);
        if (SUCCEEDED(hr)) member.pidl = ILClone(ILFindLastID(absolute));
        CoTaskMemFree(absolute);
        if (!member.pidl) return FAILED(hr) ? hr : E_OUTOFMEMORY;
    }
    member.havePosition = SUCCEEDED(s->folderView->GetItemPosition(member.pidl, &member.position));
    try { s->filter->members.push_back(std::move(member)); }
    catch (...) { CoTaskMemFree(member.pidl); return E_OUTOFMEMORY; }
    UINT index = 0;
    hr = Present(s, s->filter->members.back().pidl)
        ? s->objects->RemoveObject(s->filter->members.back().pidl, &index) : S_OK;
    if (FAILED(hr)) { CoTaskMemFree(s->filter->members.back().pidl); s->filter->members.pop_back(); }
    return hr;
}

HRESULT Cleanup(State* s) {
    if (!s || s->busy) return E_PENDING;
    s->busy = true;
    bool stale = !IsWindow(s->data->desktop);
    if (stale && s->filter) {
        for (auto& member : s->filter->members) CoTaskMemFree(member.pidl);
        s->filter->members.clear();
    }
    HRESULT hr = ClearMembers(s);
    if (FAILED(hr)) { s->busy = false; return hr; }
    if (s->installed) {
        IShellFolderViewCB* removed = nullptr;
        hr = s->objects->SetCallback(s->filter->original, &removed);
        if (removed) removed->Release();
        if (FAILED(hr) && !stale) { s->busy = false; return hr; }
    }
    if (s->window) { KillTimer(s->window, kTimer); DestroyWindow(s->window); }
    s->data->attached = 0;
    if (GetPropW(s->data->desktop, ownerProperty) == reinterpret_cast<HANDLE>(static_cast<ULONG_PTR>(s->data->owner)))
        RemovePropW(s->data->desktop, ownerProperty);
    if (s->data->hook) UnhookWindowsHookEx(s->data->hook);
    if (s->filter) s->filter->Release();
    if (s->folder) s->folder->Release(); if (s->objects) s->objects->Release();
    if (s->folderView) s->folderView->Release(); if (s->view) s->view->Release();
    if (s->owner) CloseHandle(s->owner);
    UnmapViewOfFile(s->data); CloseHandle(s->mapping);
    current = nullptr; delete s;
    return S_OK;
}

LRESULT CALLBACK RecoveryWindow(HWND hwnd, UINT msg, WPARAM w, LPARAM l) {
    if (msg == WM_TIMER && w == kTimer && current && !current->busy &&
        (WaitForSingleObject(current->owner, 0) == WAIT_OBJECT_0 || !IsWindow(current->data->desktop))) {
        try { Cleanup(current); } catch (...) { if (current) current->busy = false; }
    }
    return DefWindowProcW(hwnd, msg, w, l);
}

HRESULT Attach(DWORD owner, DWORD token, HWND desktop) {
    wchar_t name[128]; MapName(name, owner, token);
    HANDLE mapping = OpenFileMappingW(FILE_MAP_ALL_ACCESS, FALSE, name);
    if (!mapping) return HRESULT_FROM_WIN32(GetLastError());
    auto data = static_cast<Shared*>(MapViewOfFile(mapping, FILE_MAP_ALL_ACCESS, 0, 0, sizeof(Shared)));
    if (!data) { CloseHandle(mapping); return E_FAIL; }
    DWORD pid = 0, shell = 0; GetWindowThreadProcessId(desktop, &pid); GetWindowThreadProcessId(GetShellWindow(), &shell);
    HRESULT hr = E_INVALIDARG;
    if (data->magic != kMagic || data->size != sizeof(Shared) || data->owner != owner || data->token != token ||
        data->desktop != desktop || pid != GetCurrentProcessId() || pid != shell) {
        data->hr = hr; data->completed = data->requested;
        UnmapViewOfFile(data); CloseHandle(mapping); return hr;
    }
    if (GetPropW(desktop, ownerProperty)) {
        hr = HRESULT_FROM_WIN32(ERROR_BUSY); data->hr = hr;
        InterlockedExchange(&data->completed, data->requested);
        UnmapViewOfFile(data); CloseHandle(mapping); return hr;
    }
    if (!SetPropW(desktop, ownerProperty, reinterpret_cast<HANDLE>(static_cast<ULONG_PTR>(owner)))) {
        hr = HRESULT_FROM_WIN32(GetLastError()); data->hr = hr;
        InterlockedExchange(&data->completed, data->requested);
        UnmapViewOfFile(data); CloseHandle(mapping); return hr;
    }
    auto s = new(std::nothrow) State();
    if (!s) { RemovePropW(desktop, ownerProperty); UnmapViewOfFile(data); CloseHandle(mapping); return E_OUTOFMEMORY; }
    s->mapping = mapping; s->data = data; current = s;
    // One module reference per Explorer process, not per session. COM callback
    // releases can occur after detachment. Pinning this small native DLL avoids
    // executing an unloaded vtable; no runtime or worker remains after cleanup.
    GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_PIN,
        reinterpret_cast<LPCWSTR>(&Attach), &module);
    s->owner = OpenProcess(SYNCHRONIZE, FALSE, owner);
    hr = s->owner ? AcquireView(&s->view) : E_ACCESSDENIED;
    if (SUCCEEDED(hr)) hr = s->view->QueryInterface(IID_PPV_ARGS(&s->folderView));
    if (SUCCEEDED(hr)) hr = s->view->QueryInterface(IID_PPV_ARGS(&s->objects));
    if (SUCCEEDED(hr)) hr = s->folderView->GetFolder(IID_PPV_ARGS(&s->folder));
    if (SUCCEEDED(hr)) {
        s->filter = new(std::nothrow) Filter();
        if (!s->filter) hr = E_OUTOFMEMORY;
    }
    if (SUCCEEDED(hr)) {
        hr = s->objects->SetCallback(s->filter, &s->filter->original); s->installed = SUCCEEDED(hr);
        if (s->filter->original) s->filter->original->QueryInterface(IID_PPV_ARGS(&s->filter->previous));
    }
    if (SUCCEEDED(hr)) {
        WNDCLASSW cls{}; cls.lpfnWndProc = RecoveryWindow; cls.hInstance = module; cls.lpszClassName = windowClass;
        if (!RegisterClassW(&cls) && GetLastError() != ERROR_CLASS_ALREADY_EXISTS) hr = HRESULT_FROM_WIN32(GetLastError());
        if (SUCCEEDED(hr)) s->window = CreateWindowExW(0, windowClass, L"", 0, 0, 0, 0, 0, HWND_MESSAGE, nullptr, module, nullptr);
        if (!s->window || !SetTimer(s->window, kTimer, 300, nullptr)) hr = E_FAIL;
    }
    if (FAILED(hr)) {
        data->hr = hr; data->completed = data->requested;
        Cleanup(s); return hr;
    }
    data->attached = 1; return S_OK;
}

void Execute(State* s) {
    if (!s || s->busy) return;
    LONG sequence = InterlockedCompareExchange(&s->data->requested, 0, 0);
    if (sequence == s->data->completed) return;
    LONG command = s->data->command;
    if (!wmemchr(s->data->path, 0, _countof(s->data->path))) {
        s->data->hr = E_INVALIDARG; InterlockedExchange(&s->data->completed, sequence); return;
    }
    if (command == Detach) {
        HANDLE mapping = nullptr;
        DuplicateHandle(GetCurrentProcess(), s->mapping, GetCurrentProcess(), &mapping, 0, FALSE, DUPLICATE_SAME_ACCESS);
        HRESULT hr = Cleanup(s);
        if (mapping) {
            auto data = static_cast<Shared*>(MapViewOfFile(mapping, FILE_MAP_ALL_ACCESS, 0, 0, sizeof(Shared)));
            if (data) { data->hr = hr; InterlockedExchange(&data->completed, sequence); UnmapViewOfFile(data); }
            CloseHandle(mapping);
        }
        return;
    }
    s->busy = true;
    HRESULT hr = E_INVALIDARG;
    try {
        switch (command) {
        case Add: hr = AddMember(s, s->data->path); break;
        case Remove: hr = RemoveMember(s, s->data->path); break;
        case Clear: hr = ClearMembers(s); break;
        case Probe: hr = S_OK; break;
        case Refresh: hr = s->view->Refresh(); break;
        case Contains: {
            hr = S_FALSE;
            int count = 0;
            if (SUCCEEDED(s->folderView->ItemCount(SVGIO_ALLVIEW, &count))) {
                for (int i = 0; i < count; ++i) {
                    PITEMID_CHILD item = nullptr;
                    if (FAILED(s->folderView->Item(i, &item))) continue;
                    STRRET name{}; PWSTR text = nullptr;
                    HRESULT named = s->folder->GetDisplayNameOf(item, SHGDN_FORPARSING, &name);
                    if (SUCCEEDED(named)) named = StrRetToStrW(&name, item, &text);
                    bool match = SUCCEEDED(named) && text && !_wcsicmp(text, s->data->path);
                    CoTaskMemFree(text); CoTaskMemFree(item);
                    if (match) { hr = S_OK; break; }
                }
            }
            break;
        }
        }
    } catch (...) { hr = E_OUTOFMEMORY; }
    s->data->hr = hr; InterlockedExchange(&s->data->completed, sequence); s->busy = false;
}
}

extern "C" __declspec(dllexport) LRESULT CALLBACK DeskBoxMappingHook(int code, WPARAM w, LPARAM l) {
    if (code == HC_ACTION && w == PM_REMOVE) {
        auto msg = reinterpret_cast<MSG*>(l);
        if (msg && msg->message == CommandMessage()) {
            DWORD owner = static_cast<DWORD>(msg->wParam), token = static_cast<DWORD>(msg->lParam);
            try {
                if (!current) Attach(owner, token, msg->hwnd);
                if (current && current->data->owner == owner && current->data->token == token) Execute(current);
            } catch (...) {
                if (current) {
                    current->busy = false;
                    current->data->hr = E_OUTOFMEMORY;
                    InterlockedExchange(&current->data->completed, current->data->requested);
                }
            }
        }
    }
    return CallNextHookEx(nullptr, code, w, l);
}

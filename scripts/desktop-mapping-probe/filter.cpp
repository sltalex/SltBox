#include "protocol.h"
#include <shlobj.h>
#include <shlwapi.h>
#include <exdisp.h>
#include <servprov.h>
#include <new>

namespace {
struct State;
State* current = nullptr; // Used only by Explorer's desktop thread.
constexpr wchar_t windowClass[] = L"DeskBox.DesktopMappingProbe.Recovery.v1";

class Filter final : public IShellFolderViewCB, public IFolderFilter {
    LONG refs = 1;
public:
    PIDLIST_RELATIVE target = nullptr;
    IShellFolderViewCB* original = nullptr;
    IFolderFilter* previousFilter = nullptr;
    HANDLE map = nullptr;
    Shared* data = nullptr;
    volatile LONG enabled = 0;
    explicit Filter(PCUIDLIST_RELATIVE pidl, HANDLE mapping) {
        target = ILClone(pidl);
        DuplicateHandle(GetCurrentProcess(), mapping, GetCurrentProcess(), &map, 0, FALSE, DUPLICATE_SAME_ACCESS);
        if (map) data = static_cast<Shared*>(MapViewOfFile(map, FILE_MAP_ALL_ACCESS, 0, 0, sizeof(Shared)));
    }
    ~Filter() {
        if (previousFilter) previousFilter->Release();
        if (original) original->Release();
        CoTaskMemFree(target);
        if (data) UnmapViewOfFile(data);
        if (map) CloseHandle(map);
    }
    LONG References() const { return refs; }
    HRESULT STDMETHODCALLTYPE QueryInterface(REFIID iid, void** out) override {
        if (!out) return E_POINTER;
        *out = nullptr;
        if (iid == IID_IUnknown || iid == IID_IShellFolderViewCB)
            *out = static_cast<IShellFolderViewCB*>(this);
        else if (iid == IID_IFolderFilter)
            *out = static_cast<IFolderFilter*>(this);
        else return original ? original->QueryInterface(iid, out) : E_NOINTERFACE;
        AddRef();
        return S_OK;
    }
    ULONG STDMETHODCALLTYPE AddRef() override { return InterlockedIncrement(&refs); }
    ULONG STDMETHODCALLTYPE Release() override {
        LONG value = InterlockedDecrement(&refs);
        if (!value) delete this;
        return value;
    }
    HRESULT STDMETHODCALLTYPE MessageSFVCB(UINT msg, WPARAM w, LPARAM l) override {
        return original ? original->MessageSFVCB(msg, w, l) : E_NOTIMPL;
    }
    HRESULT STDMETHODCALLTYPE ShouldShow(IShellFolder* folder, PCIDLIST_ABSOLUTE parent, PCUITEMID_CHILD item) override {
        if (previousFilter) {
            HRESULT hr = previousFilter->ShouldShow(folder, parent, item);
            if (hr != S_OK) return hr;
        }
        if (InterlockedCompareExchange(&enabled, 0, 0) && target && item && ILIsEqual(target, item)) {
            if (data) InterlockedIncrement(&data->excluded);
            return S_FALSE;
        }
        return S_OK;
    }
    HRESULT STDMETHODCALLTYPE GetEnumFlags(IShellFolder* folder, PCIDLIST_ABSOLUTE parent, HWND* hwnd, DWORD* flags) override {
        return previousFilter ? previousFilter->GetEnumFlags(folder, parent, hwnd, flags) : E_NOTIMPL;
    }
};

struct State {
    HANDLE mapping = nullptr, owner = nullptr;
    Shared* data = nullptr;
    HMODULE lease = nullptr;
    HWND window = nullptr;
    IShellView* view = nullptr;
    IFolderView* folderView = nullptr;
    IShellFolderView* objects = nullptr;
    PIDLIST_RELATIVE target = nullptr;
    Filter* filter = nullptr;
    POINT position{};
    bool havePosition = false, callbackInstalled = false;
    bool busy = false, recovered = false;
    ULONGLONG started = GetTickCount64();

    bool Present() {
        if (!folderView || !target) return false;
        int count = 0;
        if (FAILED(folderView->ItemCount(SVGIO_ALLVIEW, &count))) return false;
        for (int i = 0; i < count; ++i) {
            PITEMID_CHILD item = nullptr;
            if (SUCCEEDED(folderView->Item(i, &item))) {
                bool same = item && ILIsEqual(item, target);
                CoTaskMemFree(item);
                if (same) return true;
            }
        }
        return false;
    }
};

HRESULT AcquireView(HWND desktop, IShellView** result) {
    // This pointer is valid only inside Explorer, never in the controller.
    HWND hosts[] = {GetParent(desktop), FindWindowW(L"Progman", nullptr)};
    for (HWND host : hosts) {
        auto browser = reinterpret_cast<IShellBrowser*>(SendMessageW(host, WM_USER + 7, 0, 0));
        if (browser && SUCCEEDED(browser->QueryActiveShellView(result))) return S_OK;
    }
    IShellWindows* windows=nullptr; IDispatch* dispatch=nullptr;
    IServiceProvider* provider=nullptr; IShellBrowser* browser=nullptr;
    HRESULT hr=CoCreateInstance(CLSID_ShellWindows,nullptr,CLSCTX_ALL,IID_PPV_ARGS(&windows));
    VARIANT empty{}, location{}; location.vt=VT_I4;location.lVal=CSIDL_DESKTOP;long hwnd=0;
    if(SUCCEEDED(hr))hr=windows->FindWindowSW(&location,&empty,SWC_DESKTOP,&hwnd,SWFO_NEEDDISPATCH,&dispatch);
    if(SUCCEEDED(hr)&&!dispatch)hr=E_NOINTERFACE;
    if(SUCCEEDED(hr))hr=dispatch->QueryInterface(IID_PPV_ARGS(&provider));
    if(SUCCEEDED(hr))hr=provider->QueryService(SID_STopLevelBrowser,IID_PPV_ARGS(&browser));
    if(SUCCEEDED(hr))hr=browser->QueryActiveShellView(result);
    if(browser)browser->Release();if(provider)provider->Release();if(dispatch)dispatch->Release();if(windows)windows->Release();
    return hr;
}

HRESULT RestoreMember(State* s) {
    if (s->filter) InterlockedExchange(&s->filter->enabled, 0);
    if (!s->objects || !s->target) return S_OK;
    HRESULT hr = S_OK;
    if (!s->Present() && GetFileAttributesW(s->data->path) != INVALID_FILE_ATTRIBUTES) {
        UINT index = 0;
        hr = s->objects->AddObject(s->target, &index);
        if (SUCCEEDED(hr) && s->havePosition) {
            PCUITEMID_CHILD children[] = {s->target};
            s->folderView->SelectAndPositionItems(1, children, &s->position, SVSI_POSITIONITEM);
        }
    }
    return hr;
}

// Abnormal cleanup retains one inert module reference intentionally. Normal
// cleanup releases it while the controller still holds the Windows hook lease.
// This probe must not claim production-safe hot unloading on controller death.
HRESULT Cleanup(State* s, bool normal) {
    if (!s || s->busy) return E_PENDING;
    s->busy = true;
    HRESULT hr = RestoreMember(s);
    if (FAILED(hr)) { s->busy = false; return hr; }
    if (s->callbackInstalled) {
        IShellFolderViewCB* removed = nullptr;
        hr = s->objects->SetCallback(s->filter->original, &removed);
        if (removed) removed->Release();
        if (FAILED(hr)) { s->busy = false; return hr; }
        s->callbackInstalled = false;
    }
    if (s->filter && s->filter->References() != 1) normal = false;
    InterlockedExchange(&s->data->refs, s->filter ? s->filter->References() : 0);
    if (s->window) {
        KillTimer(s->window, kTimer);
        DestroyWindow(s->window);
        s->window = nullptr;
    }
    UnregisterClassW(windowClass, s->lease);
    s->data->present = s->Present();
    s->data->attached = 0;
    s->data->detached = 1;
    s->data->retained = normal ? 0 : 1;
    if (!normal && s->data->hook) UnhookWindowsHookEx(s->data->hook);
    if (s->filter) s->filter->Release();
    if (s->objects) s->objects->Release();
    if (s->folderView) s->folderView->Release();
    if (s->view) s->view->Release();
    CoTaskMemFree(s->target);
    if (s->owner) CloseHandle(s->owner);
    HMODULE lease = s->lease;
    UnmapViewOfFile(s->data);
    CloseHandle(s->mapping);
    current = nullptr;
    delete s;
    if (normal && lease) FreeLibrary(lease);
    return S_OK;
}

LRESULT CALLBACK RecoveryWindow(HWND hwnd, UINT msg, WPARAM w, LPARAM l) {
    if (msg == WM_TIMER && w == kTimer && current && !current->busy) {
        auto s = current;
        // Recover on controller exit or after a strict two-minute probe lease.
        if (WaitForSingleObject(s->owner, 0) == WAIT_OBJECT_0 || GetTickCount64() - s->started > 120000 || s->recovered) {
            HRESULT hr = Cleanup(s, false);
            if (FAILED(hr) && current) current->data->hr = hr;
        }
    }
    return DefWindowProcW(hwnd, msg, w, l);
}

HRESULT Attach(DWORD owner, DWORD token, HWND desktop) {
    if (current) return HRESULT_FROM_WIN32(ERROR_BUSY);
    wchar_t name[128]; MapName(name, owner, token);
    HANDLE mapping = OpenFileMappingW(FILE_MAP_ALL_ACCESS, FALSE, name);
    if (!mapping) return HRESULT_FROM_WIN32(GetLastError());
    Shared* data = static_cast<Shared*>(MapViewOfFile(mapping, FILE_MAP_ALL_ACCESS, 0, 0, sizeof(Shared)));
    if (!data) { CloseHandle(mapping); return E_FAIL; }
    if (data->magic != kMagic || data->size != sizeof(Shared) || data->owner != owner || data->token != token || data->desktop != desktop || !wmemchr(data->path, 0, MAX_PATH)) {
        UnmapViewOfFile(data); CloseHandle(mapping); return E_INVALIDARG;
    }
    DWORD pid = 0;
    GetWindowThreadProcessId(desktop, &pid);
    DWORD shellPid = 0; GetWindowThreadProcessId(GetShellWindow(), &shellPid);
    if (pid != GetCurrentProcessId() || pid != shellPid) { UnmapViewOfFile(data); CloseHandle(mapping); return E_ACCESSDENIED; }
    auto s = new(std::nothrow) State();
    if (!s) { UnmapViewOfFile(data); CloseHandle(mapping); return E_OUTOFMEMORY; }
    s->mapping = mapping; s->data = data;
    s->owner = OpenProcess(SYNCHRONIZE, FALSE, owner);
    GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS, reinterpret_cast<LPCWSTR>(&AcquireView), &s->lease);
    current = s;
    data->stage=1;
    HRESULT hr = s->owner && s->lease ? AcquireView(desktop, &s->view) : E_FAIL;
    if (SUCCEEDED(hr)) { data->stage=2; hr = s->view->QueryInterface(IID_PPV_ARGS(&s->folderView)); }
    if (SUCCEEDED(hr)) { data->stage=3; hr = s->view->QueryInterface(IID_PPV_ARGS(&s->objects)); }
    IShellFolder* folder = nullptr;
    if (SUCCEEDED(hr)) { data->stage=4; hr = s->folderView->GetFolder(IID_PPV_ARGS(&folder)); }
    if (SUCCEEDED(hr)) {
        data->stage=5;
        wchar_t path[MAX_PATH]; wcscpy_s(path, data->path);
        hr = folder->ParseDisplayName(nullptr, nullptr, path, nullptr, &s->target, nullptr);
        // The target must be a direct child and must already be in this view.
        if (SUCCEEDED(hr)) data->stage=6;
        if (SUCCEEDED(hr) && (!s->target || ILFindLastID(s->target) != s->target)) {
            // Desktop parsing names may contain a user-desktop prefix. Match
            // against view-owned child PIDLs by full filesystem identity.
            CoTaskMemFree(s->target);s->target=nullptr;
            int count=0;hr=s->folderView->ItemCount(SVGIO_ALLVIEW,&count);
            for(int i=0;SUCCEEDED(hr)&&i<count;++i) {
                PITEMID_CHILD item=nullptr;hr=s->folderView->Item(i,&item);
                if(FAILED(hr))break;
                STRRET displayName{};PWSTR text=nullptr;
                HRESULT named=folder->GetDisplayNameOf(item,SHGDN_FORPARSING,&displayName);
                if(SUCCEEDED(named))named=StrRetToStrW(&displayName,item,&text);
                bool match=SUCCEEDED(named)&&text&&_wcsicmp(text,data->path)==0;
                CoTaskMemFree(text);
                if(match){s->target=item;break;}
                CoTaskMemFree(item);
            }
        }
        if (SUCCEEDED(hr)) data->stage=7;
        if (SUCCEEDED(hr) && (!s->target || !s->Present())) hr = E_INVALIDARG;
    }
    if (folder) folder->Release();
    if (SUCCEEDED(hr)) s->havePosition = SUCCEEDED(s->folderView->GetItemPosition(s->target, &s->position));
    if (SUCCEEDED(hr)) {
        WNDCLASSW cls{}; cls.lpfnWndProc = RecoveryWindow; cls.hInstance = s->lease; cls.lpszClassName = windowClass;
        if (!RegisterClassW(&cls) && GetLastError() != ERROR_CLASS_ALREADY_EXISTS) hr = HRESULT_FROM_WIN32(GetLastError());
        if (SUCCEEDED(hr)) s->window = CreateWindowExW(0, windowClass, L"", 0, 0, 0, 0, 0, HWND_MESSAGE, nullptr, s->lease, nullptr);
        if (!s->window || !SetTimer(s->window, kTimer, 200, nullptr)) hr = E_FAIL;
    }
    if (FAILED(hr)) {
        data->hr = hr;
        LONG sequence = data->requested;
        // No successful hide yet. Cleanup still restores any installed callback.
        Cleanup(s, true);
        // Mapping is owned by the controller; reopen solely to acknowledge.
        HANDLE h = OpenFileMappingW(FILE_MAP_ALL_ACCESS, FALSE, name);
        if (h) { auto d = static_cast<Shared*>(MapViewOfFile(h, FILE_MAP_ALL_ACCESS, 0, 0, sizeof(Shared))); if (d) { d->hr=hr; InterlockedExchange(&d->completed, sequence); UnmapViewOfFile(d); } CloseHandle(h); }
        return hr;
    }
    data->attached = 1;
    return S_OK;
}

void Execute(State* s) {
    if (!s || s->busy) return;
    LONG sequence = InterlockedCompareExchange(&s->data->requested, 0, 0);
    if (sequence == s->data->completed) return;
    LONG command = s->data->command;
    HRESULT hr = S_OK;
    if (command == Detach) {
        HANDLE mapping = nullptr;
        DuplicateHandle(GetCurrentProcess(), s->mapping, GetCurrentProcess(), &mapping, 0, FALSE, DUPLICATE_SAME_ACCESS);
        hr = Cleanup(s, true);
        if (mapping) {
            auto data = static_cast<Shared*>(MapViewOfFile(mapping, FILE_MAP_ALL_ACCESS, 0, 0, sizeof(Shared)));
            if (data) { data->hr = hr; InterlockedExchange(&data->completed, sequence); UnmapViewOfFile(data); }
            CloseHandle(mapping);
        }
        return;
    }
    s->busy = true;
    if (command == Hide) {
        if (!s->filter) {
            s->filter = new(std::nothrow) Filter(s->target, s->mapping);
            if (!s->filter || !s->filter->target || !s->filter->data) hr = E_OUTOFMEMORY;
            if (SUCCEEDED(hr)) {
                hr = s->objects->SetCallback(s->filter, &s->filter->original);
                s->callbackInstalled = SUCCEEDED(hr);
                if (s->filter->original) s->filter->original->QueryInterface(IID_PPV_ARGS(&s->filter->previousFilter));
            }
        }
        if (SUCCEEDED(hr)) {
            InterlockedExchange(&s->filter->enabled, 1);
            if (s->Present()) { UINT index=0; hr = s->objects->RemoveObject(s->target, &index); }
        }
    } else if (command == Refresh) {
        hr = s->view->Refresh();
    } else if (command == Restore) {
        hr = RestoreMember(s);
    } else if (command != Probe) hr = E_INVALIDARG;
    s->data->present = s->Present(); s->data->hr = hr;
    InterlockedExchange(&s->data->completed, sequence);
    s->busy = false;
}
}

extern "C" __declspec(dllexport) LRESULT CALLBACK DeskBoxMappingProbeHook(int code, WPARAM w, LPARAM l) {
    if (code == HC_ACTION && w == PM_REMOVE) {
        auto message = reinterpret_cast<MSG*>(l);
        if (message && message->message == ProbeMessage()) {
            DWORD owner = static_cast<DWORD>(message->wParam), token = static_cast<DWORD>(message->lParam);
            if (!current) Attach(owner, token, message->hwnd);
            if (current && current->data->owner == owner && current->data->token == token) Execute(current);
        }
    }
    return CallNextHookEx(nullptr, code, w, l);
}

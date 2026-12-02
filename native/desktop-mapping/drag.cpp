#include <windows.h>
#include <shlobj.h>
#include <vector>
#include <new>

namespace {
bool OverDesktop() {
    POINT point{}; GetCursorPos(&point);
    HWND window = WindowFromPoint(point);
    wchar_t topClass[80]{}; GetClassNameW(window, topClass, _countof(topClass));
    if (!wcscmp(topClass, L"Progman") || !wcscmp(topClass, L"WorkerW")) return true;
    while (window) {
        wchar_t name[80]{}; GetClassNameW(window, name, _countof(name));
        if (!wcscmp(name, L"SHELLDLL_DefView")) return true;
        window = GetParent(window);
    }
    return false;
}
class Source final : public IDropSource {
    LONG refs = 1;
public:
    bool restore = false;
    HRESULT STDMETHODCALLTYPE QueryInterface(REFIID iid, void** out) override {
        if (!out) return E_POINTER;
        *out = nullptr;
        if (iid != IID_IUnknown && iid != IID_IDropSource) return E_NOINTERFACE;
        *out = static_cast<IDropSource*>(this); AddRef(); return S_OK;
    }
    ULONG STDMETHODCALLTYPE AddRef() override { return InterlockedIncrement(&refs); }
    ULONG STDMETHODCALLTYPE Release() override { LONG n = InterlockedDecrement(&refs); if (!n) delete this; return n; }
    HRESULT STDMETHODCALLTYPE QueryContinueDrag(BOOL escape, DWORD keys) override {
        if (escape) return DRAGDROP_S_CANCEL;
        if (!(keys & MK_LBUTTON)) {
            // End before Explorer executes its same-directory copy. Cancellation
            // remains distinct from this intentional desktop restoration result.
            if (OverDesktop()) { restore = true; return DRAGDROP_S_CANCEL; }
            return DRAGDROP_S_DROP;
        }
        return S_OK;
    }
    HRESULT STDMETHODCALLTYPE GiveFeedback(DWORD) override {
        return DRAGDROP_S_USEDEFAULTCURSORS;
    }
};
}
extern "C" __declspec(dllexport) HRESULT __cdecl db_mapping_drag(const wchar_t** paths, int count, int* outcome) {
    if (!paths || count <= 0 || count > 4096 || !outcome) return E_INVALIDARG;
    *outcome = 0;
    std::vector<PIDLIST_ABSOLUTE> ids(static_cast<size_t>(count), nullptr);
    HRESULT hr = S_OK;
    for (int i = 0; i < count && SUCCEEDED(hr); ++i) hr = SHParseDisplayName(paths[i], nullptr, &ids[i], 0, nullptr);
    IDataObject* data = nullptr;
    std::vector<PCUITEMID_CHILD> children(ids.begin(), ids.end());
    if (SUCCEEDED(hr)) hr = SHCreateDataObject(nullptr, static_cast<UINT>(count),
        children.data(), nullptr, IID_PPV_ARGS(&data));
    if (SUCCEEDED(hr)) {
        auto source = new(std::nothrow) Source();
        if (!source) hr = E_OUTOFMEMORY;
        else {
            DWORD effect = 0;
            hr = DoDragDrop(data, source, DROPEFFECT_COPY, &effect);
            *outcome = source->restore ? 2 : (hr == DRAGDROP_S_DROP && effect == DROPEFFECT_COPY ? 1 : 0);
            source->Release();
        }
        data->Release();
    }
    for (auto id : ids) CoTaskMemFree(id);
    return FAILED(hr) ? hr : S_OK;
}

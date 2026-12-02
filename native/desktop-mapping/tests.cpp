#include "protocol.h"
#include <shlobj.h>
#include <shlwapi.h>
#include <exdisp.h>
#include <servprov.h>
#include <string>
#include <set>
#include <stdexcept>
#include <iostream>
namespace {
void Check(HRESULT hr, const char* stage) { if (FAILED(hr)) { char value[120]; sprintf_s(value, "%s HRESULT=0x%08lX", stage, static_cast<ULONG>(hr)); throw std::runtime_error(value); } }
void Require(bool value, const char* stage) { if (!value) throw std::runtime_error(stage); }
struct View {
    IFolderView* view = nullptr;
    IShellFolder* folder = nullptr;
    View() {
        IShellWindows* windows=nullptr; IDispatch* dispatch=nullptr;
        IServiceProvider* provider=nullptr; IShellBrowser* browser=nullptr; IShellView* shell=nullptr;
        HRESULT hr = CoCreateInstance(CLSID_ShellWindows,nullptr,CLSCTX_ALL,IID_PPV_ARGS(&windows));
        VARIANT empty{}, location{}; location.vt=VT_I4; location.lVal=CSIDL_DESKTOP; long hwnd=0;
        if (SUCCEEDED(hr)) hr=windows->FindWindowSW(&location,&empty,SWC_DESKTOP,&hwnd,SWFO_NEEDDISPATCH,&dispatch);
        if (SUCCEEDED(hr) && !dispatch) hr=E_NOINTERFACE;
        if (SUCCEEDED(hr)) hr=dispatch->QueryInterface(IID_PPV_ARGS(&provider));
        if (SUCCEEDED(hr)) hr=provider->QueryService(SID_STopLevelBrowser,IID_PPV_ARGS(&browser));
        if (SUCCEEDED(hr)) hr=browser->QueryActiveShellView(&shell);
        if (SUCCEEDED(hr)) hr=shell->QueryInterface(IID_PPV_ARGS(&view));
        if (SUCCEEDED(hr)) hr=view->GetFolder(IID_PPV_ARGS(&folder));
        if(shell)shell->Release(); if(browser)browser->Release(); if(provider)provider->Release(); if(dispatch)dispatch->Release(); if(windows)windows->Release();
        if(FAILED(hr)) { if(view)view->Release(); view=nullptr; Check(hr,"external desktop view"); }
    }
    ~View() { if(folder)folder->Release(); if(view)view->Release(); }
    std::set<std::wstring> Snapshot() {
        int count=0; Check(view->ItemCount(SVGIO_ALLVIEW,&count),"ItemCount");
        std::set<std::wstring> names;
        for(int i=0;i<count;++i) {
            PITEMID_CHILD item=nullptr;
            HRESULT itemHr = view->Item(i,&item);
            if (itemHr == E_BOUNDS) break; // The asynchronous Shell view may shrink during a snapshot.
            Check(itemHr,"Item");
            STRRET name{}; HRESULT hr=folder->GetDisplayNameOf(item,SHGDN_FORPARSING,&name);
            PWSTR text=nullptr;
            if(SUCCEEDED(hr))hr=StrRetToStrW(&name,item,&text);
            CoTaskMemFree(item); Check(hr,"item identity");
            std::wstring value(text); CoTaskMemFree(text);
            for(auto& c:value)c=towlower(c);
            names.insert(value);
        }
        return names;
    }
    bool Present(const std::wstring& path) { auto p=path;for(auto& c:p)c=towlower(c);return Snapshot().count(p)!=0; }
    bool Position(const std::wstring& path,POINT& position) {
        int count=0;Check(view->ItemCount(SVGIO_ALLVIEW,&count),"position count");
        for(int i=0;i<count;++i) {
            PITEMID_CHILD item=nullptr;Check(view->Item(i,&item),"position item");
            STRRET name{};PWSTR text=nullptr;HRESULT hr=folder->GetDisplayNameOf(item,SHGDN_FORPARSING,&name);
            if(SUCCEEDED(hr))hr=StrRetToStrW(&name,item,&text);
            bool same=SUCCEEDED(hr)&&text&&_wcsicmp(text,path.c_str())==0;
            CoTaskMemFree(text);
            if(same)hr=view->GetItemPosition(item,&position);
            CoTaskMemFree(item);
            if(same)return SUCCEEDED(hr);
        }
        return false;
    }
    bool Wait(const std::wstring& path, bool expected, DWORD milliseconds=5000) {
        ULONGLONG start=GetTickCount64();
        do { if(Present(path)==expected)return true; Sleep(50); } while(GetTickCount64()-start<milliseconds);
        return false;
    }
};

struct Fixture {
    std::wstring path;
    const std::string content="DeskBox desktop mapping probe; disposable fixture only.\r\n";
    BY_HANDLE_FILE_INFORMATION identity{};
    Fixture() {
        PWSTR desktop=nullptr;Check(SHGetKnownFolderPath(FOLDERID_Desktop,0,nullptr,&desktop),"desktop path");
        GUID guid{};Check(CoCreateGuid(&guid),"guid");wchar_t token[64];StringFromGUID2(guid,token,64);
        path=std::wstring(desktop)+L"\\DeskBoxMappingProbe-"+token+L".txt";CoTaskMemFree(desktop);
        HANDLE file=CreateFileW(path.c_str(),GENERIC_WRITE|GENERIC_READ,FILE_SHARE_READ|FILE_SHARE_WRITE|FILE_SHARE_DELETE,nullptr,CREATE_NEW,FILE_ATTRIBUTE_NORMAL,nullptr);
        Require(file!=INVALID_HANDLE_VALUE,"create test fixture");
        DWORD written=0;bool ok=WriteFile(file,content.data(),static_cast<DWORD>(content.size()),&written,nullptr)!=FALSE;
        ok=ok && GetFileInformationByHandle(file,&identity);CloseHandle(file);
        Require(ok && written==content.size(),"write fixture");
        SHChangeNotify(SHCNE_CREATE,SHCNF_PATHW,path.c_str(),nullptr);
    }
    bool Unchanged() {
        HANDLE file=CreateFileW(path.c_str(),GENERIC_READ,FILE_SHARE_READ|FILE_SHARE_WRITE|FILE_SHARE_DELETE,nullptr,OPEN_EXISTING,0,nullptr);
        if(file==INVALID_HANDLE_VALUE)return false;
        BY_HANDLE_FILE_INFORMATION now{};char text[128]{};DWORD read=0;
        bool ok=GetFileInformationByHandle(file,&now) && ReadFile(file,text,sizeof(text),&read,nullptr);CloseHandle(file);
        return ok && read==content.size() && std::string(text,read)==content && now.dwFileAttributes==identity.dwFileAttributes && now.dwVolumeSerialNumber==identity.dwVolumeSerialNumber && now.nFileIndexHigh==identity.nFileIndexHigh && now.nFileIndexLow==identity.nFileIndexLow;
    }
    ~Fixture() {
        // Do not remove a replaced/edited file even at this random owned path.
        if(Unchanged()) { DeleteFileW(path.c_str());SHChangeNotify(SHCNE_DELETE,SHCNF_PATHW,path.c_str(),nullptr); }
        else std::cerr<<"Fixture changed externally; preserved instead of deleting.\n";
    }
};

struct Session {
    HMODULE module; void* client = nullptr;
    using Open = HRESULT(__cdecl*)(void**);
    using CommandFn = HRESULT(__cdecl*)(void*, int, const wchar_t*);
    using CloseFn = HRESULT(__cdecl*)(void*);
    CommandFn command; CloseFn close;
    explicit Session(const wchar_t* path) {
        module = LoadLibraryW(path); Require(module != nullptr, "load library");
        auto open = reinterpret_cast<Open>(GetProcAddress(module, "db_mapping_open"));
        command = reinterpret_cast<CommandFn>(GetProcAddress(module, "db_mapping_command"));
        close = reinterpret_cast<CloseFn>(GetProcAddress(module, "db_mapping_close"));
        Require(open && command && close, "exports"); Check(open(&client), "open session");
    }
    void Send(int action, const std::wstring& path = L"") { Check(command(client, action, path.c_str()), "command"); }
    void Close() { if(client) { Check(close(client), "close"); client = nullptr; } }
    ~Session() { try { Close(); } catch(...) {} FreeLibrary(module); }
};
}
int Run(int argc, wchar_t** argv) {
    HRESULT init = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
    try {
        Check(init, "COM"); Require(argc > 1, "DLL path required");
        if (argc > 3 && !wcscmp(argv[2], L"--crash-child")) {
            Session child(argv[1]); child.Send(Add, argv[3]); ExitProcess(42);
        }
        View view; Fixture first, second, third;
        Require(view.Wait(first.path, true) && view.Wait(second.path, true) && view.Wait(third.path, true), "fixtures visible");
        auto baseline = view.Snapshot();
        POINT before{}; Require(view.Position(first.path, before), "initial position");
        {
            Session session(argv[1]);
            session.Send(Add, first.path); session.Send(Add, second.path); session.Send(Add, third.path);
            Require(view.Wait(first.path, false) && view.Wait(second.path, false) && view.Wait(third.path, false), "hide three");
            auto expected = baseline;
            for(auto path : {first.path, second.path, third.path}) { for(auto& c : path) c = towlower(c); expected.erase(path); }
            Require(view.Snapshot() == expected, "unrelated membership");
            for(int i = 0; i < 5; ++i) {
                session.Send(Refresh); Sleep(250);
                Require(!view.Present(first.path) && !view.Present(second.path) && !view.Present(third.path), "refresh filtering");
            }
            session.Send(Remove, first.path); Require(view.Wait(first.path, true), "restore one");
            Require(!view.Present(second.path), "keep other mapping");
            POINT after{}; Require(view.Position(first.path, after) && before.x == after.x && before.y == after.y, "restore position");
            session.Send(Clear); Require(view.Wait(second.path, true) && view.Wait(third.path, true), "clear all");
            session.Close(); Require(view.Snapshot() == baseline, "restore membership");
        }
        {
            Session session(argv[1]); session.Send(Add, first.path); session.Close();
            Require(view.Wait(first.path, true), "normal exit");
        }
        {
            Session session(argv[1]);
            std::wstring oldPath = first.path;
            std::wstring renamed = oldPath + L".renamed.txt";
            session.Send(Add, oldPath);
            Require(MoveFileW(oldPath.c_str(), renamed.c_str()) != FALSE, "rename fixture");
            first.path = renamed;
            SHChangeNotify(SHCNE_RENAMEITEM, SHCNF_PATHW, oldPath.c_str(), renamed.c_str());
            session.Send(Refresh); Sleep(300);
            Require(!view.Present(renamed), "renamed identity stays filtered");
            Require(CopyFileW(renamed.c_str(), oldPath.c_str(), TRUE) != FALSE, "replacement fixture");
            SHChangeNotify(SHCNE_CREATE, SHCNF_PATHW, oldPath.c_str(), nullptr);
            Require(view.Wait(oldPath, true), "replacement identity remains visible");
            Require(DeleteFileW(oldPath.c_str()) != FALSE, "remove owned replacement");
            SHChangeNotify(SHCNE_DELETE, SHCNF_PATHW, oldPath.c_str(), nullptr);
            Require(view.Wait(oldPath, false), "replacement deletion settled");
            session.Send(Add, renamed); session.Send(Remove, oldPath);
            session.Close();
            Require(view.Wait(renamed, true), "renamed member restore");
            Require(first.Unchanged(), "renamed original unchanged");
            baseline = view.Snapshot();
        }
        wchar_t executable[MAX_PATH]; GetModuleFileNameW(nullptr, executable, MAX_PATH);
        std::wstring cmd = L"\"" + std::wstring(executable) + L"\" \"" + argv[1] + L"\" --crash-child \"" + first.path + L"\"";
        STARTUPINFOW startup{}; startup.cb = sizeof(startup); PROCESS_INFORMATION process{};
        Require(CreateProcessW(executable, cmd.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW, nullptr, nullptr, &startup, &process) != FALSE, "crash child");
        CloseHandle(process.hThread);
        DWORD waited = WaitForSingleObject(process.hProcess, 15000), code = 0;
        GetExitCodeProcess(process.hProcess, &code); CloseHandle(process.hProcess);
        Require(waited == WAIT_OBJECT_0 && code == 42, "intentional abrupt exit");
        Require(view.Wait(first.path, true, 7000), "crash recovery");
        Require(first.Unchanged() && second.Unchanged() && third.Unchanged(), "content attributes identity unchanged");
        Require(view.Snapshot() == baseline, "postflight membership");
        std::cout << "PASS multi-item, repeated refresh, selective restore, position, clear, reconnect, normal exit, rename, replacement identity, abrupt-exit recovery, original data and unrelated icons\n";
        return 0;
    } catch(const std::exception& ex) { std::cerr << "FAILED: " << ex.what() << "\n"; return 1; }
}

int wmain(int argc, wchar_t** argv) { int result = Run(argc, argv); CoUninitialize(); return result; }

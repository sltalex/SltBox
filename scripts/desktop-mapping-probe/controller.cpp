#include "protocol.h"
#include <shlobj.h>
#include <shlwapi.h>
#include <exdisp.h>
#include <servprov.h>
#include <string>
#include <set>
#include <stdexcept>
#include <iostream>
#include <fstream>

namespace {
void Check(HRESULT hr, const char* stage) { if (FAILED(hr)) { char value[120]; sprintf_s(value, "%s HRESULT=0x%08lX", stage, static_cast<ULONG>(hr)); throw std::runtime_error(value); } }
void Require(bool value, const char* stage) { if (!value) throw std::runtime_error(stage); }
HWND Desktop() {
    HWND result = nullptr;
    EnumWindows([](HWND window, LPARAM result) -> BOOL {
        HWND view = FindWindowExW(window, nullptr, L"SHELLDLL_DefView", nullptr);
        if (view) { *reinterpret_cast<HWND*>(result) = view; return FALSE; }
        return TRUE;
    }, reinterpret_cast<LPARAM>(&result));
    Require(result != nullptr, "Desktop view unavailable");
    DWORD pid=0, shell=0; GetWindowThreadProcessId(result,&pid); GetWindowThreadProcessId(GetShellWindow(),&shell);
    Require(pid == shell && pid != 0, "Desktop does not belong to the shell process");
    return result;
}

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
            PITEMID_CHILD item=nullptr; Check(view->Item(i,&item),"Item");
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

struct Session {
    HMODULE module=nullptr; HANDLE map=nullptr; Shared* data=nullptr; HHOOK hook=nullptr;
    Session(const std::wstring& dll,const std::wstring& path) {
        wchar_t name[128]; DWORD pid=GetCurrentProcessId(), token=GetTickCount() ^ pid;
        MapName(name,pid,token);
        map=CreateFileMappingW(INVALID_HANDLE_VALUE,nullptr,PAGE_READWRITE,0,sizeof(Shared),name);
        Require(map && GetLastError()!=ERROR_ALREADY_EXISTS,"create unique mapping");
        data=static_cast<Shared*>(MapViewOfFile(map,FILE_MAP_ALL_ACCESS,0,0,sizeof(Shared)));
        Require(data!=nullptr,"map view"); ZeroMemory(data,sizeof(Shared));
        data->magic=kMagic;data->size=sizeof(Shared);data->owner=pid;data->token=token;data->desktop=Desktop();
        Require(path.size()<MAX_PATH,"test path too long");wcscpy_s(data->path,path.c_str());
        module=LoadLibraryExW(dll.c_str(),nullptr,LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR|LOAD_LIBRARY_SEARCH_DEFAULT_DIRS);
        Require(module!=nullptr,"load local probe DLL");
        auto proc=reinterpret_cast<HOOKPROC>(GetProcAddress(module,"DeskBoxMappingProbeHook"));
        Require(proc!=nullptr,"hook export");
        hook=SetWindowsHookExW(WH_GETMESSAGE,proc,module,GetWindowThreadProcessId(data->desktop,nullptr));
        Require(hook!=nullptr,"install desktop-thread hook");data->hook=hook;
    }
    void Send(Command command) {
        data->command=command; LONG sequence=InterlockedIncrement(&data->requested);
        Require(PostMessageW(data->desktop,ProbeMessage(),data->owner,data->token)!=FALSE,"post command");
        ULONGLONG start=GetTickCount64();
        while(InterlockedCompareExchange(&data->completed,0,0)!=sequence) {
            if(GetTickCount64()-start>7000)throw std::runtime_error("command timeout; recovery lease remains active");
            Sleep(10);
        }
        if(FAILED(data->hr))std::cerr<<"Desktop attach stage="<<data->stage<<"\n";
        Check(data->hr,"desktop command");
    }
    void Close() {
        if(data && data->attached && !data->detached)Send(Detach);
        if(hook){UnhookWindowsHookEx(hook);hook=nullptr;}
    }
    ~Session() {
        try {Close();}catch(const std::exception& error){std::cerr<<"cleanup: "<<error.what()<<"\n";}
        if(data)UnmapViewOfFile(data);if(map)CloseHandle(map);if(module)FreeLibrary(module);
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
std::wstring Lower(std::wstring value){for(auto& c:value)c=towlower(c);return value;}

int Run(const std::wstring& dll,bool exercise) {
    Fixture fixture; View view;Require(view.Wait(fixture.path,true),"fixture not visible on desktop");
    auto baseline=view.Snapshot();POINT before{};
    Require(view.Position(fixture.path,before),"fixture position unavailable");
    Session session(dll,fixture.path);session.Send(Probe);
    Require(session.data->present==1,"in-process capability probe did not find fixture");
    std::cout<<"{\n  \"ExplorerLocalInterfaceAvailable\": true";
    if(exercise) {
        session.Send(Hide);Require(view.Wait(fixture.path,false),"fixture still visible after hide");
        auto expected=baseline;expected.erase(Lower(fixture.path));
        Require(view.Snapshot()==expected,"unrelated desktop membership changed");
        for(int i=0;i<5;++i) {
            session.Send(Refresh);Require(view.Wait(fixture.path,false),"fixture returned after refresh");
            Sleep(250);Require(!view.Present(fixture.path),"fixture returned after refresh settled");
        }
        Require(session.data->excluded>0,"refresh did not exercise enumeration filter");
        Require(fixture.Unchanged(),"fixture file content, attributes or identity changed");
        session.Send(Restore);Require(view.Wait(fixture.path,true),"fixture not restored");
        Require(view.Snapshot()==baseline,"desktop membership did not restore exactly");
        POINT after{};Require(view.Position(fixture.path,after),"restored position unavailable");
        Require(before.x==after.x && before.y==after.y,"fixture position changed during restore");
        std::cout<<",\n  \"Hidden\": true,\n  \"FilteredRefresh\": true,\n  \"Restored\": true,\n  \"OriginalPositionRestored\": true,\n  \"OtherItemsUnchanged\": true,\n  \"FileContentAttributesAndIdentityUnchanged\": true,\n  \"FilterExclusions\": "<<session.data->excluded;
    }
    session.Close();Require(session.data->detached==1,"detach unconfirmed");
    std::cout<<",\n  \"Detached\": true,\n  \"RetainedInertModule\": "<<(session.data->retained?"true":"false")<<"\n}\n";
    return 0;
}

int CrashChild(const std::wstring& dll,const std::wstring& path) {
    View view;Require(view.Wait(path,true),"crash fixture not visible initially");
    Session session(dll,path);session.Send(Probe);session.Send(Hide);
    Require(view.Wait(path,false),"crash fixture did not hide");
    session.Send(Refresh);Sleep(250);
    Require(!view.Present(path),"crash fixture returned before process termination");
    // Deliberately bypass destructors: the Explorer-side process monitor, not
    // this controller's normal cleanup, must recover the one fixture icon.
    ExitProcess(42);
}

int CrashRecovery(const std::wstring& dll) {
    Fixture fixture;View view;Require(view.Wait(fixture.path,true),"crash fixture not visible");
    auto baseline=view.Snapshot();
    wchar_t executable[MAX_PATH];Require(GetModuleFileNameW(nullptr,executable,MAX_PATH)!=0,"executable path");
    std::wstring command=L"\""+std::wstring(executable)+L"\" \""+dll+L"\" --crash-child \""+fixture.path+L"\"";
    STARTUPINFOW startup{};startup.cb=sizeof(startup);PROCESS_INFORMATION process{};
    Require(CreateProcessW(executable,command.data(),nullptr,nullptr,FALSE,CREATE_NO_WINDOW,nullptr,nullptr,&startup,&process)!=FALSE,"start crash fixture controller");
    CloseHandle(process.hThread);
    DWORD waited=WaitForSingleObject(process.hProcess,20000), code=0;
    GetExitCodeProcess(process.hProcess,&code);
    if(waited!=WAIT_OBJECT_0) { TerminateProcess(process.hProcess,99);WaitForSingleObject(process.hProcess,5000); }
    CloseHandle(process.hProcess);
    Require(waited==WAIT_OBJECT_0 && code==42,"child did not terminate at the intended test point");
    Require(view.Wait(fixture.path,true,7000),"fixture did not recover after child death");
    Require(view.Snapshot()==baseline,"other desktop membership changed after recovery");
    Require(fixture.Unchanged(),"fixture data changed after recovery");
    std::cout<<"{\n  \"ControllerAbruptExit\": true,\n  \"IconAutomaticallyRestored\": true,\n  \"OtherItemsUnchanged\": true,\n  \"FileContentAttributesAndIdentityUnchanged\": true,\n  \"RetainedInertModuleByDesign\": true\n}\n";
    return 0;
}
}

int wmain(int argc,wchar_t** argv) {
    HRESULT hr=CoInitializeEx(nullptr,COINIT_APARTMENTTHREADED);
    try {
        Check(hr,"COM init");
        Require(argc>=2,"usage: controller <absolute DLL path> [--exercise]");
        int result;
        if(argc>3 && wcscmp(argv[2],L"--crash-child")==0) result=CrashChild(argv[1],argv[3]);
        else if(argc>2 && wcscmp(argv[2],L"--crash-recovery")==0) result=CrashRecovery(argv[1]);
        else result=Run(argv[1],argc>2 && wcscmp(argv[2],L"--exercise")==0);
        CoUninitialize();return result;
    }catch(const std::exception& error){std::cerr<<"FAILED: "<<error.what()<<"\n";if(SUCCEEDED(hr))CoUninitialize();return 1;}
}

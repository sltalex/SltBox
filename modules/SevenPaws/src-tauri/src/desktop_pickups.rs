use serde::Deserialize;
use serde_json::Value;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, WebviewWindow};

#[derive(Clone,Deserialize)]
pub struct PickupRegion {
    id:String,
    bounds:[f64;4],
}
static REGIONS: Mutex<Vec<PickupRegion>> = Mutex::new(Vec::new());

#[tauri::command]
pub fn set_pickup_regions(window:WebviewWindow, regions:Vec<PickupRegion>) -> Result<(),String> {
    if window.label()!="desktop-pickups" || regions.len()>12 || regions.iter().any(|r|
        r.id.len()!=32 || !r.id.bytes().all(|c|c.is_ascii_hexdigit()) ||
        r.bounds.iter().any(|n| !n.is_finite() || *n<0.0 || *n>1.0) ||
        r.bounds[0]+r.bounds[2]>1.001 || r.bounds[1]+r.bounds[3]>1.001) {
        return Err("无效的拾取区域".into());
    }
    *REGIONS.lock().unwrap()=regions;Ok(())
}

pub fn update(app:&AppHandle, data:&Value, age:f64) {
    #[cfg(all(windows,not(feature="win7")))] windows::update(app,data,age);
    #[cfg(any(not(windows),feature="win7"))] let _=(app,data,age);
}
// Only a complete left-click gesture on a visible desktop treasure is consumed.
pub fn mouse_input(message:u32,x:i32,y:i32)->(bool,Option<String>) {
    #[cfg(all(windows,not(feature="win7")))] {windows::mouse_input(message,x,y)}
    #[cfg(any(not(windows),feature="win7"))] {let _=(message,x,y);(false,None)}
}
fn available(data:&Value, age:f64)->bool {
    data["connected"]==true && (0.0..20.0).contains(&age) && data["me"]["user_id"].as_str().is_some_and(|s|!s.is_empty())
        && ((data["desktop_pickups"]["unlocked"]==true && data["me"]["care"]["level"].as_i64().unwrap_or(0)>=7)
            || data["desktop_pickups"]["items"].as_array().is_some_and(|items|items.iter().any(|item|item["kind"]=="chest-open")))
}

#[cfg(all(windows,not(feature="win7")))]
mod windows {
    use super::*;
    use windows_sys::Win32::{Foundation::{HWND,LPARAM,BOOL,POINT,RECT},UI::WindowsAndMessaging::*};
    use windows_sys::Win32::Graphics::Gdi::ScreenToClient;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{EnableWindow,IsWindowEnabled};
    use std::sync::atomic::{AtomicIsize,Ordering};

    static WINDOW:AtomicIsize=AtomicIsize::new(0);
    static PRESSED:Mutex<Option<(String,i32,i32)>>=Mutex::new(None);

    fn desktop_view()->HWND {
        unsafe extern "system" fn find(hwnd:HWND,param:LPARAM)->BOOL {
            let class:Vec<u16>="SHELLDLL_DefView\0".encode_utf16().collect();
            let view=FindWindowExW(hwnd,std::ptr::null_mut(),class.as_ptr(),std::ptr::null());
            if !view.is_null() && IsWindowVisible(view)!=0 {*(param as *mut HWND)=view;return 0;}1
        }
        let mut result=std::ptr::null_mut();
        unsafe{EnumWindows(Some(find),(&mut result as *mut HWND) as LPARAM);}result
    }
    pub fn update(app:&AppHandle,data:&Value,age:f64) {
        let enabled=available(data,age)&&!crate::runtime::paused();
        let owner=app.clone();
        let _=app.run_on_main_thread(move||{
            let host=desktop_view();
            if !enabled || host.is_null() {
                WINDOW.store(0,Ordering::Relaxed);
                REGIONS.lock().unwrap().clear();
                if let Some(win)=owner.get_webview_window("desktop-pickups"){if let Ok(handle)=win.hwnd(){unsafe{ShowWindow(handle.0 as HWND,SW_HIDE);}}}
                return;
            }
            // A true child of Explorer's desktop can never cover another application's window.
            if let Some(win)=owner.get_webview_window("desktop-pickups") {
                let valid=win.hwnd().ok().is_some_and(|h| unsafe{IsWindow(h.0 as HWND)!=0&&GetParent(h.0 as HWND)==host});
                if !valid {WINDOW.store(0,Ordering::Relaxed);let _=win.destroy();REGIONS.lock().unwrap().clear();}
            }
            if owner.get_webview_window("desktop-pickups").is_none() {
                let built=tauri::WebviewWindowBuilder::new(&owner,"desktop-pickups",tauri::WebviewUrl::App("pickups.html".into()))
                    .title("桌面寻宝").inner_size(800.0,128.0).decorations(false).transparent(true).shadow(false)
                    .resizable(false).focused(false).focusable(false).always_on_top(false).skip_taskbar(true)
                    // Tauri and windows-sys use distinct transparent HWND wrappers.
                    .parent_raw(unsafe{std::mem::transmute::<HWND,_>(host)}).additional_browser_args(crate::BROWSER_ARGS).visible(false).build();
                if let Ok(win)=built {if let Ok(handle)=win.hwnd(){unsafe{make_mouse_transparent(handle.0 as HWND);}}}
            }
            let Some(win)=owner.get_webview_window("desktop-pickups") else{return};
            let Some(monitor)=owner.primary_monitor().ok().flatten() else{return};
            let work=monitor.work_area();let scale=monitor.scale_factor();
            let height=(128.0*scale).round().min(work.size.height as f64) as i32;
            let mut point=POINT{x:work.position.x,y:work.position.y+work.size.height as i32-height-(6.0*scale) as i32};
            let Ok(handle)=win.hwnd() else{return};let hwnd=handle.0 as HWND;
            unsafe {
                ScreenToClient(host,&mut point);
                let style=GetWindowLongPtrW(hwnd,GWL_EXSTYLE);
                SetWindowLongPtrW(hwnd,GWL_EXSTYLE,(style|WS_EX_NOACTIVATE as isize|WS_EX_TOOLWINDOW as isize)&!(WS_EX_APPWINDOW as isize|WS_EX_TOPMOST as isize));
                make_mouse_transparent(hwnd);
                SetWindowPos(hwnd,HWND_TOP,point.x,point.y,work.size.width as i32,height,SWP_NOACTIVATE|SWP_SHOWWINDOW);
                WINDOW.store(hwnd as isize,Ordering::Relaxed);
            }
        });
    }
    unsafe fn make_mouse_transparent(hwnd:HWND) {
        // Keep DirectComposition; WS_EX_LAYERED previously produced a black strip.
        let style=GetWindowLongPtrW(hwnd,GWL_EXSTYLE);
        let next=(style|WS_EX_TRANSPARENT as isize)&!(WS_EX_LAYERED as isize);
        if next!=style {SetWindowLongPtrW(hwnd,GWL_EXSTYLE,next);}
        // WS_EX_TRANSPARENT alone does not exclude the embedded browser from hit testing.
        if IsWindowEnabled(hwnd)!=0 {EnableWindow(hwnd,0);}
    }

    fn pickup_at(x:i32,y:i32)->Option<String> {
        let hwnd=WINDOW.load(Ordering::Relaxed) as HWND;
        if hwnd.is_null() || crate::runtime::paused() {return None;}
        let mut rect=RECT{left:0,top:0,right:0,bottom:0};
        unsafe {
            let parent=GetParent(hwnd);
            if IsWindowVisible(hwnd)==0 || parent.is_null() || GetWindowRect(hwnd,&mut rect)==0 ||
                x<rect.left || x>=rect.right || y<rect.top || y>=rect.bottom {return None;}
            // Foreground applications and desktop context menus own their input normally.
            if GetAncestor(WindowFromPoint(POINT{x,y}),GA_ROOT)!=GetAncestor(parent,GA_ROOT) {return None;}
        }
        let nx=(x-rect.left) as f64/(rect.right-rect.left).max(1) as f64;
        let ny=(y-rect.top) as f64/(rect.bottom-rect.top).max(1) as f64;
        // The global mouse hook must never wait on the WebView's IPC thread.
        REGIONS.try_lock().ok()?.iter().find(|r| {
            let [rx,ry,w,h]=r.bounds;nx>=rx&&nx<=rx+w&&ny>=ry&&ny<=ry+h
        }).map(|r|r.id.clone())
    }

    pub fn mouse_input(message:u32,x:i32,y:i32)->(bool,Option<String>) {
        if message!=WM_LBUTTONDOWN && message!=WM_LBUTTONUP {return (false,None);}
        let Ok(mut pressed)=PRESSED.try_lock() else{return (false,None)};
        if message==WM_LBUTTONDOWN {
            *pressed=pickup_at(x,y).map(|id|(id,x,y));
            return (pressed.is_some(),None);
        }
        let Some((id,start_x,start_y))=pressed.take() else{return (false,None)};
        let click=unsafe {
            (x-start_x).abs()<=GetSystemMetrics(SM_CXDRAG).max(4) &&
            (y-start_y).abs()<=GetSystemMetrics(SM_CYDRAG).max(4)
        } && pickup_at(x,y).as_deref()==Some(id.as_str());
        (true,click.then_some(id))
    }
}

#[cfg(test)]
mod tests {
    use super::*;use serde_json::json;
    #[test]fn locked_accounts_and_stale_snapshots_never_show_desktop_pickups(){
        let mut data=json!({"connected":true,"me":{"user_id":"a","care":{"level":7}},"desktop_pickups":{"unlocked":true}});
        assert!(available(&data,0.0));assert!(!available(&data,20.0));assert!(!available(&data,f64::NAN));
        data["me"]["care"]["level"]=json!(6);assert!(!available(&data,0.0));
        data["me"]["care"]["level"]=json!(7);data["connected"]=json!(false);assert!(!available(&data,0.0));
    }
    #[test]fn returned_chest_opens_desktop_layer_for_low_level_cats(){
        let mut data=json!({"connected":true,"me":{"user_id":"a","care":{"level":1}},"desktop_pickups":{"unlocked":false,"items":[{"kind":"chest-open"}]}});
        assert!(available(&data,0.0));assert!(!available(&data,20.0));
        data["desktop_pickups"]["items"]=json!([]);assert!(!available(&data,0.0));
    }
}

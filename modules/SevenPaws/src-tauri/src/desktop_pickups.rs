use serde_json::Value;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, WebviewWindow};

static REGIONS: Mutex<Vec<[f64;4]>> = Mutex::new(Vec::new());

#[tauri::command]
pub fn set_pickup_regions(window:WebviewWindow, regions:Vec<[f64;4]>) -> Result<(),String> {
    if window.label()!="desktop-pickups" || regions.len()>12 || regions.iter().any(|r|
        r.iter().any(|n| !n.is_finite() || *n<0.0 || *n>1.0) || r[0]+r[2]>1.001 || r[1]+r[3]>1.001) {
        return Err("无效的拾取区域".into());
    }
    *REGIONS.lock().unwrap()=regions;Ok(())
}

pub fn update(app:&AppHandle, data:&Value, age:f64) {
    #[cfg(all(windows,not(feature="win7")))] windows::update(app,data,age);
    #[cfg(any(not(windows),feature="win7"))] let _=(app,data,age);
}
pub fn update_hit_test(app:&AppHandle) {
    #[cfg(all(windows,not(feature="win7")))] windows::hit_test(app);
    #[cfg(any(not(windows),feature="win7"))] let _=app;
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
                REGIONS.lock().unwrap().clear();
                if let Some(win)=owner.get_webview_window("desktop-pickups"){if let Ok(handle)=win.hwnd(){unsafe{ShowWindow(handle.0 as HWND,SW_HIDE);}}}
                return;
            }
            // A true child of Explorer's desktop can never cover another application's window.
            if let Some(win)=owner.get_webview_window("desktop-pickups") {
                let valid=win.hwnd().ok().is_some_and(|h| unsafe{IsWindow(h.0 as HWND)!=0&&GetParent(h.0 as HWND)==host});
                if !valid {let _=win.destroy();REGIONS.lock().unwrap().clear();}
            }
            if owner.get_webview_window("desktop-pickups").is_none() {
                let built=tauri::WebviewWindowBuilder::new(&owner,"desktop-pickups",tauri::WebviewUrl::App("pickups.html".into()))
                    .title("桌面寻宝").inner_size(800.0,128.0).decorations(false).transparent(true).shadow(false)
                    .resizable(false).focused(false).focusable(false).always_on_top(false).skip_taskbar(true)
                    // Tauri and windows-sys use distinct transparent HWND wrappers.
                    .parent_raw(unsafe{std::mem::transmute::<HWND,_>(host)}).additional_browser_args(crate::BROWSER_ARGS).visible(false).build();
                if let Ok(win)=built {if let Ok(handle)=win.hwnd(){unsafe{
                    let hwnd=handle.0 as HWND;let style=GetWindowLongPtrW(hwnd,GWL_EXSTYLE);
                    SetWindowLongPtrW(hwnd,GWL_EXSTYLE,style|WS_EX_TRANSPARENT as isize);
                }}}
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
                SetWindowPos(hwnd,HWND_TOP,point.x,point.y,work.size.width as i32,height,SWP_NOACTIVATE|SWP_SHOWWINDOW);
            }
        });
    }
    pub fn hit_test(app:&AppHandle) {
        let Some(win)=app.get_webview_window("desktop-pickups") else{return};
        let Ok(handle)=win.hwnd() else{return};let hwnd=handle.0 as HWND;
        let mut point=POINT{x:0,y:0};let mut rect=RECT{left:0,top:0,right:0,bottom:0};
        let mut over=false;
        unsafe {
            let parent=GetParent(hwnd);
            if !crate::runtime::paused() && IsWindowVisible(hwnd)!=0 && !parent.is_null() && GetCursorPos(&mut point)!=0 && GetWindowRect(hwnd,&mut rect)!=0 {
                let underneath=WindowFromPoint(point);
                if GetAncestor(underneath,GA_ROOT)==GetAncestor(parent,GA_ROOT) {
                    let x=(point.x-rect.left) as f64/(rect.right-rect.left).max(1) as f64;
                    let y=(point.y-rect.top) as f64/(rect.bottom-rect.top).max(1) as f64;
                    over=REGIONS.lock().map(|regions|regions.iter().any(|[rx,ry,w,h]|x>=*rx&&x<=rx+w&&y>=*ry&&y<=ry+h)).unwrap_or(false);
                }
            }
        }
        // WebView2 supplies transparency through DirectComposition. WS_EX_LAYERED
        // replaces that surface with an unpainted black strip when the pointer leaves.
        // Keep its compositor intact and change only native pointer transparency.
        unsafe {
            let style=GetWindowLongPtrW(hwnd,GWL_EXSTYLE);
            let next=if over {style&!(WS_EX_TRANSPARENT as isize|WS_EX_LAYERED as isize)} else {(style|WS_EX_TRANSPARENT as isize)&!(WS_EX_LAYERED as isize)};
            if next!=style {SetWindowLongPtrW(hwnd,GWL_EXSTYLE,next);}
        }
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

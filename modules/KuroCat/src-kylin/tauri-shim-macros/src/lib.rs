use proc_macro::TokenStream;

/// Zero-dependency pass-through attribute macro matching `#[tauri::command]`
/// so shared backend modules (e.g. `obs.rs`, `handover_stage.rs`) compile unchanged
/// in the Kylin V10 GTK3/WebKitGTK-4.0 build.
#[proc_macro_attribute]
pub fn command(_attr: TokenStream, item: TokenStream) -> TokenStream {
    item
}

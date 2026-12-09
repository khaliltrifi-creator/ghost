//! The Quick Ask box's window on a Mac (quick_ask.rs): a non-activating panel with dark Liquid Glass.

use tauri::WebviewWindowBuilder;

// NSWindowCollectionBehavior: on every Space, over full-screen apps, and out of ⌘` window cycling.
const CAN_JOIN_ALL_SPACES: usize = 1 << 0;
const IGNORES_CYCLE: usize = 1 << 6;
const FULL_SCREEN_AUXILIARY: usize = 1 << 8;
/// NSWindowStyleMaskNonactivatingPanel: the box takes the keyboard without making Ghost Bot the active app.
const NONACTIVATING_PANEL: usize = 1 << 7;
/// NSStatusWindowLevel: above full-screen apps, like a menu-bar popover.
const STATUS_WINDOW_LEVEL: isize = 25;

/// An NSPanel subclass that may take the keyboard. Made once, at run time (objc2 has no AppKit types here).
fn panel_class() -> Option<&'static objc2::runtime::AnyClass> {
    use objc2::runtime::{AnyClass, AnyObject, Bool, ClassBuilder, Sel};
    use objc2::sel;
    use std::sync::OnceLock;

    extern "C-unwind" fn yes(_this: *mut AnyObject, _cmd: Sel) -> Bool {
        Bool::YES
    }
    static CLASS: OnceLock<Option<&'static AnyClass>> = OnceLock::new();
    *CLASS.get_or_init(|| {
        let superclass = AnyClass::get(c"NSPanel")?;
        let mut builder = ClassBuilder::new(c"GhostBotAskPanel", superclass)?;
        unsafe {
            builder.add_method(sel!(canBecomeKeyWindow), yes as extern "C-unwind" fn(_, _) -> _);
            builder.add_method(sel!(canBecomeMainWindow), yes as extern "C-unwind" fn(_, _) -> _);
        }
        Some(builder.register())
    })
}

/// The island's panel: like the box's, and macOS may not push it below the menu bar (it sits on the notch).
fn island_class() -> Option<&'static objc2::runtime::AnyClass> {
    use crate::mac_shell::Rect;
    use objc2::runtime::{AnyClass, AnyObject, Sel};
    use objc2::sel;
    use std::sync::OnceLock;

    extern "C-unwind" fn unchanged(_this: *mut AnyObject, _cmd: Sel, frame: Rect, _screen: *mut AnyObject) -> Rect {
        frame
    }
    static CLASS: OnceLock<Option<&'static AnyClass>> = OnceLock::new();
    *CLASS.get_or_init(|| {
        let mut builder = objc2::runtime::ClassBuilder::new(c"GhostBotIslandPanel", panel_class()?)?;
        unsafe {
            builder.add_method(
                sel!(constrainFrameRect:toScreen:),
                unchanged as extern "C-unwind" fn(_, _, _, _) -> _,
            );
        }
        Some(builder.register())
    })
}

/// Turn the box's window into a non-activating panel, as Spotlight's is: it opens on the Space you are on, even
/// over a full-screen app, and takes the keyboard without switching you to Ghost Bot's own Space. A plain window
/// can't: macOS showed it on the main window's Space instead.
pub fn style(window: &tauri::WebviewWindow) {
    use objc2::msg_send;
    use objc2::runtime::AnyObject;
    let (Ok(ns_window), Some(panel)) = (window.ns_window(), panel_class()) else { return };
    unsafe {
        let ns_window = ns_window.cast::<AnyObject>();
        objc2::ffi::object_setClass(ns_window, panel);
        let mask: usize = msg_send![ns_window, styleMask];
        let _: () = msg_send![ns_window, setStyleMask: mask | NONACTIVATING_PANEL];
        let behavior = CAN_JOIN_ALL_SPACES | IGNORES_CYCLE | FULL_SCREEN_AUXILIARY;
        let _: () = msg_send![ns_window, setCollectionBehavior: behavior];
        let _: () = msg_send![ns_window, setLevel: STATUS_WINDOW_LEVEL];
        let _: () = msg_send![ns_window, setFloatingPanel: true];
        let _: () = msg_send![ns_window, setHidesOnDeactivate: false];
    }
    // The same dark Liquid Glass as the main window's sidebar, rounded like the box (styles/quickAsk.css).
    crate::mac_shell::apply_glass(window, BOX_CORNER_RADIUS, BOX_GLASS_TINT);
}

/// The island (island.rs): the same non-activating panel, over the menu bar, with no glass (the page draws a black
/// pill that blends into the notch).
pub fn style_island(window: &tauri::WebviewWindow) {
    use objc2::msg_send;
    use objc2::runtime::AnyObject;
    let (Ok(ns_window), Some(panel)) = (window.ns_window(), island_class()) else { return };
    unsafe {
        let ns_window = ns_window.cast::<AnyObject>();
        objc2::ffi::object_setClass(ns_window, panel);
        let mask: usize = msg_send![ns_window, styleMask];
        let _: () = msg_send![ns_window, setStyleMask: mask | NONACTIVATING_PANEL];
        let behavior = CAN_JOIN_ALL_SPACES | IGNORES_CYCLE | FULL_SCREEN_AUXILIARY;
        let _: () = msg_send![ns_window, setCollectionBehavior: behavior];
        let _: () = msg_send![ns_window, setLevel: ISLAND_LEVEL];
        let _: () = msg_send![ns_window, setFloatingPanel: true];
        let _: () = msg_send![ns_window, setHidesOnDeactivate: false];
        let _: () = msg_send![ns_window, setAcceptsMouseMovedEvents: true];
    }
}

/// Above the menu bar and its icons (NSPopUpMenuWindowLevel), so the pill sits on the notch and takes the clicks.
const ISLAND_LEVEL: isize = 101;

/// Put the island back above the menu bar and in front (showing the window can lower it again).
pub fn island_front(window: &tauri::WebviewWindow) {
    use objc2::msg_send;
    use objc2::runtime::AnyObject;
    let Ok(ns_window) = window.ns_window() else { return };
    unsafe {
        let ns_window = ns_window.cast::<AnyObject>();
        let _: () = msg_send![ns_window, setLevel: ISLAND_LEVEL];
        let _: () = msg_send![ns_window, orderFrontRegardless];
    }
}

#[repr(C)]
#[derive(Clone, Copy)]
struct Point {
    x: f64,
    y: f64,
}

unsafe impl objc2::encode::Encode for Point {
    const ENCODING: objc2::encode::Encoding =
        objc2::encode::Encoding::Struct("CGPoint", &[f64::ENCODING, f64::ENCODING]);
}

/// Where the pointer is, in points from the top-left of the screen with the menu bar (as window positions are).
pub fn mouse_location() -> Option<(f64, f64)> {
    use crate::mac_shell::Rect;
    use objc2::msg_send;
    use objc2::runtime::{AnyClass, AnyObject};
    let (event, screen) = (AnyClass::get(c"NSEvent")?, AnyClass::get(c"NSScreen")?);
    objc2::rc::autoreleasepool(|_| unsafe {
        let at: Point = msg_send![event, mouseLocation];
        let screens: *mut AnyObject = msg_send![screen, screens];
        if screens.is_null() {
            return None;
        }
        let count: usize = msg_send![screens, count];
        if count == 0 {
            return None;
        }
        let first: *mut AnyObject = msg_send![screens, objectAtIndex: 0usize];
        let frame: Rect = msg_send![first, frame];
        Some((at.x, frame.height - at.y))
    })
}

/// The box's corner radius; styles/quickAsk.css rounds the page to match.
const BOX_CORNER_RADIUS: f64 = 18.0;
/// Clearer than the main window's glass, like Spotlight's: the blurred desktop shows through.
const BOX_GLASS_TINT: f64 = 0.18;

/// Bring the box in front of everything on this Space and give it the keyboard.
pub fn bring_forward(window: &tauri::WebviewWindow) {
    use objc2::msg_send;
    use objc2::runtime::AnyObject;
    let Ok(ns_window) = window.ns_window() else { return };
    unsafe {
        let ns_window = ns_window.cast::<AnyObject>();
        let none: *mut AnyObject = std::ptr::null_mut();
        let _: () = msg_send![ns_window, makeKeyAndOrderFront: none];
        let _: () = msg_send![ns_window, orderFrontRegardless];
    }
}

/// Nothing to add to the window before it is made: the panel is set up once it exists (`style`).
pub fn prepare<'a, R: tauri::Runtime, M: tauri::Manager<R>>(builder: WebviewWindowBuilder<'a, R, M>) -> WebviewWindowBuilder<'a, R, M> {
    builder
}

/// Whether a mouse button is held anywhere on the Mac right now.
pub fn mouse_down() -> bool {
    use objc2::msg_send;
    use objc2::runtime::AnyClass;
    let Some(event) = AnyClass::get(c"NSEvent") else { return false };
    let buttons: usize = unsafe { msg_send![event, pressedMouseButtons] };
    buttons != 0
}

/// Pick part of the screen with the Mac's own screenshot tool (Esc cancels); the picture goes to `path`.
pub fn capture(path: &std::path::Path) -> Result<crate::quick_ask_extras::Capture, String> {
    use crate::quick_ask_extras::Capture;
    // -i: pick an area (or press Space for a window); -x: no camera sound.
    let status = std::process::Command::new("/usr/sbin/screencapture")
        .arg("-i")
        .arg("-x")
        .arg(path)
        .status()
        .map_err(|e| format!("Couldn't start the screenshot tool: {e}"))?;
    if !status.success() {
        return Err("The screenshot didn't work. Ghost Bot may need Screen Recording in System Settings › Privacy & Security.".into());
    }
    Ok(if path.is_file() { Capture::Saved } else { Capture::Cancelled })
}

/// The general pasteboard (the clipboard), or nothing when AppKit isn't there.
fn pasteboard() -> Option<*mut objc2::runtime::AnyObject> {
    use objc2::msg_send;
    use objc2::runtime::{AnyClass, AnyObject};
    let class = AnyClass::get(c"NSPasteboard")?;
    let board: *mut AnyObject = unsafe { msg_send![class, generalPasteboard] };
    (!board.is_null()).then_some(board)
}

/// An NSString for a pasteboard type name.
fn ns_string(text: &std::ffi::CStr) -> *mut objc2::runtime::AnyObject {
    use objc2::msg_send;
    use objc2::runtime::AnyClass;
    let Some(class) = AnyClass::get(c"NSString") else { return std::ptr::null_mut() };
    unsafe { msg_send![class, stringWithUTF8String: text.as_ptr()] }
}

/// The pasteboard's data of one type, if it has that type.
fn pasteboard_data(kind: &std::ffi::CStr) -> Option<Vec<u8>> {
    use objc2::msg_send;
    use objc2::runtime::AnyObject;
    objc2::rc::autoreleasepool(|_| {
        let board = pasteboard()?;
        let data: *mut AnyObject = unsafe { msg_send![board, dataForType: ns_string(kind)] };
        if data.is_null() {
            return None;
        }
        let length: usize = unsafe { msg_send![data, length] };
        let bytes: *const u8 = unsafe { msg_send![data, bytes] };
        (!bytes.is_null()).then(|| unsafe { std::slice::from_raw_parts(bytes, length) }.to_vec())
    })
}

/// The clipboard's change counter: it goes up with every copy.
pub fn clipboard_count() -> u64 {
    use objc2::msg_send;
    objc2::rc::autoreleasepool(|_| {
        let Some(board) = pasteboard() else { return 0 };
        let count: isize = unsafe { msg_send![board, changeCount] };
        count as u64
    })
}

/// A copy that password managers and similar apps mark as not to be kept or shown (nspasteboard.org).
pub fn clipboard_private() -> bool {
    [c"org.nspasteboard.ConcealedType", c"org.nspasteboard.TransientType", c"org.nspasteboard.AutoGeneratedType"]
        .into_iter()
        .any(|kind| pasteboard_data(kind).is_some())
}

/// Copied text, if the clipboard holds text.
pub fn clipboard_text() -> Option<String> {
    pasteboard_data(c"public.utf8-plain-text").and_then(|bytes| String::from_utf8(bytes).ok())
}

/// A copied picture as PNG, if the clipboard holds one (a screenshot copied with ⌘⌃⇧4 does).
pub fn clipboard_png() -> Option<Vec<u8>> {
    pasteboard_data(c"public.png")
}

/// Everything on the clipboard, item by item and type by type, so it can be put back exactly.
pub type ClipboardSnapshot = Vec<Vec<(String, Vec<u8>)>>;

/// A copy of everything on the clipboard now.
pub fn clipboard_snapshot() -> ClipboardSnapshot {
    use objc2::msg_send;
    use objc2::runtime::AnyObject;
    objc2::rc::autoreleasepool(|_| {
        let Some(board) = pasteboard() else { return Vec::new() };
        let items: *mut AnyObject = unsafe { msg_send![board, pasteboardItems] };
        if items.is_null() {
            return Vec::new();
        }
        let count: usize = unsafe { msg_send![items, count] };
        (0..count)
            .map(|i| {
                let item: *mut AnyObject = unsafe { msg_send![items, objectAtIndex: i] };
                let types: *mut AnyObject = unsafe { msg_send![item, types] };
                let kinds: usize = if types.is_null() { 0 } else { unsafe { msg_send![types, count] } };
                (0..kinds)
                    .filter_map(|k| {
                        let kind: *mut AnyObject = unsafe { msg_send![types, objectAtIndex: k] };
                        let name: *const std::ffi::c_char = unsafe { msg_send![kind, UTF8String] };
                        let data: *mut AnyObject = unsafe { msg_send![item, dataForType: kind] };
                        if name.is_null() || data.is_null() {
                            return None;
                        }
                        let length: usize = unsafe { msg_send![data, length] };
                        let bytes: *const u8 = unsafe { msg_send![data, bytes] };
                        let bytes = if bytes.is_null() { Vec::new() } else { unsafe { std::slice::from_raw_parts(bytes, length) }.to_vec() };
                        Some((unsafe { std::ffi::CStr::from_ptr(name) }.to_string_lossy().into_owned(), bytes))
                    })
                    .collect()
            })
            .collect()
    })
}

/// Put back what clipboard_snapshot copied (an empty snapshot leaves the clipboard empty).
pub fn clipboard_restore(snapshot: &ClipboardSnapshot) {
    use objc2::msg_send;
    use objc2::runtime::{AnyClass, AnyObject};
    objc2::rc::autoreleasepool(|_| {
        let Some(board) = pasteboard() else { return };
        let (Some(item_class), Some(data_class), Some(array_class)) =
            (AnyClass::get(c"NSPasteboardItem"), AnyClass::get(c"NSData"), AnyClass::get(c"NSMutableArray"))
        else {
            return;
        };
        let _: isize = unsafe { msg_send![board, clearContents] };
        if snapshot.is_empty() {
            return;
        }
        let list: *mut AnyObject = unsafe { msg_send![array_class, array] };
        for kinds in snapshot {
            let item: *mut AnyObject = unsafe { msg_send![item_class, new] };
            for (kind, bytes) in kinds {
                let Ok(name) = std::ffi::CString::new(kind.as_str()) else { continue };
                let data: *mut AnyObject = unsafe { msg_send![data_class, dataWithBytes: bytes.as_ptr().cast::<std::ffi::c_void>(), length: bytes.len()] };
                let _: objc2::runtime::Bool = unsafe { msg_send![item, setData: data, forType: ns_string(&name)] };
            }
            let _: () = unsafe { msg_send![list, addObject: item] };
            let _: () = unsafe { msg_send![item, release] };
        }
        let _: objc2::runtime::Bool = unsafe { msg_send![board, writeObjects: list] };
    })
}

// Selected text in the app in front (selection_mac.rs).
pub use crate::selection_mac::{ask_selection_access, selected_text, selection_allowed};

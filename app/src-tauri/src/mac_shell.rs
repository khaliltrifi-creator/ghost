//! The Mac app's own parts of the shell: the menu bar, the Dock badge and the menu-bar (status) icon.
//!
//! Menu items carry the same shortcuts the page already knows (⌘, ⌘N ⌘K ⌘I ⌘1-9). macOS hands a shortcut to the
//! menu first, so the page hears it as a `groove-menu` event with the item's action (`settings`, `bot:<profile>`,
//! ...), and skips its own key handling for those keys on a Mac.
//!
//! The page tells the shell about its bots with `update_mac_shell` whenever their names, work or unread state change:
//! the Bots menu lists them, the Dock icon shows how many have unread messages, and the menu-bar icon shows how many
//! are working, with a menu to jump to any of them.

use std::sync::Mutex;

use serde::Deserialize;
use tauri::image::Image;
use tauri::menu::{Menu, MenuBuilder, MenuEvent, MenuItemBuilder, PredefinedMenuItem, Submenu, SubmenuBuilder};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Manager, Wry};

const TRAY_ID: &str = "groove-tray";
const MENU_PREFIX: &str = "groove:";
const SHORTCUT_BOTS: usize = 9;
const TRAY_ICON: &[u8] = include_bytes!("../icons/tray-template.png");

#[derive(Deserialize, Clone, PartialEq)]
pub struct BotEntry {
    profile: String,
    name: String,
    #[serde(default)]
    working: bool,
    #[serde(default)]
    unread: bool,
    /// The bot's picture as an image address (its photo, or its mascot as an SVG data URL), for the Ask box.
    #[serde(default)]
    picture: String,
}

/// The bot names the menu bar was last built with: it is rebuilt only when they change.
static MENU_BOTS: Mutex<Vec<(String, String)>> = Mutex::new(Vec::new());

fn item(app: &AppHandle, action: &str, text: &str, shortcut: Option<&str>) -> tauri::Result<tauri::menu::MenuItem<Wry>> {
    let mut builder = MenuItemBuilder::with_id(format!("{MENU_PREFIX}{action}"), text);
    if let Some(keys) = shortcut {
        builder = builder.accelerator(keys);
    }
    builder.build(app)
}

fn bots_submenu(app: &AppHandle, bots: &[BotEntry]) -> tauri::Result<Submenu<Wry>> {
    let mut menu = SubmenuBuilder::new(app, "Bots");
    if bots.is_empty() {
        let none = MenuItemBuilder::new("No bots yet").enabled(false).build(app)?;
        return menu.item(&none).build();
    }
    for (i, bot) in bots.iter().enumerate() {
        let keys = (i < SHORTCUT_BOTS).then(|| format!("CmdOrCtrl+{}", i + 1));
        menu = menu.item(&item(app, &format!("bot:{}", bot.profile), &bot.name, keys.as_deref())?);
    }
    menu.build()
}

fn menu_bar(app: &AppHandle, bots: &[BotEntry]) -> tauri::Result<Menu<Wry>> {
    let ghost = SubmenuBuilder::new(app, "Ghost Bot")
        .about(None)
        .separator()
        .item(&item(app, "settings", "Settings…", Some("CmdOrCtrl+,"))?)
        .separator()
        .services()
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .quit()
        .build()?;
    let file = SubmenuBuilder::new(app, "File")
        .item(&item(app, "new-bot", "New Bot…", Some("CmdOrCtrl+N"))?)
        .item(&item(app, "quick-ask", "Ask Ghost Bot…", None)?)
        .item(&item(app, "search", "Search…", Some("CmdOrCtrl+K"))?)
        .separator()
        .close_window()
        .build()?;
    // The standard Edit items are what make copy, paste and undo work in the page's text fields.
    let edit = SubmenuBuilder::new(app, "Edit")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;
    let view = SubmenuBuilder::new(app, "View")
        .item(&item(app, "info-panel", "Toggle Info Panel", Some("CmdOrCtrl+I"))?)
        .separator()
        .fullscreen()
        .build()?;
    let window = SubmenuBuilder::new(app, "Window").minimize().maximize().build()?;
    MenuBuilder::new(app)
        .items(&[&ghost, &file, &edit, &view, &bots_submenu(app, bots)?, &window])
        .build()
}

fn tray_menu(app: &AppHandle, bots: &[BotEntry]) -> tauri::Result<Menu<Wry>> {
    let working = bots.iter().filter(|b| b.working).count();
    let summary = match working {
        0 => "No bot is working".to_string(),
        1 => "1 bot working".to_string(),
        n => format!("{n} bots working"),
    };
    let mut menu = MenuBuilder::new(app)
        .item(&MenuItemBuilder::new(summary).enabled(false).build(app)?)
        .separator();
    for bot in bots {
        let state = if bot.working { " — working" } else if bot.unread { " — new message" } else { "" };
        let mark = if bot.working { "● " } else if bot.unread { "◦ " } else { "" };
        menu = menu.item(&item(app, &format!("bot:{}", bot.profile), &format!("{mark}{}{state}", bot.name), None)?);
    }
    menu.separator()
        .item(&item(app, "quick-ask", "Ask Ghost Bot…", None)?)
        .item(&item(app, "open", "Open Ghost Bot", None)?)
        .item(&PredefinedMenuItem::quit(app, Some("Quit Ghost Bot"))?)
        .build()
}

fn update_tray(app: &AppHandle, bots: &[BotEntry]) -> tauri::Result<()> {
    let working = bots.iter().filter(|b| b.working).count();
    let title = (working > 0).then(|| working.to_string());
    let menu = tray_menu(app, bots)?;
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        tray.set_menu(Some(menu))?;
        tray.set_title(title.as_deref())?;
        return Ok(());
    }
    TrayIconBuilder::with_id(TRAY_ID)
        .icon(Image::from_bytes(TRAY_ICON)?)
        .icon_as_template(true) // drawn in the menu bar's own color, light or dark
        .tooltip("Ghost Bot")
        .menu(&menu)
        .title(title.as_deref().unwrap_or(""))
        .build(app)?;
    Ok(())
}

/// The menu bar at launch, before the page has said which bots there are.
pub fn install(app: &AppHandle) -> tauri::Result<()> {
    app.set_menu(menu_bar(app, &[])?)?;
    update_tray(app, &[])
}

/// A menu or menu-bar icon item was chosen: bring the window forward and tell the page what to do.
pub fn on_menu_event(app: &AppHandle, event: MenuEvent) {
    let Some(action) = event.id().as_ref().strip_prefix(MENU_PREFIX) else { return };
    // The floating Ask box opens over the app in front; the main window stays where it is.
    if action == "quick-ask" {
        crate::quick_ask::open(app, "");
        return;
    }
    crate::show_main(app);
    if action != "open" {
        let _ = app.emit("groove-menu", action.to_string());
    }
}

/// From the page: its bots (in roster order) and how many have unread messages.
pub fn update_mac_shell(app: AppHandle, bots: Vec<BotEntry>, unread: u32) -> Result<(), String> {
    let names: Vec<(String, String)> = bots.iter().map(|b| (b.profile.clone(), b.name.clone())).collect();
    // The Ask box keeps its own list, with pictures, so a new picture doesn't rebuild the menu bar.
    crate::quick_ask::set_bots(
        &app,
        bots.iter()
            .map(|b| crate::quick_ask::BotName {
                profile: b.profile.clone(),
                name: b.name.clone(),
                picture: b.picture.clone(),
                working: b.working,
            })
            .collect(),
    );
    let rebuild = MENU_BOTS.lock().map(|mut last| {
        let changed = *last != names;
        if changed {
            *last = names;
        }
        changed
    });
    if rebuild.unwrap_or(true) {
        app.set_menu(menu_bar(&app, &bots).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    }
    update_tray(&app, &bots).map_err(|e| e.to_string())?;
    if let Some(window) = app.get_webview_window("main") {
        let badge = (unread > 0).then_some(i64::from(unread));
        window.set_badge_count(badge).map_err(|e| e.to_string())?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------------------------- Liquid Glass

/// A CGRect for the Objective-C calls below (64-bit macOS: doubles).
#[repr(C)]
#[derive(Clone, Copy)]
pub(crate) struct Rect {
    pub(crate) x: f64,
    pub(crate) y: f64,
    pub(crate) width: f64,
    pub(crate) height: f64,
}

unsafe impl objc2::encode::Encode for Rect {
    const ENCODING: objc2::encode::Encoding = objc2::encode::Encoding::Struct(
        "CGRect",
        &[
            objc2::encode::Encoding::Struct("CGPoint", &[f64::ENCODING, f64::ENCODING]),
            objc2::encode::Encoding::Struct("CGSize", &[f64::ENCODING, f64::ENCODING]),
        ],
    );
}

const AUTORESIZE_WIDTH_AND_HEIGHT: usize = 2 | 16; // NSViewWidthSizable | NSViewHeightSizable
const BELOW_EVERYTHING: isize = -1; // NSWindowBelow, relative to no view
const SIDEBAR_MATERIAL: isize = 7; // NSVisualEffectMaterialSidebar
const BEHIND_WINDOW: isize = 0; // NSVisualEffectBlendingModeBehindWindow
const ALWAYS_ACTIVE: isize = 1; // NSVisualEffectStateActive
/// The glass's dark tint: near-black, and for the main window about half see-through.
const GLASS_TINT_WHITE: f64 = 0.04;
pub const MAIN_GLASS_TINT: f64 = 0.55;

/// Make `view` (and the glass it draws) look dark, whatever the Mac's own Light/Dark setting.
unsafe fn dark_appearance(view: *mut objc2::runtime::AnyObject) {
    use objc2::msg_send;
    use objc2::runtime::{AnyClass, AnyObject};
    let (Some(appearance_class), Some(string_class)) = (AnyClass::get(c"NSAppearance"), AnyClass::get(c"NSString")) else {
        return;
    };
    let name: *mut AnyObject = msg_send![string_class, stringWithUTF8String: c"NSAppearanceNameDarkAqua".as_ptr()];
    let dark: *mut AnyObject = msg_send![appearance_class, appearanceNamed: name];
    if !dark.is_null() {
        let _: () = msg_send![view, setAppearance: dark];
    }
}

/// Put macOS' glass behind the (transparent) page: Liquid Glass (NSGlassEffectView) on macOS 26 and later, the
/// classic translucent sidebar material before that. The page leaves its sidebar see-through and keeps the chat
/// solid (styles/desktop.css, `.tauri.mac`), so the window reads like Finder's or Notes'.
///
/// Always a dark shade: the glass is told to look dark whatever the Mac's own appearance, carries a dark tint, and
/// stays active when the window is not in front (macOS otherwise lightens or flattens it, so it looked different
/// from one moment to the next). `corner_radius` rounds it for a window without macOS' own corners (the Ask box);
/// `tint` is how dark it is (0 clear, 1 black): MAIN_GLASS_TINT for the main window, the Ask box uses less.
pub fn apply_glass(window: &tauri::WebviewWindow, corner_radius: f64, tint: f64) {
    use objc2::msg_send;
    use objc2::runtime::{AnyClass, AnyObject};

    let Ok(ns_window) = window.ns_window() else { return };
    unsafe {
        let ns_window = ns_window.cast::<AnyObject>();
        let content: *mut AnyObject = msg_send![ns_window, contentView];
        if content.is_null() {
            return;
        }
        let bounds: Rect = msg_send![content, bounds];
        let glass_class = AnyClass::get(c"NSGlassEffectView");
        let class = match glass_class.or_else(|| AnyClass::get(c"NSVisualEffectView")) {
            Some(class) => class,
            None => return,
        };
        let view: *mut AnyObject = msg_send![class, alloc];
        let view: *mut AnyObject = msg_send![view, initWithFrame: bounds];
        if view.is_null() {
            return;
        }
        let _: () = msg_send![view, setAutoresizingMask: AUTORESIZE_WIDTH_AND_HEIGHT];
        if glass_class.is_some() {
            let _: () = msg_send![view, setCornerRadius: corner_radius];
            if let Some(color_class) = AnyClass::get(c"NSColor") {
                let tint: *mut AnyObject = msg_send![color_class, colorWithWhite: GLASS_TINT_WHITE, alpha: tint];
                let _: () = msg_send![view, setTintColor: tint];
            }
        } else {
            let _: () = msg_send![view, setMaterial: SIDEBAR_MATERIAL];
            let _: () = msg_send![view, setBlendingMode: BEHIND_WINDOW];
            let _: () = msg_send![view, setState: ALWAYS_ACTIVE];
            if corner_radius > 0.0 {
                let _: () = msg_send![view, setWantsLayer: true];
                let layer: *mut AnyObject = msg_send![view, layer];
                if !layer.is_null() {
                    let _: () = msg_send![layer, setCornerRadius: corner_radius];
                    let _: () = msg_send![layer, setMasksToBounds: true];
                }
            }
        }
        dark_appearance(view);
        let none: *mut AnyObject = std::ptr::null_mut();
        let _: () = msg_send![content, addSubview: view, positioned: BELOW_EVERYTHING, relativeTo: none];
        // The content view keeps it; this function's own reference is dropped.
        let _: () = msg_send![view, release];
    }
}

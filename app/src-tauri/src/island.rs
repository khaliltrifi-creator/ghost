//! The island (Mac, KHA-71): a black pill around the notch at the top of the screen that shows when a bot needs you,
//! as OpenBot's does (looked at, not copied). It shows the bot and a chip ("Question", "Approval"); hovering or
//! clicking opens it to the ask itself, where you answer, allow or deny without opening Ghost Bot.
//!
//! The main window knows what waits (it holds the hub connection), so it sends the list here (`island_update`); the
//! island's page (Island.tsx, a window labelled `island` on the same page) draws it and sends answers back through
//! here to the main window (`groove-island-answer`, `groove-island-open`). "Later" hides the island until something
//! new waits.

use std::collections::HashSet;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

pub const WINDOW: &str = "island";
/// The closed pill: room for the bot's name left of the notch and the chip right of it.
const CLOSED_W: f64 = 420.0;
const CLOSED_H: f64 = 32.0;
const MAX_W: f64 = 620.0;
const MAX_H: f64 = 560.0;
const MAX_ITEMS: usize = 12;
const MAX_TEXT: usize = 2_000;

/// One thing a bot waits on, as the main window describes it (lib/island.ts).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct IslandItem {
    pub id: String,
    /// "question", "permission" or "action".
    pub kind: String,
    pub profile: String,
    pub chat_key: String,
    pub name: String,
    pub picture: String,
    pub title: String,
    #[serde(default)]
    pub detail: String,
    #[serde(default)]
    pub choices: Vec<IslandChoice>,
    /// Questions the bot wrote in its answer (lib/tasks.ts `questionsIn`).
    #[serde(default)]
    pub questions: Vec<IslandQuestion>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct IslandQuestion {
    pub text: String,
    #[serde(default)]
    pub choices: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct IslandChoice {
    pub key: String,
    pub label: String,
}

/// An answer given on the island, for the main window to send.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct IslandAnswer {
    pub id: String,
    pub kind: String,
    pub chat_key: String,
    pub value: String,
}

static ITEMS: Mutex<Vec<IslandItem>> = Mutex::new(Vec::new());
/// Asks put away with "Later": the island stays hidden until one not in here waits.
static LATER: Mutex<Option<HashSet<String>>> = Mutex::new(None);

fn clip(text: &str) -> String {
    text.chars().take(MAX_TEXT).collect()
}

fn window(app: &AppHandle) -> tauri::Result<tauri::WebviewWindow> {
    if let Some(window) = app.get_webview_window(WINDOW) {
        return Ok(window);
    }
    WebviewWindowBuilder::new(app, WINDOW, WebviewUrl::App("index.html".into()))
        .title("Ghost Bot island")
        .inner_size(CLOSED_W, CLOSED_H)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .accept_first_mouse(true)
        .focused(false)
        .visible(false)
        .build()
        .inspect(crate::quick_ask::platform::style_island)
}

/// Top centre of the screen with the menu bar, where the notch is.
fn place(window: &tauri::WebviewWindow, width: f64) {
    let Ok(Some(screen)) = window.primary_monitor() else { return };
    let scale = screen.scale_factor();
    let size = screen.size().to_logical::<f64>(scale);
    let origin = screen.position().to_logical::<f64>(scale);
    let _ = window.set_position(tauri::LogicalPosition::new(origin.x + (size.width - width) / 2.0, origin.y));
}

/// Whether anything waits that wasn't put away with Later.
fn worth_showing(items: &[IslandItem]) -> bool {
    let later = LATER.lock().ok().and_then(|l| l.clone()).unwrap_or_default();
    items.iter().any(|item| !later.contains(&item.id))
}

/// The main window's list of what waits: show the island, refresh it, or put it away.
#[tauri::command]
pub fn island_update(app: AppHandle, items: Vec<IslandItem>) {
    let items: Vec<IslandItem> = items
        .into_iter()
        .take(MAX_ITEMS)
        .map(|item| IslandItem {
            title: clip(&item.title),
            detail: clip(&item.detail),
            questions: item.questions.into_iter().take(MAX_ITEMS).collect(),
            ..item
        })
        .collect();
    if let Ok(mut later) = LATER.lock() {
        // Forget put-away asks that are answered, so the set doesn't grow.
        let ids: HashSet<&String> = items.iter().map(|item| &item.id).collect();
        if let Some(set) = later.as_mut() {
            set.retain(|id| ids.contains(id));
        }
    }
    if let Ok(mut stored) = ITEMS.lock() {
        *stored = items.clone();
    }
    let show = worth_showing(&items);
    if !show {
        if let Some(window) = app.get_webview_window(WINDOW) {
            let _ = window.hide();
        }
        return;
    }
    let Ok(window) = window(&app) else { return };
    let _ = app.emit_to(WINDOW, "island-items", &items);
    if !window.is_visible().unwrap_or(false) {
        let _ = window.set_size(tauri::LogicalSize::new(CLOSED_W, CLOSED_H));
        place(&window, CLOSED_W);
        let _ = window.show();
    }
    crate::quick_ask::platform::island_front(&window);
    watch_pointer(&app);
}

/// How often the shell looks where the pointer is while the island shows.
const POINTER_EVERY: std::time::Duration = std::time::Duration::from_millis(120);
static WATCHING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// A page in a window that isn't in front gets no mouse-over events, so the shell watches the pointer and tells the
/// island's page when it comes onto the pill or leaves it ("island-hover").
fn watch_pointer(app: &AppHandle) {
    use std::sync::atomic::Ordering;
    if WATCHING.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let mut over = false;
        loop {
            std::thread::sleep(POINTER_EVERY);
            let Some(window) = app.get_webview_window(WINDOW) else { continue };
            if !window.is_visible().unwrap_or(false) {
                over = false;
                continue;
            }
            let (Ok(top), Ok(size), Ok(scale)) = (window.outer_position(), window.outer_size(), window.scale_factor()) else { continue };
            let (top, size) = (top.to_logical::<f64>(scale), size.to_logical::<f64>(scale));
            let Some((x, y)) = crate::quick_ask::platform::mouse_location() else { continue };
            let now = x >= top.x && x <= top.x + size.width && y >= top.y && y <= top.y + size.height;
            // Said again on every look while the pointer is on it, so a page that missed the first word still opens.
            if now || over {
                let _ = app.emit_to(WINDOW, "island-hover", now);
            }
            over = now;
        }
    });
}

/// The island's page asks for what waits when it loads.
#[tauri::command]
pub fn island_items() -> Vec<IslandItem> {
    ITEMS.lock().map(|items| items.clone()).unwrap_or_default()
}

/// The page opened or closed: size the window to it, still centred on the notch.
#[tauri::command]
pub fn island_fit(app: AppHandle, width: f64, height: f64) {
    let Some(window) = app.get_webview_window(WINDOW) else { return };
    let width = if width.is_finite() { width.clamp(CLOSED_W, MAX_W) } else { CLOSED_W };
    let height = if height.is_finite() { height.clamp(CLOSED_H, MAX_H) } else { CLOSED_H };
    let _ = window.set_size(tauri::LogicalSize::new(width, height));
    place(&window, width);
    crate::quick_ask::platform::island_front(&window);
    if height > CLOSED_H {
        crate::quick_ask::platform::bring_forward(&window);
        crate::quick_ask::platform::island_front(&window);
    }
}

/// "Later": hide until a new ask comes.
#[tauri::command]
pub fn island_later(app: AppHandle) {
    let ids: HashSet<String> = ITEMS.lock().map(|items| items.iter().map(|item| item.id.clone()).collect()).unwrap_or_default();
    if let Ok(mut later) = LATER.lock() {
        later.get_or_insert_with(HashSet::new).extend(ids);
    }
    if let Some(window) = app.get_webview_window(WINDOW) {
        let _ = window.hide();
    }
}

/// An answer, an Allow or a Deny given on the island: the main window sends it.
#[tauri::command]
pub fn island_answer(app: AppHandle, answer: IslandAnswer) -> Result<(), String> {
    let known = ITEMS.lock().map(|items| items.iter().any(|item| item.id == answer.id)).unwrap_or(false);
    if !known {
        return Err("That ask is no longer waiting.".into());
    }
    if !crate::page_listens() {
        return Err("Ghost Bot isn't ready yet. Try again in a moment.".into());
    }
    let answer = IslandAnswer { value: clip(&answer.value), ..answer };
    app.emit_to("main", "groove-island-answer", answer).map_err(|e| e.to_string())
}

/// "Answer in Ghost Bot": open the app on that chat or thread.
#[tauri::command]
pub fn island_open(app: AppHandle, profile: String, chat_key: String) {
    crate::show_main(&app);
    let _ = app.emit_to("main", "groove-island-open", serde_json::json!({ "profile": profile, "chatKey": chat_key }));
}

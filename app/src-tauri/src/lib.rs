//! Ghost Bot desktop shell.
//!
//! The UI is bundled in the app. All bot work happens in the Ghost Hub (a local Python server
//! that attaches to Hermes), so the shell only: tells the UI where the hub is and its token,
//! starts the hub when it is not running, and hosts the window.

// Files handed over from outside the window: the Dock on a Mac, and the Ask box's files on both.
#[cfg(any(target_os = "macos", windows))]
mod mac_files;
#[cfg(target_os = "macos")]
mod island;
#[cfg(target_os = "macos")]
mod mac_hub;
#[cfg(target_os = "macos")]
mod mac_login;
#[cfg(target_os = "macos")]
mod mac_services;
#[cfg(target_os = "macos")]
mod mac_shell;
#[cfg(any(target_os = "macos", windows))]
mod quick_ask;
#[cfg(any(target_os = "macos", windows))]
mod quick_ask_extras;
#[cfg(target_os = "macos")]
mod selection_mac;
#[cfg(windows)]
mod selection_windows;

use std::net::{SocketAddr, TcpStream};
use std::path::PathBuf;
use std::time::Duration;

use serde::Serialize;
#[cfg(desktop)]
use tauri::Emitter;
use tauri::Manager;

const HUB_PORT: u16 = 7430;

/// The hub's port: 7430, or GROOVE_HUB_PORT as the hub itself reads it (the test copy runs one on 7431).
fn hub_port() -> u16 {
    std::env::var("GROOVE_HUB_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(HUB_PORT)
}

#[derive(Serialize)]
struct HubInfo {
    url: String,
    token: String,
}

fn state_dir() -> PathBuf {
    if let Ok(dir) = std::env::var("GROOVE_STATE_DIR") {
        return PathBuf::from(dir);
    }
    // Same places as the hub's config.py: %LOCALAPPDATA%\GrooveBot on Windows,
    // ~/Library/Application Support/GrooveBot on a Mac.
    if let Ok(base) = std::env::var("LOCALAPPDATA") {
        return PathBuf::from(base).join("GrooveBot");
    }
    let home = PathBuf::from(std::env::var("HOME").unwrap_or_default());
    if cfg!(target_os = "macos") {
        home.join("Library").join("Application Support").join("GrooveBot")
    } else {
        home.join(".local").join("share").join("GrooveBot")
    }
}

fn read_token() -> Option<String> {
    let raw = std::fs::read_to_string(state_dir().join("hub-state.json")).ok()?;
    let value: serde_json::Value = serde_json::from_str(&raw).ok()?;
    value.get("token")?.as_str().map(str::to_owned)
}

fn hub_up() -> bool {
    let addr: SocketAddr = ([127, 0, 0, 1], hub_port()).into();
    TcpStream::connect_timeout(&addr, Duration::from_millis(250)).is_ok()
}

/// Before starting a hub: a running hub can be slow to accept while it is busy, so look a few times
/// (about 3 s) and start one only if it never answers. The hub normally runs on its own (watchdog).
#[cfg(desktop)]
fn hub_running() -> bool {
    let addr: SocketAddr = ([127, 0, 0, 1], hub_port()).into();
    (0..3).any(|i| {
        if i > 0 {
            std::thread::sleep(Duration::from_millis(500));
        }
        TcpStream::connect_timeout(&addr, Duration::from_millis(500)).is_ok()
    })
}

/// Where the hub's Python package lives: an explicit override, the copy bundled with the app,
/// or the source checkout this binary was built from.
fn hub_dir(app: &tauri::AppHandle) -> Option<PathBuf> {
    if let Ok(dir) = std::env::var("GROOVE_HUB_DIR") {
        return Some(PathBuf::from(dir));
    }
    if let Ok(res) = app.path().resource_dir() {
        let bundled = res.join("hub");
        if bundled.join("groove_hub").is_dir() {
            return Some(bundled);
        }
    }
    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("..").join("hub");
    dev.join("groove_hub").is_dir().then_some(dev)
}

/// The Hermes install the hub runs on.
#[cfg(not(target_os = "macos"))]
fn hermes_home() -> Option<PathBuf> {
    std::env::var("HERMES_HOME")
        .map(PathBuf::from)
        .or_else(|_| std::env::var("LOCALAPPDATA").map(|d| PathBuf::from(d).join("hermes")))
        .or_else(|_| std::env::var("HOME").map(|d| PathBuf::from(d).join(".hermes")))
        .ok()
}

/// On a Mac: the launchd agent's install or an explicit HERMES_HOME, never a guessed ~/.hermes (mac_hub.rs).
#[cfg(target_os = "macos")]
fn hermes_home() -> Option<PathBuf> {
    mac_hub::hermes_home()
}

/// Hermes ships its own Python environment; the hub runs on it to reuse Hermes' client library.
fn hermes_python(home: &std::path::Path) -> Option<PathBuf> {
    let exe = if cfg!(windows) {
        home.join("hermes-agent").join("venv").join("Scripts").join("python.exe")
    } else {
        home.join("hermes-agent").join("venv").join("bin").join("python")
    };
    exe.is_file().then_some(exe)
}

#[cfg(desktop)]
fn start_hub(app: &tauri::AppHandle) -> Result<(), String> {
    if hub_running() {
        return Ok(());
    }
    // Prefer the watchdog's scheduled task: Windows starts the hub itself, outside this app and outside any
    // app package that started this app (a packaged parent sends the hub's new files to a private copy of
    // AppData). Without the task, start the hub directly as before.
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let ran = std::process::Command::new("schtasks")
            .args(["/run", "/tn", "Groove Hub watchdog"])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .creation_flags(0x0800_0000)
            .status();
        if matches!(ran, Ok(status) if status.success()) {
            return Ok(());
        }
    }
    // A Mac asks the hub's launchd agent the same way (mac_hub.rs); it knows the right Hermes install.
    #[cfg(target_os = "macos")]
    if mac_hub::start_with_launchd()? {
        return Ok(());
    }
    let dir = hub_dir(app).ok_or("hub files not found")?;
    #[cfg(target_os = "macos")]
    let home = hermes_home().ok_or(mac_hub::NOT_INSTALLED)?;
    #[cfg(not(target_os = "macos"))]
    let home = hermes_home().ok_or("Hermes Python environment not found")?;
    let python = hermes_python(&home).ok_or("Hermes Python environment not found")?;
    let mut cmd = std::process::Command::new(python);
    cmd.args(["-m", "groove_hub"])
        .current_dir(dir)
        .env("PYTHONIOENCODING", "utf-8")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    // The hub and this app must agree on the install (the hub reads HERMES_HOME, see config.py).
    #[cfg(target_os = "macos")]
    cmd.env("HERMES_HOME", &home);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        // Out of the app's job too, so the hub (and the phone's link to the PC) keeps running when this
        // window freezes and Windows closes it. If the job doesn't allow that, start it the old way.
        const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
        let base = CREATE_NO_WINDOW | DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP;
        cmd.creation_flags(base | CREATE_BREAKAWAY_FROM_JOB);
        if cmd.spawn().is_ok() {
            return Ok(());
        }
        cmd.creation_flags(base);
    }
    cmd.spawn().map(|_| ()).map_err(|e| e.to_string())
}

/// The UI asks this on launch. Waits briefly for a hub this shell just started.
#[tauri::command]
async fn hub_info(app: tauri::AppHandle) -> Result<HubInfo, String> {
    // A phone has no hub of its own: answer at once so the UI shows the pairing screen.
    #[cfg(mobile)]
    {
        let _ = &app;
        return Err("Pair this device with the Ghost Bot hub on your PC.".into());
    }
    #[cfg(desktop)]
    let started = start_hub(&app);
    let _ = &app;
    for _ in 0..160 {
        if hub_up() {
            if let Some(token) = read_token() {
                return Ok(HubInfo { url: format!("http://127.0.0.1:{}", hub_port()), token });
            }
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    // A Mac says why (service not installed, launchd refused); elsewhere the message is unchanged.
    #[cfg(target_os = "macos")]
    if let Err(why) = started {
        return Err(why);
    }
    #[cfg(all(desktop, not(target_os = "macos")))]
    let _ = started;
    Err("The Ghost Bot hub did not start. Is Hermes installed on this computer?".into())
}

/// A link a notification click handed over before the page could listen (a Mac launched by the click).
static PENDING_TARGET: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);
/// The page has asked for its launch target, so from now on it hears links as `groove-open` events.
static PAGE_ASKED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// `groovebot://open/<profile>` (or `chat/<profile>`): what a notification click asks the app to open.
fn target_from_args<I: IntoIterator<Item = String>>(args: I) -> Option<String> {
    args.into_iter().find_map(|arg| {
        let rest = arg
            .strip_prefix("groovebot://open/")
            .or_else(|| arg.strip_prefix("groovebot://chat/"))?;
        let profile: String = rest
            .trim_end_matches('/')
            .chars()
            .take_while(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
            .collect();
        (!profile.is_empty()).then_some(profile)
    })
}

/// The bot a notification click launched the app for, if any.
#[tauri::command]
fn launch_target() -> Option<String> {
    PAGE_ASKED.store(true, std::sync::atomic::Ordering::SeqCst);
    let pending = PENDING_TARGET.lock().ok().and_then(|mut slot| slot.take());
    pending.or_else(|| target_from_args(std::env::args()))
}

/// Bring the window forward (unhidden, unminimized, focused).
#[cfg(desktop)]
pub(crate) fn show_main(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// A reply typed into a Mac notification: `groovebot://reply/<profile>?text=...`.
#[derive(Serialize, Clone)]
pub(crate) struct NotificationReply {
    pub(crate) profile: String,
    pub(crate) text: String,
}

/// True once the page listens for the shell's events (it has asked for its launch target).
#[cfg(any(target_os = "macos", windows))]
pub(crate) fn page_listens() -> bool {
    PAGE_ASKED.load(std::sync::atomic::Ordering::SeqCst)
}

/// Hand a message to the page to send (a notification reply, or the Ask box): now, or once the page listens.
#[cfg(any(target_os = "macos", windows))]
pub(crate) fn deliver_reply(app: &tauri::AppHandle, reply: NotificationReply) {
    if page_listens() {
        let _ = app.emit("groove-reply", reply);
    } else if let Ok(mut list) = PENDING_REPLIES.lock() {
        list.push(reply);
    }
}

/// Replies that arrived before the page could listen (the app was launched by the reply).
static PENDING_REPLIES: std::sync::Mutex<Vec<NotificationReply>> = std::sync::Mutex::new(Vec::new());

fn reply_from_url(url: &tauri::Url) -> Option<NotificationReply> {
    if url.scheme() != "groovebot" || url.host_str() != Some("reply") {
        return None;
    }
    let profile = url.path().trim_matches('/').to_string();
    let valid = !profile.is_empty()
        && profile.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'));
    let text = url.query_pairs().find(|(k, _)| k == "text")?.1.trim().to_string();
    (valid && !text.is_empty()).then_some(NotificationReply { profile, text })
}

/// The page asks once it listens: replies that came in before then.
#[tauri::command]
fn pending_replies() -> Vec<NotificationReply> {
    PENDING_REPLIES.lock().map(|mut list| std::mem::take(&mut *list)).unwrap_or_default()
}

/// Approve or Deny pressed on a notification about a bot's waiting action:
/// `groovebot://approve/<id>?choice=once|deny`. The id is the hub's random handle for that one request.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub(crate) struct NotificationApproval {
    pub(crate) id: String,
    pub(crate) choice: String,
}

/// Answers that arrived before the page could listen (the app was launched by the button).
static PENDING_APPROVALS: std::sync::Mutex<Vec<NotificationApproval>> = std::sync::Mutex::new(Vec::new());

fn approval_from_link(link: &str) -> Option<NotificationApproval> {
    let url = tauri::Url::parse(link).ok()?;
    if url.scheme() != "groovebot" || url.host_str() != Some("approve") {
        return None;
    }
    let id = url.path().trim_matches('/').to_string();
    let valid = (8..=64).contains(&id.len()) && id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'));
    let choice = url.query_pairs().find(|(k, _)| k == "choice")?.1.to_string();
    (valid && matches!(choice.as_str(), "once" | "deny")).then_some(NotificationApproval { id, choice })
}

/// Hand an answer to the page, which sends it to the hub: now, or once the page listens.
#[cfg(desktop)]
fn deliver_approval(app: &tauri::AppHandle, approval: NotificationApproval) {
    if PAGE_ASKED.load(std::sync::atomic::Ordering::SeqCst) {
        let _ = app.emit("groove-approve", approval);
    } else if let Ok(mut list) = PENDING_APPROVALS.lock() {
        list.push(approval);
    }
}

/// The page asks once it listens: answers pressed before then.
#[tauri::command]
fn pending_approvals() -> Vec<NotificationApproval> {
    PENDING_APPROVALS.lock().map(|mut list| std::mem::take(&mut *list)).unwrap_or_default()
}

/// macOS hands `groovebot://` links (a notification click) to the running app as an Apple event.
#[cfg(target_os = "macos")]
fn open_links(app: &tauri::AppHandle, urls: &[tauri::Url]) {
    // Files dropped on the Dock icon or opened with Ghost Bot go to the open bot's message box.
    let files = mac_files::file_paths(urls);
    if !files.is_empty() {
        mac_files::hand_over(app, &files);
        return;
    }
    // Approve / Deny on a notification: answered from the background, the window stays where it is.
    let answers: Vec<NotificationApproval> = urls.iter().filter_map(|u| approval_from_link(u.as_str())).collect();
    if !answers.is_empty() {
        for answer in answers {
            deliver_approval(app, answer);
        }
        return;
    }
    // A reply is sent from the background, like replying in Messages: the window stays where it is.
    let replies: Vec<NotificationReply> = urls.iter().filter_map(reply_from_url).collect();
    if !replies.is_empty() {
        for reply in replies {
            deliver_reply(app, reply);
        }
        return;
    }
    let Some(profile) = target_from_args(urls.iter().map(|u| u.to_string())) else {
        show_main(app);
        return;
    };
    // Kept only until the page is up to ask for it; afterwards the event below is enough, and a kept link would
    // reopen an old bot when the page reloads.
    if !PAGE_ASKED.load(std::sync::atomic::Ordering::SeqCst) {
        if let Ok(mut slot) = PENDING_TARGET.lock() {
            *slot = Some(profile.clone());
        }
    }
    show_main(app);
    let _ = app.emit("groove-open", profile);
}

/// Windows opens `groovebot://` links (notification clicks) with this executable.
#[cfg(all(desktop, windows))]
fn register_protocol() {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let Ok(exe) = std::env::current_exe() else { return };
    let command = format!("\"{}\" \"%1\"", exe.display());
    let key = r"HKCU\Software\Classes\groovebot";
    let entries: [(&str, Option<&str>, &str); 3] = [
        (key, None, "URL:Ghost Bot"),
        (key, Some("URL Protocol"), ""),
        (r"HKCU\Software\Classes\groovebot\shell\open\command", None, command.as_str()),
    ];
    for (path, name, value) in entries {
        let mut cmd = std::process::Command::new("reg");
        cmd.args(["add", path]);
        match name {
            Some(n) => cmd.args(["/v", n]),
            None => cmd.arg("/ve"),
        };
        cmd.args(["/t", "REG_SZ", "/d", value, "/f"])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .creation_flags(CREATE_NO_WINDOW);
        let _ = cmd.status();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();
    #[cfg(desktop)]
    {
        // One window: a notification click while Ghost Bot runs focuses it and opens that bot.
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            // Approve / Deny on a Windows toast: answered without bringing the window forward.
            let answers: Vec<NotificationApproval> = argv.iter().filter_map(|a| approval_from_link(a)).collect();
            if !answers.is_empty() {
                for answer in answers {
                    deliver_approval(app, answer);
                }
                return;
            }
            show_main(app);
            if let Some(profile) = target_from_args(argv) {
                let _ = app.emit("groove-open", profile);
            }
        }));
    }
    builder = builder
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_opener::init());
    #[cfg(target_os = "ios")]
    {
        builder = builder.plugin(tauri_plugin_groove_native::init());
    }
    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    }
    builder
        .setup(|_app| {
            // Launched by a notification's Approve / Deny (Windows passes the link as an argument).
            if let Ok(mut list) = PENDING_APPROVALS.lock() {
                list.extend(std::env::args().filter_map(|a| approval_from_link(&a)));
            }
            #[cfg(all(desktop, windows))]
            {
                std::thread::spawn(register_protocol);
                quick_ask::install(_app.handle())?;
            }
            #[cfg(target_os = "macos")]
            {
                mac_shell::install(_app.handle())?;
                if let Some(window) = _app.get_webview_window("main") {
                    mac_shell::apply_glass(&window, 0.0, mac_shell::MAIN_GLASS_TINT); // the window's own corners round it
                }
                _app.on_menu_event(mac_shell::on_menu_event);
                quick_ask::install(_app.handle())?;
                mac_login::install(_app.handle())?;
                mac_login::hide_if_login_start(_app.handle());
                mac_services::install(_app.handle());
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            hub_info,
            desktop_updates_supported,
            launch_target,
            pending_replies,
            pending_approvals,
            update_mac_shell,
            #[cfg(any(target_os = "macos", windows))]
            quick_ask::quick_ask_bots,
            quick_ask::quick_ask_allow_selection,
            #[cfg(any(target_os = "macos", windows))]
            quick_ask::quick_ask_send,
            #[cfg(any(target_os = "macos", windows))]
            quick_ask::quick_ask_hide,
            #[cfg(any(target_os = "macos", windows))]
            quick_ask::quick_ask_fit,
            #[cfg(any(target_os = "macos", windows))]
            quick_ask::quick_ask_paste,
            #[cfg(any(target_os = "macos", windows))]
            quick_ask::quick_ask_open_chat,
            #[cfg(any(target_os = "macos", windows))]
            quick_ask_extras::quick_ask_capture,
            #[cfg(any(target_os = "macos", windows))]
            quick_ask_extras::quick_ask_copied,
            #[cfg(any(target_os = "macos", windows))]
            quick_ask::quick_ask_settings,
            #[cfg(any(target_os = "macos", windows))]
            quick_ask::set_quick_ask_settings,
            #[cfg(any(target_os = "macos", windows))]
            mac_files::pending_files,
            #[cfg(any(target_os = "macos", windows))]
            mac_files::read_dropped_file,
            #[cfg(target_os = "macos")]
            mac_login::mac_startup,
            #[cfg(target_os = "macos")]
            mac_login::set_open_at_login,
            #[cfg(target_os = "macos")]
            island::island_update,
            #[cfg(target_os = "macos")]
            island::island_items,
            #[cfg(target_os = "macos")]
            island::island_fit,
            #[cfg(target_os = "macos")]
            island::island_later,
            #[cfg(target_os = "macos")]
            island::island_answer,
            #[cfg(target_os = "macos")]
            island::island_open
        ])
        .build(tauri::generate_context!())
        .expect("error while running Ghost Bot")
        .run(|_app, _event| {
            #[cfg(target_os = "macos")]
            match _event {
                tauri::RunEvent::Opened { urls } => open_links(_app, &urls),
                // Like other Mac apps: the red button hides the window and Ghost Bot keeps running in the
                // Dock; clicking the Dock icon brings it back. Cmd+Q quits.
                tauri::RunEvent::WindowEvent { label, event: tauri::WindowEvent::CloseRequested { api, .. }, .. }
                    if label == "main" =>
                {
                    api.prevent_close();
                    if let Some(window) = _app.get_webview_window("main") {
                        let _ = window.hide();
                    }
                }
                // The Ask box goes away when you click elsewhere, unless that click starts dragging files to it.
                tauri::RunEvent::WindowEvent { label, event: tauri::WindowEvent::Focused(false), .. }
                    if label == quick_ask::WINDOW =>
                {
                    quick_ask::lost_focus(_app);
                }
                tauri::RunEvent::WindowEvent { label, event: tauri::WindowEvent::DragDrop(drag), .. }
                    if label == quick_ask::WINDOW =>
                {
                    quick_ask::dragged(_app, &drag);
                }
                tauri::RunEvent::Reopen { .. } => show_main(_app),
                _ => {}
            }
            #[cfg(windows)]
            match _event {
                // As on a Mac: a click elsewhere puts the Ask box away, unless it starts dragging files to it.
                tauri::RunEvent::WindowEvent { label, event: tauri::WindowEvent::Focused(false), .. }
                    if label == quick_ask::WINDOW =>
                {
                    quick_ask::lost_focus(_app);
                }
                tauri::RunEvent::WindowEvent { label, event: tauri::WindowEvent::DragDrop(drag), .. }
                    if label == quick_ask::WINDOW =>
                {
                    quick_ask::dragged(_app, &drag);
                }
                _ => {}
            }
        });
}

/// The Mac menu bar, Dock badge and menu-bar icon (mac_shell.rs); on Windows only the Ask box's bot list.
#[tauri::command]
fn update_mac_shell(
    app: tauri::AppHandle,
    bots: Vec<serde_json::Value>,
    unread: u32,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let bots = bots
            .into_iter()
            .map(serde_json::from_value)
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        return mac_shell::update_mac_shell(app, bots, unread);
    }
    #[cfg(windows)]
    {
        let _ = unread;
        let bots = bots
            .into_iter()
            .map(serde_json::from_value)
            .collect::<Result<Vec<quick_ask::BotName>, _>>()
            .map_err(|e| e.to_string())?;
        quick_ask::set_bots(&app, bots);
        Ok(())
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = (app, bots, unread);
        Ok(())
    }
}

#[tauri::command]
fn desktop_updates_supported() -> bool {
    cfg!(desktop)
}

#[cfg(test)]
mod approval_link_tests {
    use super::*;

    #[test]
    fn reads_approve_and_deny_links() {
        let ok = approval_from_link("groovebot://approve/abcDEF123_-xyz?choice=once");
        assert_eq!(ok, Some(NotificationApproval { id: "abcDEF123_-xyz".into(), choice: "once".into() }));
        let no = approval_from_link("groovebot://approve/abcDEF123_-xyz?choice=deny");
        assert_eq!(no.map(|a| a.choice), Some("deny".to_string()));
    }

    #[test]
    fn refuses_other_choices_ids_and_links() {
        assert_eq!(approval_from_link("groovebot://approve/abcDEF123?choice=always"), None);
        assert_eq!(approval_from_link("groovebot://approve/short?choice=once"), None);
        assert_eq!(approval_from_link("groovebot://approve/abc%2F..%2Fdef12?choice=once"), None);
        assert_eq!(approval_from_link("groovebot://reply/abcDEF123?choice=once"), None);
        assert_eq!(approval_from_link("https://approve/abcDEF123?choice=once"), None);
        assert_eq!(approval_from_link("groovebot://approve/abcDEF123"), None);
    }
}

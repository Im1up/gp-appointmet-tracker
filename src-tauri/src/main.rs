// The tracker as a Windows program: a window showing the site's own files, built into this
// program. All the work happens in app.js, so the app and the website stay the same.
#![windows_subsystem = "windows"]

mod ears;
mod replies;
mod voice;

use std::os::windows::process::CommandExt;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde_json::json;
use tauri::{AppHandle, Manager, PhysicalPosition, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use windows::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_HIDE, SW_SHOWNOACTIVATE};

// A small Live count window that stays on top of other programs. It runs the same files; app.js
// spots the "popout" label and shows just the counts. It must be async: on Windows, making a window
// from a plain (blocking) command can stall and leave it blank.
#[tauri::command]
async fn open_live_popout(app: AppHandle, admin: bool) -> Result<(), String> {
    // two kinds: numbers only for the triage doctor, and one with buttons for the admin team
    let (label, title, width, height) = if admin {
        ("popout-admin", "Live count (admin)", 236.0, 340.0)
    } else {
        ("popout", "Live count", 220.0, 268.0)
    };
    if let Some(window) = app.get_webview_window(label) {
        let _ = window.unminimize();
        return window.set_focus().map_err(|e| e.to_string());
    }
    WebviewWindowBuilder::new(&app, label, WebviewUrl::App("index.html".into()))
        .title(title)
        .inner_size(width, height)
        .min_inner_size(200.0, 180.0)
        .always_on_top(true)
        .use_https_scheme(true) // same address as the main window, so they share saved figures
        .build()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

// ---------- updating ----------
// Runs the new version's installer, sent here by app.js once it's downloaded and checked, then closes
// so it can replace this program. /P shows a progress bar with nothing to click, and /R opens the app
// again afterwards.
#[tauri::command]
async fn install_update(app: AppHandle, window: WebviewWindow, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(installer) = request.body() else {
        return Err("The update didn't arrive in one piece.".into());
    };
    if window.label() != "main" || !installer.starts_with(b"MZ") {
        return Err("That isn't an update.".into());
    }
    let file = std::env::temp_dir().join("AppointmentsTrackerUpdate.exe");
    std::fs::write(&file, installer).map_err(|e| e.to_string())?;
    let mut run = std::process::Command::new(&file);
    run.args(["/P", "/R", "/UPDATE"]);
    // update the copy that's running, if it was installed. NSIS wants this last and without quotes
    let here = std::env::current_exe().ok().and_then(|exe| exe.parent().map(|p| p.to_path_buf()));
    if let Some(folder) = here.filter(|folder| folder.join("uninstall.exe").exists()) {
        run.raw_arg(format!("/D={}", folder.display()));
    }
    run.spawn().map_err(|e| e.to_string())?;
    app.exit(0);
    Ok(())
}

// ---------- voice ----------
#[derive(Default)]
struct Voice {
    running: Mutex<Option<voice::Voice>>,
    shown: AtomicU64, // counts what the voice bar has shown, so an old timer can't hide newer words
}

// The bar in the corner that shows what was heard. It never takes the focus, so whoever's typing in
// another program isn't interrupted.
fn make_voice_bar(app: &AppHandle) -> tauri::Result<()> {
    if app.get_webview_window("voice").is_some() {
        return Ok(());
    }
    let (width, height) = (340.0, 64.0);
    let bar = WebviewWindowBuilder::new(app, "voice", WebviewUrl::App("index.html".into()))
        .title("Tracker voice")
        .inner_size(width, height)
        .decorations(false)
        .resizable(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .focusable(false)
        .focused(false)
        .visible(false)
        .use_https_scheme(true)
        .build()?;
    if let Some(screen) = bar.primary_monitor()? {
        let (area, scale) = (screen.work_area(), screen.scale_factor());
        let gap = 12.0;
        bar.set_position(PhysicalPosition::new(
            area.position.x + area.size.width as i32 - ((width + gap) * scale) as i32,
            area.position.y + area.size.height as i32 - ((height + gap) * scale) as i32,
        ))?;
    }
    Ok(())
}

// Tauri's own show() can bring a window to the front and take the focus with it, so this asks Windows
// directly to show it without that. Hiding has to match, as Tauri doesn't know it was shown.
fn set_bar_visible(bar: &WebviewWindow, visible: bool) {
    if let Ok(handle) = bar.hwnd() {
        unsafe {
            let _ = ShowWindow(handle, if visible { SW_SHOWNOACTIVATE } else { SW_HIDE });
        }
    }
}

fn show_voice_bar(app: &AppHandle, text: &str, tone: &str, seconds: u64) {
    let Some(bar) = app.get_webview_window("voice") else { return };
    let _ = bar.eval(format!("window.trackerVoiceBar && trackerVoiceBar({}, {})", json!(text), json!(tone)));
    set_bar_visible(&bar, true);
    let turn = app.state::<Voice>().shown.fetch_add(1, Ordering::SeqCst) + 1;
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(seconds));
        if app.state::<Voice>().shown.load(Ordering::SeqCst) == turn {
            if let Some(bar) = app.get_webview_window("voice") {
                set_bar_visible(&bar, false);
            }
        }
    });
}

// Voice needs one big file, the speech model, which is fetched the first time it's turned on rather
// than being in the installer (Cloudflare won't host a file that size, and most updates don't change
// it). app.js downloads and checks it; it's kept in this user's own app data.
fn model_file(app: &AppHandle, name: &str) -> Result<std::path::PathBuf, String> {
    if name.is_empty() || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("That isn't a voice file.".into());
    }
    let folder = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("voice");
    Ok(folder.join(format!("{name}.bin")))
}

#[tauri::command]
async fn voice_model_ready(app: AppHandle, model: String, size: u64) -> Result<bool, String> {
    Ok(std::fs::metadata(model_file(&app, &model)?).is_ok_and(|file| file.len() == size))
}

#[tauri::command]
async fn voice_model_save(app: AppHandle, window: WebviewWindow, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let name = request.headers().get("model").and_then(|name| name.to_str().ok()).unwrap_or_default();
    let file = model_file(&app, name)?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("The voice files didn't arrive in one piece.".into());
    };
    if window.label() != "main" {
        return Err("Turn Voice on in the main window.".into());
    }
    let folder = file.parent().ok_or("There's nowhere to keep the voice files.")?;
    std::fs::create_dir_all(folder).map_err(|e| e.to_string())?;
    for old in std::fs::read_dir(folder).into_iter().flatten().flatten() {
        let _ = std::fs::remove_file(old.path()); // an earlier model
    }
    // under another name until it's all there, so half a file is never used
    let part = file.with_extension("part");
    std::fs::write(&part, bytes).and_then(|_| std::fs::rename(&part, &file)).map_err(|e| e.to_string())
}

// the microphone buttons: the same as pressing the shortcut
#[tauri::command]
async fn voice_listen(state: State<'_, Voice>) -> Result<(), String> {
    let running = state.running.lock().unwrap();
    running.as_ref().map(|voice| voice.listen()).ok_or_else(|| "Voice is off. Turn it on in the main window first.".into())
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
async fn voice_start(app: AppHandle, state: State<'_, Voice>, model: String, hands_free: bool, hotkey: String, sounds: bool, speaker: String, rate: i32) -> Result<(), String> {
    let old = state.running.lock().unwrap().take();
    if let Some(old) = old {
        old.stop(); // waits, so the shortcut is free again
    }
    make_voice_bar(&app).map_err(|e| e.to_string())?;
    let settings = voice::Settings { model: model_file(&app, &model)?, hands_free, hotkey, sounds, speaker, rate, input: voice::Input::Microphone };
    let handle = app.clone();
    let started = voice::start(settings, move |event| {
        // app.js decides what to do about everything except the "I'm listening" cue, which shouldn't wait
        let event = match event {
            voice::Event::Listening => {
                show_voice_bar(&handle, "Listening…", "listening", 12);
                return;
            }
            voice::Event::Thinking => {
                show_voice_bar(&handle, "Working it out…", "listening", 9);
                return;
            }
            voice::Event::Heard { words, hands_free } => json!({ "type": "heard", "words": words, "handsFree": hands_free }),
            voice::Event::Unclear => json!({ "type": "unclear" }),
            voice::Event::Trouble(message) => json!({ "type": "trouble", "message": message }),
            voice::Event::Ended => return,
        };
        if let Some(main) = handle.get_webview_window("main") {
            let _ = main.eval(format!("window.trackerVoiceEvent && trackerVoiceEvent({event})"));
        }
    })?;
    *state.running.lock().unwrap() = Some(started);
    Ok(())
}

// the voices replies can be read in, best first, as [id, name]
#[tauri::command]
async fn voice_speakers() -> Vec<(String, String)> {
    let recorded = (voice::RECORDED.to_string(), "Natural voice".to_string());
    std::iter::once(recorded).chain(voice::voices().into_iter().map(|s| (s.id, s.name))).collect()
}

#[tauri::command]
async fn voice_stop(app: AppHandle, state: State<'_, Voice>) -> Result<(), String> {
    let old = state.running.lock().unwrap().take();
    if let Some(old) = old {
        old.stop();
    }
    if let Some(bar) = app.get_webview_window("voice") {
        let _ = bar.destroy();
    }
    Ok(())
}

// shows a reply in the bar and, if there are words to say, reads them out
#[tauri::command]
async fn voice_reply(app: AppHandle, state: State<'_, Voice>, show: String, say: Option<String>, tone: String, ask: Option<bool>) -> Result<(), String> {
    show_voice_bar(&app, &show, &tone, 6);
    if let Some(voice) = state.running.lock().unwrap().as_ref() {
        if let Some(words) = say {
            voice.say(words);
        }
        if ask == Some(true) {
            voice.ask();
        }
    }
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .manage(Voice::default())
        .invoke_handler(tauri::generate_handler![open_live_popout, install_update, voice_model_ready, voice_model_save, voice_listen, voice_start, voice_stop, voice_speakers, voice_reply])
        // closing the main window closes the pop-out too, so it can't be left showing stale counts
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let WindowEvent::CloseRequested { .. } = event {
                    window.app_handle().exit(0);
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("couldn't start Appointments Tracker");
}

use base64::Engine as _;
use std::path::PathBuf;
use tauri_plugin_dialog::DialogExt;

/// 启动参数里携带的 .excalidraw / .json 路径（双击或用命令行带文件启动时）
struct StartupFile(std::sync::Mutex<Option<PathBuf>>);

fn startup_file_from_args() -> Option<PathBuf> {
  std::env::args().skip(1).map(PathBuf::from).find(|path| {
    path.is_file()
      && path
        .extension()
        .map(|ext| {
          let ext = ext.to_string_lossy().to_ascii_lowercase();
          ext == "excalidraw" || ext == "json"
        })
        .unwrap_or(false)
  })
}

/// 把前端传来的二进制内容（base64）另存为本地文件，返回用户最终选定的路径
#[tauri::command]
async fn save_binary_file(
  app: tauri::AppHandle,
  filename: String,
  contents: String,
) -> Result<Option<String>, String> {
  let bytes = base64::engine::general_purpose::STANDARD
    .decode(contents.as_bytes())
    .map_err(|err| format!("内容解码失败：{err}"))?;

  let mut builder = app.dialog().file().set_file_name(&filename);
  let ext = PathBuf::from(&filename)
    .extension()
    .map(|ext| ext.to_string_lossy().to_ascii_lowercase());
  match ext.as_deref() {
    Some("png") => builder = builder.add_filter("PNG 图片", &["png"]),
    Some("svg") => builder = builder.add_filter("SVG 矢量图", &["svg"]),
    Some("excalidraw") => builder = builder.add_filter("Paperboard 画布", &["excalidraw"]),
    Some("json") => builder = builder.add_filter("JSON 文件", &["json"]),
    _ => {}
  }

  let picked = tauri::async_runtime::spawn_blocking(move || builder.blocking_save_file())
    .await
    .map_err(|err| format!("保存对话框失败：{err}"))?;

  let Some(target) = picked else {
    return Ok(None);
  };
  let path = target.into_path().map_err(|err| format!("路径无效：{err}"))?;
  std::fs::write(&path, bytes).map_err(|err| format!("写入失败：{err}"))?;
  Ok(Some(path.to_string_lossy().to_string()))
}

/// 前端挂载后取一次：命令行带进来的画布文件内容（取完即清空）
#[tauri::command]
fn take_startup_document(
  state: tauri::State<'_, StartupFile>,
) -> Result<Option<serde_json::Value>, String> {
  let path = {
    let mut slot = state.0.lock().map_err(|_| "启动状态读取失败".to_string())?;
    slot.take()
  };
  let Some(path) = path else {
    return Ok(None);
  };
  let text = std::fs::read_to_string(&path).map_err(|err| format!("读取失败：{err}"))?;
  serde_json::from_str(&text)
    .map(Some)
    .map_err(|err| format!("文件解析失败：{err}"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .plugin(tauri_plugin_dialog::init())
    .manage(StartupFile(std::sync::Mutex::new(startup_file_from_args())))
    .invoke_handler(tauri::generate_handler![
      save_binary_file,
      take_startup_document
    ])
    .setup(|app| {
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      // 运行时显式设置窗口图标：任务栏/Alt+Tab 用窗口图标，
      // 这样即便系统还缓存着旧的 exe 图标，窗口也会立刻显示新图标。
      #[cfg(desktop)]
      {
        use tauri::Manager;
        if let Some(win) = app.get_webview_window("main") {
          if let Ok(icon) = tauri::image::Image::from_bytes(include_bytes!("../icons/128x128@2x.png")) {
            let _ = win.set_icon(icon);
          }
        }
      }
      Ok(())
    })
    .run(tauri::generate_context!())
    .expect("error while building tauri application");
}

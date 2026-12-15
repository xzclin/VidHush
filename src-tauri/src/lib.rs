mod thumbnail;
mod video_browser;
mod vault_recovery;
mod scan_command;
mod file_transfer;
use file_transfer::{free_path, move_file};

mod crypto;
use crypto::{
    CHUNK, HEADER_LEN, MAGIC, decrypt_file, decrypt_file_with_progress, decrypt_into, encrypt_move,
};
use pbkdf2::pbkdf2_hmac;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State};

/// 私密后缀：`movie.mp4` -> `movie.mp4.vhush`
pub const VAULT_EXT: &str = "vhush";
const PBKDF2_ROUNDS: u32 = 120_000;

const MAX_SCAN_DEPTH: usize = 4;
const MAX_ENTRIES: usize = 4000;

// ---------------------------------------------------------------- 数据结构

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct ItemMeta {
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub added_at: u64,
    #[serde(default)]
    pub origin_dir: String,
    #[serde(default)]
    pub original_name: String,
    #[serde(default)]
    pub encrypted: bool,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Category {
    pub id: String,
    pub name: String,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    #[serde(default)]
    pub mode: String,   // rename | aes
    #[serde(default)]
    pub player: String, // builtin | system
    #[serde(default)]
    pub vault_dir: String,
    #[serde(default)]
    pub salt: String,       // hex, 密码派生用
    #[serde(default)]
    pub key_hash: String,   // hex，校验密码
    #[serde(default)]
    pub player_pkg: String, // 用户选定的系统播放器包名
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            mode: "rename".into(),
            player: "builtin".into(),
            vault_dir: String::new(),
            salt: String::new(),
            key_hash: String::new(),
            player_pkg: String::new(),
        }
    }
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Data {
    #[serde(default)]
    pub roots: Vec<String>,
    #[serde(default)]
    pub categories: Vec<Category>,
    #[serde(default)]
    pub items: HashMap<String, ItemMeta>,
    #[serde(default)]
    pub settings: Settings,
}

impl Default for Data {
    fn default() -> Self {
        Data {
            roots: default_roots(),
            categories: vec![Category {
                id: "default".into(),
                name: "私密".into(),
            }],
            items: HashMap::new(),
            settings: Settings::default(),
        }
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PublicSettings {
    pub mode: String,
    pub player: String,
    pub vault_dir: String,
    pub player_pkg: String,
    pub has_password: bool,
    pub locked: bool,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub path: String,
    pub name: String,
    pub ext: String,
    pub size: u64,
    pub modified: u64,
    pub category: String,
    pub added_at: u64,
    pub encrypted: bool,
    pub origin_dir: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct RootInfo {
    pub path: String,
    pub exists: bool,
    pub readable: bool,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Volume {
    pub path: String,
    pub label: String,
    pub removable: bool,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct StorageInfo {
    pub vault_bytes: u64,
    pub vault_count: usize,
    pub cache_bytes: u64,
    pub thumbnail_bytes: u64,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub roots: Vec<String>,
    pub categories: Vec<Category>,
    pub entries: Vec<Entry>,
    pub platform: String,
    pub settings: PublicSettings,
}

pub struct AppState {
    pub dir: PathBuf,
    pub cache: PathBuf,
    pub(crate) covers: thumbnail::Covers,
    pub data: Mutex<Data>,
    pub key: Mutex<Option<[u8; 32]>>,
}

// ---------------------------------------------------------------- 工具

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn hex(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        s.push_str(&format!("{:02x}", b));
    }
    s
}

fn unhex(s: &str) -> Option<Vec<u8>> {
    if s.len() % 2 != 0 {
        return None;
    }
    let mut out = Vec::with_capacity(s.len() / 2);
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let hi = (bytes[i] as char).to_digit(16)?;
        let lo = (bytes[i + 1] as char).to_digit(16)?;
        out.push((hi * 16 + lo) as u8);
        i += 2;
    }
    Some(out)
}

/// 配置与索引放到手机存储的隐藏目录，卸载重装后还能读回来
pub const STORE_DIR: &str = ".vidhush";

fn external_base() -> String {
    let mut base = std::env::var("EXTERNAL_STORAGE").unwrap_or_default();
    if base.trim().is_empty() {
        base = "/storage/emulated/0".into();
    }
    base.trim_end_matches('/').to_string()
}

fn store_dir() -> PathBuf {
    PathBuf::from(format!("{}/{}", external_base(), STORE_DIR))
}

fn default_roots() -> Vec<String> {
    let mut base = std::env::var("EXTERNAL_STORAGE").unwrap_or_default();
    if base.trim().is_empty() {
        base = "/storage/emulated/0".into();
    }
    let base = base.trim_end_matches('/').to_string();
    let mut roots = Vec::new();
    for c in ["Movies", "DCIM/Camera", "Download", "Pictures"] {
        let p = format!("{}/{}", base, c);
        if Path::new(&p).is_dir() {
            roots.push(p);
        }
    }
    if roots.is_empty() {
        roots.push(base);
    }
    roots
}

fn load_data(dir: &Path) -> Data {
    let file = dir.join("vidhush.json");
    if let Ok(text) = fs::read_to_string(&file) {
        if let Ok(data) = serde_json::from_str::<Data>(&text) {
            return data;
        }
    }
    Data::default()
}

fn save_data(dir: &Path, data: &Data) -> Result<(), String> {
    let file = dir.join("vidhush.json");
    let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|e| format!("创建索引失败: {e}"))?;
    {
        let mut writer = BufWriter::new(tmp.as_file_mut());
        serde_json::to_writer(&mut writer, data).map_err(|e| format!("写入索引失败: {e}"))?;
        writer.flush().map_err(|e| format!("写入索引失败: {e}"))?;
    }
    tmp.persist(&file).map(|_| ()).map_err(|e| format!("替换索引失败: {e}"))
}

fn is_vault_name(name: &str) -> bool {
    name.to_ascii_lowercase().ends_with(&format!(".{}", VAULT_EXT))
}

fn strip_vault(name: &str) -> Option<&str> {
    if is_vault_name(name) && name.len() > VAULT_EXT.len() + 1 {
        Some(&name[..name.len() - VAULT_EXT.len() - 1])
    } else {
        None
    }
}

fn ext_of(name: &str) -> String {
    match Path::new(name).extension() {
        Some(e) => e.to_string_lossy().to_ascii_lowercase(),
        None => String::new(),
    }
}

fn walk(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    if depth > MAX_SCAN_DEPTH || out.len() >= MAX_ENTRIES {
        return;
    }
    let rd = match fs::read_dir(dir) {
        Ok(rd) => rd,
        Err(_) => return,
    };
    for item in rd.flatten() {
        if out.len() >= MAX_ENTRIES {
            return;
        }
        let name = item.file_name().to_string_lossy().to_string();
        if name.starts_with('.') || name.starts_with("vidhush-") {
            continue;
        }
        let ft = match item.file_type() {
            Ok(t) => t,
            Err(_) => continue,
        };
        if ft.is_dir() {
            walk(&item.path(), depth + 1, out);
        } else if ft.is_file() {
            out.push(item.path());
        }
    }
}

fn collect_files(dirs: &[String]) -> Vec<PathBuf> {
    let mut out = Vec::new();
    for d in dirs {
        let p = Path::new(d);
        if p.is_dir() {
            walk(p, 0, &mut out);
        }
    }
    out
}

fn to_entry(path: &Path, meta: &ItemMeta) -> Option<Entry> {
    let file_name = path.file_name()?.to_string_lossy().to_string();
    let shown = strip_vault(&file_name)?.to_string();
    let md = fs::metadata(path).ok();
    let size = md.as_ref().map(|m| m.len()).unwrap_or(0);
    let modified = md
        .as_ref()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    Some(Entry {
        path: path.to_string_lossy().to_string(),
        name: shown.clone(),
        ext: ext_of(&shown),
        size,
        modified,
        category: if meta.category.is_empty() {
            "default".into()
        } else {
            meta.category.clone()
        },
        added_at: if meta.added_at == 0 {
            modified
        } else {
            meta.added_at
        },
        encrypted: meta.encrypted,
        origin_dir: meta.origin_dir.clone(),
    })
}

fn scan_vault(data: &Data) -> Vec<Entry> {
    let mut entries: Vec<Entry> = Vec::new();
    let mut seen = HashSet::new();

    // 1) 索引里登记过的（卸载重装后靠这个恢复）
    for (path, meta) in data.items.iter() {
        let p = PathBuf::from(path);
        if !p.is_file() {
            continue;
        }
        if let Some(e) = to_entry(&p, meta) {
            seen.insert(path.clone());
            entries.push(e);
        }
    }

    // 2) 私密目录里没有登记的文件，兜底显示出来
    if !data.settings.vault_dir.trim().is_empty() {
        let mut files = Vec::new();
        walk(Path::new(&data.settings.vault_dir), 0, &mut files);
        for p in files {
            let key = p.to_string_lossy().to_string();
            if seen.contains(&key) {
                continue;
            }
            let name = match p.file_name() {
                Some(n) => n.to_string_lossy().to_string(),
                None => continue,
            };
            if !is_vault_name(&name) {
                continue;
            }
            let meta = ItemMeta {
                category: "default".into(),
                added_at: 0,
                origin_dir: p
                    .parent()
                    .map(|x| x.to_string_lossy().to_string())
                    .unwrap_or_default(),
                original_name: strip_vault(&name).unwrap_or("").to_string(),
                encrypted: false,
            };
            if let Some(e) = to_entry(&p, &meta) {
                entries.push(e);
            }
        }
    }

    entries.sort_by(|a, b| b.added_at.cmp(&a.added_at).then_with(|| a.name.cmp(&b.name)));
    entries
}

fn take(state: &AppState) -> std::sync::MutexGuard<'_, Data> {
    state.data.lock().unwrap_or_else(|e| e.into_inner())
}

fn take_key(state: &AppState) -> std::sync::MutexGuard<'_, Option<[u8; 32]>> {
    state.key.lock().unwrap_or_else(|e| e.into_inner())
}

// ---------------------------------------------------------------- 加密

fn derive_key(password: &str, salt: &[u8]) -> [u8; 32] {
    let mut key = [0u8; 32];
    pbkdf2_hmac::<Sha256>(password.as_bytes(), salt, PBKDF2_ROUNDS, &mut key);
    key
}

fn is_encrypted_file(path: &Path) -> bool {
    let mut buf = [0u8; 8];
    match File::open(path) {
        Ok(mut f) => f.read_exact(&mut buf).is_ok() && &buf == MAGIC,
        Err(_) => false,
    }
}

// ---------------------------------------------------------------- 命令

#[tauri::command]
fn bootstrap(state: State<'_, AppState>) -> Result<Snapshot, String> {
    let mut data = take(&state);
    if data.categories.is_empty() {
        data.categories.push(Category {
            id: "default".into(),
            name: "私密".into(),
        });
        let _ = save_data(&state.dir, &data);
    }
    let data = { let snapshot = data.clone(); drop(data); snapshot };
    let mode = if data.settings.mode.is_empty() {
        "rename".to_string()
    } else {
        data.settings.mode.clone()
    };
    let player = if data.settings.player.is_empty() {
        "builtin".to_string()
    } else {
        data.settings.player.clone()
    };
    let locked = (mode == "aes" || !data.settings.key_hash.is_empty()) && take_key(&state).is_none();
    let settings = PublicSettings {
        mode,
        player,
        vault_dir: data.settings.vault_dir.clone(),
        player_pkg: data.settings.player_pkg.clone(),
        has_password: !data.settings.key_hash.is_empty(),
        locked,
    };
    Ok(Snapshot {
        roots: data.roots.clone(),
        categories: data.categories.clone(),
        entries: scan_vault(&data),
        platform: std::env::consts::OS.to_string(),
        settings,
    })
}

#[cfg(target_os = "android")]
struct NativePicker(tauri::plugin::PluginHandle<tauri::Wry>);

fn mounted_volumes(_app: &AppHandle) -> Vec<Volume> {
    #[cfg(target_os = "android")]
    {
        #[derive(Deserialize)]
        struct Volumes { items: Vec<Volume> }
        if let Ok(Volumes { items }) = _app.state::<NativePicker>().0.run_mobile_plugin("storageVolumes", serde_json::json!({})) {
            if !items.is_empty() { return items; }
        }
    }
    let mut out: Vec<Volume> = Vec::new();
    out.push(Volume {
        path: external_base(),
        label: "内部存储".into(),
        removable: false,
    });
    if let Ok(rd) = fs::read_dir("/storage") {
        for item in rd.flatten() {
            let name = item.file_name().to_string_lossy().to_string();
            if name == "emulated" || name == "self" || name.starts_with('.') {
                continue;
            }
            let p = item.path();
            if p.is_dir() {
                out.push(Volume {
                    path: p.to_string_lossy().to_string(),
                    label: format!("外部存储 ({})", name),
                    removable: true,
                });
            }
        }
    }
    // Some OEMs allow opening /storage/UUID directly, but not enumerating /storage.
    if let Ok(mounts) = fs::read_to_string("/proc/self/mountinfo") {
        for path in mounts.lines().filter_map(|line| line.split_whitespace().nth(4)) {
            let Some(name) = path.strip_prefix("/storage/") else { continue };
            if name.is_empty() || name.contains('/') || name.starts_with('.') || matches!(name, "emulated" | "self") { continue; }
            if Path::new(path).is_dir() && !out.iter().any(|v| v.path == path) {
                out.push(Volume { path: path.into(), label: format!("外部存储 ({name})"), removable: true });
            }
        }
    }
    out
}

#[tauri::command]
async fn list_volumes(app: AppHandle) -> Result<Vec<Volume>, String> {
    tauri::async_runtime::spawn_blocking(move || mounted_volumes(&app)).await.map_err(|e| format!("读取存储卷失败: {e}"))
}

fn volume_roots(app: &AppHandle) -> Vec<PathBuf> {
    mounted_volumes(app).into_iter().map(|v| PathBuf::from(v.path)).collect()
}

#[tauri::command]
async fn browse_videos(app: AppHandle, path: String) -> Result<Vec<video_browser::BrowserEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || video_browser::list(Path::new(&path), &volume_roots(&app)))
        .await.map_err(|e| format!("读取目录失败: {e}"))?
}

#[tauri::command]
fn check_access(state: State<'_, AppState>) -> Vec<RootInfo> {
    let dir = state.dir.clone();
    let probe = dir.join(".probe");
    let readable = fs::write(&probe, b"1").is_ok();
    let _ = fs::remove_file(&probe);
    vec![RootInfo {
        path: dir.to_string_lossy().to_string(),
        exists: dir.is_dir(),
        readable,
    }]
}

#[tauri::command]
fn setup_password(state: State<'_, AppState>, password: String) -> Result<(), String> {
    let _operation = file_operation()?;
    if password.len() < 4 {
        return Err("密码至少 4 位".into());
    }
    let mut salt = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut salt);
    let key = derive_key(&password, &salt);
    let mut data = take(&state);
    data.settings.salt = hex(&salt);
    data.settings.key_hash = hex(&key);
    data.settings.mode = "aes".into();
    save_data(&state.dir, &data)?;
    *take_key(&state) = Some(key);
    Ok(())
}

#[tauri::command]
fn unlock(state: State<'_, AppState>, password: String) -> Result<bool, String> {
    let data = take(&state);
    let salt = match unhex(&data.settings.salt) {
        Some(s) => s,
        None => return Err("还没有设置密码".into()),
    };
    let key = derive_key(&password, &salt);
    if hex(&key) != data.settings.key_hash {
        return Ok(false);
    }
    *take_key(&state) = Some(key);
    Ok(true)
}

/// 当前已解锁时导出主密钥（给生物识别加密保存用）
#[tauri::command]
fn export_key(state: State<'_, AppState>) -> Result<String, String> {
    let key = *take_key(&state);
    match key {
        Some(k) => Ok(hex(&k)),
        None => Err("请先用密码解锁".into()),
    }
}

/// 用生物识别拿回来的主密钥解锁
#[tauri::command]
fn unlock_with_key(state: State<'_, AppState>, key_hex: String) -> Result<bool, String> {
    let bytes = unhex(&key_hex).ok_or_else(|| "密钥格式错误".to_string())?;
    if bytes.len() != 32 {
        return Err("密钥长度错误".into());
    }
    let mut key = [0u8; 32];
    key.copy_from_slice(&bytes);
    let data = take(&state);
    if data.settings.key_hash.is_empty() || hex(&key) != data.settings.key_hash {
        return Ok(false);
    }
    drop(data);
    *take_key(&state) = Some(key);
    Ok(true)
}

#[tauri::command]
fn lock(state: State<'_, AppState>) -> Result<(), String> {
    state.covers.invalidate();
    *take_key(&state) = None;
    Ok(())
}

#[tauri::command]
fn update_settings(
    state: State<'_, AppState>,
    mode: Option<String>,
    player: Option<String>,
    vault_dir: Option<String>,
    player_pkg: Option<String>,
) -> Result<(), String> {
    let mut data = take(&state);
    if let Some(m) = mode {
        if m != "rename" && m != "aes" {
            return Err("不支持的加密方式".into());
        }
        if m == "aes" && data.settings.key_hash.is_empty() {
            return Err("请先设置密码".into());
        }
        data.settings.mode = m;
    }
    if let Some(p) = player {
        if p != "builtin" && p != "system" {
            return Err("不支持的播放器".into());
        }
        data.settings.player = p;
    }
    if let Some(v) = vault_dir {
        let t = v.trim().trim_end_matches('/').to_string();
        if !t.is_empty() && !Path::new(&t).is_dir() {
            return Err(format!("目录不存在: {}", t));
        }
        data.settings.vault_dir = t;
    }
    if let Some(p) = player_pkg {
        data.settings.player_pkg = p.trim().to_string();
    }
    save_data(&state.dir, &data)
}

// Disk mutations used to be serialized by the index mutex. Keep serialization without
// blocking progress, lock-screen changes or reads of the index while gigabytes are moved.
static FILE_OPERATION: Mutex<()> = Mutex::new(());
fn file_operation() -> Result<std::sync::MutexGuard<'static, ()>, String> {
    match FILE_OPERATION.try_lock() {
        Ok(g) => Ok(g),
        Err(std::sync::TryLockError::Poisoned(e)) => Ok(e.into_inner()),
        Err(std::sync::TryLockError::WouldBlock) => Err("已有文件操作进行中，请稍后重试".into()),
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct HideProgress<'a> {
    job_id: &'a str,
    file_index: usize,
    file_count: usize,
    file_name: &'a str,
    bytes_done: u64,
    bytes_total: u64,
    phase: &'static str,
}

#[tauri::command]
async fn hide_videos(
    app: AppHandle,
    paths: Vec<String>,
    category: String,
    job_id: String,
) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        hide_videos_blocking(&state, paths, category, volume_roots(&app), &job_id, |p| {
            // A closed window or missing listener must not interrupt a file transfer.
            let _ = app.emit("hide-progress", p);
        })
    })
    .await
    .map_err(|e| format!("隐藏任务失败: {e}"))?
}

fn hide_videos_blocking(
    state: &AppState,
    paths: Vec<String>,
    category: String,
    roots: Vec<PathBuf>,
    job_id: &str,
    mut emit: impl FnMut(HideProgress<'_>),
) -> Result<usize, String> {
    let _operation = file_operation()?;
    let (use_aes, vault_dir, master) = {
        let data = take(state);
        (data.settings.mode == "aes", data.settings.vault_dir.clone(), *take_key(state))
    };
    if use_aes && master.is_none() {
        return Err("请先解锁私密库".into());
    }
    let mut last_error = String::from("请选择具体的视频文件");
    let mut seen = HashSet::new();
    let mut files = Vec::new();
    let mut bytes_total = 0u64;
    for raw in paths {
        let src = match video_browser::source(Path::new(&raw), &roots) {
            Ok(src) => src,
            Err(e) => { last_error = e; continue; }
        };
        if !seen.insert(src.clone()) { continue; }
        match src.metadata() {
            Ok(m) => {
                bytes_total = bytes_total.checked_add(m.len()).ok_or("文件总大小溢出")?;
                files.push((src, m.len()));
            }
            Err(e) => last_error = format!("无法读取原文件信息: {e}"),
        }
    }
    let file_count = files.len();
    let mut bytes_done = 0;
    let mut ok = 0;
    for (i, (src, len)) in files.into_iter().enumerate() {
        let name = src.file_name().unwrap_or_default().to_string_lossy();
        let origin = src.parent().unwrap_or(Path::new("."));
        let out = if vault_dir.is_empty() { origin } else { Path::new(&vault_dir) };
        let dst = out.join(format!("{name}.{VAULT_EXT}"));
        let mut last_phase = "";
        let mut last_emit = std::time::Instant::now();
        let mut progress = |phase: &'static str, delta: u64| {
            bytes_done += delta;
            if phase != last_phase || last_emit.elapsed() >= std::time::Duration::from_millis(100) {
                emit(HideProgress { job_id, file_index: i + 1, file_count, file_name: &name, bytes_done, bytes_total, phase });
                last_phase = phase;
                last_emit = std::time::Instant::now();
            }
        };
        let result = if use_aes {
            encrypt_move(&src, &dst, master.as_ref().unwrap(), len, &mut progress)
        } else {
            file_transfer::move_with_progress(&src, &dst, len, &mut progress)
        };
        match result {
            Ok(target) => {
                {
                    let mut data = take(state);
                    let category = if data.categories.iter().any(|c| c.id == category) { category.clone() } else { "default".into() };
                    data.items.insert(target.to_string_lossy().into_owned(), ItemMeta {
                        category, added_at: now_secs(), origin_dir: origin.to_string_lossy().into_owned(),
                        original_name: name.to_string(), encrypted: use_aes,
                    });
                }
                ok += 1;
                progress("fileDone", 0);
            }
            Err(e) => { last_error = e; progress("error", 0); }
        }
    }
    if ok == 0 { return Err(last_error); }
    save_data(&state.dir, &take(state))?;
    Ok(ok)
}

#[tauri::command]
fn unhide_items(state: State<'_, AppState>, paths: Vec<String>) -> Result<usize, String> {
    let _operation = file_operation()?;
    let mut data = take(&state);
    let master = *take_key(&state);
    let mut ok = 0usize;
    for raw in paths {
        let src = PathBuf::from(&raw);
        let name = match src.file_name() {
            Some(n) => n.to_string_lossy().to_string(),
            None => continue,
        };
        let restored = match strip_vault(&name) {
            Some(s) => s.to_string(),
            None => continue,
        };
        let meta = data.items.get(&raw).cloned().unwrap_or_default();
        let origin = if meta.origin_dir.is_empty() {
            src.parent()
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_default()
        } else {
            meta.origin_dir.clone()
        };
        let dst = PathBuf::from(&origin).join(&restored);
        if !src.is_file() {
            data.items.remove(&raw);
            continue;
        }
        let res = if meta.encrypted || is_encrypted_file(&src) {
            match master.as_ref() {
                Some(k) => decrypt_file(&src, &dst, k).map(|p| {
                    let _ = fs::remove_file(&src);
                    p
                }),
                None => Err("请先解锁".to_string()),
            }
        } else {
            move_file(&src, &dst)
        };
        if res.is_ok() {
            ok += 1;
            data.items.remove(&raw);
        }
    }
    save_data(&state.dir, &data)?;
    Ok(ok)
}

#[tauri::command]
fn delete_items(state: State<'_, AppState>, paths: Vec<String>) -> Result<usize, String> {
    let _operation = file_operation()?;
    let mut data = take(&state);
    let mut ok = 0usize;
    for raw in paths {
        let p = PathBuf::from(&raw);
        if !p.is_file() {
            data.items.remove(&raw);
            continue;
        }
        if fs::remove_file(&p).is_ok() {
            ok += 1;
            data.items.remove(&raw);
        }
    }
    save_data(&state.dir, &data)?;
    Ok(ok)
}

#[tauri::command]
fn set_item_category(
    state: State<'_, AppState>,
    paths: Vec<String>,
    category: String,
) -> Result<(), String> {
    let mut data = take(&state);
    for raw in paths {
        let meta = data.items.entry(raw).or_insert_with(|| ItemMeta {
            category: category.clone(),
            added_at: now_secs(),
            ..Default::default()
        });
        meta.category = category.clone();
    }
    save_data(&state.dir, &data)
}

#[tauri::command]
fn create_category(state: State<'_, AppState>, name: String) -> Result<Category, String> {
    let mut data = take(&state);
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("分类名不能为空".into());
    }
    if data.categories.iter().any(|c| c.name == trimmed) {
        return Err("同名分类已存在".into());
    }
    let cat = Category {
        id: format!("c{}", now_secs()),
        name: trimmed.to_string(),
    };
    data.categories.push(cat.clone());
    save_data(&state.dir, &data)?;
    Ok(cat)
}

#[tauri::command]
fn rename_category(state: State<'_, AppState>, id: String, name: String) -> Result<(), String> {
    let mut data = take(&state);
    let trimmed = name.trim().to_string();
    if trimmed.is_empty() {
        return Err("分类名不能为空".into());
    }
    for c in data.categories.iter_mut() {
        if c.id == id {
            c.name = trimmed.clone();
        }
    }
    save_data(&state.dir, &data)
}

#[tauri::command]
fn delete_category(state: State<'_, AppState>, id: String) -> Result<(), String> {
    let mut data = take(&state);
    if id == "default" {
        return Err("默认分类不能删除".into());
    }
    data.categories.retain(|c| c.id != id);
    for meta in data.items.values_mut() {
        if meta.category == id {
            meta.category = "default".into();
        }
    }
    save_data(&state.dir, &data)
}

/// 播放前把私密文件变成可播放的临时文件，返回路径
fn dir_size(dir: &Path) -> u64 {
    let mut total = 0u64;
    if let Ok(rd) = fs::read_dir(dir) {
        for item in rd.flatten() {
            let p = item.path();
            if let Ok(md) = fs::metadata(&p) {
                if md.is_dir() {
                    total += dir_size(&p);
                } else {
                    total += md.len();
                }
            }
        }
    }
    total
}

#[tauri::command]
fn storage_info(state: State<'_, AppState>) -> StorageInfo {
    let data = take(&state).clone();
    let entries = scan_vault(&data);
    StorageInfo {
        vault_bytes: entries.iter().map(|e| e.size).sum(),
        vault_count: entries.len(),
        cache_bytes: dir_size(&state.cache),
        thumbnail_bytes: state.covers.bytes(),
    }
}

#[tauri::command]
fn clear_cache(state: State<'_, AppState>) -> Result<u64, String> {
    let before = dir_size(&state.cache);
    if let Ok(rd) = fs::read_dir(&state.cache) {
        for item in rd.flatten() {
            let p = item.path();
            if p.is_dir() {
                let _ = fs::remove_dir_all(&p);
            } else {
                let _ = fs::remove_file(&p);
            }
        }
    }
    Ok(before)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PlayProgress<'a> {
    job_id: &'a str,
    file_name: &'a str,
    bytes_done: u64,
    bytes_total: u64,
    phase: &'static str,
}

#[tauri::command]
async fn prepare_play(app: AppHandle, path: String, job_id: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let emitter = app.clone();
        let state = app.state::<AppState>();
        prepare_play_blocking(&state, path, &job_id, |progress| {
            let _ = emitter.emit("play-progress", progress);
        })
    })
    .await
    .map_err(|e| format!("播放准备任务失败: {e}"))?
}

fn prepare_play_blocking(
    state: &AppState,
    path: String,
    job_id: &str,
    mut emit: impl FnMut(PlayProgress<'_>),
) -> Result<String, String> {
    let _operation = file_operation()?;
    let src = PathBuf::from(&path);
    if !src.is_file() {
        return Err("文件不存在".into());
    }
    let name = src
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .ok_or_else(|| "路径无效".to_string())?;
    let shown = strip_vault(&name).unwrap_or(&name).to_string();

    let encrypted = is_encrypted_file(&src);
    let bytes_total = if encrypted {
        fs::metadata(&src)
            .map(|m| m.len().saturating_sub(HEADER_LEN as u64))
            .unwrap_or(0)
    } else {
        0
    };
    emit(PlayProgress {
        job_id,
        file_name: &shown,
        bytes_done: 0,
        bytes_total,
        phase: "preparing",
    });

    if encrypted {
        let key = (*take_key(state)).ok_or_else(|| "请先解锁私密库".to_string())?;
        let target = state.cache.join(format!("play-{}", shown));
        let output = decrypt_file_with_progress(&src, &target, &key, |done, total| {
            emit(PlayProgress {
                job_id,
                file_name: &shown,
                bytes_done: done,
                bytes_total: total,
                phase: "decrypting",
            });
        })?;
        emit(PlayProgress {
            job_id,
            file_name: &shown,
            bytes_done: bytes_total,
            bytes_total,
            phase: "ready",
        });
        return Ok(output.to_string_lossy().to_string());
    }

    if is_vault_name(&name) {
        let target = move_file(&src, &src.with_file_name(shown.as_str()))?;
        emit(PlayProgress {
            job_id,
            file_name: &shown,
            bytes_done: 0,
            bytes_total: 0,
            phase: "ready",
        });
        return Ok(target.to_string_lossy().to_string());
    }

    emit(PlayProgress {
        job_id,
        file_name: &shown,
        bytes_done: 0,
        bytes_total: 0,
        phase: "ready",
    });
    Ok(path)
}

/// 播放结束：重新加密或改名回私密后缀
#[tauri::command]
async fn finish_play(app: AppHandle, path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        finish_play_blocking(&state, path)
    }).await.map_err(|e| format!("重新隐藏任务失败: {e}"))?
}

fn finish_play_blocking(state: &AppState, path: String) -> Result<String, String> {
    let p = PathBuf::from(&path);
    if !p.is_file() {
        return Ok(path);
    }
    let name = match p.file_name() {
        Some(n) => n.to_string_lossy().to_string(),
        None => return Ok(path),
    };
    if is_vault_name(&name) {
        return Ok(path);
    }

    // 临时解密文件（在 cache 里）
    if p.starts_with(&state.cache) {
        let _ = fs::remove_file(&p);
        return Ok(path);
    }

    // This cleanup must not fail merely because a hide/export is in progress.
    let _operation = FILE_OPERATION.lock().unwrap_or_else(|e| e.into_inner());
    let master = *take_key(state);
    let use_aes = take(state).settings.mode == "aes" && master.is_some();
    if use_aes {
        let dst = p.with_file_name(format!("{}.{}", name, VAULT_EXT));
        let k = master.unwrap();
        let len = fs::metadata(&p).map_err(|e| format!("读取属性失败: {e}"))?.len();
        let target = encrypt_move(&p, &dst, &k, len, &mut |_, _| {})?;
        return Ok(target.to_string_lossy().to_string());
    }
    let target = move_file(&p, &p.with_file_name(format!("{}.{}", name, VAULT_EXT)))?;
    Ok(target.to_string_lossy().to_string())
}

#[cfg(test)]
mod hide_tests {
    use super::*;

    #[test]
    fn batch_progress_is_aggregate_and_does_not_hold_index_lock() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::write(root.join("a.mp4"), b"abc").unwrap();
        fs::write(root.join("b.mp4"), b"defgh").unwrap();
        fs::write(root.join("c.mp4"), b"").unwrap();
        let state = AppState { dir: root.into(), cache: root.into(), covers: thumbnail::Covers::new(root.join("covers")),
            data: Mutex::new(Data::default()), key: Mutex::new(None) };
        let files = ["a.mp4", "b.mp4", "c.mp4", "a.mp4", "missing.mp4"].map(|s| root.join(s).to_str().unwrap().to_string()).to_vec();
        let mut done = Vec::new();
        let count = hide_videos_blocking(&state, files, String::new(), vec![root.into()], "job", |p| {
            assert!(state.data.try_lock().is_ok());
            let json = serde_json::to_value(&p).unwrap();
            assert_eq!((json["jobId"].as_str(), json["bytesTotal"].as_u64(), json["fileCount"].as_u64()), (Some("job"), Some(8), Some(3)));
            if p.phase == "fileDone" { done.push((p.file_index, p.file_name.to_owned(), p.bytes_done)); }
        }).unwrap();
        assert_eq!(count, 3);
        assert_eq!(done, [(1,"a.mp4".into(),3),(2,"b.mp4".into(),8),(3,"c.mp4".into(),8)]);
        assert_eq!(load_data(root).items.len(), 3);
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(
            tauri::plugin::Builder::<tauri::Wry, ()>::new("thumbnail")
                .setup(|_app, _api| {
                    #[cfg(target_os = "android")]
                    _app.manage(thumbnail::NativeThumbnail(_api.register_android_plugin("com.vidhush.app", "ThumbnailPlugin")?));
                    Ok(())
                })
                .build(),
        )
        .plugin(
            tauri::plugin::Builder::<tauri::Wry, ()>::new("biometric")
                .setup(|_app, _api| {
                    #[cfg(target_os = "android")]
                    _api.register_android_plugin("com.vidhush.app", "BiometricPlugin")?;
                    Ok(())
                })
                .build(),
        )
        .plugin(
            tauri::plugin::Builder::<tauri::Wry, ()>::new("picker")
                .setup(|_app, _api| {
                    #[cfg(target_os = "android")]
                    _app.manage(NativePicker(_api.register_android_plugin("com.vidhush.app", "VaultPickerPlugin")?));
                    Ok(())
                })
                .build(),
        )
        .setup(|app| {
            let fallback = app.path().app_data_dir()?;
            // app_data_dir on Android is Context.dataDir. no_backup is internal
            // and excluded from Android Auto Backup; never fall back to shared storage.
            let covers = thumbnail::Covers::new(fallback.join("no_backup/vidhush-covers-v1"));
            let public = store_dir();
            let dir = match fs::create_dir_all(&public) {
                Ok(_) => {
                    let probe = public.join(".probe");
                    if fs::write(&probe, b"1").is_ok() {
                        let _ = fs::remove_file(&probe);
                        let _ = fs::write(public.join(".nomedia"), b"");
                        public
                    } else {
                        fallback.clone()
                    }
                }
                Err(_) => fallback.clone(),
            };
            let cache = app
                .path()
                .app_cache_dir()
                .unwrap_or_else(|_| dir.join("cache"));
            let _ = fs::create_dir_all(&dir);
            let _ = fs::create_dir_all(&cache);
            let data = load_data(&dir);
            let _ = save_data(&dir, &data);
            app.manage(AppState {
                dir,
                cache,
                covers,
                data: Mutex::new(data),
                key: Mutex::new(None),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            bootstrap,
            list_volumes,
            scan_command::scan_vault_files,
            browse_videos,
            check_access,
            setup_password,
            unlock,
            export_key,
            unlock_with_key,
            lock,
            update_settings,
            hide_videos,
            unhide_items,
            delete_items,
            set_item_category,
            create_category,
            rename_category,
            delete_category,
            storage_info,
            clear_cache,
            thumbnail::read_cached_thumbnail,
            thumbnail::get_thumbnail,
            thumbnail::clear_thumbnail_cache,
            prepare_play,
            finish_play
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

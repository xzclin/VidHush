use super::{AppState, CHUNK, MAGIC, decrypt_into, is_vault_name, take, take_key};
#[path = "thumbnail_cache.rs"]
mod cache;
use base64::{Engine, engine::general_purpose::STANDARD};
use cache::{Cache, fingerprint, io_err};
use std::fs::{self, File};
use std::io::{Read, Seek};
use std::path::{Component, Path, PathBuf};
use std::sync::{
    Arc,
    atomic::{AtomicU64, Ordering},
};
use tauri::{AppHandle, Manager};
use tokio::sync::Semaphore;

pub(crate) struct Covers {
    cache: Cache,
    gate: Arc<Semaphore>,
    epoch: AtomicU64,
}
impl Covers {
    pub(super) fn new(root: PathBuf) -> Self {
        Self {
            cache: Cache::new(root),
            gate: Arc::new(Semaphore::new(1)),
            epoch: AtomicU64::new(0),
        }
    }
    pub(super) fn invalidate(&self) {
        self.epoch.fetch_add(1, Ordering::SeqCst);
    }
    pub(super) fn bytes(&self) -> u64 {
        super::dir_size(&self.cache.entries)
    }
}

#[cfg(target_os = "android")]
pub(super) struct NativeThumbnail(pub tauri::plugin::PluginHandle<tauri::Wry>);

#[cfg(target_os = "android")]
fn extract(app: &AppHandle, source: &File) -> Result<Vec<u8>, String> {
    use std::os::fd::AsRawFd;
    #[derive(serde::Deserialize)]
    struct Frame {
        jpeg: String,
    }
    // Kotlin duplicates the descriptor in the same process. Keep its Rust
    // owner alive until the synchronous mobile call resolves or rejects.
    let frame: Frame = app
        .state::<NativeThumbnail>()
        .0
        .run_mobile_plugin("generate", serde_json::json!({"fd": source.as_raw_fd()}))
        .map_err(|e| format!("无法生成封面: {e}"))?;
    if frame.jpeg.len() > cache::MAX_JPEG.div_ceil(3) * 4 {
        return Err("封面过大".into());
    }
    STANDARD
        .decode(frame.jpeg)
        .map_err(|_| "封面编码无效".into())
}
#[cfg(not(target_os = "android"))]
fn extract(_: &AppHandle, _: &File) -> Result<Vec<u8>, String> {
    Err("当前平台不支持视频抽帧".into())
}

/// Authorize exactly a vault item: indexed absolute path, or a file actually
/// discoverable by the existing vault directory scan. Reject symlink escapes.
fn allowed(path: &Path, raw: &str, data: &super::Data) -> bool {
    if !path.is_absolute()
        || path.components().any(|p| matches!(p, Component::ParentDir))
        || !path
            .file_name()
            .and_then(|s| s.to_str())
            .is_some_and(is_vault_name)
    {
        return false;
    }
    if !fs::symlink_metadata(path).is_ok_and(|m| m.is_file()) {
        return false;
    }
    if data.items.contains_key(raw) {
        return true;
    }
    let root = Path::new(&data.settings.vault_dir);
    if !root.is_absolute() {
        return false;
    }
    let Ok(relative) = path.strip_prefix(root) else {
        return false;
    };
    let mut count = 0;
    let mut current = root.to_path_buf();
    for c in relative.components() {
        let Component::Normal(name) = c else {
            return false;
        };
        let text = name.to_string_lossy();
        if text.starts_with('.') || text.starts_with("vidhush-") {
            return false;
        }
        count += 1;
        if count > super::MAX_SCAN_DEPTH + 1 {
            return false;
        }
        current.push(name);
        if !fs::symlink_metadata(&current).is_ok_and(|m| !m.is_symlink()) {
            return false;
        }
    }
    count > 0
}

fn unlocked(state: &AppState, raw: &str, epoch: u64) -> Result<Option<[u8; 32]>, String> {
    let data = take(state);
    let key = *take_key(state);
    if (key.is_none() && (!data.settings.key_hash.is_empty() || data.settings.mode == "aes"))
        || state.covers.epoch.load(Ordering::SeqCst) != epoch
    {
        return Err("请先解锁私密库".into());
    }
    if !allowed(Path::new(raw), raw, &data) {
        return Err("不是私密库条目或文件不存在".into());
    }
    Ok(key)
}

fn get(app: &AppHandle, raw: &str, epoch: u64) -> Result<String, String> {
    let state = app.state::<AppState>();
    let master = unlocked(&state, raw, epoch)?;
    let path = Path::new(raw);
    let mut source = File::open(path).map_err(io_err)?;
    let id = fingerprint(path, &source.metadata().map_err(io_err)?);
    let mut magic = [0; 8];
    let encrypted = source.read_exact(&mut magic).is_ok() && &magic == MAGIC;
    if encrypted && master.is_none() {
        return Err("该视频需要先解锁".into());
    }
    let key = state.covers.cache.key(master.as_ref())?;
    let check = || -> Result<(), String> {
        if unlocked(&state, raw, epoch)? != master
            || id != fingerprint(path, &fs::metadata(path).map_err(io_err)?)
        {
            return Err("私密条目或解锁状态已变化".into());
        }
        Ok(())
    };
    let jpeg = state.covers.cache.get_or_generate(&id, &key, || {
        source.rewind().map_err(io_err)?;
        let frame = if let Some(k) = master.as_ref().filter(|_| encrypted) {
            // On Android/Linux tempfile_in creates an anonymous (or already
            // unlinked) 0600 file. Errors, cancellation and process death all
            // release the last FD; there is never a named plaintext video.
            let mut tmp = tempfile::tempfile_in(&state.covers.cache.root).map_err(io_err)?;
            decrypt_into(source, tmp.try_clone().map_err(io_err)?, k, CHUNK, || {
                state.covers.epoch.load(Ordering::SeqCst) == epoch
            })?;
            check()?;
            tmp.rewind().map_err(io_err)?;
            extract(app, &tmp)?
        } else {
            extract(app, &source)?
        };
        check()?;
        Ok(frame)
    })?;
    check()?;
    Ok(format!("data:image/jpeg;base64,{}", STANDARD.encode(jpeg)))
}

#[tauri::command]
pub(crate) async fn get_thumbnail(app: AppHandle, path: String) -> Result<String, String> {
    let state = app.state::<AppState>();
    let epoch = state.covers.epoch.load(Ordering::SeqCst);
    let permit = state
        .covers
        .gate
        .clone()
        .acquire_owned()
        .await
        .map_err(|_| "封面服务已关闭")?;
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        get(&app, &path, epoch)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn clear_thumbnail_cache(app: AppHandle) -> Result<u64, String> {
    let permit = app
        .state::<AppState>()
        .covers
        .gate
        .clone()
        .acquire_owned()
        .await
        .map_err(|_| "封面服务已关闭")?;
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        app.state::<AppState>().covers.cache.clear()
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    #[test]
    fn lock_and_item_membership_are_checked_independently_of_hits() {
        let d = tempfile::tempdir().unwrap();
        let path = d.path().join("movie.mp4.vhush");
        fs::write(&path, b"renamed").unwrap();
        let raw = path.to_str().unwrap();
        let state = AppState {
            dir: d.path().into(),
            cache: d.path().join("play"),
            covers: Covers::new(d.path().join("cover")),
            data: Mutex::new(crate::Data::default()),
            key: Mutex::new(None),
        };
        assert!(unlocked(&state, raw, 0).is_err());
        take(&state).settings.vault_dir = d.path().to_string_lossy().into_owned();
        assert_eq!(unlocked(&state, raw, 0).unwrap(), None);
        take(&state).settings.key_hash = "protected".into();
        assert!(unlocked(&state, raw, 0).is_err());
        *take_key(&state) = Some([42; 32]);
        assert!(unlocked(&state, raw, 0).is_ok());
        state.covers.invalidate();
        assert!(unlocked(&state, raw, 0).is_err());
        assert!(unlocked(&state, raw, 1).is_ok());
    }

    #[test]
    fn existing_vhush_decrypts_into_anonymous_fd() {
        let d = tempfile::tempdir().unwrap();
        let plain = d.path().join("movie.mp4");
        let bytes = vec![53; CHUNK + 99];
        fs::write(&plain, &bytes).unwrap();
        let key = [6; 32];
        let path = crate::encrypt_move(&plain, &d.path().join("movie.mp4.vhush"), &key, bytes.len() as u64, &mut |_, _| {}).unwrap();
        let mut anonymous = tempfile::tempfile_in(d.path()).unwrap();
        decrypt_into(
            File::open(&path).unwrap(),
            anonymous.try_clone().unwrap(),
            &key,
            CHUNK,
            || true,
        )
        .unwrap();
        anonymous.rewind().unwrap();
        let mut roundtrip = Vec::new();
        anonymous.read_to_end(&mut roundtrip).unwrap();
        assert_eq!(roundtrip, bytes);
        assert!(
            decrypt_into(
                File::open(&path).unwrap(),
                anonymous.try_clone().unwrap(),
                &[0; 32],
                CHUNK,
                || true
            )
            .is_err()
        );
        assert!(
            decrypt_into(File::open(&path).unwrap(), anonymous, &key, CHUNK, || false).is_err()
        );
        assert_eq!(fs::read_dir(d.path()).unwrap().count(), 1);
    }
}

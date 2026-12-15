use super::{decrypt_into, is_vault_name, take, take_key, AppState, CHUNK, MAGIC};
#[path = "thumbnail_cache.rs"]
mod cache;
use base64::{engine::general_purpose::STANDARD, Engine};
use cache::{fingerprint, io_err, Cache};
use std::fs::{self, File};
use std::io::{Read, Seek};
use std::path::{Component, Path, PathBuf};
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Arc,
};
use tauri::{AppHandle, Manager};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

const CACHE_READERS: u32 = 4;

pub(crate) struct Covers {
    cache: Cache,
    generation: Arc<Semaphore>,
    reads: Arc<Semaphore>,
    epoch: AtomicU64,
}
impl Covers {
    pub(super) fn new(root: PathBuf) -> Self {
        Self {
            cache: Cache::new(root),
            generation: Arc::new(Semaphore::new(1)),
            reads: Arc::new(Semaphore::new(CACHE_READERS as usize)),
            epoch: AtomicU64::new(0),
        }
    }
    async fn read_permit(&self) -> Result<OwnedSemaphorePermit, String> {
        self.reads
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| "封面服务已关闭".into())
    }
    async fn generation_permit(&self) -> Result<OwnedSemaphorePermit, String> {
        self.generation
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| "封面服务已关闭".into())
    }
    async fn clear_permits(&self) -> Result<(OwnedSemaphorePermit, OwnedSemaphorePermit), String> {
        // Cancel pre-clear work (including commands still waiting for a permit).
        // Wait for open readers and the writer before touching any entries.
        self.invalidate();
        let writer = self.generation_permit().await?;
        let readers = self
            .reads
            .clone()
            .acquire_many_owned(CACHE_READERS)
            .await
            .map_err(|_| "封面服务已关闭")?;
        Ok((writer, readers))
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

enum Lookup<'a> {
    CachedOnly,
    GenerateIfMissing(&'a dyn Fn(&File) -> Result<Vec<u8>, String>),
}

fn load(
    state: &AppState,
    raw: &str,
    epoch: u64,
    lookup: Lookup<'_>,
) -> Result<Option<String>, String> {
    let master = unlocked(state, raw, epoch)?;
    let path = Path::new(raw);
    let mut source = File::open(path).map_err(io_err)?;
    let id = fingerprint(path, &source.metadata().map_err(io_err)?);
    let mut magic = [0; 8];
    let encrypted = match source.read_exact(&mut magic) {
        Ok(()) => &magic == MAGIC,
        Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => false,
        Err(e) => return Err(io_err(e)),
    };
    if encrypted && master.is_none() {
        return Err("该视频需要先解锁".into());
    }
    let cache = &state.covers.cache;
    let check = || -> Result<(), String> {
        if unlocked(state, raw, epoch)? != master
            || id != fingerprint(path, &fs::metadata(path).map_err(io_err)?)
        {
            return Err("私密条目或解锁状态已变化".into());
        }
        Ok(())
    };
    let jpeg = match lookup {
        Lookup::CachedOnly => match cache.existing_key(master.as_ref())? {
            Some(key) => cache.lookup(&id, &key)?,
            None => None,
        },
        Lookup::GenerateIfMissing(frame_from_fd) => {
            let key = cache.key(master.as_ref())?;
            Some(cache.get_or_generate(&id, &key, || {
                source.rewind().map_err(io_err)?;
                let frame = if let Some(k) = master.as_ref().filter(|_| encrypted) {
                    // Anonymous/unlinked on Android: no named plaintext video, even on cancellation.
                    let mut tmp = tempfile::tempfile_in(&cache.root).map_err(io_err)?;
                    decrypt_into(source, tmp.try_clone().map_err(io_err)?, k, CHUNK, || {
                        state.covers.epoch.load(Ordering::SeqCst) == epoch
                    })?;
                    check()?;
                    tmp.rewind().map_err(io_err)?;
                    frame_from_fd(&tmp)?
                } else {
                    frame_from_fd(&source)?
                };
                check()?;
                Ok(frame)
            })?)
        }
    };
    let url = jpeg.map(|jpeg| format!("data:image/jpeg;base64,{}", STANDARD.encode(jpeg)));
    check()?;
    Ok(url)
}

#[tauri::command]
pub(crate) async fn read_cached_thumbnail(
    app: AppHandle,
    path: String,
) -> Result<Option<String>, String> {
    let state = app.state::<AppState>();
    let epoch = state.covers.epoch.load(Ordering::SeqCst);
    let permit = state.covers.read_permit().await?;
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        load(&app.state::<AppState>(), &path, epoch, Lookup::CachedOnly)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn get_thumbnail(app: AppHandle, path: String) -> Result<String, String> {
    let state = app.state::<AppState>();
    let epoch = state.covers.epoch.load(Ordering::SeqCst);
    let permit = state.covers.generation_permit().await?;
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        load(
            &app.state::<AppState>(),
            &path,
            epoch,
            Lookup::GenerateIfMissing(&|fd| extract(&app, fd)),
        )?
        .ok_or_else(|| "无法生成封面".to_owned())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn clear_thumbnail_cache(app: AppHandle) -> Result<u64, String> {
    let state = app.state::<AppState>();
    let permits = state.covers.clear_permits().await?;
    tauri::async_runtime::spawn_blocking(move || {
        let _permits = permits;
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
    fn cache_only_reads_disk_without_generating_and_rechecks_authorization() {
        let d = tempfile::tempdir().unwrap();
        let path = d.path().join("movie.mp4.vhush");
        fs::write(&path, b"renamed").unwrap();
        let raw = path.to_str().unwrap();
        let state = AppState {
            dir: d.path().into(),
            cache: d.path().join("play"),
            covers: Covers::new(d.path().join("covers")),
            data: Mutex::new(crate::Data::default()),
            key: Mutex::new(None),
        };
        let read = |epoch| load(&state, raw, epoch, Lookup::CachedOnly);
        assert!(read(0).is_err()); // A nonmember is not a cache miss.
        take(&state).settings.vault_dir = d.path().to_str().unwrap().into();
        assert_eq!(read(0).unwrap(), None);
        assert!(!state.covers.cache.root.exists()); // No seed, entries or video temp on miss.
        let jpeg = vec![255, 216, 7, 255, 217];
        let expected = load(
            &state,
            raw,
            0,
            Lookup::GenerateIfMissing(&|_| Ok(jpeg.clone())),
        )
        .unwrap();
        assert_eq!(
            expected,
            Some(format!("data:image/jpeg;base64,{}", STANDARD.encode(jpeg)))
        );
        assert_eq!(read(0).unwrap(), expected);
        assert_eq!(
            load(
                &state,
                raw,
                0,
                Lookup::GenerateIfMissing(&|_| panic!("decoded hit"))
            )
            .unwrap(),
            expected
        );
        take(&state).settings.vault_dir.clear();
        assert!(read(0).is_err()); // The same disk hit is no longer an authorized item.
        take(&state).settings.vault_dir = d.path().to_str().unwrap().into();
        take(&state).settings.key_hash = "protected".into();
        assert!(read(0).is_err());
        *take_key(&state) = Some([42; 32]);
        assert_eq!(read(0).unwrap(), None); // Wrong master cannot authenticate the old hit.
        state.covers.invalidate();
        assert!(read(0).is_err()); // Even a no-hit response checks the captured epoch.
        take(&state).settings.key_hash.clear();
        *take_key(&state) = None;
        assert_eq!(read(1).unwrap(), expected);
        fs::write(&path, b"different file contents").unwrap();
        assert_eq!(read(1).unwrap(), None); // Changed fingerprint.
        fs::write(&path, MAGIC).unwrap();
        assert!(read(1).is_err()); // Encrypted media requires a master even in rename mode.
    }

    #[test]
    fn read_lane_is_bounded_and_clear_drains_both_lanes() {
        use std::pin::pin;
        use std::task::{Context, Waker};
        let d = tempfile::tempdir().unwrap();
        let covers = Covers::new(d.path().into());
        let cx = &mut Context::from_waker(Waker::noop());
        fn ready<T>(result: std::task::Poll<Result<T, String>>) -> T {
            match result {
                std::task::Poll::Ready(Ok(value)) => value,
                _ => panic!("expected a granted permit"),
            }
        }
        let writer = ready(pin!(covers.generation_permit()).as_mut().poll(cx));
        let readers: Vec<_> = (0..CACHE_READERS)
            .map(|_| ready(pin!(covers.read_permit()).as_mut().poll(cx)))
            .collect();
        assert!(pin!(covers.read_permit()).as_mut().poll(cx).is_pending());
        let mut clear = pin!(covers.clear_permits());
        assert!(clear.as_mut().poll(cx).is_pending());
        assert_eq!(covers.epoch.load(Ordering::SeqCst), 1);
        drop(writer);
        assert!(clear.as_mut().poll(cx).is_pending());
        drop(readers);
        let exclusive = ready(clear.as_mut().poll(cx));
        assert!(pin!(covers.read_permit()).as_mut().poll(cx).is_pending());
        assert!(pin!(covers.generation_permit())
            .as_mut()
            .poll(cx)
            .is_pending());
        drop(exclusive);
        assert!(pin!(covers.read_permit()).as_mut().poll(cx).is_ready());
    }

    #[test]
    fn existing_vhush_decrypts_into_anonymous_fd() {
        let d = tempfile::tempdir().unwrap();
        let plain = d.path().join("movie.mp4");
        let bytes = vec![53; CHUNK + 99];
        fs::write(&plain, &bytes).unwrap();
        let key = [6; 32];
        let path = crate::encrypt_move(
            &plain,
            &d.path().join("movie.mp4.vhush"),
            &key,
            bytes.len() as u64,
            &mut |_, _| {},
        )
        .unwrap();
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
        assert!(decrypt_into(
            File::open(&path).unwrap(),
            anonymous.try_clone().unwrap(),
            &[0; 32],
            CHUNK,
            || true
        )
        .is_err());
        assert!(
            decrypt_into(File::open(&path).unwrap(), anonymous, &key, CHUNK, || false).is_err()
        );
        assert_eq!(fs::read_dir(d.path()).unwrap().count(), 1);
    }
}

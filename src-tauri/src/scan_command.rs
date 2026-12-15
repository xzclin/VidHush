use super::vault_recovery::{Stats, discover};
use super::{AppState, ItemMeta, MAGIC, now_secs, save_data, take, take_key, volume_roots};
use std::{
    collections::HashSet,
    fs,
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
};
use tauri::{AppHandle, Emitter, Manager};

static SCANNING: AtomicBool = AtomicBool::new(false);
struct Guard;
impl Drop for Guard {
    fn drop(&mut self) {
        SCANNING.store(false, Ordering::Release);
    }
}

#[tauri::command]
pub async fn scan_vault_files(app: AppHandle, job_id: String) -> Result<Stats, String> {
    if SCANNING.swap(true, Ordering::AcqRel) {
        return Err("全盘扫描已在进行中".into());
    }
    let guard = Guard;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = guard;
        let state = app.state::<AppState>();
        let known: HashSet<String> = {
            let data = take(&state);
            if !data.settings.key_hash.is_empty() && take_key(&state).is_none() {return Err("请先解锁私密库".into());}
            data.items.keys().cloned().collect()
        };
        let (mut stats, found) = discover(volume_roots(&app), &known, MAGIC, |files,found,volumes| {
            let _ = app.emit("vault-scan-progress", serde_json::json!({"jobId": job_id, "files": files, "found": found, "volumes": volumes}));
        });
        if stats.volumes == 0 {return Err("没有可读取的存储卷。请确认 SD 卡已挂载，并开启所有文件访问权限。".into());}
        if found.is_empty() {return Ok(stats);}
        let mut data = take(&state);
        if !data.settings.key_hash.is_empty() && take_key(&state).is_none() {return Err("私密库已锁定，请解锁后重新扫描".into());}
        let mut next = data.clone();
        for item in found {
            let path = Path::new(&item.path);
            if next.items.contains_key(&item.path) { stats.existing += 1; continue; }
            if !fs::symlink_metadata(path).is_ok_and(|m| m.is_file()) || path.canonicalize().ok().as_deref() != Some(path) {stats.skipped += 1; continue;}
            next.items.insert(item.path, ItemMeta {category:"default".into(), added_at:now_secs(), original_name:item.name, origin_dir:item.parent, encrypted:item.encrypted});
            stats.added += 1;
        }
        if stats.added > 0 {save_data(&state.dir, &next)?; *data = next;}
        Ok(stats)
    }).await.map_err(|e|format!("扫描任务失败: {e}"))?
}

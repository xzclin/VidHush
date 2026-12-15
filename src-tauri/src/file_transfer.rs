use std::fs::{self, File};
use std::path::{Path, PathBuf};

pub(crate) fn free_path(path: &Path) -> PathBuf {
    if !path.exists() {
        return path.to_path_buf();
    }
    let parent = path.parent().map(|p| p.to_path_buf()).unwrap_or_default();
    let stem = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    for i in 1..500 {
        let candidate = parent.join(format!("{}-{}", i, stem));
        if !candidate.exists() {
            return candidate;
        }
    }
    path.to_path_buf()
}

pub(crate) fn move_file(src: &Path, dst: &Path) -> Result<PathBuf, String> {
    let target = free_path(dst);
    if let Some(parent) = target.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if target.exists() {
        return Err("目标文件名冲突".into());
    }
    if fs::rename(src, &target).is_ok() {
        return Ok(target);
    }
    // 跨分区（比如内部存储 -> SD 卡）走复制 + 删除
    let mut input = File::open(src).map_err(|e| format!("无法打开原文件: {e}"))?;
    let mut out = File::create_new(&target).map_err(|e| format!("无法创建目标文件: {e}"))?;
    if let Err(e) = std::io::copy(&mut input, &mut out).and_then(|_| out.sync_all()) {
        let _ = fs::remove_file(&target);
        return Err(format!("复制失败，原文件已保留: {e}"));
    }
    finish_transfer(src, target)
}

pub(crate) fn finish_transfer(src: &Path, target: PathBuf) -> Result<PathBuf, String> {
    if let Err(e) = fs::remove_file(src) {
        // The card may have been unmounted (or another app moved the source).
        // Never delete the only known complete copy when the source's state is uncertain.
        return Err(format!(
            "未能确认原文件已移除；目标副本已保留在 {}。请检查 SD 卡写权限: {e}",
            target.display()
        ));
    }
    Ok(target)
}

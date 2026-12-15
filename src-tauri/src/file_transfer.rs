use std::fs::{self, File, Metadata};
use std::io::{self, Read};
use std::path::{Path, PathBuf};

// Byte deltas always count logical input, never ciphertext headers/tags or a second copy.
pub(crate) type Progress<'a> = dyn FnMut(&'static str, u64) + 'a;
const COPY_STEP: u64 = 4 * 1024 * 1024;

fn candidates(path: &Path) -> impl Iterator<Item = PathBuf> + '_ {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    (0..500).map(move |i| {
        if i == 0 {
            path.to_owned()
        } else {
            path.with_file_name(format!("{i}-{name}"))
        }
    })
}

pub(crate) fn free_path(path: &Path) -> PathBuf {
    candidates(path)
        .find(|p| fs::symlink_metadata(p).is_err_and(|e| e.kind() == io::ErrorKind::NotFound))
        .unwrap_or_else(|| path.to_owned())
}

fn parent(dst: &Path) -> Result<&Path, String> {
    let dir = dst
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    if !dir.is_dir() {
        fs::create_dir_all(dir).map_err(|e| format!("无法创建目标目录: {e}"))?;
    }
    Ok(dir)
}

#[cfg(any(target_os = "linux", target_os = "android"))]
fn rename_exclusive(src: &Path, dst: &Path) -> io::Result<()> {
    use rustix::fs::{CWD, RenameFlags, renameat_with};
    renameat_with(CWD, src, CWD, dst, RenameFlags::NOREPLACE).map_err(Into::into)
}

#[cfg(not(any(target_os = "linux", target_os = "android")))]
fn rename_exclusive(_src: &Path, _dst: &Path) -> io::Result<()> {
    Err(io::ErrorKind::Unsupported.into())
}

fn unsupported(e: &io::Error) -> bool {
    #[cfg(any(target_os = "linux", target_os = "android"))]
    {
        use rustix::io::Errno;
        if matches!(
            Errno::from_io_error(e),
            Some(Errno::NOSYS | Errno::INVAL | Errno::OPNOTSUPP)
        ) {
            return true;
        }
    }
    e.kind() == io::ErrorKind::Unsupported
}

// Android FUSE/FAT may reject renameat2(RENAME_NOREPLACE) and hard links while
// supporting ordinary same-volume rename. Reserve a *new* name before replacing it.
// This is only used on unsupported filesystems; existing user paths are never reservations.
fn reserved_rename(src: &Path, dst: &Path) -> io::Result<()> {
    let reservation = File::create_new(dst)?;
    // Android shared storage is not hostile-writer isolation: there is no portable
    // conditional rename-by-inode. Never replace a reservation known to have changed.
    let ours = reservation.metadata()?;
    if ours.len() != 0 || !fs::symlink_metadata(dst).is_ok_and(|m| unchanged(&ours, &m)) {
        return Err(io::Error::other("目标预留文件已变化"));
    }
    if let Err(e) = fs::rename(src, dst) {
        let same = fs::symlink_metadata(dst).is_ok_and(|m| unchanged(&ours, &m));
        drop(reservation);
        if same {
            let _ = fs::remove_file(dst);
        }
        return Err(e);
    }
    Ok(())
}

fn unchanged(a: &Metadata, b: &Metadata) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if a.dev() != b.dev() || a.ino() != b.ino() {
            return false;
        }
    }
    b.is_file() && a.len() == b.len() && a.modified().ok() == b.modified().ok()
}

// Never rename over a pre-existing path, even if a different process creates it after preflight.
// publish_noclobber uses renameat2 (or hard link) where supported. Some removable filesystems
// support neither: reserve the new destination exclusively, then rename the stage over it.
fn publish(stage: tempfile::NamedTempFile, dst: &Path) -> Result<PathBuf, String> {
    let mut stage = stage;
    for target in candidates(dst) {
        match stage.persist_noclobber(&target) {
            Ok(_) => return Ok(target),
            Err(e) if e.error.kind() == io::ErrorKind::AlreadyExists => {
                stage = e.file;
            }
            Err(e)
                if unsupported(&e.error) || e.error.kind() == io::ErrorKind::PermissionDenied =>
            {
                stage = e.file;
                match reserved_rename(stage.path(), &target) {
                    Ok(()) => return Ok(target),
                    Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                    Err(e) => return Err(format!("发布失败，原文件已保留: {e}")),
                }
            }
            Err(e) => return Err(format!("发布失败，原文件已保留: {}", e.error)),
        }
    }
    Err("目标文件名冲突".into())
}

pub(crate) fn staged_move(
    src: &Path,
    dst: &Path,
    expected: u64,
    progress: &mut Progress<'_>,
    write: impl FnOnce(&mut File, &mut File, &mut Progress<'_>) -> Result<(), String>,
) -> Result<PathBuf, String> {
    let mut input = File::open(src).map_err(|e| format!("打开失败: {e}"))?;
    let before = input.metadata().map_err(|e| format!("读取属性失败: {e}"))?;
    if !before.is_file() || before.len() != expected {
        return Err("原文件已变化".into());
    }
    let dir = parent(dst)?;
    let mut stage = tempfile::Builder::new()
        .prefix(".vidhush-transfer-")
        .tempfile_in(dir)
        .map_err(|e| format!("创建临时文件失败: {e}"))?;
    write(&mut input, stage.as_file_mut(), progress)?;
    progress("finalizing", 0);
    stage
        .as_file()
        .sync_all()
        .map_err(|e| format!("写入同步失败，原文件已保留: {e}"))?;
    if !fs::symlink_metadata(src).is_ok_and(|m| unchanged(&before, &m)) {
        return Err("原文件在传输期间已变化，未删除".into());
    }
    let written = stage.as_file().metadata().map_err(|e| format!("读取目标属性失败: {e}"))?;
    let target = publish(stage, dst)?;
    #[cfg(unix)]
    if let Err(e) = File::open(dir).and_then(|d| d.sync_all()) {
        // Some Android FUSE/removable filesystems do not implement directory fsync.
        if !unsupported(&e) {
            return Err(format!(
                "目标目录同步失败，已保留原文件和 {}: {e}",
                target.display()
            ));
        }
    }
    if !fs::symlink_metadata(src).is_ok_and(|m| unchanged(&before, &m)) {
        return Err(format!(
            "原文件在传输期间已变化，目标副本已保留在 {}",
            target.display()
        ));
    }
    if !fs::symlink_metadata(&target).is_ok_and(|m| unchanged(&written, &m)) {
        return Err(format!("无法确认目标文件完整，原文件已保留: {}", target.display()));
    }
    finish_transfer(src, target)
}

fn copy_move(
    src: &Path,
    dst: &Path,
    expected: u64,
    progress: &mut Progress<'_>,
) -> Result<PathBuf, String> {
    progress("copying", 0);
    staged_move(src, dst, expected, progress, |input, output, progress| {
        let mut left = expected;
        while left > 0 {
            let len = left.min(COPY_STEP);
            // Bounded File -> File io::copy retains std's platform copy offload where available.
            let n = io::copy(&mut (&mut *input).take(len), output)
                .map_err(|e| format!("复制失败: {e}"))?;
            if n != len {
                return Err("原文件在复制期间已变化".into());
            }
            progress("copying", n);
            left -= n;
        }
        Ok(())
    })
}

pub(crate) fn move_with_progress(
    src: &Path,
    dst: &Path,
    len: u64,
    progress: &mut Progress<'_>,
) -> Result<PathBuf, String> {
    progress("renaming", 0);
    if src.parent() != dst.parent() {
        parent(dst)?;
    }
    for target in candidates(dst) {
        let result = rename_exclusive(src, &target).or_else(|e| {
            if unsupported(&e) {
                reserved_rename(src, &target)
            } else {
                Err(e)
            }
        });
        match result {
            Ok(()) => {
                progress("renaming", len);
                return Ok(target);
            }
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) if e.kind() == io::ErrorKind::CrossesDevices => {
                return copy_move(src, dst, len, progress);
            }
            Err(e) => return Err(format!("移动失败: {e}")),
        }
    }
    Err("目标文件名冲突".into())
}

pub(crate) fn move_file(src: &Path, dst: &Path) -> Result<PathBuf, String> {
    let len = fs::metadata(src)
        .map_err(|e| format!("读取属性失败: {e}"))?
        .len();
    move_with_progress(src, dst, len, &mut |_, _| {})
}

pub(crate) fn finish_transfer(src: &Path, target: PathBuf) -> Result<PathBuf, String> {
    if let Err(e) = fs::remove_file(src) {
        return Err(format!(
            "未能确认原文件已移除；目标副本已保留在 {}。请检查 SD 卡写权限: {e}",
            target.display()
        ));
    }
    Ok(target)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn same_volume_collision_is_metadata_only() {
        let d = tempfile::tempdir().unwrap();
        let src = d.path().join("movie.mp4");
        let dst = d.path().join("vault/movie.mp4.vhush");
        fs::create_dir(dst.parent().unwrap()).unwrap();
        fs::write(&src, b"new").unwrap();
        fs::write(&dst, b"must survive").unwrap();
        let before = src.metadata().unwrap();
        let mut events = Vec::new();
        let moved = move_with_progress(&src, &dst, 3, &mut |p, n| events.push((p, n))).unwrap();
        assert_eq!(events, [("renaming", 0), ("renaming", 3)]);
        assert!(unchanged(&before, &moved.metadata().unwrap()));
        assert_eq!(fs::read(moved).unwrap(), b"new");
        assert_eq!(fs::read(&dst).unwrap(), b"must survive");
        assert!(!src.exists());
        assert_eq!(
            reserved_rename(&src, &dst).unwrap_err().kind(),
            io::ErrorKind::AlreadyExists
        );
        let untouched = d.path().join("unused");
        assert!(reserved_rename(&src, &untouched).is_err());
        assert!(!untouched.exists());
    }

    #[test]
    fn copy_path_counts_real_bytes_and_keeps_collisions() {
        let d = tempfile::tempdir().unwrap();
        let src = d.path().join("movie");
        let dst = d.path().join("vault/movie.vhush");
        fs::create_dir(dst.parent().unwrap()).unwrap();
        fs::write(&dst, b"existing").unwrap();
        let bytes = vec![0x5c; COPY_STEP as usize + 11];
        fs::write(&src, &bytes).unwrap();
        let mut events = Vec::new();
        let result = copy_move(&src, &dst, bytes.len() as u64, &mut |p, n| {
            events.push((p, n))
        })
        .unwrap();
        assert_eq!(
            events,
            [
                ("copying", 0),
                ("copying", COPY_STEP),
                ("copying", 11),
                ("finalizing", 0)
            ]
        );
        assert_eq!(fs::read(&result).unwrap(), bytes);
        assert_eq!(fs::read(dst).unwrap(), b"existing");
        assert!(!src.exists());
    }

    #[test]
    fn failed_write_or_changed_source_never_commits_partial_stage() {
        let d = tempfile::tempdir().unwrap();
        let src = d.path().join("movie");
        let dst = d.path().join("movie.vhush");
        fs::write(&src, b"abc").unwrap();
        assert!(
            staged_move(&src, &dst, 3, &mut |_, _| {}, |_, out, _| {
                out.write_all(b"partial").unwrap();
                Err("injected write failure".into())
            })
            .is_err()
        );
        assert_eq!(fs::read(&src).unwrap(), b"abc");
        assert!(
            staged_move(&src, &dst, 3, &mut |_, _| {}, |_, out, _| {
                out.write_all(b"abc").unwrap();
                fs::write(&src, b"changed").unwrap();
                Ok(())
            })
            .is_err()
        );
        assert_eq!(fs::read(&src).unwrap(), b"changed");
        assert_eq!(d.path().read_dir().unwrap().count(), 1);
    }
}

//! Direct, non-recursive file selection. Never infer a file from its display name.
use std::{
    fs,
    path::{Path, PathBuf},
};

pub(crate) const VIDEO_EXTS: &[&str] = &[
    "mp4", "m4v", "mkv", "avi", "mov", "wmv", "flv", "webm", "3gp", "3g2", "ts", "mts", "m2ts",
    "mpg", "mpeg", "rmvb", "ogv", "asf", "vob", "f4v",
];

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
}

fn confined(path: &Path, roots: &[PathBuf]) -> Result<PathBuf, String> {
    if !path.is_absolute() {
        return Err("请选择完整的本机文件路径".into());
    }
    let target = path
        .canonicalize()
        .map_err(|_| "路径已失效或无权读取；请确认 SD 卡已挂载并开启所有文件访问权限")?;
    if !roots
        .iter()
        .any(|r| r.canonicalize().ok().is_some_and(|r| target.starts_with(r)))
    {
        return Err("只能浏览内部存储或已挂载的 SD 卡".into());
    }
    Ok(target)
}

pub(crate) fn source(path: &Path, roots: &[PathBuf]) -> Result<PathBuf, String> {
    let target = confined(path, roots)?;
    if !path.symlink_metadata().is_ok_and(|m| m.is_file()) || !target.is_file() {
        return Err("选中的是目录或无效条目，请进入 SD 卡选择具体视频文件".into());
    }
    if target.components().any(|c| c.as_os_str() == ".vidhush")
        || target
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("vhush"))
    {
        return Err("该文件属于私密库，不能重复隐藏".into());
    }
    Ok(target)
}

pub(crate) fn list(path: &Path, roots: &[PathBuf]) -> Result<Vec<BrowserEntry>, String> {
    let dir = confined(path, roots)?;
    let entries =
        fs::read_dir(dir).map_err(|_| "无法浏览此目录；请检查所有文件访问权限或选择其他目录")?;
    let mut out = Vec::new();
    for entry in entries {
        let e = entry.map_err(|_| "读取目录失败，请确认 SD 卡仍已挂载")?;
        let Some(name) = e.file_name().to_str().map(str::to_owned) else {
            continue;
        };
        if name.starts_with('.') {
            continue;
        }
        let Ok(ft) = e.file_type() else { continue };
        let p = e.path();
        let is_dir = ft.is_dir();
        let size = if is_dir {
            0
        } else {
            if !ft.is_file()
                || !p
                    .extension()
                    .and_then(|v| v.to_str())
                    .is_some_and(|v| VIDEO_EXTS.iter().any(|ext| ext.eq_ignore_ascii_case(v)))
            {
                continue;
            }
            let Ok(meta) = e.metadata() else { continue };
            meta.len()
        };
        out.push(BrowserEntry {
            name,
            path: p.to_string_lossy().into_owned(),
            is_dir,
            size,
        });
    }
    out.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then_with(|| a.name.cmp(&b.name)));
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sd_selection_is_a_file_not_a_volume_or_a_basename() {
        let tmp = std::env::temp_dir().join(format!("vh-browser-test-{}", std::process::id()));
        let sd = tmp.join("EFEF-7DE8");
        let roots = vec![sd.clone()];
        for (dir, data) in [("a", &b"one"[..]), ("b", &b"second"[..])] {
            fs::create_dir_all(sd.join(dir)).unwrap();
            fs::write(sd.join(dir).join("clip.MP4"), data).unwrap();
        }
        fs::write(sd.join("memo.txt"), b"ignore").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&tmp, sd.join("outside")).unwrap();
        assert_eq!(list(&sd, &roots).unwrap().len(), 2);
        assert!(source(&sd, &roots).is_err());
        assert!(list(&sd.join(".."), &roots).is_err());
        let a = list(&sd.join("a"), &roots).unwrap().pop().unwrap();
        let b = list(&sd.join("b"), &roots).unwrap().pop().unwrap();
        assert_eq!(a.name, b.name);
        assert_ne!(a.path, b.path);
        assert_eq!((a.size, b.size), (3, 6));
        let original = source(Path::new(&a.path), &roots).unwrap();
        let hidden =
            crate::file_transfer::move_file(&original, &sd.join("vault/clip.MP4.vhush")).unwrap();
        assert!(!original.exists());
        assert!(source(&hidden, &roots).is_err());
        assert_eq!(fs::read(&b.path).unwrap(), b"second");
        let restored = crate::file_transfer::move_file(&hidden, &original).unwrap();
        assert_eq!(fs::read(restored).unwrap(), b"one");
        assert!(!hidden.exists());
        let copy = sd.join("retained.MP4.vhush");
        fs::write(&copy, b"complete copy").unwrap();
        assert!(crate::file_transfer::finish_transfer(
            &sd.join("no-longer-present.MP4"),
            copy.clone()
        )
        .is_err());
        assert_eq!(fs::read(copy).unwrap(), b"complete copy");
        fs::remove_dir_all(&tmp).unwrap();
    }
}

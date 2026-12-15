//! Explicit full-volume recovery. Never recurse through symlinks or alter a discovered file.
use serde::Serialize;
use std::{
    collections::HashSet,
    fs::{self, File},
    io::Read,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

#[derive(Default, Debug, Serialize)]
pub struct Stats {
    pub added: usize,
    pub existing: usize,
    pub skipped: usize,
    pub volumes: usize,
    pub errors: usize,
}
pub struct Candidate {
    pub path: String,
    pub name: String,
    pub parent: String,
    pub encrypted: bool,
}

pub fn discover(
    roots: Vec<PathBuf>,
    known: &HashSet<String>,
    magic: &[u8; 8],
    mut progress: impl FnMut(usize, usize, usize),
) -> (Stats, Vec<Candidate>) {
    let mut stats = Stats::default();
    let mut candidates = Vec::new();
    let mut visited = HashSet::new();
    let mut files = 0usize;
    let mut found = 0usize;
    let mut last = Instant::now();
    progress(files, found, 0);
    for root in roots {
        let Ok(root) = root.canonicalize() else {
            stats.errors += 1;
            continue;
        };
        if !root.is_dir() {
            stats.errors += 1;
            continue;
        }
        let mut pending = vec![root.clone()];
        while let Some(dir) = pending.pop() {
            if !visited.insert(dir.clone()) {
                continue;
            }
            if dir.canonicalize().ok().as_ref() != Some(&dir) || !dir.starts_with(&root) {
                stats.errors += 1;
                continue;
            }
            let Ok(entries) = fs::read_dir(&dir) else {
                stats.errors += 1;
                continue;
            };
            if dir == root {
                stats.volumes += 1;
            }
            for entry in entries {
                if last.elapsed() >= Duration::from_millis(250) {
                    progress(files, found, stats.volumes);
                    last = Instant::now();
                }
                let Ok(entry) = entry else {
                    stats.errors += 1;
                    continue;
                };
                let Ok(ft) = entry.file_type() else {
                    stats.errors += 1;
                    continue;
                };
                if ft.is_dir() {
                    pending.push(entry.path());
                    continue;
                }
                if !ft.is_file() {
                    continue;
                }
                files += 1;
                let file = entry.file_name();
                let Some(name) = file.to_str() else {
                    continue;
                };
                let Some((original, ext)) = name.rsplit_once('.') else {
                    continue;
                };
                if !ext.eq_ignore_ascii_case("vhush") {
                    continue;
                }
                found += 1;
                // The stripped name must remain a single normal path component for restoration.
                if original.is_empty()
                    || Path::new(original).file_name().and_then(|n| n.to_str()) != Some(original)
                {
                    stats.skipped += 1;
                    continue;
                }
                let path = entry.path();
                let Some(key) = path.to_str() else {
                    stats.skipped += 1;
                    continue;
                };
                if known.contains(key) {
                    stats.existing += 1;
                    continue;
                }
                let mut header = Vec::with_capacity(8);
                if File::open(&path)
                    .and_then(|f| f.take(8).read_to_end(&mut header))
                    .is_err()
                {
                    stats.errors += 1;
                    stats.skipped += 1;
                    continue;
                }
                candidates.push(Candidate {
                    path: key.into(),
                    name: original.into(),
                    parent: dir.to_string_lossy().into_owned(),
                    encrypted: header == magic,
                });
            }
        }
    }
    progress(files, found, stats.volumes);
    (stats, candidates)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn full_scan_is_read_only_skips_links_and_handles_existing_and_deep_files() {
        let root = std::env::temp_dir().join(format!(
            "vh-scan-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&root).unwrap();
        let sd = root.join("sd");
        let internal = root.join("internal");
        let deep = sd.join(".hidden/a/b/c/d/e");
        fs::create_dir_all(&deep).unwrap();
        fs::create_dir(&internal).unwrap();
        let known = internal.join("seen.mp4.vhush");
        fs::write(&known, b"seen").unwrap();
        fs::write(deep.join("clip.mp4.VHUSH"), b"VHUSH1\0\0ciphertext").unwrap();
        fs::write(sd.join("clip.mp4.vhush"), b"x").unwrap();
        fs::write(sd.join("..vhush"), b"bad").unwrap();
        fs::write(sd.join("other.vdhsh"), b"ignore").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&sd, deep.join("cycle")).unwrap();
        let roots = vec![internal.clone(), sd.clone(), sd.clone()];
        let mut keys = HashSet::from([known.to_str().unwrap().into()]);
        let (s, items) = discover(roots.clone(), &keys, b"VHUSH1\0\0", |_, _, _| {});
        assert_eq!(
            (s.volumes, s.errors, s.existing, s.skipped, items.len()),
            (2, 0, 1, 1, 2)
        );
        assert_eq!(items.iter().filter(|v| v.encrypted).count(), 1);
        for v in items {
            assert_eq!(v.name, "clip.mp4");
            assert!(Path::new(&v.parent).is_dir());
            keys.insert(v.path);
        }
        let (s, items) = discover(roots, &keys, b"VHUSH1\0\0", |_, _, _| {});
        assert!(items.is_empty());
        assert_eq!(s.existing, 3);
        assert_eq!(
            fs::read(deep.join("clip.mp4.VHUSH")).unwrap(),
            b"VHUSH1\0\0ciphertext"
        );
        fs::remove_dir_all(&root).unwrap();
    }
}

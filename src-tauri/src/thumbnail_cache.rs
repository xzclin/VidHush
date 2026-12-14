//! Private, versioned thumbnail cache. No source paths, JPEGs, or plaintext
//! video files are written to shared storage. The directory never doubles as
//! the playback cache. Caller serializes mutations (including key creation).
use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use rand::RngCore;
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

pub(super) const MAX_JPEG: usize = 256 * 1024;
const MAGIC: &[u8; 4] = b"VHT1";
const OVERHEAD: usize = 4 + 12 + 16;

pub(super) struct Cache {
    pub(super) root: PathBuf,
    pub(super) entries: PathBuf,
}

impl Cache {
    pub(super) fn new(root: PathBuf) -> Self {
        Self {
            entries: root.join("entries"),
            root,
        }
    }

    /// Install a random per-install seed atomically. Neither the public vault
    /// index nor the password verifier is used as the no-password cache key.
    pub(super) fn key(&self, master: Option<&[u8; 32]>) -> Result<[u8; 32], String> {
        fs::create_dir_all(&self.entries).map_err(io_err)?;
        let path = self.root.join("seed");
        let mut seed = [0u8; 32];
        match File::open(&path) {
            Ok(mut f) => {
                if f.metadata().map_err(io_err)?.len() != 32 {
                    return Err("封面缓存密钥损坏".into());
                }
                f.read_exact(&mut seed).map_err(io_err)?;
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                rand::rngs::OsRng
                    .try_fill_bytes(&mut seed)
                    .map_err(|_| "无法生成封面密钥")?;
                let mut f = tempfile::NamedTempFile::new_in(&self.root).map_err(io_err)?;
                f.write_all(&seed).map_err(io_err)?;
                f.as_file().sync_all().map_err(io_err)?;
                f.persist_noclobber(&path).map_err(|e| io_err(e.error))?;
            }
            Err(e) => return Err(io_err(e)),
        }
        let mut hash = Sha256::new();
        hash.update(b"vidhush/thumbnail/key/v1");
        hash.update(seed);
        if let Some(master) = master {
            hash.update(master);
        }
        Ok(hash.finalize().into())
    }

    pub(super) fn get_or_generate<F>(
        &self,
        id: &str,
        key: &[u8; 32],
        generate: F,
    ) -> Result<Vec<u8>, String>
    where
        F: FnOnce() -> Result<Vec<u8>, String>,
    {
        let path = self.entries.join(id);
        let cipher = Aes256Gcm::new(key.into());
        match File::open(&path) {
            Ok(file) => {
                let mut blob = Vec::new();
                file.take((MAX_JPEG + OVERHEAD + 1) as u64)
                    .read_to_end(&mut blob)
                    .map_err(io_err)?;
                if (OVERHEAD..=MAX_JPEG + OVERHEAD).contains(&blob.len()) && &blob[..4] == MAGIC {
                    if let Ok(jpeg) = cipher.decrypt(
                        Nonce::from_slice(&blob[4..16]),
                        Payload {
                            msg: &blob[16..],
                            aad: id.as_bytes(),
                        },
                    ) {
                        if valid_jpeg(&jpeg) {
                            return Ok(jpeg);
                        }
                    }
                }
                // Stale key, truncated or tampered entry: never return unauthenticated bytes.
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(e) => return Err(io_err(e)),
        }
        let jpeg = generate()?;
        if !valid_jpeg(&jpeg) {
            return Err("封面 JPEG 无效或过大".into());
        }
        let mut nonce = [0; 12];
        rand::rngs::OsRng
            .try_fill_bytes(&mut nonce)
            .map_err(|_| "无法生成封面随机数")?;
        let sealed = cipher
            .encrypt(
                Nonce::from_slice(&nonce),
                Payload {
                    msg: &jpeg,
                    aad: id.as_bytes(),
                },
            )
            .map_err(|_| "封面加密失败")?;
        let mut tmp = tempfile::NamedTempFile::new_in(&self.entries).map_err(io_err)?;
        tmp.write_all(MAGIC)
            .and_then(|_| tmp.write_all(&nonce))
            .and_then(|_| tmp.write_all(&sealed))
            .map_err(io_err)?;
        tmp.persist(&path).map_err(|e| io_err(e.error))?;
        Ok(jpeg)
    }

    pub(super) fn clear(&self) -> Result<u64, String> {
        let files = match fs::read_dir(&self.entries) {
            Ok(files) => files,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(0),
            Err(e) => return Err(io_err(e)),
        };
        let mut freed = 0;
        for item in files {
            let item = item.map_err(io_err)?;
            if item.file_type().map_err(io_err)?.is_file() {
                let size = item.metadata().map_err(io_err)?.len();
                fs::remove_file(item.path()).map_err(io_err)?;
                freed += size;
            }
        }
        Ok(freed)
    }
}

pub(super) fn fingerprint(path: &Path, md: &fs::Metadata) -> String {
    let mut hash = Sha256::new();
    hash.update(b"vidhush/thumbnail/frame360/v1\0");
    hash.update(path.as_os_str().as_encoded_bytes());
    hash.update(md.len().to_be_bytes());
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        for n in [
            md.dev(),
            md.ino(),
            md.mtime() as u64,
            md.mtime_nsec() as u64,
            md.ctime() as u64,
            md.ctime_nsec() as u64,
        ] {
            hash.update(n.to_be_bytes());
        }
    }
    #[cfg(not(unix))]
    if let Ok(time) = md.modified().and_then(|t| {
        t.duration_since(std::time::UNIX_EPOCH)
            .map_err(std::io::Error::other)
    }) {
        hash.update(time.as_nanos().to_be_bytes());
    }
    format!("{:x}", hash.finalize())
}

fn valid_jpeg(bytes: &[u8]) -> bool {
    (4..=MAX_JPEG).contains(&bytes.len())
        && bytes.starts_with(&[255, 216])
        && bytes.ends_with(&[255, 217])
}

pub(super) fn io_err(e: std::io::Error) -> String {
    format!("读写封面缓存失败: {e}")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn private_cache_authentication_hits_clear_isolation() {
        let d = tempfile::tempdir().unwrap();
        let play = d.path().join("play.mp4");
        fs::write(&play, b"playing").unwrap();
        let cache = Cache::new(d.path().join("covers"));
        let key = cache.key(None).unwrap();
        assert_eq!(key, cache.key(None).unwrap());
        assert_ne!(key, cache.key(Some(&[7; 32])).unwrap());
        let jpeg = || Ok([&[255, 216][..], b"plain JPEG body", &[255, 217]].concat());
        let bytes = cache.get_or_generate("a", &key, jpeg).unwrap();
        let sealed = fs::read(cache.entries.join("a")).unwrap();
        assert!(!sealed.windows(bytes.len()).any(|sl| sl == bytes));
        assert_eq!(
            cache
                .get_or_generate("a", &key, || panic!("cache hit decoded a frame"))
                .unwrap(),
            bytes
        );
        fs::write(cache.entries.join("b"), &sealed).unwrap();
        assert!(
            cache
                .get_or_generate("b", &key, || Err("rejected swap".into()))
                .is_err()
        );
        fs::write(cache.entries.join("a"), b"broken").unwrap();
        assert_eq!(cache.get_or_generate("a", &key, jpeg).unwrap(), bytes);
        assert_ne!(fs::read(cache.entries.join("a")).unwrap(), sealed);
        assert_eq!(cache.clear().unwrap(), 2 * sealed.len() as u64);
        assert_eq!(cache.clear().unwrap(), 0);
        assert!(play.exists());
    }
}

use crate::file_transfer::{self, free_path};
use aes_gcm::{
    Aes256Gcm, Nonce,
    aead::{AeadInPlace, KeyInit},
};
use rand::RngCore;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{BufReader, BufWriter, Read, Write},
    path::{Path, PathBuf},
};
pub(crate) const MAGIC: &[u8; 8] = b"VHUSH1\x00\x00";
const HEADER_LEN: usize = 32; // magic 8 + salt 16 + nonce_prefix 4 + chunk 4
pub(crate) const CHUNK: usize = 4 * 1024 * 1024;
fn file_key(master: &[u8; 32], salt: &[u8]) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(master);
    h.update(salt);
    let out = h.finalize();
    let mut key = [0u8; 32];
    key.copy_from_slice(&out[..32]);
    key
}

fn make_nonce(prefix: &[u8; 4], index: u64) -> [u8; 12] {
    let mut n = [0u8; 12];
    n[..4].copy_from_slice(prefix);
    n[4..].copy_from_slice(&index.to_be_bytes());
    n
}

fn chunk_aad(index: u64) -> [u8; 13] {
    let mut aad = [0u8; 13];
    aad[..5].copy_from_slice(b"VHUSH");
    aad[5..].copy_from_slice(&index.to_be_bytes());
    aad
}

// VHUSH1 wire layout is unchanged: header, then ciphertext || 16-byte tag per chunk.
pub(crate) fn encrypt_move(
    src: &Path,
    dst: &Path,
    master: &[u8; 32],
    len: u64,
    progress: &mut file_transfer::Progress<'_>,
) -> Result<PathBuf, String> {
    progress("encrypting", 0);
    file_transfer::staged_move(src, dst, len, progress, |input, output, progress| {
        let mut salt = [0u8; 16];
        let mut prefix = [0u8; 4];
        rand::thread_rng().fill_bytes(&mut salt);
        rand::thread_rng().fill_bytes(&mut prefix);
        let key = file_key(master, &salt);
        let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| "密钥长度错误".to_string())?;
        let mut header = [0u8; HEADER_LEN];
        header[..8].copy_from_slice(MAGIC);
        header[8..24].copy_from_slice(&salt);
        header[24..28].copy_from_slice(&prefix);
        header[28..32].copy_from_slice(&(CHUNK as u32).to_le_bytes());
        output
            .write_all(&header)
            .map_err(|e| format!("写入文件头失败: {e}"))?;

        let mut buf = vec![0u8; len.min(CHUNK as u64) as usize + 16];
        let mut left = len;
        let mut index = 0;
        while left > 0 {
            let n = left.min(CHUNK as u64) as usize;
            input
                .read_exact(&mut buf[..n])
                .map_err(|e| format!("读取失败: {e}"))?;
            let nonce = make_nonce(&prefix, index);
            let tag = cipher
                .encrypt_in_place_detached(
                    Nonce::from_slice(&nonce),
                    &chunk_aad(index),
                    &mut buf[..n],
                )
                .map_err(|_| "加密失败".to_string())?;
            buf[n..n + 16].copy_from_slice(&tag);
            output
                .write_all(&buf[..n + 16])
                .map_err(|e| format!("写入失败: {e}"))?;
            progress("encrypting", n as u64);
            left -= n as u64;
            index += 1;
        }
        Ok(())
    })
}

pub(crate) fn decrypt_file(src: &Path, dst: &Path, master: &[u8; 32]) -> Result<PathBuf, String> {
    let input = File::open(src).map_err(|e| format!("打开失败: {}", e))?;
    let target = free_path(dst);
    if let Some(parent) = target.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let output = File::create_new(&target).map_err(|e| format!("创建失败: {}", e))?;
    // Do not retain a partial plaintext output on authentication or I/O failure.
    if let Err(e) = decrypt_into(input, output, master, 64 * 1024 * 1024, || true) {
        let _ = fs::remove_file(&target);
        return Err(e);
    }
    Ok(target)
}

/// Stream the existing VHUSH1 format into a caller-owned output (including anonymous files).
pub(crate) fn decrypt_into(
    input: File,
    output: File,
    master: &[u8; 32],
    max_chunk: usize,
    active: impl Fn() -> bool,
) -> Result<(), String> {
    let mut reader = BufReader::new(input);
    let mut header = [0u8; HEADER_LEN];
    reader
        .read_exact(&mut header)
        .map_err(|_| "文件已损坏或未加密".to_string())?;
    if &header[..8] != MAGIC {
        return Err("不是 VidHush 加密文件".into());
    }
    let mut salt = [0u8; 16];
    salt.copy_from_slice(&header[8..24]);
    let mut prefix = [0u8; 4];
    prefix.copy_from_slice(&header[24..28]);
    let chunk = u32::from_le_bytes([header[28], header[29], header[30], header[31]]) as usize;
    let chunk = if chunk == 0 || chunk > 64 * 1024 * 1024 {
        CHUNK
    } else {
        chunk
    };

    if chunk > max_chunk {
        return Err("视频分块过大".into());
    }
    let key = file_key(master, &salt);
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| "密钥长度错误".to_string())?;

    let mut writer = BufWriter::new(output);
    let mut buf = vec![0u8; chunk + 16];
    let mut index: u64 = 0;
    loop {
        if !active() {
            return Err("解锁状态已变化".into());
        }
        let mut filled = 0usize;
        let want = chunk + 16;
        while filled < want {
            match reader.read(&mut buf[filled..]) {
                Ok(0) => break,
                Ok(n) => filled += n,
                Err(e) => return Err(format!("读取失败: {}", e)),
            }
        }
        if filled == 0 {
            break;
        }
        if filled < 16 {
            return Err("加密文件不完整".into());
        }
        let nonce = make_nonce(&prefix, index);
        let aad = chunk_aad(index);
        let (ct, tag) = buf[..filled].split_at_mut(filled - 16);
        cipher
            .decrypt_in_place_detached(
                Nonce::from_slice(&nonce),
                &aad,
                ct,
                aes_gcm::Tag::from_slice(tag),
            )
            .map_err(|_| "解密失败：密码不对或文件被改过".to_string())?;
        writer.write_all(ct).map_err(|e| format!("写入失败: {e}"))?;
        index += 1;
        if filled < want {
            break;
        }
    }
    writer.flush().map_err(|e| format!("写入失败: {e}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use aes_gcm::aead::{Aead, Payload};
    #[test]
    fn aes_records_match_vhush1_and_reject_tampering() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("clip.mp4");
        let dst = dir.path().join("clip.mp4.vhush");
        let key = [0x73; 32];
        let plain = vec![0x89; CHUNK + 17];
        fs::write(&src, &plain).unwrap();
        let mut events = Vec::new();
        let target = encrypt_move(&src, &dst, &key, plain.len() as u64, &mut |p, n| {
            events.push((p, n))
        })
        .unwrap();
        assert_eq!(
            events,
            [
                ("encrypting", 0),
                ("encrypting", CHUNK as u64),
                ("encrypting", 17),
                ("finalizing", 0)
            ]
        );
        assert!(!src.exists());
        let mut encoded = fs::read(&target).unwrap();
        assert_eq!(&encoded[..8], b"VHUSH1\0\0");
        assert_eq!(
            u32::from_le_bytes(encoded[28..32].try_into().unwrap()),
            4194304
        );
        let cipher = Aes256Gcm::new_from_slice(&file_key(&key, &encoded[8..24])).unwrap();
        // Independent legacy allocating decoder, including exact counter and AAD byte order.
        for (i, chunk) in encoded[32..].chunks(4194304 + 16).enumerate() {
            let idx = (i as u64).to_be_bytes();
            let nonce = [&encoded[24..28], &idx].concat();
            let aad = [&b"VHUSH"[..], &idx].concat();
            assert_eq!(
                cipher
                    .decrypt(
                        Nonce::from_slice(&nonce),
                        Payload {
                            msg: chunk,
                            aad: &aad
                        }
                    )
                    .unwrap(),
                plain.chunks(CHUNK).nth(i).unwrap()
            );
        }
        assert_eq!(
            fs::read(decrypt_file(&target, &src, &key).unwrap()).unwrap(),
            plain
        );
        *encoded.last_mut().unwrap() ^= 1;
        fs::write(&target, encoded).unwrap();
        let failed = dir.path().join("failed.mp4");
        assert!(decrypt_file(&target, &failed, &key).is_err());
        assert!(!failed.exists());
    }
}

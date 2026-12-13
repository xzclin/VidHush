# VidHush

> Hush, for your private moments.

VidHush 是一款 Android 视频私密工具：把视频的后缀改成只有本应用识别的 `.vhush`，或直接做 AES-256 加密，按分类整理，在应用内查看/播放，随时解除私密还原原文件。

基于 **Tauri v2 + React + Rust**，APK 由 GitHub Actions 构建。

## 功能

- **改名隐藏**：`movie.mp4` → `movie.mp4.vhush`，系统相册/播放器不再显示，原扩展名保留在文件名里，即使换了手机也能手动还原
- **AES-256 加密**（可选）：分块 AES-256-GCM 加密，PBKDF2-HMAC-SHA256 派生密钥，密码不落盘
- **分类管理**：新建/重命名/删除分类，多选批量移动
- **内置播放**：播放时临时还原、关闭后自动重新隐藏
- **存储位置可选**：原地保存，或统一收纳到指定目录（支持选择 SD 卡卷）
- **默认播放器可选**：内置播放器 / 系统播放器
- **可恢复**：解除私密后文件回到原来的目录和文件名

## 目录结构

```
src/                  React 界面（列表 / 添加 / 播放 / 设置）
src/lib/api.ts        invoke 封装与类型
src-tauri/src/lib.rs  Rust 后端：扫描、改名、加密、分类索引
scripts/patch-android.mjs  给生成的 Android 工程打权限补丁
.github/workflows/android.yml  构建 APK
```

## 本地开发

需要 Node 20+、pnpm、Rust、以及 Tauri 的桌面依赖。

```bash
pnpm install
pnpm tauri dev        # 桌面预览
pnpm tauri android dev
```

## 构建 APK

推送到 `main` 后 GitHub Actions 自动构建，产物在 Actions → `vidhush-debug-apk`。

也可以在装好 Android SDK/NDK 的机器上：

```bash
pnpm install
pnpm tauri android init
node scripts/patch-android.mjs
pnpm tauri android build --debug --apk --target aarch64
```

产出的 debug APK 用 debug 证书签名，可直接安装（需要允许「安装未知来源应用」）。

## 权限说明

应用需要 **所有文件访问权限**（`MANAGE_EXTERNAL_STORAGE`），因为要直接对 `/storage/emulated/0` 和 SD 卡上的视频文件改名。首次启动会自动跳出授权页。

这个权限不在 Google Play 常规允许范围内，VidHush 定位为自用/侧载应用。

## 数据与隐私

- 索引文件：应用私有目录 `vidhush.json`，只存路径、分类、时间等元数据
- 加密密钥：由密码派生，只存在内存中；应用退出即锁定
- 不联网、不上传、无统计

## 已知限制

- 加密模式播放需要先把文件解密到应用缓存，大文件首次播放会慢，且瞬时占用额外空间
- 播放中途强制杀进程，文件可能短暂停留在「未隐藏」状态（重新打开播放一次或手动解除/隐藏即可恢复）
- 内置播放器依赖系统 WebView 的解码能力，MKV/HEVC 建议切「系统播放器」

## License

MIT

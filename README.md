# VidHush

> 视频私密器：把不想出现在系统相册里的视频，留在你自己手里。

[![Android build](https://github.com/xzclin/VidHush/actions/workflows/android.yml/badge.svg)](https://github.com/xzclin/VidHush/actions/workflows/android.yml)

VidHush 是一款面向 Android 的本地视频私密管理工具。它可以把视频改成只有本应用识别的 `.vhush` 后缀，或使用 AES-256 加密，再按分类整理、查看封面、在应用内或外部播放器中播放，并随时解除私密还原。

当前正式版：**v1.0.0**

下载安装包：[GitHub Releases](https://github.com/xzclin/VidHush/releases/latest)

技术栈：**Tauri v2 + SolidJS + Tailwind CSS + Rust + Android Kotlin 插件**。应用无需注册账号，不联网、不上传视频、不含统计组件。

## v1.0.0 更新内容

- 新增加密的持久化封面缓存：每段视频首次抽帧后保存在应用私有目录，再次浏览直接读取，不再重复抽帧。
- 修复已解密的私密视频无法显示封面的问题；加密与仅改后缀两种模式都接入真实视频封面。
- 列表、网格两种视图都显示封面，并按可见范围懒加载。
- 设置中区分「播放临时文件」和「封面缓存」，可以分别查看大小、单独清理；清理封面不会删除视频或其他缓存。
- 修复 Android 启动图标：普通、圆形、自适应图标统一使用 **C · 渐变锁** 设计。
- 修复 SD 卡视频导入：正确解析 ExternalStorageProvider 文档路径，不再把 SD 卡视频误判为云端文件。
- 优化多选大文件导入：选择阶段不再在主线程同步解码视频帧，隐藏任务改到后台线程执行，避免卡顿和内存峰值导致的闪退。
- 完善 GitHub Release 流程：推送 `v*` 标签后自动构建、签名并发布 APK 与校验文件。

## 功能

- **两种隐藏方式**
  - **改后缀**：例如 `movie.mp4` → `movie.mp4.vhush`，不改动内容。系统相册和普通播放器通常不再显示；移除后缀即可手动还原。
  - **AES-256 加密**：使用分块 AES-256-GCM 加密容器，文件头标记为 `VHUSH1`。没有密码时无法恢复原始视频。
- **导入与分类**：通过 Android 系统文件/媒体选择器选择视频，支持多选；支持新建分类、重命名、删除分类和批量移动。
- **封面与视图**：列表和网格视图都显示视频真实画面；支持从设置中单独清理封面缓存。
- **内置播放器**：支持双指缩放、播放速度选择、长按加速；播放前按需临时解密或还原。
- **外部播放器**：可选择系统中已安装的视频播放器，或每次由系统弹出选择面板。
- **存储位置**：可以原地隐藏，也可以统一收纳到自定义目录，路径支持内部存储和 SD 卡。
- **密码与生物识别**：密码用于派生加解密密钥；支持指纹/人脸解锁，使用 Android BiometricPrompt 和 Android Keystore。
- **卸载/重装保留**：隐藏的视频、外部索引和密码校验信息保存在共享存储中，重装后仍可继续使用；生物识别绑定和应用私有缓存会随卸载清除，需要重新录入。
- **深色界面**：界面简洁、无表情符号；总存储占用集中显示在「设置 → 存储」。

## 安装

1. 从 [GitHub Releases](https://github.com/xzclin/VidHush/releases/latest) 下载 `VidHush-1.0.0.apk`。
2. 在 Android 上允许浏览器或文件管理器安装未知来源应用。
3. 首次启动时按提示授予「所有文件访问权限」，否则无法直接对 `/storage/emulated/0` 和 SD 卡上的视频改名或加解密。
4. 从 0.2.x 升级时可以直接**覆盖安装**，无需卸载；旧版的文件和索引会继续使用。

> 请保留同一份安装签名。卸载后重新安装如果签名不同，系统会要求先卸载旧版，而卸载会清除应用私有的生物识别绑定和缓存。

## 使用

### 添加与隐藏

1. 在主界面点击添加按钮，用系统选择器选择一个或多个视频。
2. 在「设置 → 加密 → 加密方式」选择：
   - **改后缀**：不设置密码即可使用，适合只需要从相册中隐藏的场景；
   - **AES-256**：需要先设置密码，视频会加密后保存。
3. 选择分类后确认，视频会从原位置移动到私密库，或只改变后缀（取决于存储设置）。
4. 主界面可切换列表/网格视图，按分类筛选，多选后进行移动、解除私密或删除。

### 解除私密

- 在视频的更多菜单中选择「解除私密」，原文件会尽量恢复到原来的目录和文件名。
- 如果原目录已有同名文件，会自动使用带 `-1`、`-2` 等后缀的新文件名，不会覆盖已有文件。
- 改后缀模式也可以直接在文件管理器中删除 `.vhush` 后缀恢复原文件；AES 模式必须使用 VidHush 并输入正确密码。

### 封面缓存

- 封面只在视频进入可见范围时生成，并保存在应用私有目录，后续浏览直接复用。
- 封面文件本身也经过加密，不会在共享存储中留下普通图片。
- 在「设置 → 存储 → 清理封面缓存」只会删除封面，不会删除私密视频；再次浏览时会重新生成。
- 「播放临时文件」和封面缓存是两个独立区域，清理其中一个不会影响另一个。

### 播放

- 内置播放器支持双指缩放、播放速度调整和长按加速。
- 如果设备 WebView 不支持某个视频的编码（例如部分 MKV/HEVC），可以在「设置 → 播放 → 默认播放器」切换到系统播放器，并指定已安装的播放器应用。
- 播放结束或退出播放后，应用会重新隐藏/加密临时文件；如遇异常中断，可在设置中清理播放临时文件，或在私密库中重新处理对应视频。

### 密码与生物识别

1. 在「设置 → 加密」设置密码（至少 4 位），然后才能使用 AES-256 模式。
2. 在「设置 → 解锁」开启指纹/人脸解锁。开启时会使用当前密码导出的密钥，通过 Android BiometricPrompt 绑定到 Android Keystore。
3. 卸载应用、清除应用数据或重新录入生物特征后，需要重新开启生物识别解锁；密码仍可用于解锁。

## 数据与隐私

### 文件位置

- **私密视频**：默认留在原目录，只改后缀；也可以在设置中指定统一私密目录。SD 卡路径一般形如 `/storage/XXXX-XXXX/VidHush`。
- **索引与密码校验**：`/storage/emulated/0/.vidhush/vidhush.json`，同目录下有 `.nomedia`，避免媒体扫描器展示。这里保存分类、路径、原始目录、加密方式、盐值和密码校验值，不保存明文密码。
- **封面缓存**：应用私有目录 `no_backup/vidhush-covers-v1`（Android 对应 `Context.dataDir/no_backup/vidhush-covers-v1`）。条目使用 AES-256-GCM 认证加密，缓存键包含视频身份信息；不保存明文视频或明文封面。
- **播放临时文件**：应用私有 cache 目录中的临时文件；播放结束或清理时删除。强制杀进程可能让临时文件短暂残留，可在「设置 → 存储」清理。
- **生物识别秘密**：保存在 Android Keystore 和应用私有区域，不进入共享索引；卸载后失效。

### 安全边界

- **改后缀不是加密**。它只是让普通相册/播放器忽略文件。任何拥有「所有文件访问」权限的应用、电脑上的文件浏览器，仍然可以发现和读取这些文件。
- **AES-256 模式提供真正的加密**。密码不会写入磁盘，但为了校验密码，索引中会保存盐值和派生密钥的校验值；请使用足够强的密码，避免被离线猜测。
- **应用不联网、不上传、不含统计**。私密视频不会离开设备。
- 应用本身的密码和生物识别用于保护私密库入口；它不能阻止拥有系统级权限的人查看设备上的数据。

### 卸载、重装与备份

- 卸载应用不会删除共享存储中的 `.vhush` / 加密文件，也不会删除 `.vidhush/vidhush.json`，因此隐藏的视频和密码校验信息可以保留。
- 卸载会删除应用私有数据，包括封面缓存、播放临时文件和生物识别绑定；重装后重新浏览即可重新生成封面，生物识别需要重新开启。
- 如果希望保留分类和路径信息，请备份 `.vidhush` 目录；如果只需要保留视频，文件本身也仍然存在。
- AES 加密视频没有密码无法恢复。请妥善保存密码；VidHush 无法找回忘记的密码。
- 在改后缀模式下，如果 `.vidhush` 索引丢失，仍可以在文件管理器中手动移除 `.vhush` 后缀恢复文件，但分类和原始目录信息会丢失。

## 权限说明

VidHush 需要以下权限：

- **所有文件访问权限（MANAGE_EXTERNAL_STORAGE）**：用于直接对内部存储和 SD 卡上的视频文件改名、移动、加密和解密。
- **读取媒体视频权限（READ_MEDIA_VIDEO）**：在较新 Android 版本上配合系统媒体选择器使用。
- 旧版 Android 的读写外部存储权限（带最大版本限制）。
- **生物识别权限**：仅在用户开启指纹/人脸解锁时使用。
- **忽略电池优化**：用于减少后台任务被系统中断的情况。

VidHush 定位为自用/侧载应用，使用「所有文件访问权限」不符合 Google Play 常规分发政策，因此不通过 Google Play 发布。

## 已知限制

- 只有 Android 是正式支持的目标平台；桌面端仅用于开发和界面预览。
- AES 模式播放需要先把视频临时解密到应用 cache，较大视频首次播放会占用额外时间和空间。
- 内置播放器依赖系统 WebView 和系统媒体解码器；部分格式或编码可能无法播放，建议使用外部播放器。
- 播放过程中如果系统强制杀死应用，改后缀模式下的临时原文件可能短暂停留在未隐藏状态，AES 模式也可能留下临时文件；重新打开应用后在设置中清理，或重新处理对应视频。
- 应用不能防止 root、调试、屏幕录制或系统级监控。
- 生物识别绑定、封面缓存和播放缓存属于应用私有数据，卸载或清除应用数据后会丢失。

## 开发

### 环境要求

- Node.js 20+
- pnpm 11+
- Rust stable
- Tauri CLI 2.x
- Android 开发：JDK 17、Android SDK（API 35）、Android NDK 27
- 自行构建 Android APK 需要完整的 Android SDK/NDK 环境；仓库的 GitHub Actions 已配置好这些工具。

### 常用命令

```bash
pnpm install
pnpm dev              # 浏览器演示模式
pnpm build            # 类型检查并构建前端
pnpm test:covers      # 封面请求队列回归测试
pnpm tauri android dev
```

浏览器演示模式使用 `public/demo` 中的公开素材，只用于检查界面和交互，不代表 Android 原生取帧、播放器或生物识别能力。

### 构建 Android APK（本地）

```bash
pnpm install
pnpm tauri android init --ci
node scripts/patch-android.mjs
pnpm tauri android build --apk --target aarch64
```

`scripts/patch-android.mjs` 会在生成的 Android 工程中写入存储权限、FileProvider、Kotlin 插件、播放器查询配置，并从 `brand/logo-gradient.png` 生成普通、圆形和自适应启动图标。

APK 产物通常位于 `src-tauri/gen/android/app/build/outputs/apk/` 下。Android 生成的工程目录不提交到仓库，由 CI 或本地 `tauri android init` 重新生成。

## GitHub Actions 与发布

工作流位于 `.github/workflows/android.yml`：

- 推送到 `main`：安装依赖、运行封面回归测试、生成 Android 工程、打补丁、构建并签名 APK，然后作为 Actions artifact 上传。
- 推送到 `v*` 标签：在构建成功后额外创建 GitHub Release，上传 `VidHush-<版本>.apk` 和 `SHA256SUMS.txt`。

发布新版本的步骤：

1. 同步更新 `package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json` 和设置页中的版本号。
2. 运行 `pnpm test:covers && pnpm build`。
3. 提交并推送到 `main`。
4. 创建并推送标签，例如：

```bash
git tag v1.0.0
git push origin v1.0.0
```

发布签名需要保持同一证书，才能让旧版本用户直接覆盖升级。当前仓库使用固定的项目 Android 签名配置；签名材料和口令属于发布敏感信息，不应公开分享，生产环境建议迁移到 GitHub Secrets 管理。

## 项目结构

```text
src/                         SolidJS 界面
  App.tsx                    私密库、列表/网格、操作面板
  Settings.tsx               设置、存储与缓存管理
  Player.tsx                 内置播放器与手势
  lib/api.ts                 Tauri invoke 封装和演示模式
  lib/thumbs.ts              封面请求队列与清理
android/                     Android Kotlin 插件与构建补丁工具
  ThumbnailPlugin.kt         原生抽帧（通过文件描述符）
  VaultPickerPlugin.kt       系统媒体选择器、播放器发现与外部播放
  BiometricPlugin.kt         生物识别与 Keystore
src-tauri/src/lib.rs         Rust 后端：索引、改名、加密、分类、播放
src-tauri/src/thumbnail.rs   封面请求、权限校验和匿名临时文件
src-tauri/src/thumbnail_cache.rs  加密封面缓存
scripts/patch-android.mjs    Android 工程后处理与图标生成
brand/                       配色、渐变锁图标与生成脚本
.github/workflows/android.yml  CI 构建与 GitHub Release 发布
```

## 技术说明

- **加密格式**：每个 AES 加密视频包含 `VHUSH1` 头、随机盐、随机 nonce 前缀和分块数据；分块大小为 4 MiB。主密钥由密码通过 PBKDF2-HMAC-SHA256（120,000 轮）派生，每个文件再派生独立密钥。
- **密码校验**：密码校验信息只用于验证输入是否正确；密码本身不保存。忘记密码无法恢复 AES 文件。
- **封面生成**：Android 端通过 Kotlin 原生代码取得视频帧，Rust 端按条目身份和文件变化指纹生成缓存键；缓存命中时不会重新解密或抽帧。
- **文件访问范围**：播放器文件访问仅开放共享存储、SD 卡和播放临时文件，并拒绝应用私有封面目录、`/proc` 等路径。

## 贡献与反馈

欢迎提交 Issue 或 Pull Request。报告问题时请说明 Android 版本、设备型号、VidHush 版本、视频格式以及使用的播放器；请勿在公开 Issue 中上传私密视频或包含个人路径的截图。

## License

MIT

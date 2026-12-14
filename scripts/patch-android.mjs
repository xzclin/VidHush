// 给 tauri 生成的 Android 工程打补丁：
// 1) 清单里加「所有文件访问」相关权限
// 2) MainActivity 里在缺权限时自动跳转授权页
// 幂等：重复执行不会重复插入。
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const GEN = path.resolve("src-tauri/gen/android");
const MARK = "VIDHUSH_PATCH";

function walk(dir, out = []) {
  for (const name of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, name.name);
    if (name.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

if (!fs.existsSync(GEN)) {
  console.error("[patch] 未找到 src-tauri/gen/android，请先执行 pnpm tauri android init");
  process.exit(1);
}

const files = walk(GEN);

// ---------- AndroidManifest ----------
const manifestPath = files.find((f) => f.endsWith("app/src/main/AndroidManifest.xml"));
if (!manifestPath) {
  console.error("[patch] 找不到 AndroidManifest.xml");
  process.exit(1);
}
let manifest = fs.readFileSync(manifestPath, "utf8");

// init installs the Tauri template's mipmaps. Generate from the approved PNG
// after init, isolating the CLI's desktop/iOS outputs from the checkout.
const logo = path.resolve("brand/logo-gradient.png");
const res = path.join(path.dirname(manifestPath), "res");
const tempRoot = fs.realpathSync(os.tmpdir());
const temp = fs.mkdtempSync(path.join(tempRoot, "vidhush-icons-"));
try {
  const cli = createRequire(import.meta.url).resolve("@tauri-apps/cli/tauri.js");
  const out = path.join(temp, "icons");
  execFileSync(process.execPath, [cli, "icon", logo, "--output", out], { stdio: "inherit" });
  fs.cpSync(path.join(out, "android"), res, { recursive: true });
  const adaptive = path.join(res, "mipmap-anydpi-v26");
  fs.copyFileSync(path.join(adaptive, "ic_launcher.xml"), path.join(adaptive, "ic_launcher_round.xml"));
} finally {
  if (fs.realpathSync(temp) === temp && path.dirname(temp) === tempRoot && path.basename(temp).startsWith("vidhush-icons-")) {
    fs.rmSync(temp, { recursive: true });
  }
}
const applicationTag = /<application\b[^>]*>/;
if (!applicationTag.test(manifest)) throw new Error("[patch] 清单缺少 application");
manifest = manifest.replace(applicationTag, (tag) => tag
  .replace(/\s+android:(?:icon|roundIcon)\s*=\s*(?:"[^"]*"|'[^']*')/g, "")
  .replace("<application", '<application\n        android:icon="@mipmap/ic_launcher"\n        android:roundIcon="@mipmap/ic_launcher_round"'));
fs.writeFileSync(manifestPath, manifest);
console.log("[patch] 已从品牌原图生成 Android 启动图标（含 round / adaptive）:", logo);
if (!manifest.includes("MANAGE_EXTERNAL_STORAGE")) {
  const perms = `
    <!-- ${MARK}: VidHush 需要直接对 /sdcard 下的视频改名 -->
    <uses-permission android:name="android.permission.MANAGE_EXTERNAL_STORAGE" />
    <uses-permission android:name="android.permission.READ_MEDIA_VIDEO" />
    <uses-permission android:name="android.permission.READ_EXTERNAL_STORAGE" android:maxSdkVersion="32" />
    <uses-permission android:name="android.permission.WRITE_EXTERNAL_STORAGE" android:maxSdkVersion="28" />
    <uses-permission android:name="android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS" />
`;
  manifest = manifest.replace(/(<manifest[^>]*>)/, `$1\n${perms}`);
  fs.writeFileSync(manifestPath, manifest);
  console.log("[patch] 已写入存储权限:", manifestPath);
} else {
  console.log("[patch] 清单已有权限，跳过");
}

// ---------- 生物识别依赖 ----------
const appGradle = path.join(GEN, "app/build.gradle.kts");
if (fs.existsSync(appGradle)) {
  let gradle = fs.readFileSync(appGradle, "utf8");
  if (!gradle.includes("androidx.biometric")) {
    gradle = gradle.replace(
      /dependencies\s*\{/,
      (m) => `${m}\n    implementation("androidx.biometric:biometric:1.1.0")`,
    );
    fs.writeFileSync(appGradle, gradle);
    console.log("[patch] 已添加 androidx.biometric 依赖");
  }
}

// ---------- FileProvider + queries（调用系统播放器用） ----------
if (!manifest.includes("file_provider_paths") && !manifest.includes("androidx.core.content.FileProvider")) {
  const provider = `
    <!-- VIDHUSH_PATCH: 给外部播放器共享文件的 FileProvider -->
    <provider
      android:name="androidx.core.content.FileProvider"
      android:authorities="\${applicationId}.fileprovider"
      android:exported="false"
      android:grantUriPermissions="true">
      <meta-data
        android:name="android.support.FILE_PROVIDER_PATHS"
        android:resource="@xml/file_provider_paths" />
    </provider>
`;
  manifest = manifest.replace(/<\/application>/, `${provider}</application>`);
  if (!manifest.includes("<queries>")) {
    const queries = `
    <queries>
        <intent>
            <action android:name="android.intent.action.VIEW" />
            <data android:mimeType="video/*" />
        </intent>
    </queries>
`;
    manifest = manifest.replace(/(<application)/, `${queries}$1`);
  }
  fs.writeFileSync(manifestPath, manifest);
  console.log("[patch] 已加 FileProvider / queries");
}

const resXmlDir = path.join(path.dirname(manifestPath), "res", "xml");
fs.mkdirSync(resXmlDir, { recursive: true });
fs.writeFileSync(
  path.join(resXmlDir, "file_provider_paths.xml"),
  `<?xml version="1.0" encoding="utf-8"?>
<paths>
    <external-path name="external" path="." />
    <external-files-path name="ext_files" path="." />
    <files-path name="files" path="." />
    <cache-path name="cache" path="." />
</paths>
`,
);
console.log("[patch] 已写入 file_provider_paths.xml");

// ---------- MainActivity ----------
const activityPath = files.find((f) => f.endsWith("MainActivity.kt"));
if (!activityPath) {
  console.error("[patch] 找不到 MainActivity.kt");
  process.exit(1);
}
let activity = fs.readFileSync(activityPath, "utf8");
if (activity.includes(MARK)) {
  console.log("[patch] MainActivity 已打过补丁，跳过");
} else {
  const imports = `import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.Settings
`;
  // 去掉模板里已有的 android.os.Bundle 重复导入
  activity = activity.replace(/^import android\.os\.Bundle\s*$/m, "");
  activity = activity.replace(/(^package .*\n)/m, `$1\n${imports}\n`);

  const requestBlock = `
    // ${MARK}
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      if (!Environment.isExternalStorageManager()) {
        try {
          val intent = Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION)
          intent.data = Uri.parse("package:$packageName")
          startActivity(intent)
        } catch (e: Exception) {
          try {
            startActivity(Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION))
          } catch (e2: Exception) {
          }
        }
      }
    }`;

  if (/override fun onCreate\(savedInstanceState: Bundle\?\)\s*\{/.test(activity)) {
    activity = activity.replace(
      /(override fun onCreate\(savedInstanceState: Bundle\?\)\s*\{)/,
      `$1\n${requestBlock}\n`,
    );
  } else {
    // 没有 onCreate 就在类体末尾补一个
    const idx = activity.lastIndexOf("}");
    activity = `${activity.slice(0, idx)}
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)${requestBlock}
  }
${activity.slice(idx)}`;
  }
  fs.writeFileSync(activityPath, activity);
  console.log("[patch] 已写入权限引导:", activityPath);
}

// ---------- Gradle 仓库镜像（规避 Maven Central 429 限流） ----------
const mirrorsKotlin = `    maven { url = uri("https://maven.aliyun.com/repository/public") }
    maven { url = uri("https://maven.aliyun.com/repository/google") }
    maven { url = uri("https://maven.aliyun.com/repository/gradle-plugin") }
`;
const mirrorsGroovy = `    maven { url 'https://maven.aliyun.com/repository/public' }
    maven { url 'https://maven.aliyun.com/repository/google' }
    maven { url 'https://maven.aliyun.com/repository/gradle-plugin' }
`;
const gradleFiles = [
  "settings.gradle",
  "settings.gradle.kts",
  "build.gradle",
  "build.gradle.kts",
  "app/build.gradle",
  "app/build.gradle.kts",
  "buildSrc/settings.gradle",
  "buildSrc/settings.gradle.kts",
  "buildSrc/build.gradle",
  "buildSrc/build.gradle.kts",
]
  .map((f) => path.join(GEN, f))
  .filter((f) => fs.existsSync(f));
for (const f of gradleFiles) {
  let text = fs.readFileSync(f, "utf8");
  if (text.includes("aliyun")) continue;
  let changed = false;
  const mirrors = f.endsWith(".kts") ? mirrorsKotlin : mirrorsGroovy;
  text = text.replace(/repositories\s*\{/g, (m) => {
    changed = true;
    return m + "\n" + mirrors;
  });
  if (changed) {
    fs.writeFileSync(f, text);
    console.log("[patch] 已加 Gradle 镜像:", path.basename(f));
  }
}

// ---------- 复制原生插件（android/*.kt） ----------
const ktDir = path.resolve("android");
const activityFile = files.find((f) => f.endsWith("MainActivity.kt"));
if (fs.existsSync(ktDir) && activityFile) {
  const targetDir = path.dirname(activityFile);
  const activityText = fs.readFileSync(activityFile, "utf8");
  const pkg = (activityText.match(/^package\s+([\w.]+)/m) || [])[1] || "com.vidhush.app";
  for (const name of fs.readdirSync(ktDir)) {
    if (!name.endsWith(".kt")) continue;
    const src = path.join(ktDir, name);
    let kt = fs.readFileSync(src, "utf8").replace(/^package\s+[\w.]+/m, `package ${pkg}`);
    const target = path.join(targetDir, name);
    fs.writeFileSync(target, kt);
    console.log("[patch] 已写入原生插件:", target);
  }
}

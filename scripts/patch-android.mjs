// 给 tauri 生成的 Android 工程打补丁：
// 1) 清单里加「所有文件访问」相关权限
// 2) MainActivity 里在缺权限时自动跳转授权页
// 幂等：重复执行不会重复插入。
import fs from "node:fs";
import path from "node:path";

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
const mirrors = `    maven { url = uri("https://maven.aliyun.com/repository/public") }
    maven { url = uri("https://maven.aliyun.com/repository/google") }
    maven { url = uri("https://maven.aliyun.com/repository/gradle-plugin") }
`;
const gradleFiles = [
  "settings.gradle.kts",
  "build.gradle.kts",
  "app/build.gradle.kts",
  "buildSrc/settings.gradle.kts",
  "buildSrc/build.gradle.kts",
]
  .map((f) => path.join(GEN, f))
  .filter((f) => fs.existsSync(f));
for (const f of gradleFiles) {
  let text = fs.readFileSync(f, "utf8");
  if (text.includes("aliyun")) continue;
  let changed = false;
  text = text.replace(/repositories\s*\{/g, (m) => {
    changed = true;
    return m + "\n" + mirrors;
  });
  if (changed) {
    fs.writeFileSync(f, text);
    console.log("[patch] 已加 Gradle 镜像:", path.basename(f));
  }
}

package com.vidhush.app

import android.app.Activity
import android.content.ContentUris
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.storage.StorageManager
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.system.Os
import android.system.OsConstants
import androidx.activity.result.ActivityResult
import androidx.core.content.FileProvider
import java.io.File
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

/**
 * 调起系统自带的文件/媒体选择器挑视频，返回真实路径 + 缩略图。
 * 由 scripts/patch-android.mjs 复制进 Tauri 生成的 Android 工程。
 */
@TauriPlugin
class VaultPickerPlugin(private val activity: Activity) : Plugin(activity) {

  @Command
  fun pick_videos(invoke: Invoke) {
    try {
      val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
        addCategory(Intent.CATEGORY_OPENABLE)
        type = "video/*"
        putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
      }
      startActivityForResult(invoke, intent, "onPicked")
    } catch (e: Exception) {
      invoke.reject(e.message ?: "无法打开选择器")
    }
  }

  @ActivityCallback
  fun onPicked(invoke: Invoke, result: ActivityResult) {
    if (result.resultCode != Activity.RESULT_OK || result.data == null) {
      invoke.resolve(JSObject().apply { put("items", JSArray()) })
      return
    }
    // Provider IPC (including opening a cloud-backed document), canonicalization and
    // stat can all block. Do not retain URI grants: the caller uses only local paths.
    val data = result.data
    kotlin.concurrent.thread(name = "VaultPicker-resolve") {
      try {
        val uris = linkedSetOf<Uri>()
        data?.clipData?.let { clip ->
          for (i in 0 until clip.itemCount) clip.getItemAt(i).uri?.let(uris::add)
        }
        data?.data?.let(uris::add)
        val roots = publicVolumes().mapValues { it.value.root }
        val arr = JSArray()
        for (uri in uris) arr.put(pickedItem(uri, roots))
        val ret = JSObject().apply { put("items", arr) }
        activity.runOnUiThread { invoke.resolve(ret) }
      } catch (e: Exception) {
        activity.runOnUiThread { invoke.reject(e.message ?: "读取所选视频失败") }
      }
    }
  }

  // 兼容旧前端包的命令名
  @Command
  fun pickVideos(invoke: Invoke) = pick_videos(invoke)

  @Command
  fun listPlayers(invoke: Invoke) = list_players(invoke)

  @Command
  fun openWithPlayer(invoke: Invoke) = open_with_player(invoke)

  /** 列出手机里能播视频的 App */
  @Command
  fun list_players(invoke: Invoke) {
    try {
      val intent = Intent(Intent.ACTION_VIEW).apply { type = "video/*" }
      val resolved = activity.packageManager.queryIntentActivities(intent, PackageManager.MATCH_ALL)
      val arr = JSArray()
      val seen = mutableSetOf<String>()
      for (info in resolved) {
        val pkg = info.activityInfo.packageName
        if (pkg == activity.packageName || seen.contains(pkg)) continue
        seen.add(pkg)
        val obj = JSObject()
        obj.put("package", pkg)
        obj.put(
          "label",
          runCatching {
            activity.packageManager.getApplicationLabel(info.activityInfo.applicationInfo).toString()
          }.getOrDefault(pkg),
        )
        arr.put(obj)
      }
      val ret = JSObject()
      ret.put("items", arr)
      invoke.resolve(ret)
    } catch (e: Exception) {
      invoke.reject(e.message ?: "查询播放器失败")
    }
  }

  /** 用指定的系统播放器打开视频 */
  @Command
  fun open_with_player(invoke: Invoke) {
    try {
      val args = invoke.getArgs()
      val path = args.getString("path")
      val pkg = if (args.has("pkg")) args.getString("pkg") else ""
      val file = File(path)
      if (!file.exists()) {
        invoke.reject("文件不存在")
        return
      }
      val uri = FileProvider.getUriForFile(activity, activity.packageName + ".fileprovider", file)
      val intent = Intent(Intent.ACTION_VIEW).apply {
        setDataAndType(uri, "video/*")
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      if (pkg.isNotEmpty()) intent.setPackage(pkg)
      activity.startActivity(intent)
      invoke.resolve()
    } catch (e: Exception) {
      invoke.reject(e.message ?: "打开播放器失败")
    }
  }

  private data class Metadata(val name: String?, val size: Long?)

  private fun pickedItem(uri: Uri, roots: Map<String, File>): JSObject {
    // Fail independently: a revoked grant or a broken provider does not discard other items.
    val info = optional {
      when (uri.scheme) {
        "file" -> if (uri.authority.isNullOrEmpty()) checkedFile(uri.path, roots, null) else null
        "content" -> resolveContent(uri, roots)
        else -> null
      }
    }
    val metadata = if (info == null && uri.scheme == "content") queryMetadata(uri) else null
    return JSObject().apply {
      put("uri", uri.toString())
      put("name", info?.file?.name ?: metadata?.name ?: "未知视频")
      put("size", info?.stat?.size ?: metadata?.size ?: 0L)
      put("path", info?.file?.path ?: "")
      put("thumb", "")
    }
  }

  private fun queryMetadata(uri: Uri): Metadata? = optional {
    val cols = arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)
    activity.contentResolver.query(uri, cols, null, null, null)?.use { c ->
      if (!c.moveToFirst()) return@use null
      val name = c.getColumnIndex(cols[0]).takeIf { it >= 0 }?.let(c::getString)
      val size = c.getColumnIndex(cols[1]).takeIf { it >= 0 && !c.isNull(it) }?.let(c::getLong)
      Metadata(name?.takeIf { it.isNotBlank() }, size?.takeIf { it >= 0 })
    }
  }

  private data class Volume(val root: File, val label: String, val removable: Boolean)

  @Command
  fun storageVolumes(invoke: Invoke) {
    kotlin.concurrent.thread(name = "VaultPicker-volumes") {
      try {
        val arr = JSArray()
        for (v in publicVolumes().values.distinctBy { it.root }) arr.put(JSObject().apply {
          put("path", v.root.path)
          put("label", v.label)
          put("removable", v.removable)
        })
        val ret = JSObject().apply { put("items", arr) }
        activity.runOnUiThread { invoke.resolve(ret) }
      } catch (e: Exception) {
        activity.runOnUiThread { invoke.reject(e.message ?: "获取存储卷失败") }
      }
    }
  }

  private fun publicVolumes(): Map<String, Volume> {
    val roots = linkedMapOf<String, Volume>()
    val primary = optional { Environment.getExternalStorageDirectory().canonicalFile }
    val mounted = setOf(Environment.MEDIA_MOUNTED, Environment.MEDIA_MOUNTED_READ_ONLY)
    if (primary != null && primary.isDirectory && optional { Environment.getExternalStorageState() } in mounted) {
      roots["primary"] = Volume(primary, "内部共享存储", false)
    }
    val manager = if (Build.VERSION.SDK_INT >= 24) activity.getSystemService(StorageManager::class.java) else null
    // Listing /storage can be denied on Android. Derive the exact root from paths
    // the framework supplied for THIS package (including pre-N devices).
    for (dir in optional { activity.getExternalFilesDirs(null) }.orEmpty().filterNotNull()) optional {
      if (Environment.getExternalStorageState(dir) !in mounted) return@optional
      val root = pickerVolumeRoot(dir, activity.packageName)?.canonicalFile ?: return@optional
      if (!root.isDirectory || root.parentFile == null) return@optional
      val volume = if (Build.VERSION.SDK_INT >= 24) manager?.getStorageVolume(dir) else null
      val isPrimary = root == primary || (Build.VERSION.SDK_INT >= 24 && volume?.isPrimary == true)
      val id = if (isPrimary) "primary" else if (Build.VERSION.SDK_INT >= 24) volume?.uuid ?: root.name else root.name
      val label = if (Build.VERSION.SDK_INT >= 24) optional { volume?.getDescription(activity) } else null
      roots[id.lowercase()] = Volume(root, label ?: if (isPrimary) "内部共享存储" else root.name,
        optional { Environment.isExternalStorageRemovable(dir) } ?: !isPrimary)
    }
    // Best-effort fallback for mounted UUID volumes with unavailable app-specific dirs.
    if (Build.VERSION.SDK_INT >= 24) for (volume in optional { manager?.storageVolumes }.orEmpty()) optional {
      val id = volume.uuid ?: return@optional
      if (!volume.isPrimary && volume.state in mounted && id.matches(Regex("[A-Za-z0-9-]+")) && id.lowercase() !in roots) {
        val root = File("/storage", id).canonicalFile
        if (root.isDirectory) roots[id.lowercase()] = Volume(root, volume.getDescription(activity), volume.isRemovable)
      }
    }
    return roots
  }

  private fun resolveContent(uri: Uri, roots: Map<String, File>): PickerFile? {
    val resolver = activity.contentResolver
    val segments = uri.pathSegments
    if (segments.firstOrNull() == "tree" && segments.getOrNull(2) != "document") return null
    if (optional { resolver.getType(uri) } == DocumentsContract.Document.MIME_TYPE_DIR) return null
    return resolver.openFileDescriptor(uri, "r")?.use { pfd ->
      val s = Os.fstat(pfd.fileDescriptor)
      if (!OsConstants.S_ISREG(s.st_mode) || s.st_ino == 0L) return@use null
      val identity = PickerStat(s.st_dev, s.st_ino, s.st_size)
      fun check(path: String?) = checkedFile(path, roots, identity)
      val docId = optional { DocumentsContract.getDocumentId(uri) }
      when (uri.authority) {
        "com.android.externalstorage.documents" -> if (docId != null) {
          check(pickerDocumentPath(docId, roots)?.path)?.let { return@use it }
        }
        "com.android.providers.downloads.documents" -> if (docId?.startsWith("raw:") == true) {
          check(docId.removePrefix("raw:"))?.let { return@use it }
        }
      }
      // Some providers expose no usable document ID or _data column. Read the link
      // while the selected FD is still open; a private cache, pipe or deleted file fails.
      check(optional { Os.readlink("/proc/self/fd/${pfd.fd}") })?.let { return@use it }
      check(queryExactPath(uri))?.let { return@use it }
      // MediaDocumentsProvider can expose a video row ID but not _data itself.
      if (uri.authority == "com.android.providers.media.documents" && docId?.startsWith("video:") == true) {
        val key = docId.removePrefix("video:")
        val id = key.substringAfterLast('/').toLongOrNull() ?: return@use null
        val volume = key.substringBefore('/', "external")
        if (id >= 0 && volume.matches(Regex("[a-zA-Z0-9_-]+"))) {
          val item = ContentUris.withAppendedId(MediaStore.Video.Media.getContentUri(volume), id)
          return@use check(queryExactPath(item))
        }
      }
      null
    }
  }

  @Suppress("DEPRECATION") // _data is only a hint; never returned without an FD identity match.
  private fun queryExactPath(uri: Uri): String? = optional {
    val column = MediaStore.MediaColumns.DATA
    activity.contentResolver.query(uri, arrayOf(column), null, null, null)?.use { c ->
      if (c.moveToFirst()) c.getColumnIndex(column).takeIf { it >= 0 }?.let(c::getString) else null
    }
  }

  private fun checkedFile(path: String?, roots: Map<String, File>, expected: PickerStat?): PickerFile? =
    checkedPickerFile(path, roots.values, expected) { file ->
      // Open by public path to check the vault's direct read access. O_NONBLOCK
      // prevents hanging if the directory entry is replaced by a FIFO before open.
      val fd = Os.open(file.path, OsConstants.O_RDONLY or OsConstants.O_NONBLOCK or OsConstants.O_NOFOLLOW, 0)
      try {
        val s = Os.fstat(fd)
        if (OsConstants.S_ISREG(s.st_mode)) PickerStat(s.st_dev, s.st_ino, s.st_size) else null
      } finally {
        Os.close(fd)
      }
    }
}

private inline fun <T> optional(block: () -> T): T? = try { block() } catch (_: Exception) { null }

internal data class PickerStat(val device: Long, val inode: Long, val size: Long)
internal data class PickerFile(val file: File, val stat: PickerStat)

internal fun pickerVolumeRoot(dir: File, packageName: String): File? {
  val pkg = dir.parentFile ?: return null
  val data = pkg.parentFile ?: return null
  val android = data.parentFile ?: return null
  if (!dir.isAbsolute || dir.name != "files" || pkg.name != packageName || data.name != "data" || android.name != "Android") return null
  return android.parentFile?.takeIf { it.parentFile != null }
}

internal fun pickerDocumentPath(id: String, roots: Map<String, File>): File? {
  val split = id.indexOf(':')
  if (split <= 0) return null
  val root = roots[id.substring(0, split).lowercase()] ?: return null
  val relative = id.substring(split + 1)
  if (relative.split('/').any { it.isEmpty() || it == "." || it == ".." }) return null
  return File(root, relative)
}

internal fun checkedPickerFile(
  path: String?, canonicalRoots: Collection<File>, expected: PickerStat?, statReadable: (File) -> PickerStat?,
): PickerFile? = optional {
  if (path == null || !File(path).isAbsolute) return@optional null
  val file = File(path).canonicalFile
  val root = canonicalRoots.firstOrNull { file.path.startsWith(it.path + File.separator) } ?: return@optional null
  val relative = file.path.removePrefix(root.path + File.separator)
  // Private app files and MediaProvider's synthetic picker/transcode caches are
  // not user-selected originals, even when a provider returns a regular FD there.
  if (relative.startsWith("Android/data/", true) || relative.startsWith("Android/obb/", true) ||
    relative.startsWith(".transforms/", true) || !file.isFile) return@optional null
  val actual = statReadable(file) ?: return@optional null
  if (expected != null && (actual.inode == 0L || actual.device != expected.device || actual.inode != expected.inode)) {
    return@optional null
  }
  PickerFile(file, actual)
}

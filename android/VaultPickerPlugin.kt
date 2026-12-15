package com.vidhush.app

import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import androidx.core.content.FileProvider
import java.io.File
import android.net.Uri
import android.os.Environment
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.provider.OpenableColumns
import androidx.activity.result.ActivityResult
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
    try {
      val data = result.data
      val uris = mutableListOf<Uri>()
      data?.clipData?.let { clip ->
        for (i in 0 until clip.itemCount) {
          uris.add(clip.getItemAt(i).uri)
        }
      }
      data?.data?.let { single ->
        if (!uris.contains(single)) uris.add(single)
      }
      val ret = JSObject()
      if (result.resultCode != Activity.RESULT_OK || uris.isEmpty()) {
        ret.put("items", JSArray())
        invoke.resolve(ret)
        return
      }

      val arr = JSArray()
      for (uri in uris) {
        try {
          activity.contentResolver.takePersistableUriPermission(
            uri,
            Intent.FLAG_GRANT_READ_URI_PERMISSION,
          )
        } catch (e: Exception) {
          // 有些 provider 不支持持久权限，忽略
        }
        val obj = JSObject()
        obj.put("uri", uri.toString())
        obj.put("name", displayName(uri) ?: "未知视频")
        obj.put("size", size(uri))
        obj.put("path", resolvePath(uri) ?: "")
        // Do not decode frames here: the picker callback runs on the Android UI
        // thread, so previews are generated lazily after the vault entry exists.
        obj.put("thumb", "")
        arr.put(obj)
      }
      ret.put("items", arr)
      invoke.resolve(ret)
    } catch (e: Exception) {
      invoke.reject(e.message ?: "读取所选视频失败")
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

  private fun displayName(uri: Uri): String? {
    return try {
      activity.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
        ?.use { c ->
          if (c.moveToFirst()) {
            val idx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
            if (idx >= 0) c.getString(idx) else null
          } else {
            null
          }
        }
    } catch (e: Exception) {
      null
    }
  }

  private fun size(uri: Uri): Long {
    return try {
      activity.contentResolver.query(uri, arrayOf(OpenableColumns.SIZE), null, null, null)
        ?.use { c ->
          if (c.moveToFirst()) {
            val idx = c.getColumnIndex(OpenableColumns.SIZE)
            if (idx >= 0 && !c.isNull(idx)) c.getLong(idx) else 0L
          } else {
            0L
          }
        } ?: 0L
    } catch (e: Exception) {
      0L
    }
  }

  /** 把 content:// 换成真实文件路径；支持内部存储、SD 卡和 MediaStore。 */
  private fun resolvePath(uri: Uri): String? {
    try {
      if (uri.scheme == "file") return uri.path
      if (DocumentsContract.isDocumentUri(activity, uri)) {
        val authority = uri.authority ?: return null
        val docId = DocumentsContract.getDocumentId(uri)
        when (authority) {
          "com.android.externalstorage.documents" -> {
            return resolveExternalStorage(docId)
          }
          "com.android.providers.media.documents" -> {
            val parts = docId.split(':', limit = 2)
            val type = parts.getOrNull(0)
            val idPart = parts.getOrNull(1) ?: return null
            val volume = if (idPart.contains('/')) idPart.substringBefore('/') else "external"
            val id = idPart.substringAfterLast('/')
            val collection = when (type) {
              "video" -> MediaStore.Video.Media.getContentUri(volume)
              "audio" -> MediaStore.Audio.Media.getContentUri(volume)
              "image" -> MediaStore.Images.Media.getContentUri(volume)
              else -> return null
            }
            val column = when (type) {
              "video" -> MediaStore.Video.Media.DATA
              "audio" -> MediaStore.Audio.Media.DATA
              else -> MediaStore.Images.Media.DATA
            }
            return queryPath(collection, column, "_id=?", arrayOf(id))
          }
          "com.android.providers.downloads.documents" -> {
            if (docId.startsWith("raw:")) {
              val raw = docId.removePrefix("raw:")
              if (raw.startsWith("/")) return raw
            }
            val id = docId.substringAfterLast(':')
            if (id.isNotEmpty()) {
              return queryPath(
                MediaStore.Files.getContentUri("external"),
                MediaStore.Files.FileColumns.DATA,
                "_id=?",
                arrayOf(id),
              )
            }
          }
        }
      } else if (uri.scheme == "content" && uri.authority == MediaStore.AUTHORITY) {
        val id = uri.lastPathSegment ?: return null
        return queryPath(
          MediaStore.Video.Media.EXTERNAL_CONTENT_URI,
          MediaStore.Video.Media.DATA,
          "_id=?",
          arrayOf(id),
        )
      }
    } catch (e: Exception) {
      return null
    }
    return null
  }

  /** ExternalStorageProvider 的 docId 形如 primary:Movies/a.mp4 或 1234-ABCD:DCIM/b.mp4。 */
  private fun resolveExternalStorage(docId: String): String? {
    val parts = docId.split(':', limit = 2)
    if (parts.size != 2) return null
    val volume = parts[0]
    val relative = parts[1].trimStart('/')
    val base = if (volume.equals("primary", ignoreCase = true)) {
      Environment.getExternalStorageDirectory().absolutePath
    } else {
      "/storage/$volume"
    }
    val root = File(base)
    val target = if (relative.isEmpty()) root else File(root, relative)
    return try {
      val rootCanonical = root.canonicalFile
      val targetCanonical = target.canonicalFile
      val inside = targetCanonical.path == rootCanonical.path ||
        targetCanonical.path.startsWith(rootCanonical.path + File.separator)
      if (inside) target.absolutePath else null
    } catch (e: Exception) {
      null
    }
  }

  private fun queryPath(collection: Uri, column: String, selection: String, args: Array<String>): String? {
    activity.contentResolver.query(collection, arrayOf(column), selection, args, null)?.use { c ->
      if (c.moveToFirst()) {
        val idx = c.getColumnIndex(column)
        if (idx >= 0) return c.getString(idx)
      }
    }
    return null
  }
}

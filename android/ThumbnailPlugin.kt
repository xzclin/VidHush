package com.vidhush.app

import android.app.Activity
import android.graphics.Bitmap
import android.media.MediaMetadataRetriever
import android.util.Base64
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.ByteArrayOutputStream

/**
 * 用系统 MediaMetadataRetriever 抽视频首帧，返回 base64 JPEG 当封面。
 * 这个类由 scripts/patch-android.mjs 复制进 Tauri 生成的 Android 工程。
 */
@TauriPlugin
class ThumbnailPlugin(private val activity: Activity) : Plugin(activity) {
  @Command
  fun generate(invoke: Invoke) {
    var retriever: MediaMetadataRetriever? = null
    try {
      val args = invoke.getArgs()
      val path = args.getString("path")
      if (path.isEmpty()) {
        invoke.reject("empty path")
        return
      }
      val timeMs = if (args.has("timeMs")) args.getLong("timeMs") else 800L
      val width = args.getInteger("width", 360)

      retriever = MediaMetadataRetriever()
      retriever.setDataSource(path)
      val frame: Bitmap? = retriever.getFrameAtTime(
        timeMs * 1000L,
        MediaMetadataRetriever.OPTION_CLOSEST_SYNC,
      )
      if (frame == null) {
        invoke.reject("no frame")
        return
      }
      val w = if (frame.width > width) width else frame.width
      val ratio = w.toFloat() / frame.width.toFloat()
      val h = (frame.height * ratio).toInt().coerceAtLeast(1)
      val scaled = Bitmap.createScaledBitmap(frame, w, h, true)
      val out = ByteArrayOutputStream()
      scaled.compress(Bitmap.CompressFormat.JPEG, 72, out)
      val b64 = Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
      val ret = JSObject()
      ret.put("dataUrl", "data:image/jpeg;base64,$b64")
      invoke.resolve(ret)
    } catch (e: Exception) {
      invoke.reject(e.message ?: "thumbnail failed")
    } finally {
      try {
        retriever?.release()
      } catch (e: Exception) {
        // ignore
      }
    }
  }
}

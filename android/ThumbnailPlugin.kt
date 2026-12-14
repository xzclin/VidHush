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
import java.io.FileInputStream

/**
 * 用系统 MediaMetadataRetriever 抽视频首帧，返回 base64 JPEG 当封面。
 * 私密文件后缀是 .vhush，部分机型按后缀识别会失败，所以补了文件描述符兜底。
 * 由 scripts/patch-android.mjs 复制进 Tauri 生成的 Android 工程。
 */
@TauriPlugin
class ThumbnailPlugin(private val activity: Activity) : Plugin(activity) {

  @Command
  fun generate(invoke: Invoke) {
    val args = invoke.getArgs()
    val path = args.getString("path")
    val timeMs = if (args.has("timeMs")) args.getLong("timeMs") else 800L
    val width = if (args.has("width")) args.getInteger("width", 360) else 360

    // 抽帧比较重，放后台线程，避免卡主线程
    Thread {
      if (path.isEmpty()) {
        invoke.reject("empty path")
        return@Thread
      }
      var retriever: MediaMetadataRetriever? = null
      try {
        var bmp: Bitmap? = null

        // 方式一：直接给路径
        try {
          retriever = MediaMetadataRetriever()
          retriever.setDataSource(path)
          bmp = frameAt(retriever, timeMs)
        } catch (e: Exception) {
          bmp = null
        }

        // 方式二：用文件描述符（对未知后缀最稳）
        if (bmp == null) {
          try {
            retriever?.release()
          } catch (e: Exception) {
            // ignore
          }
          retriever = MediaMetadataRetriever()
          val fd = FileInputStream(path).fd
          retriever.setDataSource(fd)
          bmp = frameAt(retriever, timeMs)
        }

        if (bmp == null) {
          invoke.reject("该视频抽不到封面")
          return@Thread
        }

        val w = if (bmp.width > width) width else bmp.width
        val ratio = w.toFloat() / bmp.width.toFloat()
        val h = (bmp.height * ratio).toInt().coerceAtLeast(1)
        val scaled = Bitmap.createScaledBitmap(bmp, w, h, true)
        val out = ByteArrayOutputStream()
        scaled.compress(Bitmap.CompressFormat.JPEG, 72, out)

        val ret = JSObject()
        ret.put("dataUrl", "data:image/jpeg;base64," + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP))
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
    }.start()
  }

  private fun frameAt(r: MediaMetadataRetriever, timeMs: Long): Bitmap? {
    var frame = r.getFrameAtTime(timeMs * 1000L, MediaMetadataRetriever.OPTION_CLOSEST_SYNC)
    if (frame == null) frame = r.getFrameAtTime(0, MediaMetadataRetriever.OPTION_CLOSEST_SYNC)
    if (frame == null) frame = r.getFrameAtTime(0, MediaMetadataRetriever.OPTION_CLOSEST)
    return frame
  }
}

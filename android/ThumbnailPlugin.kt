package com.vidhush.app

import android.app.Activity
import android.graphics.Bitmap
import android.media.MediaMetadataRetriever
import android.os.Build
import android.os.ParcelFileDescriptor
import android.util.Base64
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executors
import kotlin.math.roundToInt

@InvokeArg
class FrameArgs { var fd: Int = -1 }

/** Internal Rust bridge only: no paths, URLs, or caller-controlled sizes. */
@TauriPlugin
class ThumbnailPlugin(activity: Activity) : Plugin(activity) {
  private val worker = Executors.newSingleThreadExecutor()

  @Command
  fun generate(invoke: Invoke) {
    val fd = invoke.parseArgs(FrameArgs::class.java).fd
    if (fd < 0) { invoke.reject("无效的视频文件描述符"); return }
    worker.execute {
      try {
        // fromFd duplicates rather than adopting Rust's descriptor. It works
        // for renamed files and anonymous, privately decrypted video alike.
        val jpeg = ParcelFileDescriptor.fromFd(fd).use { owned ->
          val r = MediaMetadataRetriever()
          try {
            r.setDataSource(owned.fileDescriptor)
            encodeFrame(r)
          } finally { r.release() }
        }
        val ret = JSObject()
        ret.put("jpeg", Base64.encodeToString(jpeg, Base64.NO_WRAP))
        invoke.resolve(ret)
      } catch (e: Exception) {
        invoke.reject(e.message ?: "该视频无法抽取封面")
      } catch (e: OutOfMemoryError) {
        invoke.reject("内存不足，无法生成封面")
      }
    }
  }

  private fun encodeFrame(r: MediaMetadataRetriever): ByteArray {
    val w = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)?.toIntOrNull() ?: 0
    val h = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)?.toIntOrNull() ?: 0
    require(w > 0 && h > 0) { "无法识别视频尺寸" }
    // Rotation is handled by MediaMetadataRetriever. A square bound keeps both
    // portrait and landscape frames small; the scaled API preserves aspect.
    fun at(us: Long): Bitmap? = if (Build.VERSION.SDK_INT >= 27) {
      r.getScaledFrameAtTime(us, MediaMetadataRetriever.OPTION_CLOSEST_SYNC, 360, 360)
    } else {
      // No native scaled decode before 27. Don't allocate an unbounded 4K/8K frame.
      require(w.toLong() * h <= 2_100_000L) { "此 Android 版本不支持该分辨率的封面" }
      r.getFrameAtTime(us, MediaMetadataRetriever.OPTION_CLOSEST_SYNC)
    }
    val frame = at(800_000L) ?: at(0L) ?: error("未找到视频帧")
    try {
      val ratio = minOf(1.0, 360.0 / maxOf(frame.width, frame.height))
      val small = if (ratio == 1.0) frame else Bitmap.createScaledBitmap(frame,
        (frame.width * ratio).roundToInt().coerceAtLeast(1),
        (frame.height * ratio).roundToInt().coerceAtLeast(1), true)
      try {
        val out = ByteArrayOutputStream()
        check(small.compress(Bitmap.CompressFormat.JPEG, 72, out) && out.size() <= 256 * 1024) { "封面编码失败" }
        return out.toByteArray()
      } finally { if (small !== frame) small.recycle() }
    } finally { frame.recycle() }
  }
}

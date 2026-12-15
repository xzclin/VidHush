package com.vidhush.app

import java.io.File
import java.nio.file.Files
import java.util.Comparator

/** Standalone JVM checks; compile alongside android/VaultPickerPlugin.kt with its normal (or stub) bridge APIs. */
fun main() {
  val tmp = Files.createTempDirectory("vault-picker-test").toRealPath()
  try {
    val primary = Files.createDirectory(tmp.resolve("primary")).toFile()
    val sd = Files.createDirectory(tmp.resolve("ABCD-1234")).toFile()
    val roots = mapOf("primary" to primary, "abcd-1234" to sd)
    val rel = "Movies/同名:1.mp4"
    fun video(root: File, path: String) = File(root, path).apply {
      parentFile.mkdirs()
      writeText("test")
    }
    val first = video(primary, rel)
    val second = video(sd, rel)
    fun stat(f: File): PickerStat {
      val a = Files.readAttributes(f.toPath(), "unix:dev,ino,size")
      return PickerStat(a["dev"] as Long, a["ino"] as Long, a["size"] as Long)
    }
    val selected = stat(second)
    fun checkPath(path: String?, expected: PickerStat? = selected) = checkedPickerFile(path, roots.values, expected, ::stat)

    check(pickerVolumeRoot(File(sd, "Android/data/com.example/files"), "com.example") == sd)
    for (suffix in listOf("Android/data/another.app/files", "Android/media/com.example/files", "Android/data/com.example/files/Movies")) {
      check(pickerVolumeRoot(File(sd, suffix), "com.example") == null)
    }
    check(pickerDocumentPath("PRIMARY:$rel", roots) == first)
    check(pickerDocumentPath("ABCD-1234:$rel", roots) == second)
    for (bad in listOf("ABCD-1234:", "ABCD-1234:/file", "ABCD-1234:./a", "ABCD-1234:b/../a", "ABCD-1234", "unknown:$rel")) {
      check(pickerDocumentPath(bad, roots) == null) { bad }
    }
    check(checkPath(second.path)?.let { it.file.name == "同名:1.mp4" && it.stat.size == 4L } == true)
    check(checkPath(first.path) == null) // same basename and size, different inode
    check(checkPath(first.path, stat(first))!!.file != checkPath(second.path)!!.file)
    check(checkPath(second.path, selected.copy(device = selected.device + 1)) == null)
    check(checkedPickerFile(second.path, roots.values, selected) { throw SecurityException() } == null)
    val outside = video(File(tmp.toFile(), "ABCD-12345"), rel)
    val link = Files.createSymbolicLink(sd.toPath().resolve("escaped"), outside.toPath())
    for (path in listOf(sd.path, File(sd, "Movies").path, "relative.mp4", link.toString(), outside.path, File(sd, "gone").path)) {
      check(checkPath(path, null) == null) { path }
    }
    for (subdir in listOf("Android/data/p/cache", "Android/obb/p", ".transforms/synthetic/picker")) {
      val f = video(sd, "$subdir/clip.mp4")
      check(checkPath(f.path, stat(f)) == null) { subdir }
    }
    println("VaultPicker path, identity, metadata and volume-root checks passed")
  } finally {
    // Walk the test-created directory only; do not follow the symlink fixture.
    Files.walk(tmp).use { paths -> paths.sorted(Comparator.reverseOrder()).forEach { Files.delete(it) } }
  }
}

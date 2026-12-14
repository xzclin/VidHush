package com.vidhush.app

import android.app.Activity
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.spec.GCMParameterSpec

/**
 * 指纹/人脸解锁：主密钥由 Android Keystore 里的 AES 密钥加密保存，
 * 该 Keystore 密钥要求每次使用都通过生物识别验证。
 * 由 scripts/patch-android.mjs 复制进 Tauri 生成的 Android 工程。
 */
@TauriPlugin
class BiometricPlugin(private val activity: Activity) : Plugin(activity) {

  companion object {
    private const val ALIAS = "vidhush_bio_key"
    private const val FILE_NAME = "bio.bin"
    private const val ANDROID_KEYSTORE = "AndroidKeyStore"
    private const val GCM_TAG_BITS = 128
  }

  private fun blobFile(): File = File(activity.filesDir, FILE_NAME)

  private fun keyStore(): KeyStore =
    KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }

  private fun hasKey(): Boolean = try {
    keyStore().containsAlias(ALIAS)
  } catch (e: Exception) {
    false
  }

  private fun createKey() {
    val ks = keyStore()
    if (ks.containsAlias(ALIAS)) ks.deleteEntry(ALIAS)
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
    val builder = KeyGenParameterSpec.Builder(
      ALIAS,
      KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
    )
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setUserAuthenticationRequired(true)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      builder.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
    } else {
      @Suppress("DEPRECATION")
      builder.setUserAuthenticationValidityDurationSeconds(-1)
    }
    generator.init(builder.build())
    generator.generateKey()
  }

  private fun canUseBiometric(): Boolean {
    val manager = BiometricManager.from(activity)
    val result = manager.canAuthenticate(
      BiometricManager.Authenticators.BIOMETRIC_STRONG or
        BiometricManager.Authenticators.BIOMETRIC_WEAK,
    )
    return result == BiometricManager.BIOMETRIC_SUCCESS
  }

  @Command
  fun status(invoke: Invoke) {
    val ret = JSObject()
    ret.put("available", canUseBiometric())
    ret.put("enabled", hasKey() && blobFile().exists())
    invoke.resolve(ret)
  }

  /** args: { secret: base64 }（当前已解锁的主密钥） */
  @Command
  fun enable(invoke: Invoke) {
    try {
      val secret = Base64.decode(invoke.getArgs().getString("secret"), Base64.NO_WRAP)
      if (secret.isEmpty()) {
        invoke.reject("密钥为空")
        return
      }
      if (!canUseBiometric()) {
        invoke.reject("这台手机没有可用的指纹或人脸")
        return
      }
      createKey()
      val key = keyStore().getKey(ALIAS, null) as javax.crypto.SecretKey
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.ENCRYPT_MODE, key)

      prompt(invoke, cipher) { done ->
        try {
          val encrypted = done.doFinal(secret)
          val iv = done.iv
          val out = java.io.ByteArrayOutputStream()
          out.write(iv.size)
          out.write(iv)
          out.write(encrypted)
          blobFile().writeBytes(out.toByteArray())
          val ret = JSObject()
          ret.put("ok", true)
          invoke.resolve(ret)
        } catch (e: Exception) {
          invoke.reject(e.message ?: "保存失败")
        }
      }
    } catch (e: Exception) {
      invoke.reject(e.message ?: "开启失败")
    }
  }

  @Command
  fun unlock(invoke: Invoke) {
    try {
      if (!hasKey() || !blobFile().exists()) {
        invoke.reject("还没开启指纹解锁")
        return
      }
      val bytes = blobFile().readBytes()
      if (bytes.isEmpty()) {
        invoke.reject("凭证已损坏")
        return
      }
      val ivLen = bytes[0].toInt()
      val iv = bytes.copyOfRange(1, 1 + ivLen)
      val data = bytes.copyOfRange(1 + ivLen, bytes.size)

      val key = keyStore().getKey(ALIAS, null) as javax.crypto.SecretKey
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(GCM_TAG_BITS, iv))

      prompt(invoke, cipher) { done ->
        try {
          val secret = done.doFinal(data)
          val ret = JSObject()
          ret.put("secret", Base64.encodeToString(secret, Base64.NO_WRAP))
          invoke.resolve(ret)
        } catch (e: Exception) {
          invoke.reject("验证失效，请用密码解锁后重新开启")
        }
      }
    } catch (e: Exception) {
      invoke.reject(e.message ?: "解锁失败")
    }
  }

  @Command
  fun disable(invoke: Invoke) {
    try {
      val ks = keyStore()
      if (ks.containsAlias(ALIAS)) ks.deleteEntry(ALIAS)
      blobFile().delete()
      invoke.resolve()
    } catch (e: Exception) {
      invoke.reject(e.message ?: "关闭失败")
    }
  }

  private fun prompt(invoke: Invoke, cipher: Cipher, onSuccess: (Cipher) -> Unit) {
    val host = activity
    if (host !is FragmentActivity) {
      invoke.reject("当前界面不支持生物识别")
      return
    }
    val executor = ContextCompat.getMainExecutor(host)
    val callback = object : BiometricPrompt.AuthenticationCallback() {
      override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
        val cipher = result.cryptoObject?.cipher
        if (cipher == null) {
          invoke.reject("验证结果无效")
        } else {
          onSuccess(cipher)
        }
      }

      override fun onAuthenticationError(code: Int, msg: CharSequence) {
        invoke.reject(msg.toString())
      }

      override fun onAuthenticationFailed() {
        // 单次指纹不匹配，系统会继续等用户重试
      }
    }
    val prompt = BiometricPrompt(host, executor, callback)
    val info = BiometricPrompt.PromptInfo.Builder()
      .setTitle("解锁 VidHush")
      .setSubtitle("验证指纹或面部")
      .setNegativeButtonText("用密码")
      .setConfirmationRequired(false)
      .build()
    host.runOnUiThread { prompt.authenticate(info, BiometricPrompt.CryptoObject(cipher)) }
  }
}

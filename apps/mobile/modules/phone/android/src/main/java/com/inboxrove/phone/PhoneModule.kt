package com.inboxrove.phone

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import android.util.Base64
import com.google.zxing.client.android.Intents
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.SecureRandom
import java.security.Signature
import java.security.spec.ECGenParameterSpec

private const val KEY_STORE = "AndroidKeyStore"
private const val KEY_NAME = "inboxrove-phone"
private const val SETTINGS = "inboxrove"
private const val CONNECTION = "connection"
private const val SCAN_REQUEST = 7301

class NoKeyException : CodedException("The phone has no key")

class ScanRunsException : CodedException("The scanner is open already")

/**
 * The key of this phone. Android makes the secret key inside its protected storage, and no app can
 * read it, also not this one. The app can only ask for a signature.
 */
class PhoneModule : Module() {
  private var scan: Promise? = null

  private val settings
    get() =
      (appContext.reactContext ?: throw Exceptions.ReactContextLost())
        .getSharedPreferences(SETTINGS, Context.MODE_PRIVATE)

  override fun definition() = ModuleDefinition {
    Name("InboxRovePhone")

    /** Makes a new key instead of the old one, and returns the public key (SPKI). */
    AsyncFunction("createKey") { encode(createKey()) }

    AsyncFunction("deleteKey") { keyStore().deleteEntry(KEY_NAME) }

    /** ECDSA with SHA-256, in DER form. */
    AsyncFunction("sign") { text: String ->
      val key = keyStore().getKey(KEY_NAME, null) as? PrivateKey ?: throw NoKeyException()
      val signature = Signature.getInstance("SHA256withECDSA")
      signature.initSign(key)
      signature.update(text.toByteArray())
      encode(signature.sign())
    }

    AsyncFunction("sha256") { text: String ->
      encode(MessageDigest.getInstance("SHA-256").digest(text.toByteArray()))
    }

    AsyncFunction("randomText") {
      encode(ByteArray(18).also { SecureRandom().nextBytes(it) })
    }

    /** The address of the server and the ID of the phone. Neither gives access without the key. */
    AsyncFunction("readConnection") { settings.getString(CONNECTION, null) }

    AsyncFunction("saveConnection") { value: String? ->
      settings.edit().putString(CONNECTION, value).commit()
      Unit
    }

    /** Returns the text of a QR code, or null when the owner closes the camera. */
    AsyncFunction("scan") { promise: Promise ->
      val activity = appContext.currentActivity ?: throw Exceptions.MissingActivity()
      if (scan != null) throw ScanRunsException()
      val options =
        ScanOptions()
          .setDesiredBarcodeFormats(ScanOptions.QR_CODE)
          .setPrompt("")
          .setBeepEnabled(false)
          .setOrientationLocked(false)
      scan = promise
      activity.startActivityForResult(ScanContract().createIntent(activity, options), SCAN_REQUEST)
    }

    OnActivityResult { _, (requestCode, _, data) ->
      if (requestCode == SCAN_REQUEST) {
        scan?.resolve(data?.getStringExtra(Intents.Scan.RESULT))
        scan = null
      }
    }
  }

  private fun createKey(): ByteArray {
    val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
    val hasStrongBox =
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.P &&
        context.packageManager.hasSystemFeature(PackageManager.FEATURE_STRONGBOX_KEYSTORE)
    if (hasStrongBox) {
      try {
        return generateKey(isStrongBox = true)
      } catch (_: StrongBoxUnavailableException) {
        // The normal protected storage is the second choice.
      }
    }
    return generateKey(isStrongBox = false)
  }

  private fun generateKey(isStrongBox: Boolean): ByteArray {
    val spec =
      KeyGenParameterSpec.Builder(KEY_NAME, KeyProperties.PURPOSE_SIGN)
        .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
        .setDigests(KeyProperties.DIGEST_SHA256)
    if (isStrongBox && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      spec.setIsStrongBoxBacked(true)
    }
    val generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, KEY_STORE)
    generator.initialize(spec.build())
    return generator.generateKeyPair().public.encoded
  }

  private fun keyStore(): KeyStore = KeyStore.getInstance(KEY_STORE).apply { load(null) }

  private fun encode(bytes: ByteArray): String =
    Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
}

package com.zoomwriter.ink

import android.graphics.Rect
import android.os.IBinder
import android.os.Parcel
import android.util.Log
import com.zoomwriter.TAG

/**
 * Ratta's pen-ink daemon (binder `service_myservice`), which inks the pen live on the e-ink overlay
 * and records strokes for the app registered with [writeInfo]. Protocol as NOTE's HandWriteClient
 * sends it (read from NOTE's dex): interface token, app name, then per-call ints. Never throws.
 */
internal object InkDaemon {
  private const val TOKEN = "android.demo.IMyService"
  private val SERVICE_NAMES = listOf("service_myservice", "service.myservice")

  private const val TX_WRITE_INFO = 0
  private const val TX_DISABLE_AREAS = 1
  private const val TX_PEN = 2
  private const val TX_DRAW_BUFFER = 6
  private const val CLEAR_ALL = 255

  /** HandWriteClient's sentinel rects: ink on everywhere, off everywhere. */
  private val WRITABLE_ON = Rect(0, 0, 18888, 18888)
  private val WRITABLE_OFF = Rect(0, 0, 19999, 19999)

  private var binder: IBinder? = null

  /** Registers [app] as the app the daemon records for; NOTE sends its page (1-based) and layer id. */
  fun writeInfo(app: String, page: Int = 0, layer: Int = 0) = transact(TX_WRITE_INFO, app) { writeInt(page); writeInt(layer) }

  /** No ink for [app] inside [rects] (panel rotation-0 px). */
  fun disableAreas(app: String, rects: List<Rect>) =
      transact(TX_DISABLE_AREAS, app) {
        writeInt(rects.size)
        rects.forEach { r -> intArrayOf(r.left, r.top, r.width(), r.height(), 0).forEach(::writeInt) }
      }

  fun writable(app: String, on: Boolean) = disableAreas(app, listOf(if (on) WRITABLE_ON else WRITABLE_OFF))

  fun pen(app: String, pen: FirmwarePen) = transact(TX_PEN, app) { writeInt(pen.type); writeInt(pen.size); writeInt(pen.color) }

  /** Taken only from the app holding the daemon. */
  fun clearAll(app: String) = transact(TX_DRAW_BUFFER, app) { writeInt(CLEAR_ALL); writeInt(0) }

  private inline fun transact(code: Int, app: String, body: Parcel.() -> Unit): Boolean {
    val service = service() ?: return false
    val data = Parcel.obtain()
    val reply = Parcel.obtain()
    return try {
      data.writeInterfaceToken(TOKEN)
      data.writeString(app)
      data.body()
      service.transact(code, data, reply, 0)
    } catch (e: Exception) {
      Log.w(TAG, "ink daemon transaction $code failed", e)
      binder = null
      false
    } finally {
      data.recycle()
      reply.recycle()
    }
  }

  private fun service(): IBinder? = binder?.takeIf { it.isBinderAlive } ?: lookup()?.also { binder = it }

  private fun lookup(): IBinder? =
      runCatching {
            val getService = Class.forName("android.os.ServiceManager").getMethod("getService", String::class.java)
            SERVICE_NAMES.firstNotNullOfOrNull { getService.invoke(null, it) as IBinder? }
          }
          .onFailure { Log.w(TAG, "ink daemon lookup failed", it) }
          .getOrNull()
}

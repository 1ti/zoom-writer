package com.zoomwriter.screen

import android.graphics.Bitmap
import android.graphics.Rect
import android.util.Log
import com.zoomwriter.TAG

/**
 * Captures a region of the panel via the hidden `SurfaceControl.screenshot(Rect, int, int, int)`
 * (available to the system-uid PluginHost). [crop] is in the panel's rotation-0 frame and the
 * result is unrotated (rotation argument 0). Returns a software copy, or null on failure.
 */
internal object ScreenCapture {
  private val INT = Int::class.javaPrimitiveType!!

  private val screenshot by lazy {
    runCatching { Class.forName("android.view.SurfaceControl").getMethod("screenshot", Rect::class.java, INT, INT, INT) }
        .onFailure { Log.w(TAG, "screenshot API unavailable: $it") }
        .getOrNull()
  }

  fun capture(crop: Rect): Bitmap? =
      runCatching {
            val hw = screenshot?.invoke(null, Rect(crop), crop.width(), crop.height(), 0) as Bitmap?
            hw?.copy(Bitmap.Config.ARGB_8888, false).also { hw?.recycle() }
          }
          .onFailure { Log.w(TAG, "capture failed: ${it.cause ?: it}") }
          .getOrNull()
}

package com.zoomwriter.pane

import android.graphics.Bitmap
import android.os.Handler
import android.os.SystemClock
import android.util.Log
import com.zoomwriter.TAG
import com.zoomwriter.core.Core

/** The page's pictures, drawn by the core's own thread and handed over on [handler]'s. */
class Scene(private val handler: Handler) : Core.FrameListener {
  private val images = mutableListOf<SceneImage>()
  /** A late call from this scene's thread must not take the next pane's picture. */
  private var running = false

  /** [onFrame] gets the number of each new picture ([SceneImage.draw]). */
  fun image(onFrame: (Long) -> Unit) = SceneImage(slot = images.size, onFrame).also { images += it }

  fun start() {
    running = true
    Core.startRenderer(this)
  }

  fun stop() {
    running = false
    Core.stopRenderer()
  }

  override fun onFrame(slot: Int) {
    handler.post { if (running) images[slot].take() }
  }
}

/** The latest picture of one view of the page. Used on one thread. */
class SceneImage(private val slot: Int, private val onFrame: (Long) -> Unit) {
  var bitmap: Bitmap? = null
    private set

  private var requested = 0L
  private var requestedAt = 0L

  /** Asks for the page at [scale] with page ([left], [top]) at the origin; returns the picture's number. */
  fun draw(width: Int, height: Int, scale: Float, left: Float, top: Float): Long {
    if (width <= 0 || height <= 0) return requested
    if (bitmap?.let { it.width == width && it.height == height } != true) {
      bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888).apply { eraseColor(-1) }
    }
    requestedAt = SystemClock.uptimeMillis()
    Core.requestFrame(slot, ++requested, width, height, scale, left, top)
    return requested
  }

  internal fun take() {
    val frame = Core.takeFrame(slot, bitmap ?: return)
    if (frame == 0L) return
    if (frame == requested) Log.d(TAG, "picture $slot in ${SystemClock.uptimeMillis() - requestedAt} ms")
    onFrame(frame)
  }
}

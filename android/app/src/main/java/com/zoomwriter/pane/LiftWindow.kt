package com.zoomwriter.pane

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.PixelFormat
import android.graphics.Rect
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.view.WindowManager.LayoutParams

/**
 * The page lifted above the pane, GoodNotes-style, while the box is too low to be seen (NOTE's
 * page can't scroll that far): a copy from the [Scene] over NOTE's page, up once it is drawn. It takes the pen and
 * fingers, so nothing is written on the page beneath it. Added before the box's windows, so they
 * stay on top. Used on one thread.
 */
class LiftWindow(context: Context, scene: Scene, private val width: Int, private val height: Int, private val onShown: () -> Unit) {
  private val wm = context.getSystemService(WindowManager::class.java)
  private val image = scene.image(::onFrame)
  private val view = CopyView(context)
  private var attached = false
  /** The first picture of this showing; null while hidden. */
  private var first: Long? = null

  /** On screen while shown. */
  var rect: Rect? = null
    private set

  fun attach() {
    if (attached) return
    view.visibility = View.GONE
    wm.addView(view, params(touchable = false))
    attached = true
  }

  /** Shows the page from page y [top] at [scale], or redraws it there. */
  fun show(top: Float, scale: Float) {
    if (!attached) return
    val frame = image.draw(width, height, scale, left = 0f, top = top)
    first = first ?: frame
  }

  private fun onFrame(frame: Long) {
    if (!attached || frame < (first ?: return)) return
    view.invalidate()
    if (rect == null) {
      view.visibility = View.VISIBLE
      wm.updateViewLayout(view, params(touchable = true))
      rect = Rect(0, 0, width, height)
      onShown()
    }
  }

  fun hide() {
    first = null
    if (!attached || rect == null) return
    rect = null
    view.visibility = View.GONE
    wm.updateViewLayout(view, params(touchable = false))
  }

  fun close() {
    if (!attached) return
    attached = false
    rect = null
    wm.removeIfAttached(view)
  }

  @Suppress("DEPRECATION") // TYPE_PHONE: allowed for the system-uid PluginHost.
  private fun params(touchable: Boolean) =
      LayoutParams(
              width,
              height,
              LayoutParams.TYPE_PHONE,
              LayoutParams.FLAG_NOT_FOCUSABLE or
                  LayoutParams.FLAG_NOT_TOUCH_MODAL or
                  if (touchable) 0 else LayoutParams.FLAG_NOT_TOUCHABLE,
              PixelFormat.OPAQUE,
          )
          .apply {
            gravity = Gravity.TOP or Gravity.START
            title = "ZoomWriterLift"
          }

  @SuppressLint("ViewConstructor")
  private inner class CopyView(context: Context) : View(context) {
    override fun onDraw(canvas: Canvas) {
      image.bitmap?.let { canvas.drawBitmap(it, 0f, 0f, null) }
    }

    @SuppressLint("ClickableViewAccessibility") // swallows input so the page beneath stays untouched
    override fun onTouchEvent(e: MotionEvent) = true
  }
}

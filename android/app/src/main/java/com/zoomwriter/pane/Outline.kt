package com.zoomwriter.pane

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.PointF
import android.graphics.PorterDuff
import android.graphics.Rect
import android.os.Handler
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.view.WindowManager.LayoutParams

/**
 * What the box shows on the page: its dashed edges and the preview of the waiting strokes. Every
 * call is handed to [output]'s thread, the only one that touches these windows.
 */
internal class Outline(private val context: Context, private val output: Handler) {
  private val wm = context.getSystemService(WindowManager::class.java)
  private val edges = List(4) { EdgeView(context, horizontal = it < 2) }
  private val preview = PreviewView(context)
  private var previewShown = false
  private var rect: Rect? = null

  /** Shows the edges around [r] (screen px), or moves them there. Clears any preview. */
  fun show(r: Rect) = onOutput {
    val added = rect != null
    rect = r
    clearPreview()
    (edges + preview).forEach { it.visibility = View.VISIBLE }
    val strips =
        listOf(
            Rect(r.left - PAD, r.top - PAD, r.right + PAD, r.top),
            Rect(r.left - PAD, r.bottom, r.right + PAD, r.bottom + PAD),
            Rect(r.left - PAD, r.top, r.left, r.bottom),
            Rect(r.right, r.top, r.right + PAD, r.bottom),
        )
    // Edges only hold dashes, so moving them shows no stale content.
    edges.zip(strips) { view, e ->
      val lp = boxParams(e.left, e.top, e.width(), e.height(), touchable = false)
      if (added) wm.updateViewLayout(view, lp) else wm.addView(view, lp)
    }
  }

  fun setVisibility(v: Int) = onOutput { (edges + preview).forEach { it.visibility = v } }

  fun hide() = onOutput {
    if (rect == null) return@onOutput
    rect = null
    edges.forEach(wm::removeIfAttached)
    clearPreview()
  }

  /**
   * The next points of stroke [id] (box px). They show at the next pause in the writing: the e-ink
   * driver falls behind when this part of the screen changes along with the live ink.
   */
  fun preview(id: Int, xs: FloatArray, ys: FloatArray, first: Boolean) = onOutput {
    preview.add(id, xs, ys, first)
    output.removeCallbacks(showPreview)
    output.postDelayed(showPreview, PREVIEW_PAUSE_MS)
  }

  fun dropPreview(id: Int) = onOutput {
    preview.remove(id)
    if (preview.isEmpty) hidePreview()
  }

  fun setInkGray(level: Int) = onOutput { preview.setGray(level) }

  private fun onOutput(work: () -> Unit) {
    output.post(work)
  }

  private fun clearPreview() {
    output.removeCallbacks(showPreview)
    preview.clear()
    hidePreview()
  }

  /** A fresh window each time: a re-shown one would flash its old strokes until it redraws. */
  private val showPreview = Runnable {
    val r = rect
    preview.invalidate()
    if (r == null || previewShown || preview.isEmpty) return@Runnable
    wm.addView(preview, boxParams(r.left, r.top, r.width(), r.height(), touchable = false, title = "ZoomWriterPreview"))
    previewShown = true
  }

  private fun hidePreview() {
    if (!previewShown) return
    wm.removeIfAttached(preview)
    previewShown = false
  }

  /** One dashed edge of the box, along the middle of its strip. */
  @SuppressLint("ViewConstructor")
  private class EdgeView(context: Context, private val horizontal: Boolean) : View(context) {
    private val dash =
        Paint().apply {
          color = Color.BLACK
          style = Paint.Style.STROKE
          strokeWidth = 2f
          pathEffect = DashPathEffect(floatArrayOf(12f, 8f), 0f)
        }

    override fun onDraw(canvas: Canvas) {
      val (cx, cy) = width / 2f to height / 2f
      if (horizontal) canvas.drawLine(0f, cy, width.toFloat(), cy, dash) else canvas.drawLine(cx, 0f, cx, height.toFloat(), dash)
    }
  }

  /** The live preview strokes (box px), in a picture that new points are added to: each is drawn once. */
  private class PreviewView(context: Context) : View(context) {
    private val ink =
        Paint(Paint.ANTI_ALIAS_FLAG).apply {
          color = Color.BLACK
          style = Paint.Style.STROKE
          strokeWidth = 2f
          strokeCap = Paint.Cap.ROUND
          strokeJoin = Paint.Join.ROUND
        }
    private val paths = LinkedHashMap<Int, Path>()
    private val ends = HashMap<Int, PointF>()
    private val picture = Canvas()
    private var bitmap: Bitmap? = null

    val isEmpty: Boolean
      get() = paths.isEmpty()

    fun setGray(level: Int) {
      ink.color = level.coerceIn(0, 255).let { Color.rgb(it, it, it) }
      redraw()
    }

    fun add(id: Int, xs: FloatArray, ys: FloatArray, first: Boolean) {
      if (xs.isEmpty()) return
      val last = ends[id].takeUnless { first }
      val more = Path().apply { if (last == null) moveTo(xs[0], ys[0]) else moveTo(last.x, last.y) }
      for (i in xs.indices) more.lineTo(xs[i], ys[i])
      if (last == null) paths[id] = more else paths[id]?.addPath(more)
      ends[id] = PointF(xs.last(), ys.last())
      if (bitmap != null) picture.drawPath(more, ink)
    }

    fun remove(id: Int) {
      ends.remove(id)
      if (paths.remove(id) != null) redraw()
    }

    fun clear() {
      if (paths.isEmpty()) return
      paths.clear()
      ends.clear()
      redraw()
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
      bitmap = if (w > 0 && h > 0) Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888).also(picture::setBitmap) else null
      redraw()
    }

    private fun redraw() {
      if (bitmap == null) return
      picture.drawColor(Color.TRANSPARENT, PorterDuff.Mode.CLEAR)
      paths.values.forEach { picture.drawPath(it, ink) }
      invalidate()
    }

    override fun onDraw(canvas: Canvas) {
      bitmap?.let { canvas.drawBitmap(it, 0f, 0f, null) }
    }
  }
}

/** Longer than between the letters of a word. */
private const val PREVIEW_PAUSE_MS = 300L

/** The box's windows stay this clear of it (px). */
internal const val PAD = 4

@Suppress("DEPRECATION") // TYPE_PHONE: allowed for the system-uid PluginHost.
internal fun boxParams(x: Int, y: Int, w: Int, h: Int, touchable: Boolean, title: String = if (touchable) "ZoomWriterGrip" else "ZoomWriterBox") =
    LayoutParams(
            w,
            h,
            LayoutParams.TYPE_PHONE,
            LayoutParams.FLAG_NOT_FOCUSABLE or
                LayoutParams.FLAG_LAYOUT_NO_LIMITS or
                if (touchable) LayoutParams.FLAG_NOT_TOUCH_MODAL else LayoutParams.FLAG_NOT_TOUCHABLE,
            PixelFormat.TRANSLUCENT,
        )
        .apply {
          gravity = Gravity.TOP or Gravity.START
          this.x = x
          this.y = y
          this.title = title
        }

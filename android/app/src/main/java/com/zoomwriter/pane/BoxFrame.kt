package com.zoomwriter.pane

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.os.Handler
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import com.zoomwriter.ink.EinkMode

/**
 * The box over the page: a dashed outline of four thin strips just outside it, a preview of the
 * pane's waiting strokes, and a grip just outside its top-left corner. Nothing covers the box
 * itself except that preview, while there is one: a window over the box hides the live ink written
 * into it until NOTE redraws. Dragging moves only the grip (in fast e-ink); the box follows on drop,
 * reported through [onMoved]. The grip takes input on the thread this is used on; the windows that
 * only show something belong to [output]'s.
 */
class BoxFrame(
    private val context: Context,
    output: Handler,
    private val onDragging: (Boolean) -> Unit,
    private val onGripHover: (Boolean) -> Unit,
    private val onMoved: (Rect) -> Unit,
) {
  private val wm = context.getSystemService(WindowManager::class.java)
  private val outline = Outline(context, output)
  private val grip =
      GripView(context, onHover = { onGripHover(it) }, onStart = ::dragStart, onDrag = ::dragBy, onDrop = ::drop)
  private var rect: Rect? = null
  private var dragOffset = 0 to 0

  val current: Rect?
    get() = rect?.let(::Rect)

  /** Null while hidden. */
  val gripRect: Rect?
    get() = rect?.let { r -> gripOrigin(r.left + dragOffset.first, r.top + dragOffset.second).let { (x, y) -> Rect(x, y, x + GRIP_SIZE, y + GRIP_SIZE) } }

  /** Shows the box at [r] (screen px), or moves it there. Clears any preview. */
  fun show(r: Rect) {
    val wasShown = rect != null
    rect = Rect(r)
    // The views outlive a session; a hide (NOTE UI on top) must never carry into the next one.
    grip.visibility = View.VISIBLE
    outline.show(Rect(r))
    place(added = wasShown)
  }

  /** Hides/shows the box and its grip without forgetting where it is (grip untouchable while hidden). */
  fun setVisible(show: Boolean) {
    val r = rect ?: return
    val v = if (show) View.VISIBLE else View.GONE
    if (grip.visibility == v) return
    grip.visibility = v
    outline.setVisibility(v)
    gripOrigin(r.left, r.top).let { (x, y) ->
      wm.updateViewLayout(grip, boxParams(x, y, GRIP_SIZE, GRIP_SIZE, touchable = show))
    }
  }

  fun hide() {
    if (rect == null) return
    rect = null
    endFast()
    outline.hide()
    wm.removeIfAttached(grip)
  }

  /** Adds a preview sample in box-local px to stroke [id]; [down] starts it. */
  fun preview(id: Int, xs: FloatArray, ys: FloatArray, first: Boolean) = outline.preview(id, xs, ys, first)

  /** Removes stroke [id]'s preview once the real stroke is on the page. */
  fun dropPreview(id: Int) = outline.dropPreview(id)

  /** Grey level of the preview ink (the selected pen's colour). */
  fun setInkGray(level: Int) = outline.setInkGray(level)

  /** Fast e-ink while dragging, so the grip keeps up with the pen. */
  private var dragFast = false

  private fun dragStart() {
    dragOffset = 0 to 0
    dragFast = EinkMode.fast(context)
    onDragging(true)
  }

  private fun endFast() {
    if (dragFast) EinkMode.fullUiAuto(context, enable = false)
    dragFast = false
  }

  private fun dragBy(dx: Int, dy: Int) {
    val r = rect ?: return
    dragOffset = (dragOffset.first + dx) to (dragOffset.second + dy)
    wm.updateViewLayout(grip, gripParams(r.left + dragOffset.first, r.top + dragOffset.second))
  }

  private fun drop() {
    endFast()
    onDragging(false)
    val r = rect ?: return
    r.offset(dragOffset.first, dragOffset.second)
    dragOffset = 0 to 0
    outline.show(Rect(r))
    place(added = true)
    onMoved(Rect(r))
  }

  private fun place(added: Boolean) {
    val r = rect ?: return
    val gripAt = gripParams(r.left, r.top)
    if (added) wm.updateViewLayout(grip, gripAt) else wm.addView(grip, gripAt)
  }

  /** Just outside the box's top-left corner, but always fully on screen (then over the corner). */
  private fun gripOrigin(boxLeft: Int, boxTop: Int): Pair<Int, Int> {
    val screen = wm.currentWindowMetrics.bounds
    val x = (boxLeft - GRIP_SIZE - PAD).coerceIn(MIN_X, screen.width() - GRIP_SIZE)
    val y = (boxTop - GRIP_SIZE - PAD).coerceIn(0, screen.height() - GRIP_SIZE)
    return x to y
  }

  private fun gripParams(boxLeft: Int, boxTop: Int) =
      gripOrigin(boxLeft, boxTop).let { (x, y) -> boxParams(x, y, GRIP_SIZE, GRIP_SIZE, touchable = true) }

  /** A finger- or pen-dragged grip (dot grid); reports raw-coordinate drag deltas and the drop. */
  @SuppressLint("ViewConstructor")
  private class GripView(
      context: Context,
      private val onHover: (Boolean) -> Unit,
      private val onStart: () -> Unit,
      private val onDrag: (Int, Int) -> Unit,
      private val onDrop: () -> Unit,
  ) : View(context) {
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.BLACK }
    private val dot = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.WHITE }
    private var lastX = 0f
    private var lastY = 0f

    /** A pen hovering over the grip already blocks NOTE (its pen-down would otherwise ink). */
    override fun onHoverEvent(e: MotionEvent): Boolean {
      when (e.actionMasked) {
        MotionEvent.ACTION_HOVER_ENTER, MotionEvent.ACTION_HOVER_MOVE -> onHover(true)
        MotionEvent.ACTION_HOVER_EXIT -> onHover(false)
      }
      return true
    }

    @SuppressLint("ClickableViewAccessibility") // drag grip, not a clickable control
    override fun onTouchEvent(e: MotionEvent): Boolean {
      when (e.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          lastX = e.rawX
          lastY = e.rawY
          onStart()
        }
        MotionEvent.ACTION_MOVE -> {
          val (dx, dy) = (e.rawX - lastX).toInt() to (e.rawY - lastY).toInt()
          if (dx != 0 || dy != 0) {
            lastX += dx
            lastY += dy
            onDrag(dx, dy)
          }
        }
        MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> onDrop()
      }
      return true
    }

    override fun onDraw(canvas: Canvas) {
      canvas.drawRoundRect(2f, 2f, width - 2f, height - 2f, 14f, 14f, fill)
      val (cx, cy) = width / 2f to height / 2f
      for (col in listOf(-1, 1)) for (row in -1..1) canvas.drawCircle(cx + col * 10, cy + row * 14, 4.5f, dot)
    }
  }

  private companion object {
    const val GRIP_SIZE = 72
    /** Keeps the grip clear of NOTE's landscape scrollbar (screen x 19..26), which we probe. */
    const val MIN_X = 40
  }
}

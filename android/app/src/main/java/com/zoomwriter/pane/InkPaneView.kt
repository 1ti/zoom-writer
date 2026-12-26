package com.zoomwriter.pane

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.RectF
import android.util.Log
import android.view.MotionEvent
import android.view.View
import com.zoomwriter.TAG

/** A finished pane stroke (writing-area px; MotionEvent pressures, 0..1). */
class PaneStroke(val id: Int, val xs: FloatArray, val ys: FloatArray, val pressures: FloatArray, val eraser: Boolean)

/** Header controls, reported to JS by name. */
enum class PaneControl(val glyph: String) {
  BACK_BOX("«"),
  BACK("‹"),
  FORWARD("›"),
  FORWARD_BOX("»"),
  UP("↑"),
  DOWN("↓"),
  NEW_LINE("↵"),
}

/**
 * The pane: header controls over a writing area that shows the box zoomed, drawn on the core's thread.
 * The firmware inks the pen live; the view repaints only when told ([repaint], [setBox]),
 * since every repaint of our window replaces the live ink beneath it.
 */
@SuppressLint("ViewConstructor")
class InkPaneView(
    context: Context,
    scene: Scene,
    private val zoom: Float,
    private val sectionFrac: Float,
    private val callbacks: Callbacks,
) : View(context) {

  interface Callbacks {
    fun onStroke(stroke: PaneStroke)

    /** The next points of the stroke being written ([first]: it starts here). */
    fun onInk(strokeId: Int, xs: FloatArray, ys: FloatArray, first: Boolean)

    fun onPenDown()

    fun onHover(hovering: Boolean)

    fun onControl(control: PaneControl)

    /** Moved content is about to show: the live ink over it no longer matches. */
    fun onContentMoved()

    fun onClose()
  }

  private val frame = stroke(4f)
  private val sectionLine = stroke(2f).apply { pathEffect = DashPathEffect(floatArrayOf(10f, 10f), 0f) }
  private val text = Paint(Paint.ANTI_ALIAS_FLAG).apply { textSize = 44f; textAlign = Paint.Align.CENTER }

  private val controlBoxes = PaneControl.entries.associateWith { RectF() }
  private val closeBox = RectF()

  private val xs = FloatList()
  private val ys = FloatList()
  private val ps = FloatList()
  /** How many of the stroke's points [Callbacks.onInk] has had. */
  private var told = 0
  private var active = false
  private var strokeId = 0
  private var headerTap = false
  private var erasing = false
  /** The box's origin on the page (page px). */
  private var left = 0f
  private var top = 0f
  private val area = scene.image(::onFrame)
  /** The picture that brings moved content; null once it is shown. */
  private var moved: Long? = null

  private val writingHeight
    get() = (height - HEADER).coerceAtLeast(0)

  private val sectionX
    get() = width * (1 - sectionFrac)

  /** Shows the scene from the box's origin (page px); [wipe]: the live ink over it goes. */
  fun setBox(left: Float, top: Float, wipe: Boolean) {
    this.left = left
    this.top = top
    val frame = repaint()
    if (wipe) moved = frame
  }

  /** Paints the scene as it is now under the live ink; returns the picture's number. */
  fun repaint(): Long = area.draw(width, writingHeight, zoom, left, top)

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    controlBoxes.values.forEachIndexed { i, r -> r.set(i * CONTROL, 0f, (i + 1) * CONTROL, HEADER.toFloat()) }
    closeBox.set(w - HEADER.toFloat(), 0f, w.toFloat(), HEADER.toFloat())
    repaint()
  }

  private fun onFrame(frame: Long) {
    if (frame >= (moved ?: Long.MAX_VALUE)) {
      moved = null
      callbacks.onContentMoved()
    }
    invalidate()
  }

  override fun onHoverEvent(e: MotionEvent): Boolean {
    if (e.getToolType(0) != MotionEvent.TOOL_TYPE_STYLUS) return super.onHoverEvent(e)
    when (e.actionMasked) {
      MotionEvent.ACTION_HOVER_ENTER, MotionEvent.ACTION_HOVER_MOVE -> callbacks.onHover(true)
      MotionEvent.ACTION_HOVER_EXIT -> callbacks.onHover(false)
    }
    return true
  }

  @SuppressLint("ClickableViewAccessibility") // a stylus surface, not a clickable widget
  override fun onTouchEvent(e: MotionEvent): Boolean {
    when (e.getToolType(0)) {
      MotionEvent.TOOL_TYPE_STYLUS, MotionEvent.TOOL_TYPE_ERASER -> onStylus(e)
      MotionEvent.TOOL_TYPE_FINGER -> if (e.actionMasked == MotionEvent.ACTION_UP) onHeaderTap(e.x, e.y)
    }
    return true
  }

  private fun onHeaderTap(x: Float, y: Float) {
    if (y >= HEADER) return
    controlBoxes.entries.firstOrNull { it.value.contains(x, y) }?.let { return callbacks.onControl(it.key) }
    if (closeBox.contains(x, y)) callbacks.onClose()
  }

  /** The eraser end, or the side button held (NOTE's eraser too). */
  private fun MotionEvent.isEraser() =
      getToolType(0) == MotionEvent.TOOL_TYPE_ERASER || buttonState and MotionEvent.BUTTON_STYLUS_PRIMARY != 0

  private fun onStylus(e: MotionEvent) {
    when (e.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        erasing = e.isEraser()
        Log.i(TAG, "pen down tool=${e.getToolType(0)} buttons=${e.buttonState} pressure=${e.pressure} erasing=$erasing")
        active = e.y >= HEADER
        headerTap = !active
        if (!active) return
        callbacks.onPenDown()
        beginStroke()
        sample(e.x, e.y, e.pressure, down = true)
        tell()
      }
      MotionEvent.ACTION_MOVE -> {
        if (!active) return
        for (i in 0 until e.historySize) sample(e.getHistoricalX(i), e.getHistoricalY(i), e.getHistoricalPressure(i))
        sample(e.x, e.y, e.pressure)
        tell()
      }
      // A cancelled stroke (the pane hidden mid-stroke) keeps what was written.
      MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
        if (headerTap && e.actionMasked == MotionEvent.ACTION_UP) onHeaderTap(e.x, e.y)
        headerTap = false
        if (!active) return
        active = false
        endStroke()
      }
    }
  }

  private fun beginStroke() {
    strokeId++
    clearPoints()
  }

  private fun endStroke() {
    if (xs.size > 0) callbacks.onStroke(PaneStroke(strokeId, xs.toArray(), ys.toArray(), ps.toArray(), erasing))
    clearPoints()
  }

  private fun clearPoints() {
    listOf(xs, ys, ps).forEach(FloatList::clear)
    told = 0
  }

  /** Once per touch event, not per point: an event brings several. */
  private fun tell() {
    if (erasing || told == xs.size) return
    callbacks.onInk(strokeId, xs.toArray(told), ys.toArray(told), first = told == 0)
    told = xs.size
  }

  /**
   * In writing-area px. Ink is clamped to the area (the box's edge); an eraser leaving it is split
   * there instead, so it never sweeps along the box's edge into the lines above and below.
   */
  private fun sample(x: Float, y: Float, p: Float, down: Boolean = false) {
    val inside = x in 0f..width.toFloat() && y - HEADER in 0f..writingHeight.toFloat()
    if (erasing) {
      if (!inside) return endStroke()
      if (xs.size == 0 && !down) strokeId++
    }
    xs += x.coerceIn(0f, width.toFloat())
    ys += (y - HEADER).coerceIn(0f, writingHeight.toFloat())
    ps += p
  }

  override fun onDraw(canvas: Canvas) {
    canvas.drawColor(Color.WHITE)
    val areaTop = HEADER.toFloat()
    area.bitmap?.let { canvas.drawBitmap(it, 0f, areaTop, null) }
    canvas.drawLine(sectionX, areaTop, sectionX, height.toFloat(), sectionLine)
    canvas.drawRect(2f, areaTop, width - 2f, height - 2f, frame)
    canvas.drawRect(2f, 2f, width - 2f, areaTop, frame)
    controlBoxes.forEach { (c, r) -> canvas.drawText(c.glyph, r.centerX(), r.centerY() + 16, text) }
    canvas.drawLine(closeBox.left + 24, 24f, closeBox.right - 24, areaTop - 24f, frame)
    canvas.drawLine(closeBox.left + 24, areaTop - 24f, closeBox.right - 24, 24f, frame)
  }

  private fun stroke(width: Float) =
      Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.BLACK
        style = Paint.Style.STROKE
        strokeWidth = width
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
      }

  companion object {
    const val HEADER = 96
    private const val CONTROL = 96f
  }
}

/** A growable float buffer: no boxing on the touch path. */
private class FloatList {
  private var data = FloatArray(256)
  var size = 0
    private set

  operator fun plusAssign(v: Float) {
    if (size == data.size) data = data.copyOf(size * 2)
    data[size++] = v
  }

  fun clear() {
    size = 0
  }

  fun toArray(from: Int = 0): FloatArray = data.copyOfRange(from, size)
}

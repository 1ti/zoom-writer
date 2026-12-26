package com.zoomwriter.pane

import android.content.Context
import android.graphics.PixelFormat
import android.graphics.Rect
import android.hardware.display.DisplayManager
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.view.WindowManager.LayoutParams
import com.zoomwriter.TAG
import com.zoomwriter.core.Core
import com.zoomwriter.ink.FirmwarePen
import com.zoomwriter.ink.LiveInk
import com.zoomwriter.ink.NotePage
import com.zoomwriter.screen.toNatural

interface PaneListener {
  fun onStroke(stroke: PaneStroke)

  fun onInk(strokeId: Int, xs: FloatArray, ys: FloatArray, first: Boolean)

  fun onPenDown()

  fun onControl(control: PaneControl)

  /** The box's grip on screen, where NOTE must not ink; null while hidden. */
  fun gripRect(): Rect?

  fun onClosed(reason: String)
}

/**
 * The pane: a bottom-strip overlay up to NOTE's toolbar. FLAG_NOT_TOUCH_MODAL lets touches outside
 * it reach the note. The live ink follows the pen: ours over the pane, NOTE's on the page. Closes
 * itself on rotation, the box no longer fitting. Used on the thread it is made on, which gets the pen.
 */
class PaneWindow(
    private val context: Context,
    writingHeight: Int,
    private val zoom: Float,
    sectionFrac: Float,
    note: NotePage,
    notePen: FirmwarePen?,
    private val listener: PaneListener,
) : InkPaneView.Callbacks {
  private val wm = context.getSystemService(WindowManager::class.java)
  private val handler = Handler(checkNotNull(Looper.myLooper()))
  private val scene = Scene(handler)
  private val view = InkPaneView(context, scene, zoom, sectionFrac, callbacks = this)
  private val liveInk = LiveInk(context, note).also { it.notePen = notePen }
  private val screen = wm.currentWindowMetrics.bounds
  private val height = (writingHeight + InkPaneView.HEADER).coerceAtMost(screen.height() / 2)
  /** Stops short of NOTE's right-hand toolbar (≈100 px, measured in both orientations). */
  private val width = screen.width() - TOOLBAR_WIDTH
  private val displays = context.getSystemService(DisplayManager::class.java)
  @Suppress("DEPRECATION") // defaultDisplay: the plugin context is not a visual context.
  val rotation: Int = wm.defaultDisplay.rotation
  private var visible = true
  private var attached = false
  /** Reasons the pen stays ours away from the pane: the grip hovered or dragged. */
  private val paneHolds = mutableSetOf<String>()

  private val toPage = Runnable { if (paneHolds.isEmpty()) liveInk.focusPage(pageBlocked()) }
  private val gripHoverEnds = Runnable { holdPaneFocus(GRIP_HOVER, false) }

  private val rotationWatch =
      object : DisplayManager.DisplayListener {
        @Suppress("DEPRECATION")
        override fun onDisplayChanged(displayId: Int) {
          if (wm.defaultDisplay.rotation != rotation) close(reason = "rotation")
        }

        override fun onDisplayAdded(displayId: Int) = Unit

        override fun onDisplayRemoved(displayId: Int) = Unit
      }

  private val lift = LiftWindow(context, scene, width, top, onShown = ::gripMoved)

  val writingSize: Pair<Int, Int>
    get() = width to height - InkPaneView.HEADER

  val screenSize: Pair<Int, Int>
    get() = screen.width() to screen.height()

  val top: Int
    get() = screen.bottom - height

  val writingTop: Int
    get() = top + InkPaneView.HEADER

  fun open() {
    if (attached) return
    scene.start()
    wm.addView(view, layoutParams())
    attached = true
    lift.attach()
    displays.registerDisplayListener(rotationWatch, handler)
    startLiveInk()
    Log.i(TAG, "pane opened rect=$screenRect")
  }

  fun setNotePen(pen: FirmwarePen?) {
    liveInk.notePen = pen
  }

  /** NOTE's pen ([type], [color], [thickness]) as the pane's live pen, zoomed. */
  fun setLiveInk(type: Int, color: Int, thickness: Float) {
    liveInk.setPen(type, Core.firmwareSize(type, thickness, zoom), color)
  }

  fun repaint() = view.repaint()

  fun setNoteLayer(layer: Int) = liveInk.setNoteLayer(layer)

  /** The pane shows the scene from the box's origin (page px). */
  fun setBox(left: Float, top: Float, wipe: Boolean) = view.setBox(left, top, wipe)

  /** The page lifted above the pane from page y [top] (null: not lifted); NOTE may not ink under it. */
  fun setLift(top: Float?, scale: Float) {
    if (top == null) lift.hide() else lift.show(top, scale)
    gripMoved()
  }

  /** The grip moved: NOTE's blocked areas follow it. */
  fun gripMoved() {
    if (attached && visible) liveInk.movePageBlocked(pageBlocked())
  }

  /** While any holder holds, the pen stays ours even away from the pane (a grip drag records nothing). */
  fun holdPaneFocus(holder: String, hold: Boolean) {
    val changed = if (hold) paneHolds.add(holder) else paneHolds.remove(holder)
    if (!changed) return
    handler.removeCallbacks(toPage)
    if (paneHolds.isEmpty()) handler.postDelayed(toPage, PAGE_FOCUS_GRACE_MS) else liveInk.focusPane()
  }

  /** A missing HOVER_EXIT can't leave the hold stuck: it also ends without hover movement. */
  fun gripHover(hovering: Boolean) {
    handler.removeCallbacks(gripHoverEnds)
    if (hovering) holdPaneFocus(GRIP_HOVER, true)
    handler.postDelayed(gripHoverEnds, if (hovering) HOVER_EXPIRY_MS else HOVER_EXIT_GRACE_MS)
  }

  /** Hidden while NOTE shows its own UI on top (e.g. Files): the pen goes back meanwhile. */
  fun setVisible(show: Boolean) {
    if (!attached || show == visible) return
    visible = show
    view.visibility = if (show) View.VISIBLE else View.GONE
    wm.updateViewLayout(view, layoutParams())
    if (show) startLiveInk() else liveInk.release()
    if (!show) lift.hide()
  }

  fun close(reason: String = "closed") {
    if (!attached) return
    attached = false
    handler.removeCallbacks(toPage)
    handler.removeCallbacks(gripHoverEnds)
    displays.unregisterDisplayListener(rotationWatch)
    wm.removeIfAttached(view)
    lift.close()
    scene.stop()
    liveInk.release()
    Log.i(TAG, "pane closed ($reason)")
    listener.onClosed(reason)
  }

  private fun startLiveInk() {
    liveInk.start(paneOnlyAreas())
    liveInk.focusPage(pageBlocked())
  }

  // InkPaneView.Callbacks

  override fun onStroke(stroke: PaneStroke) = listener.onStroke(stroke)

  override fun onInk(strokeId: Int, xs: FloatArray, ys: FloatArray, first: Boolean) = listener.onInk(strokeId, xs, ys, first)

  override fun onPenDown() {
    handler.removeCallbacks(toPage)
    liveInk.focusPane()
    listener.onPenDown()
  }

  /** Android sends HOVER_EXIT just before a touch, so the page gets the pen only after a grace. */
  override fun onHover(hovering: Boolean) {
    handler.removeCallbacks(toPage)
    if (hovering) liveInk.focusPane() else handler.postDelayed(toPage, PAGE_FOCUS_GRACE_MS)
  }

  override fun onControl(control: PaneControl) = listener.onControl(control)

  override fun onContentMoved() {
    if (attached && visible) liveInk.wipe()
  }

  override fun onClose() = close()

  // Geometry, in the frame the pane opened in; the pen-input services take the panel's rotation-0 frame.

  private val screenRect: Rect
    get() = Rect(screen.left, top, screen.left + width, screen.bottom)

  private val headerRect: Rect
    get() = Rect(screenRect.left, top, screenRect.right, writingTop)

  private fun natural(r: Rect): Rect {
    val (w, h) = minOf(screen.width(), screen.height()) to maxOf(screen.width(), screen.height())
    return r.toNatural(rotation, w, h)
  }

  private fun toolbarRect() = natural(Rect(screenRect.right, screen.top, screen.right, screen.bottom))

  /** Where NOTE may not ink while the pen is on the page: its toolbar, the pane's header, the grip, the lift. */
  private fun pageBlocked(): List<Rect> =
      (listOf(headerRect) + listOfNotNull(listener.gripRect(), lift.rect)).map(::natural) + toolbarRect()

  /** Everything but the pane's writing area. */
  private fun paneOnlyAreas(): List<Rect> =
      listOf(Rect(screen.left, screen.top, screen.right, writingTop), Rect(screenRect.right, writingTop, screen.right, screen.bottom)).map(::natural)

  @Suppress("DEPRECATION") // TYPE_PHONE: allowed for the system-uid PluginHost, as Notipal does.
  private fun layoutParams() =
      LayoutParams(
              width,
              height,
              LayoutParams.TYPE_PHONE,
              LayoutParams.FLAG_NOT_FOCUSABLE or LayoutParams.FLAG_NOT_TOUCH_MODAL or if (visible) 0 else LayoutParams.FLAG_NOT_TOUCHABLE,
              PixelFormat.OPAQUE,
          )
          .apply {
            gravity = Gravity.BOTTOM or Gravity.START
            title = "ZoomWriterPane"
          }

  private companion object {
    const val TOOLBAR_WIDTH = 100
    const val GRIP_HOVER = "grip hover"
    const val HOVER_EXIT_GRACE_MS = 200L
    /** HOVER_EXIT comes a few ms before a touch in the pane; leaving for the page takes longer. */
    const val PAGE_FOCUS_GRACE_MS = 120L
    const val HOVER_EXPIRY_MS = 1500L
  }
}

/**
 * Removes [view] unless the system already did: uninstalling the plugin tears its windows down
 * before our clean-up runs, and a second removal crashed the plugin host (seen on device).
 */
internal fun WindowManager.removeIfAttached(view: View) {
  runCatching { removeViewImmediate(view) }.onFailure { Log.w(TAG, "window already removed: $it") }
}

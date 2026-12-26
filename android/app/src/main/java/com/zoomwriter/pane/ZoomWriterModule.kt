package com.zoomwriter.pane

import android.app.ActivityManager
import android.content.Context
import android.graphics.BitmapFactory
import android.graphics.Rect
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.Process
import android.util.Log
import android.widget.Toast
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.WritableArray
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.zoomwriter.TAG
import com.zoomwriter.core.Core
import com.zoomwriter.ink.FirmwarePen
import com.zoomwriter.ink.NotePage
import com.zoomwriter.note.PageStrokes
import com.zoomwriter.note.StrokeInsert
import com.zoomwriter.screen.NoteScrollbar
import java.nio.ByteBuffer
import java.util.concurrent.Executors

/** JS bridge for the pane and the box (see ZoomWriterNative.ts). */
class ZoomWriterModule(ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx), PaneListener {
  /** The pen and our windows that take it: [pane], [box] and all state here belong to this thread. */
  private val input = looper("zw-input")
  /** The box's windows that only show something. The page itself is drawn on the core's thread. */
  private val output = looper("zw-output")
  private val box by lazy {
    BoxFrame(
        reactApplicationContext,
        output,
        onDragging = { pane?.holdPaneFocus("grip drag", it) },
        onGripHover = { pane?.gripHover(it) },
    ) { r ->
      pane?.gripMoved()
      emit("ZoomWriterBoxMoved", Arguments.createMap().apply {
        putInt("x", r.left)
        putInt("y", r.top)
      })
    }
  }
  private var pane: PaneWindow? = null
  private var notePen: FirmwarePen? = null
  private val io = Executors.newSingleThreadExecutor()
  private val main = Handler(Looper.getMainLooper())
  private val activities = ctx.getSystemService(ActivityManager::class.java)
  private val prefs by lazy { reactApplicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE) }
  private var noteInFront = true

  private val foregroundWatch: Runnable = Runnable {
    if (pane != null) output.post { isNotePageInFront().let { front -> input.post { onForeground(front) } } }
  }

  private fun onForeground(front: Boolean) {
    if (pane == null) return
    if (front != noteInFront) {
      noteInFront = front
      pane?.setVisible(front)
      box.setVisible(front)
      emit("ZoomWriterForeground", front)
    }
    watchForeground(FOREGROUND_POLL_MS)
  }

  private fun watchForeground(delayMs: Long) {
    input.removeCallbacks(foregroundWatch)
    input.postDelayed(foregroundWatch, delayMs)
  }

  init {
    // Clean up after a previous instance that crashed.
    input.post(::resetAll)
    Log.i(TAG, "core ${Core.version()}")
  }

  override fun getName() = "ZoomWriter"

  @ReactMethod
  fun openPane(writingHeight: Int, zoom: Double, sectionFrac: Double, notePage: Int, noteLayer: Int, promise: Promise) =
      answerOnInput(promise) {
        val window =
            pane
                ?: PaneWindow(reactApplicationContext, writingHeight, zoom.toFloat(), sectionFrac.toFloat(), NotePage(notePage, noteLayer), notePen, listener = this)
                    .also {
                      it.open()
                      pane = it
                      noteInFront = true
                      watchForeground(0)
                    }
        val (w, h) = window.writingSize
        val (sw, sh) = window.screenSize
        Arguments.createMap().apply {
          putInt("width", w)
          putInt("height", h)
          putInt("top", window.top)
          putInt("writingTop", window.writingTop)
          putInt("rotation", window.rotation)
          putInt("screenWidth", sw)
          putInt("screenHeight", sh)
        }
      }

  @ReactMethod fun closePane(promise: Promise) = answerOnInput(promise) { closePane() }

  @ReactMethod
  fun setNotePen(type: Int, width: Int, color: Int, promise: Promise) =
      answerOnInput(promise) {
        notePen = FirmwarePen.ofNotePen(type, width, color)
        pane?.setNotePen(notePen)
        true
      }

  @ReactMethod fun setNoteLayer(layer: Int, promise: Promise) = answerOnInput(promise) { pane?.setNoteLayer(layer) != null }

  @ReactMethod
  fun setLiveInk(type: Int, color: Int, thickness: Double, promise: Promise) =
      answerOnInput(promise) {
        box.setInkGray(Core.gray(color))
        pane?.setLiveInk(type, color, thickness.toFloat()) != null
      }

  /** The strokes the pane and the lift draw (elements the SDK read, by uuid), sent on from here: later calls draw them. */
  @ReactMethod
  fun setPageStrokes(uuids: ReadableArray, promise: Promise) =
      runCatching { Core.setStrokes(PageStrokes.records(reactApplicationContext, uuids)) }.fold(promise::resolve) { promise.reject("E_STROKES", it) }

  /** The points of elements the SDK read: per uuid `x, y, x, y…` (page px), empty for anything but a stroke. */
  @ReactMethod
  fun strokePoints(uuids: ReadableArray, promise: Promise) =
      runCatching {
            Arguments.createArray().also { all ->
              PageStrokes.points(reactApplicationContext, uuids).forEach { xy ->
                all.pushArray(Arguments.createArray().also { a -> xy.forEach(a::pushInt) })
              }
            }
          }
          .fold(promise::resolve) { promise.reject("E_STROKES", it) }

  /** Strokes more, as records (page px, see Core.setStrokes). */
  @ReactMethod fun addStrokes(records: ReadableArray, promise: Promise) = promise.resolve(Core.addStrokes(records.toFloats()))

  @ReactMethod fun removeStrokes(records: ReadableArray, promise: Promise) = promise.resolve(Core.removeStrokes(records.toFloats()))

  /** Paints the strokes sent since the last picture under the live ink. */
  @ReactMethod fun repaintPane(promise: Promise) = answerOnInput(promise) { pane?.repaint() != null }

  /** The pane shows the page from the box's origin (page px); [wipe]: the live ink over it goes. */
  @ReactMethod
  fun setBoxView(left: Double, top: Double, wipe: Boolean, promise: Promise) =
      answerOnInput(promise) { pane?.setBox(left.toFloat(), top.toFloat(), wipe) != null }

  /** The page lifted above the pane from page y [top] at NOTE's [scale]; a negative [top] lowers it. */
  @ReactMethod
  fun setLift(top: Double, scale: Double, promise: Promise) =
      answerOnInput(promise) { pane?.setLift(top.takeIf { it >= 0 }?.toFloat(), scale.toFloat()) != null }

  @ReactMethod
  fun showBox(left: Int, top: Int, width: Int, height: Int, promise: Promise) =
      answerOnInput(promise) {
        box.show(Rect(left, top, left + width, top + height))
        pane?.gripMoved()
        true
      }

  @ReactMethod fun hideBox(promise: Promise) = answerOnInput(promise) { box.hide(); true }

  @ReactMethod fun dropPreview(strokeId: Int, promise: Promise) = answerOnInput(promise) { box.dropPreview(strokeId); true }

  /** Hands NOTE's template image of the page to the core, which draws it under the strokes; resolves its rulings' ys. */
  @ReactMethod
  fun loadTemplate(pngPath: String, pageWidth: Double, promise: Promise) {
    if (!pngPath.endsWith("/$TEMPLATE_PNG")) return promise.reject("E_TEMPLATE", "unexpected path")
    io.execute {
      runCatching {
            val bitmap = checkNotNull(BitmapFactory.decodeFile(pngPath)) { "unreadable template" }
            val pixels = ByteBuffer.allocateDirect(bitmap.byteCount).also(bitmap::copyPixelsToBuffer)
            Core.loadTemplate(pixels, bitmap.width, bitmap.height, pageWidth.toFloat()).also { bitmap.recycle() }
          }
          .fold({ ys -> promise.resolve(Arguments.createArray().also { a -> ys.forEach { a.pushDouble(it.toDouble()) } }) }) {
            promise.reject("E_TEMPLATE", it)
          }
    }
  }

  /** Strokes in NOTE's units; resolves NOTE's error or null, rejects if nothing was sent. */
  @ReactMethod
  fun insertStrokes(strokes: ReadableArray, page: Int, layer: Int, rotation: Int, promise: Promise) =
      io.execute {
        runCatching { StrokeInsert.send(reactApplicationContext, strokes, page, layer, rotation, promise::resolve) }
            .onFailure { promise.reject("E_INSERT", it) }
      }

  /** Read off the pen's thread (a screen capture); null without a pane or a scrollbar. */
  @ReactMethod
  fun probeScrollbar(promise: Promise) =
      onInput(promise) {
        val window = pane ?: return@onInput promise.resolve(null)
        val rotation = window.rotation
        val (w, h) = window.screenSize
        io.execute {
          val p = runCatching { NoteScrollbar.probe(rotation, w, h) }.getOrNull()
          promise.resolve(
              p?.let {
                Arguments.createMap().apply {
                  putInt("thumbTop", it.thumbTop)
                  putInt("thumbLen", it.thumbLen)
                  putInt("trackTop", it.trackTop)
                  putInt("trackLen", it.trackLen)
                }
              },
          )
        }
      }

  @ReactMethod fun isNoteInFront(promise: Promise) = promise.resolve(isNotePageInFront())

  @ReactMethod fun toast(text: String, promise: Promise) {
    main.post { Toast.makeText(reactApplicationContext, text, Toast.LENGTH_LONG).show() }
    promise.resolve(true)
  }

  @ReactMethod fun loadPref(key: String, promise: Promise) = promise.resolve(prefs.getString(key, null))

  @ReactMethod fun savePref(key: String, json: String, promise: Promise) = promise.resolve(prefs.edit().putString(key, json).commit())

  /** JS's timers stop for good once the host pauses (after NOTE's Files screen); the looper's don't. */
  @ReactMethod fun delay(ms: Double, promise: Promise) {
    main.postDelayed({ promise.resolve(null) }, ms.toLong())
  }

  // Required by RN's NativeEventEmitter.
  @ReactMethod fun addListener(@Suppress("UNUSED_PARAMETER") event: String) = Unit

  @ReactMethod fun removeListeners(@Suppress("UNUSED_PARAMETER") count: Int) = Unit

  override fun invalidate() {
    input.post {
      resetAll()
      output.looper.quitSafely() // after the clean-up just posted to it
      input.looper.quitSafely()
    }
    io.shutdown()
    super.invalidate()
  }

  // PaneListener

  override fun onStroke(stroke: PaneStroke) =
      emit(
          "ZoomWriterStroke",
          Arguments.createMap().apply {
            putArray("xs", stroke.xs.toWritable())
            putArray("ys", stroke.ys.toWritable())
            putArray("pressures", stroke.pressures.toWritable())
            putInt("id", stroke.id)
            putBoolean("eraser", stroke.eraser)
          },
      )

  /** Mirrors pane ink into the box, scaled by box width / pane width. */
  override fun onInk(strokeId: Int, xs: FloatArray, ys: FloatArray, first: Boolean) {
    val r = box.current ?: return
    val paneWidth = pane?.writingSize?.first?.takeIf { it > 0 } ?: return
    val scale = r.width().toFloat() / paneWidth
    for (i in xs.indices) {
      xs[i] *= scale
      ys[i] *= scale
    }
    box.preview(strokeId, xs, ys, first)
  }

  override fun onPenDown() = emit("ZoomWriterPenDown", null)

  override fun onControl(control: PaneControl) = emit("ZoomWriterControl", control.name)

  override fun gripRect(): Rect? = box.gripRect

  override fun onClosed(reason: String) {
    pane = null
    emit("ZoomWriterClosed", reason)
  }

  private fun emit(event: String, payload: Any?) {
    if (!reactApplicationContext.hasActiveReactInstance()) return
    reactApplicationContext.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java).emit(event, payload)
  }

  @Suppress("DEPRECATION") // getRunningTasks: still complete for the system-uid PluginHost.
  private fun isNotePageInFront(): Boolean =
      runCatching { activities.getRunningTasks(1).firstOrNull()?.topActivity?.className == NOTE_PAGE_ACTIVITY }.getOrDefault(true)

  private fun closePane(): Boolean {
    input.removeCallbacks(foregroundWatch)
    val open = pane != null
    pane?.close()
    pane = null
    return open
  }

  private fun resetAll() {
    closePane()
    box.hide()
  }

  /** Runs [block] on the pen's thread and resolves its value. */
  private inline fun answerOnInput(promise: Promise, crossinline block: () -> Any) =
      onInput(promise) { runCatching(block).fold(promise::resolve) { promise.reject("E_PANE", it) } }

  private inline fun onInput(promise: Promise, crossinline block: () -> Unit) {
    if (!input.post { block() }) promise.reject("E_PANE", "shut down")
  }
}

private fun looper(name: String) =
    Handler(HandlerThread(name, Process.THREAD_PRIORITY_DISPLAY).apply { start() }.looper)

/** NOTE's page editor (from `dumpsys activity`); Files and the rest are other activities. */
private const val NOTE_PAGE_ACTIVITY = "com.ratta.supernote.note.view.NoteInsidePagesActivity"
private const val FOREGROUND_POLL_MS = 400L

/** The only file native code reads: the template PNG NOTE renders for us. */
private const val TEMPLATE_PNG = "zoomwriter-template.png"
/** In PluginHost's shared data directory, so named after the plugin. */
private const val PREFS = "com.zoomwriter.prefs"

private fun ReadableArray.toFloats(): FloatArray = FloatArray(size()) { getDouble(it).toFloat() }

private fun FloatArray.toWritable(): WritableArray = Arguments.createArray().also { a -> forEach { a.pushDouble(it.toDouble()) } }

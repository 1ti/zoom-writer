package com.zoomwriter.core

import android.graphics.Bitmap
import java.nio.ByteBuffer

/** The Rust core (`zoomwriter/rust`): NOTE's pens and the drawing of strokes. */
internal object Core {
  init {
    System.loadLibrary("zoomwriter_core")
  }

  external fun version(): String

  /** The firmware's size for NOTE's pen ([type], [thickness] in NOTE's units) drawn at [scale] px per page px. */
  external fun firmwareSize(type: Int, thickness: Float, scale: Float): Int

  /** NOTE's pen (getPenInfo's codes) as `[nib, size, colour]` in the firmware's codes; empty for an unmapped nib. */
  external fun firmwarePen(type: Int, width: Int, color: Int): IntArray

  /** NOTE's scrollbar in a screen strip [width] px wide ([luma], row-major): thumb top, length, track top, length; empty without one. */
  external fun probeScrollbar(luma: ByteArray, width: Int): IntArray

  /** 0 black … 255 white. */
  external fun gray(color: Int): Int

  /** Called on the drawing thread: [slot] has a new frame to [takeFrame]. */
  interface FrameListener {
    fun onFrame(slot: Int)
  }

  /** Starts the drawing thread (`renderer.rs`), which owns the page it draws; ends any earlier one. */
  external fun startRenderer(listener: FrameListener)

  external fun stopRenderer()

  /**
   * Hands NOTE's template image of the page ([pixels]: direct, ARGB_8888 bytes) to the renderer;
   * returns its rulings' ys (page px; [pageWidth] in page px).
   */
  external fun loadTemplate(pixels: ByteBuffer, width: Int, height: Int, pageWidth: Float): FloatArray

  /** The page's strokes, instead of all before: records `[n, type, color, thickness]` + `n` × `x, y, pressure 0..1` (page px). */
  external fun setStrokes(records: FloatArray): Boolean

  external fun addStrokes(records: FloatArray): Boolean

  /** Every stroke as long as one of these and with the same ends goes. */
  external fun removeStrokes(records: FloatArray): Boolean

  /**
   * Asks for frame [seq] (from 1) of [slot]: the page at [scale] px per page px with page ([left], [top])
   * at the origin. Only the newest waiting request is drawn.
   */
  external fun requestFrame(slot: Int, seq: Long, width: Int, height: Int, scale: Float, left: Float, top: Float): Boolean

  /** Copies the newest frame into [bitmap] (ARGB_8888, of the size asked for); its number, or 0 without a new one. */
  external fun takeFrame(slot: Int, bitmap: Bitmap): Long
}

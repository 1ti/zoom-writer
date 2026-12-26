package com.zoomwriter.screen

import android.graphics.Color
import android.graphics.Rect
import com.zoomwriter.core.Core

/** NOTE's vertical scrollbar in landscape, read from the screen by the Rust core (`scrollbar.rs`). */
internal object NoteScrollbar {
  data class Probe(val thumbTop: Int, val thumbLen: Int, val trackTop: Int, val trackLen: Int)

  /** The strip of screen columns the scrollbar is drawn in (measured: x 19..26). */
  private const val FROM_X = 18
  private const val TO_X = 28

  /** [rotation] is the display rotation; [screenW]×[screenH] the current (rotated) screen size. */
  fun probe(rotation: Int, screenW: Int, screenH: Int): Probe? {
    val (natW, natH) = minOf(screenW, screenH) to maxOf(screenW, screenH)
    val crop = Rect(FROM_X, 0, TO_X, screenH).toNatural(rotation, natW, natH)
    val bmp = ScreenCapture.capture(crop) ?: return null
    val width = TO_X - FROM_X
    val luma =
        try {
          // Screen pixels, row by row, read through the rotation-0 capture.
          ByteArray(width * screenH) { i ->
            val n = Rect(FROM_X + i % width, i / width, FROM_X + i % width + 1, i / width + 1).toNatural(rotation, natW, natH)
            val c = bmp.getPixel(n.left - crop.left, n.top - crop.top)
            ((Color.red(c) * 299 + Color.green(c) * 587 + Color.blue(c) * 114) / 1000).toByte()
          }
        } finally {
          bmp.recycle()
        }
    return Core.probeScrollbar(luma, width).takeIf { it.size == 4 }?.let { (a, b, c, d) -> Probe(a, b, c, d) }
  }
}

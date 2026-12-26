package com.zoomwriter.ink

import com.zoomwriter.core.Core

/** A pen in the firmware's own codes, as the daemon's pen transaction takes it. */
data class FirmwarePen(val type: Int, val size: Int, val color: Int) {
  companion object {
    /** sn-canvas's pencil (j-raghavan/sn-canvas, MIT): a black Needle, until the live pen is set. */
    val CANVAS = FirmwarePen(type = 10, size = 1000, color = 0)

    /** NOTE's pen (getPenInfo's codes) for the firmware; null for a nib it has no code for. */
    fun ofNotePen(type: Int, width: Int, color: Int): FirmwarePen? =
        Core.firmwarePen(type, width, color).takeIf { it.size == 3 }?.let { (t, s, c) -> FirmwarePen(t, s, c) }
  }
}

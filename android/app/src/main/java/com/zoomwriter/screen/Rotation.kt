package com.zoomwriter.screen

import android.graphics.Rect
import android.view.Surface

/**
 * Maps a rect from the current (rotated) screen space to the panel's rotation-0 frame, which the
 * pen-input services use (verified on device for rotations 0, 1, 2, 3). [natW]×[natH] is the
 * rotation-0 size.
 */
fun Rect.toNatural(rotation: Int, natW: Int, natH: Int): Rect =
    when (rotation) {
      Surface.ROTATION_90 -> Rect(natW - bottom, left, natW - top, right)
      Surface.ROTATION_180 -> Rect(natW - right, natH - bottom, natW - left, natH - top)
      Surface.ROTATION_270 -> Rect(top, natH - right, bottom, natH - left)
      else -> Rect(this)
    }

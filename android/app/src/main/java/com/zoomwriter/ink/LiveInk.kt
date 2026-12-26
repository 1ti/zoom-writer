// Timing after sn-canvas's LiveInk (j-raghavan/sn-canvas, MIT, Copyright (c) 2026 JRaghavan).
package com.zoomwriter.ink

import android.content.Context
import android.graphics.Rect
import android.util.Log
import com.zoomwriter.TAG

/** NOTE's page as its HandWriteClient registers it: 1-based number, layer id (main 0, background −1). */
data class NotePage(val number: Int, val layer: Int)

/**
 * The firmware's live ink, following the pen. Over the pane it is ours: the live pen, inking only
 * the pane's writing area, recorded by nobody. Elsewhere it is NOTE's, registered under NOTE's own
 * name, page and pen — the daemon records trails only for the registered app — so page ink lands in
 * the note. NOTE takes the daemon back after every insert; the firmware then keeps the pen. Used on the pane's thread only.
 */
internal class LiveInk(private val context: Context, private var note: NotePage) {
  /** NOTE's pen, for page ink and the handback; NOTE re-sends it only when a tool is tapped. */
  var notePen: FirmwarePen? = null
  private var pen = FirmwarePen.CANVAS
  private var paneOnly: List<Rect> = emptyList()
  /** Where NOTE may not ink while the pen is away from the pane; null while it is over the pane. */
  private var pageBlocked: List<Rect>? = null
  private var claimed = false

  /** Claims the pen with ink only in the pane's writing area ([paneOnly]: everything else, blocked). */
  fun start(paneOnly: List<Rect>) {
    this.paneOnly = paneOnly
    claim()
    InkDaemon.clearAll(APP)
    Log.i(TAG, "live ink ${if (claimed) "claimed" else "unavailable"}")
  }

  /** Re-sent on every claim: NOTE re-sends its own state after each insert. */
  private fun claim() {
    claimed = InkDaemon.writeInfo(APP)
    if (!claimed) return
    EinkMode.fullUiAuto(context, enable = true)
    InkDaemon.disableAreas(APP, paneOnly)
    InkDaemon.pen(APP, pen)
  }

  private fun registerNote(blocked: List<Rect>) {
    InkDaemon.writeInfo(NOTE_APP, note.number, note.layer)
    InkDaemon.disableAreas(NOTE_APP, blocked)
    InkDaemon.writable(NOTE_APP, on = true)
    notePen?.let { InkDaemon.pen(NOTE_APP, it) }
  }

  fun focusPane() {
    if (pageBlocked == null) return
    pageBlocked = null
    if (claimed) claim()
  }

  /** NOTE inks the page, except on [blocked] (its toolbar, the pane's header, the box's grip). */
  fun focusPage(blocked: List<Rect>) {
    if (blocked == pageBlocked) return
    pageBlocked = blocked
    if (claimed) registerNote(blocked)
  }

  /** The blocked areas moved (the grip): re-sent while the page has the pen. */
  fun movePageBlocked(blocked: List<Rect>) {
    if (pageBlocked != null) focusPage(blocked)
  }

  /** Page ink goes to [layer] from here on. */
  fun setNoteLayer(layer: Int) {
    note = note.copy(layer = layer)
    if (claimed) pageBlocked?.let(::registerNote)
  }

  /** The live pen, from NOTE's pen ([type] and [color] SDK codes, [size] firmware units); a Needle if unmapped. */
  fun setPen(type: Int, size: Int, color: Int) {
    pen = FirmwarePen.ofNotePen(type, size, color) ?: FirmwarePen.ofNotePen(SDK_NEEDLE, size, color) ?: pen
    if (claimed && pageBlocked == null) claim()
  }

  /** The pane's content changed under the live ink, so that ink no longer matches it. */
  fun wipe() {
    if (!claimed) return
    claim()
    InkDaemon.clearAll(APP)
    pageBlocked?.let(::registerNote)
  }

  /** Clears our ink and gives the pen back with NOTE's own; NOTE re-registers itself when the plugin view closes. */
  fun release() {
    if (!claimed) return
    InkDaemon.writeInfo(APP)
    InkDaemon.disableAreas(APP, emptyList())
    InkDaemon.clearAll(APP)
    notePen?.let { InkDaemon.pen(APP, it) }
    InkDaemon.writable(APP, on = true)
    EinkMode.fullUiAuto(context, enable = false)
    claimed = false
    pageBlocked = null
    Log.i(TAG, "live ink released")
  }

  private companion object {
    const val APP = "ZoomWriter"
    const val NOTE_APP = "superNoteNote"
    /** The SDK's fineliner, which [FirmwarePen] maps to the firmware's constant-width Needle. */
    const val SDK_NEEDLE = 10
  }
}

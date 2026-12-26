package com.zoomwriter.note

import android.content.Context
import android.view.WindowManager
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.ReadableMap
import com.ratta.supernote.plugincommon.data.common.trail.Element
import com.ratta.supernote.plugincommon.data.common.trail.Stroke
import com.ratta.supernote.pluginlib.api.HostCommonAPI
import java.util.UUID

/**
 * Inserts strokes in NOTE's own units (EMR). The SDK's JS call takes whole page px only, about an
 * eighth of that precision; the host's call for native elements passes the points on as they are.
 */
object StrokeInsert {
  /** Calls [done] with NOTE's error or null. Throws if nothing was sent. */
  fun send(ctx: ReactApplicationContext, strokes: ReadableArray, page: Int, layer: Int, rotation: Int, done: (String?) -> Unit) {
    // The points are in the frame of the rotation they were made for.
    @Suppress("DEPRECATION") val now = (ctx.getSystemService(Context.WINDOW_SERVICE) as WindowManager).defaultDisplay.rotation
    check(now == rotation) { "display at $now, strokes for $rotation" }
    val host = checkNotNull(HostCommonAPI.getInstance()) { "no host API" }
    val plugin = checkNotNull(pluginApp(ctx)) { "no plugin app" }
    val elements = List(strokes.size()) { element(checkNotNull(strokes.getMap(it))) }
    // The host first drops the element it has cached under the uuid, which empties that object, and
    // fails if there is none. So it gets a blank one to drop: ours would reach NOTE without points.
    elements.forEach { e -> plugin.addTrail(Element().apply { uuid = e.uuid }) }
    try {
      host.insertPageElements(plugin, elements, page, layer) { r ->
        elements.forEach { plugin.removeTrail(it.uuid) }
        done(if (r.isSuccess) null else r.error?.message ?: "unknown error")
      }
    } catch (e: Exception) {
      elements.forEach { plugin.removeTrail(it.uuid) }
      done(e.toString()) // it may have been sent: not to be tried another way
    }
  }

  private fun element(s: ReadableMap) =
      Element().apply {
        uuid = UUID.randomUUID().toString()
        type = Element.TRAIL_TYPE_STROKE
        thickness = s.getInt("thickness")
        pointCoordType = Element.POINT_COORD_EMR
        val xs = s.ints("xs")
        val ys = s.ints("ys")
        stroke =
            Stroke().apply {
              penType = s.getInt("type")
              penColor = s.getInt("color")
              points = IntArray(xs.size * 2) { if (it % 2 == 0) xs[it / 2] else ys[it / 2] }
              pressures = s.ints("pressures").let { p -> ShortArray(p.size) { p[it].toShort() } }
            }
      }

  private fun ReadableMap.ints(key: String): IntArray = checkNotNull(getArray(key)).let { a -> IntArray(a.size()) { a.getInt(it) } }
}

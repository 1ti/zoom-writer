package com.zoomwriter.note

import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReadableArray
import com.ratta.supernote.plugincommon.data.common.trail.Element
import com.ratta.supernote.pluginlib.core.PluginAppAPI
import com.ratta.supernote.pluginlib.modules.PluginModule

/**
 * The points of elements the SDK read, straight from its cache (page px): its JS calls take
 * several per stroke and make an object of every point.
 */
object PageStrokes {
  /** The strokes among [uuids] as records (see Core.setStrokes). */
  fun records(ctx: ReactApplicationContext, uuids: ReadableArray): FloatArray {
    val strokes = elements(ctx, uuids).filter { it?.stroke?.points != null }.filterNotNull()
    val out = FloatArray(strokes.sumOf { HEADER + it.stroke.points.size / 2 * 3 })
    var at = 0
    for (e in strokes) {
      val points = e.stroke.points
      val pressures = e.stroke.pressures
      val n = points.size / 2
      if (n == 0) continue // a record has points
      out[at++] = n.toFloat()
      out[at++] = e.stroke.penType.toFloat()
      out[at++] = e.stroke.penColor.toFloat()
      out[at++] = e.thickness.toFloat()
      for (i in 0 until n) {
        out[at++] = points[2 * i].toFloat()
        out[at++] = points[2 * i + 1].toFloat()
        out[at++] = (pressures?.getOrNull(i)?.toFloat() ?: MAX_PRESSURE) / MAX_PRESSURE
      }
    }
    return out.copyOf(at)
  }

  /** Per uuid its points as `x, y, x, y…`; empty for anything but a stroke. */
  fun points(ctx: ReactApplicationContext, uuids: ReadableArray): List<IntArray> =
      elements(ctx, uuids).map { it?.stroke?.points ?: IntArray(0) }

  private fun elements(ctx: ReactApplicationContext, uuids: ReadableArray): List<Element?> {
    val plugin = checkNotNull(pluginApp(ctx)) { "no plugin app" }
    return List(uuids.size()) { plugin.getTrail(checkNotNull(uuids.getString(it))) }
  }

  private const val HEADER = 4
  /** NOTE's pressure scale. */
  private const val MAX_PRESSURE = 4096f
}

/** The SDK's side of this plugin: its element cache. */
internal fun pluginApp(ctx: ReactApplicationContext): PluginAppAPI? = (ctx.getNativeModule(PluginModule.NAME) as? PluginModule)?.pluginApp

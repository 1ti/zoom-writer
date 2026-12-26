package com.zoomwriter.ink

import android.content.Context
import android.util.Log
import com.zoomwriter.TAG

/** E-ink update modes, through the firmware's hidden `eink` system service (found through Notipal). Used on the pane's thread only. */
internal object EinkMode {
  private const val HWC_CMD = 1020
  private const val HWC_REGAL = 9
  private val BOOL = Boolean::class.javaPrimitiveType

  /** As NOTE's HandWriteClient.setFullAuto on this device class; the live ink runs with it on. */
  fun fullUiAuto(context: Context, enable: Boolean): Boolean =
      eink(context, "fullUiAuto($enable)") { javaClass.getMethod("enableFullUiAuto", BOOL).invoke(this, enable) }

  /** The fast regal mode, for a window following the pen; [fullUiAuto] off ends it. */
  fun fast(context: Context): Boolean =
      eink(context, "fast mode") {
        runCatching { javaClass.getMethod("enableFullUiAuto", BOOL, BOOL).invoke(this, true, false) }
            .recoverCatching { javaClass.getMethod("enableFullUiAuto", BOOL).invoke(this, true) }
            .getOrThrow()
        javaClass.getMethod("sendHwcCmd", Int::class.javaPrimitiveType, IntArray::class.java).invoke(this, HWC_CMD, intArrayOf(HWC_REGAL, 1))
      }

  private inline fun eink(context: Context, what: String, call: Any.() -> Unit): Boolean =
      runCatching { checkNotNull(context.getSystemService("eink")) { "no eink service" }.call() }
          .onFailure { Log.w(TAG, "eink $what failed: ${it.cause ?: it}") }
          .isSuccess
}

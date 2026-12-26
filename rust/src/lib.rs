//! Zoom Writer's core: the pen models and the drawing of the pane. Kotlin is a thin JNI wrapper
//! (`com.zoomwriter.core.Core`).

mod bitmap;
pub mod pen;
pub mod render;
pub mod renderer;
pub mod scrollbar;
pub mod surface;
pub mod template;

use jni::objects::{JByteArray, JByteBuffer, JClass, JFloatArray, JObject, JValue};
use jni::sys::{jboolean, jfloat, jfloatArray, jint, jintArray, jlong, jstring};
use jni::JNIEnv;
use pen::Pen;
use render::{Ink, View};
use renderer::{Renderer, Request};
use std::sync::{Mutex, PoisonError};
use template::Template;

type Fallible<T> = Result<T, Box<dyn std::error::Error>>;

/// The open pane's drawing thread.
static RENDERER: Mutex<Option<Renderer>> = Mutex::new(None);

/// `f` on the open pane's renderer; `None` without one.
fn with_renderer<T>(f: impl FnOnce(&Renderer) -> T) -> Option<T> {
    RENDERER.lock().unwrap_or_else(PoisonError::into_inner).as_ref().map(f)
}

fn throw(env: &mut JNIEnv, e: Box<dyn std::error::Error>) {
    let _ = env.throw_new("java/lang/IllegalArgumentException", e.to_string());
}

#[no_mangle]
pub extern "system" fn Java_com_zoomwriter_core_Core_version(env: JNIEnv, _: JClass) -> jstring {
    env.new_string(env!("CARGO_PKG_VERSION")).map(|s| s.into_raw()).unwrap_or(std::ptr::null_mut())
}

/// The firmware size for NOTE's pen drawn at `scale`.
#[no_mangle]
pub extern "system" fn Java_com_zoomwriter_core_Core_firmwareSize(
    _: JNIEnv,
    _: JClass,
    kind: jint,
    thickness: jfloat,
    scale: jfloat,
) -> jint {
    Pen::of_note(kind, 0, thickness, scale).firmware_size()
}

/// NOTE's pen (SDK codes) in the firmware's codes `[nib, size, colour]`; empty for an unmapped nib.
#[no_mangle]
pub extern "system" fn Java_com_zoomwriter_core_Core_firmwarePen(
    env: JNIEnv,
    _: JClass,
    kind: jint,
    width: jint,
    color: jint,
) -> jintArray {
    let pen = pen::firmware(kind, width, color);
    let codes: &[i32] = pen.as_ref().map_or(&[], |p| p);
    env.new_int_array(codes.len() as i32)
        .and_then(|a| env.set_int_array_region(&a, 0, codes).map(|()| a.into_raw()))
        .unwrap_or(std::ptr::null_mut())
}

/// NOTE's scrollbar in a screen strip `width` px wide (`luma`, row-major): `[thumbTop, thumbLen,
/// trackTop, trackLen]`, or empty without one.
#[no_mangle]
pub extern "system" fn Java_com_zoomwriter_core_Core_probeScrollbar(
    env: JNIEnv,
    _: JClass,
    luma: JByteArray,
    width: jint,
) -> jintArray {
    let found = env
        .convert_byte_array(&luma)
        .ok()
        .and_then(|l| scrollbar::probe(&l, usize::try_from(width).ok()?))
        .map(|p| [p.thumb_top, p.thumb_len, p.track_top, p.track_len].map(|v| v as i32));
    let values: &[i32] = found.as_ref().map_or(&[], |v| v);
    env.new_int_array(values.len() as i32)
        .and_then(|a| env.set_int_array_region(&a, 0, values).map(|()| a.into_raw()))
        .unwrap_or(std::ptr::null_mut())
}

#[no_mangle]
pub extern "system" fn Java_com_zoomwriter_core_Core_gray(_: JNIEnv, _: JClass, color: jint) -> jint {
    Pen::of_note(0, color, 0.0, 1.0).gray.into()
}

/// Takes NOTE's template image of the page (`pixels`: direct, `width × height` premultiplied RGBA)
/// for the open pane; returns its rulings' ys (page px; `page_width` in page px).
#[no_mangle]
pub extern "system" fn Java_com_zoomwriter_core_Core_loadTemplate(
    mut env: JNIEnv,
    _: JClass,
    mut pixels: JByteBuffer,
    width: jint,
    height: jint,
    page_width: jfloat,
) -> jfloatArray {
    let loaded = (|| -> Fallible<Vec<f32>> {
        let bytes = direct(&env, &mut pixels)?;
        let t = Template::from_rgba(bytes, usize::try_from(width)?, usize::try_from(height)?, page_width)
            .ok_or("template size mismatch")?;
        let rulings = t.rulings();
        with_renderer(|r| r.set_template(t));
        Ok(rulings)
    })();
    let array = loaded.and_then(|ys| {
        let array = env.new_float_array(ys.len() as i32)?;
        env.set_float_array_region(&array, 0, &ys)?;
        Ok(array.into_raw())
    });
    array.unwrap_or_else(|e| {
        throw(&mut env, e);
        std::ptr::null_mut()
    })
}

/// Starts the pane's drawing thread, ending any earlier one. It calls `listener.onFrame(slot)`.
#[no_mangle]
pub extern "system" fn Java_com_zoomwriter_core_Core_startRenderer(mut env: JNIEnv, _: JClass, listener: JObject) {
    let started = (|| -> Fallible<Renderer> {
        let (vm, listener) = (env.get_java_vm()?, env.new_global_ref(listener)?);
        Ok(Renderer::start(move |slot| {
            // Attached once; the thread's end detaches it.
            let Ok(mut env) = vm.attach_current_thread_permanently() else { return };
            if env.call_method(&listener, "onFrame", "(I)V", &[JValue::Int(slot as jint)]).is_err() {
                let _ = env.exception_describe();
                let _ = env.exception_clear();
            }
        })?)
    })();
    match started {
        Ok(r) => *RENDERER.lock().unwrap_or_else(PoisonError::into_inner) = Some(r),
        Err(e) => throw(&mut env, e),
    }
}

#[no_mangle]
pub extern "system" fn Java_com_zoomwriter_core_Core_stopRenderer(_: JNIEnv, _: JClass) {
    RENDERER.lock().unwrap_or_else(PoisonError::into_inner).take();
}

/// Strokes as records (page px: see [render::records]), handed to the renderer by `send`.
fn strokes(env: &JNIEnv, records: &JFloatArray, send: fn(&Renderer, Vec<Ink>) -> bool) -> jboolean {
    let inks = floats(env, records).map(|v| Ink::all(&v));
    inks.is_ok_and(|inks| with_renderer(|r| send(r, inks)).unwrap_or(false)).into()
}

/// The page's strokes, instead of all before.
#[no_mangle]
pub extern "system" fn Java_com_zoomwriter_core_Core_setStrokes(
    env: JNIEnv,
    _: JClass,
    records: JFloatArray,
) -> jboolean {
    strokes(&env, &records, Renderer::set_strokes)
}

#[no_mangle]
pub extern "system" fn Java_com_zoomwriter_core_Core_addStrokes(
    env: JNIEnv,
    _: JClass,
    records: JFloatArray,
) -> jboolean {
    strokes(&env, &records, Renderer::add_strokes)
}

#[no_mangle]
pub extern "system" fn Java_com_zoomwriter_core_Core_removeStrokes(
    env: JNIEnv,
    _: JClass,
    records: JFloatArray,
) -> jboolean {
    strokes(&env, &records, Renderer::remove_strokes)
}

/// Asks for frame `seq` of `slot`: the page at `scale` px per page px with page `(left, top)` at
/// its origin.
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub extern "system" fn Java_com_zoomwriter_core_Core_requestFrame(
    _: JNIEnv,
    _: JClass,
    slot: jint,
    seq: jlong,
    width: jint,
    height: jint,
    scale: jfloat,
    left: jfloat,
    top: jfloat,
) -> jboolean {
    let sent = (|| -> Fallible<bool> {
        let view = View { scale, left, top };
        let request = Request { seq, width: width.try_into()?, height: height.try_into()?, view };
        let slot = usize::try_from(slot)?;
        Ok(with_renderer(|r| r.draw(slot, request)).unwrap_or(false))
    })();
    sent.unwrap_or(false).into()
}

/// Copies the slot's newest picture into `bitmap` (ARGB_8888, of the size asked for); its number,
/// or 0 if there is no new one.
#[no_mangle]
pub extern "system" fn Java_com_zoomwriter_core_Core_takeFrame(
    env: JNIEnv,
    _: JClass,
    slot: jint,
    bitmap: JObject,
) -> jlong {
    let copy = |pixels: &[u8], width: usize| bitmap::write(&env, &bitmap, pixels, width);
    let taken = usize::try_from(slot).ok().and_then(|slot| with_renderer(|r| r.take(slot, copy)).flatten());
    taken.unwrap_or(0)
}

/// The bytes of a direct buffer passed into this JNI call.
fn direct<'b>(env: &JNIEnv, buffer: &'b mut JByteBuffer) -> Fallible<&'b mut [u8]> {
    let len = env.get_direct_buffer_capacity(buffer)?;
    let ptr = env.get_direct_buffer_address(buffer)?;
    // SAFETY: a direct buffer of `len` bytes; the Java caller keeps it alive and leaves it alone
    // for the duration of the call, which outlives the borrow of `buffer`.
    Ok(unsafe { std::slice::from_raw_parts_mut(ptr, len) })
}

fn floats(env: &JNIEnv, array: &JFloatArray) -> jni::errors::Result<Vec<f32>> {
    let mut v = vec![0.0; env.get_array_length(array)? as usize];
    env.get_float_array_region(array, 0, &mut v)?;
    Ok(v)
}

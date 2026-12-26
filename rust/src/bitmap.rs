//! Writing into an `android.graphics.Bitmap`.

use jni::objects::JObject;
use jni::JNIEnv;

/// Copies rows of `width` px (premultiplied RGBA) into `bitmap`; false unless it is ARGB_8888 of just that size.
#[cfg(target_os = "android")]
pub fn write(env: &JNIEnv, bitmap: &JObject, pixels: &[u8], width: usize) -> bool {
    use jni::sys::{jobject, JNIEnv as RawEnv};
    use std::ffi::c_void;

    /// `AndroidBitmapInfo` (android/bitmap.h).
    #[repr(C)]
    #[derive(Default)]
    struct Info {
        width: u32,
        height: u32,
        stride: u32,
        format: i32,
        flags: u32,
    }
    const RGBA_8888: i32 = 1;

    #[link(name = "jnigraphics")]
    extern "C" {
        fn AndroidBitmap_getInfo(env: *mut RawEnv, bitmap: jobject, info: *mut Info) -> i32;
        fn AndroidBitmap_lockPixels(env: *mut RawEnv, bitmap: jobject, pixels: *mut *mut c_void) -> i32;
        fn AndroidBitmap_unlockPixels(env: *mut RawEnv, bitmap: jobject) -> i32;
    }

    let (env, bitmap, row) = (env.get_raw(), bitmap.as_raw(), width * 4);
    let mut info = Info::default();
    let mut address = std::ptr::null_mut();
    // SAFETY: `env` and `bitmap` are this JNI call's own; a zero result means `info` was filled in.
    if unsafe { AndroidBitmap_getInfo(env, bitmap, &mut info) } != 0
        || info.format != RGBA_8888
        || info.width as usize != width
        || info.height as usize * row != pixels.len()
        || (info.stride as usize) < row
        // SAFETY: as above.
        || unsafe { AndroidBitmap_lockPixels(env, bitmap, &mut address) } != 0
    {
        return false;
    }
    let stride = info.stride as usize;
    // SAFETY: while locked, the bitmap's `height` rows of `stride` bytes stay at `address`.
    let out = unsafe { std::slice::from_raw_parts_mut(address.cast::<u8>(), stride * info.height as usize) };
    out.chunks_mut(stride).zip(pixels.chunks(row)).for_each(|(to, from)| to[..row].copy_from_slice(from));
    // SAFETY: locked above; `out` is not used after this.
    unsafe { AndroidBitmap_unlockPixels(env, bitmap) == 0 }
}

/// There are no bitmaps off the device.
#[cfg(not(target_os = "android"))]
pub fn write(_: &JNIEnv, _: &JObject, _: &[u8], _: usize) -> bool {
    false
}

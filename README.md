# Zoom Writer

A zoom-writing pane for Supernote's NOTE app. Write large at the bottom of the screen; small, real pen strokes land in a
box on the page.

- The box moves on by itself as you reach its end. The arrows, ↵ and the box's grip move it by hand.
- Strokes go to the selected layer with the selected pen, and stay ordinary, editable NOTE strokes.
- The pen's side button erases in the pane, on the selected layer.
- You can keep writing on the page itself while the pane is open.
- Works in portrait and landscape.

**Zoom Writer settings**, in the same plugin menu, sets the line spacing and the pane's height.

## Install

1. Copy `zoomwriter.snplg` to the tablet's `MyStyle` folder.
2. Install it under Settings → Apps → Plugins.
3. Open a note, tap the plugin icon in the toolbar, then **Zoom Writer**. Allow file access when asked ("Always Allow").

## Compatibility

Tested on a Supernote Nomad with Chauvet 3.31.45 only. The live ink uses parts of the firmware that Supernote doesn't
document, so a system update can break it. Keep backups of notes you care about.

NOTE's undo doesn't cover strokes written in the pane; erase them instead.

## Build

Needs Node 18+, JDK 21, the Android SDK and NDK, and Rust with `cargo-ndk` and the `aarch64-linux-android` target.

```sh
npm ci
export JAVA_HOME=… ANDROID_HOME=…
bash buildPlugin.sh    # → build/outputs/zoomwriter.snplg
```

- `src/`: the session, in TypeScript (Supernote's SDK is JavaScript only)
- `android/`: windows, pen input and live ink, in Kotlin
- `rust/`: the drawing and the pen models
- `test/`: the TypeScript tests, against an in-memory NOTE (`fakeNote.ts`)

## Checks

```sh
npx tsc --noEmit && npx eslint src test && npx jest
cd rust && cargo clippy --all-targets -- -D warnings && cargo test
```

## Credits

The live ink's timing follows [sn-canvas](https://github.com/j-raghavan/sn-canvas).
[Notipal](https://github.com/Laumss/sn-plugins) showed the way to the e-ink update modes.
Written together with [Claude](https://claude.com/claude-code).

## License

Copyright (C) 2026 Wolfgang

Zoom Writer is free software: you can redistribute it and/or modify it under the terms of the
[GNU General Public License](LICENSE) as published by the Free Software Foundation, either version 3 of the License, or
(at your option) any later version. It comes without any warranty.

Additional permission under GNU GPL version 3 section 7: if you modify this program, or any covered work, by linking or
combining it with the software of a Supernote device (its plugin host and NOTE app), the licensors of this program grant
you additional permission to convey the resulting work.

The package also contains other people's work under their own licences: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

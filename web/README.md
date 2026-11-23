# Picasso Suite in WebOS

Build with Rust 1.99.1, target wasm32-unknown-unknown, Trunk 0.21.14 and
Python 3. Run `trunk build --release --locked --dist dist` from the
repository root. Package the output in `native/` beside the WebOS mount
and its stylesheet. The corresponding source archive contains the locked
Rust dependencies, source and build scripts.

Import images and supported video from WebOS Files. The browser decodes
video locally and the Rust compositor draws the timeline. Save writes
the native `.pcsp` project JSON with the Files revisions as media links.
Keep the linked media at their recorded revisions. Save As creates a
separate copy after a file conflict.

The browser preview uses the browser's available video codecs and a
maximum picture size of 1280 × 720. The desktop app provides native
audio playback and mixing, file-based autosave, FFmpeg codecs and
rendered video export.

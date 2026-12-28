# Source of the LGPL parts in Toolstat's installers

Toolstat's own source is at https://github.com/MoAndTheMonkeys/toolstat. This archive holds the source of the parts under the GNU Lesser General Public License that others made and the installers carry, with what it takes to build them again. `SOURCES.txt` lists each file with its SHA-256 and where it came from. All are as their projects published them.

## linux-appimage-starter

An AppImage begins with a small program that opens the rest. It is the file `runtime-x86_64` of type2-runtime's release 20251108, and it has libfuse 3.15.0 (LGPL-2.1) built in, with the patch in `patches/libfuse` of type2-runtime. The other files are the source of all else that is built in: squashfuse, musl, zlib, Zstandard and mimalloc. The recipes are Alpine Linux 3.21's, which built the last four.

To use your own libfuse, on Linux with Docker:

1. Unpack `type2-runtime-20251108.tar.gz` and go into its folder.
2. Put your libfuse in `patches/fuse-3.15.0.tar.xz`, packed as a folder named `fuse-3.15.0`.
3. In `scripts/common/install-dependencies.sh`, replace the line that downloads libfuse with `cp "$this_dir"/../../patches/fuse-3.15.0.tar.xz .` and delete the line after it, which checks the sum.
4. Run `mkdir -p out && cd out && ARCH=x86_64 ../scripts/docker/build-with-docker.sh`. It writes `runtime-x86_64`.
5. Put it in front of the app, with the AppImage's own file name for `old`:

```
n=$(./old.AppImage --appimage-offset)
{ cat runtime-x86_64; tail -c +$((n + 1)) old.AppImage; } > new.AppImage
chmod +x new.AppImage
```

This takes the other libraries from Alpine 3.21 as it is today. To build them as they were, run Alpine's `abuild` on the recipes with the sources here.

## windows-installer

- `StdUtils.2018-10-27.sources.tbz2`: StdUtils 1.14 for NSIS (LGPL-2.1 or later), with its Visual Studio project.
- `Nsis7z_19.00.7z` and `7z1900-src.7z`: the Nsis7z plugin and the 7-Zip 19.00 source it is built with (LGPL-2.1 or later). Unpack the second, then put only the folder `CPP` of the first one's `Contrib/nsis7z` over it: its folder `DOC` would replace 7-Zip's own licence. The project is `CPP/7zip/Bundles/Nsis7z/Nsis7z.sln`.

## electron-ffmpeg

- `ffmpeg-2b68d2ba.tar`: Chromium's copy of FFmpeg (LGPL-2.1 or later) at the commit Electron 44.9.0 is built from. `chromium/config` has the settings for each system.
- `electron-44.9.0-patch-and-settings.tar`: Electron's one patch for it, in `patches/ffmpeg`, and Electron's build settings, in `build/args`. `ffmpeg_branding = "Chrome"` picks the settings, and `is_component_ffmpeg = true` makes it a library of its own. Electron's guide to building: https://www.electronjs.org/docs/latest/development/build-instructions-gn

`THIRD-PARTY-NOTICES.md` in the app says where that library is and how to put your own in its place.

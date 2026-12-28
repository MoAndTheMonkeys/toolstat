# Credits

Toolstat is free software under the [GNU Affero General Public License, version 3 only](https://www.gnu.org/licenses/agpl-3.0.html) (AGPL-3.0-only). Its source is at https://github.com/MoAndTheMonkeys/toolstat, and the installed app has the licence's full text in `LICENSE.txt`, beside this file. What others made keeps its own licence. Toolstat is built with, or includes:

| What | Made by | Licence |
|---|---|---|
| [Electron](https://github.com/electron/electron) 44.9.0, with Chromium and Node.js | OpenJS Foundation and others | MIT and others |
| FFmpeg, a library of Electron's, from [Chromium's copy](https://chromium.googlesource.com/chromium/third_party/ffmpeg/+/2b68d2babae73714846961fb0ee47e3b3d2e39a9) with [Electron's patch](https://github.com/electron/electron/tree/v44.9.0/patches/ffmpeg) | the FFmpeg developers | LGPL-2.1 or later |
| [React](https://github.com/facebook/react) | Meta Platforms, Inc. and affiliates | MIT |
| [react-grid-layout](https://github.com/react-grid-layout/react-grid-layout) and the packages it uses | Samuel Reed and others | MIT |
| Model prices, `resources/prices-bundled.json`, from [LiteLLM](https://github.com/BerriAI/litellm) | Berri AI | MIT |
| Tool logos, `src/renderer/src/logos/`, from [LobeHub Icons](https://github.com/lobehub/lobe-icons) | LobeHub | MIT |

The installed app carries the full texts in its resources folder: `licences/packages.md` has those of every package in the app, written by the build, and `LICENSE.electron.txt` and `LICENSES.chromium.html` have Electron's and Chromium's. On Windows and Linux those two are beside the program instead.

The way a CLIProxyAPI hub is asked for limits follows [T3 Code](https://github.com/pingdotgg/t3code) (MIT).

The music in the page's video is "Happy Beats / Business Moves Vol. 10" by Sascha Ende, [ende.app](https://ende.app/en), under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Its voice is Kokoro, a computer voice.

## The source of the LGPL parts

libfuse, StdUtils, Nsis7z and FFmpeg are under the GNU Lesser General Public License. Each release has their exact source beside its installers, in `Toolstat-<version>-lgpl-sources.tar.gz`, with what it takes to build them again and to start the AppImage with a libfuse of your own.

FFmpeg is a separate shared library, and you can put your own build of it in its place:

- Windows: `ffmpeg.dll`, beside `Toolstat.exe`.
- Linux: `libffmpeg.so`, in `/opt/Toolstat`. For the AppImage, unpack it with `--appimage-extract` first; the library is beside `toolstat`.
- Mac: `libffmpeg.dylib`, in `Toolstat.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Libraries`. That breaks the app's seal; `codesign --force --deep --sign - Toolstat.app` seals it again.

## Parts of the installers

The build adds these around the app. Toolstat changes none of them.

| Where | What | Made by | Licence | Source |
|---|---|---|---|---|
| Linux AppImage, its starter | type2-runtime 20251108 | Copyright (c) 2004-23 probonopd; 2004-24 Simon Peter; portions 2007 Alexander Larsson | MIT | [AppImage/type2-runtime](https://github.com/AppImage/type2-runtime/tree/20251108) |
| | libfuse 3.15.0, with that project's small patch | Copyright (C) 2001-2010 Miklos Szeredi; 2008-2009 SUSE Linux Products GmbH and Tejun Heo; 2019 Red Hat, Inc.; and others | LGPL-2.1 | [libfuse](https://github.com/libfuse/libfuse/releases/tag/fuse-3.15.0), [patch and build steps](https://github.com/AppImage/type2-runtime/tree/20251108/patches/libfuse) |
| | squashfuse 0.5.2 | Copyright (c) 2012 Dave Vasilevsky, Phillip Lougher | BSD-2-Clause | [vasi/squashfuse](https://github.com/vasi/squashfuse/tree/0.5.2) |
| | Zstandard 1.5.6 | Copyright (c) Meta Platforms, Inc. and affiliates; 2013-2016 Yann Collet | BSD-3-Clause, its readers for older formats BSD-2-Clause | [facebook/zstd](https://github.com/facebook/zstd/tree/v1.5.6) |
| | zlib 1.3.1 | (C) 1995-2024 Jean-loup Gailly and Mark Adler | Zlib | [madler/zlib](https://github.com/madler/zlib/tree/v1.3.1) |
| | mimalloc 2.1.7 | Copyright (c) 2018-2021 Microsoft Corporation, Daan Leijen | MIT | [microsoft/mimalloc](https://github.com/microsoft/mimalloc/tree/v2.1.7) |
| | musl 1.2.5 | Copyright © 2005-2020 Rich Felker, et al. | MIT | [musl.libc.org](https://musl.libc.org) |
| Windows installer | NSIS 3.0.4.1, with its System and nsExec plugins and Modern UI 2 | Copyright (C) 1999-2018 Contributors; 2008 Thomas Gaugler (in System); 2002 Robert Rainwater (nsExec); 2002-2018 Joost Verburg (Modern UI 2) | Zlib, part of System MIT | [NSIS](https://nsis.sourceforge.io), [electron-builder's build](https://github.com/electron-userland/electron-builder-binaries) |
| | StdUtils 1.14 for NSIS, with Base64 code from Apache, RHash and BLAKE2 | Copyright (C) 2004-2018 LoRd_MuldeR; 1995-1999 The Apache Group; 2005-2014 Aleksey Kravchenko (RHash); Samuel Neves (BLAKE2) | LGPL-2.1 or later, and each of those three its own, in `stdutils.txt` | [lordmulder/stdutils](https://github.com/lordmulder/stdutils) |
| | Nsis7z 19.00, with 7-Zip 19.00's code | Copyright (C) 1999-2019 Igor Pavlov (7-Zip); the plugin by Nik Medved, 2009, Stuart Welch, 2015-2016, and Marek Mizanin, 2011-2019 | LGPL-2.1 or later | [7-zip.org](https://www.7-zip.org/download.html), [Nsis7z](https://nsis.sourceforge.io/Nsis7z_plug-in) |
| | SpiderBanner for NSIS | Jason Ross (JasonFriday13), MouseHelmet Software | None named in the plugin. The NSIS wiki, which offers it, puts its content under the zlib/libpng licence unless noted | [SpiderBanner](https://nsis.sourceforge.io/SpiderBanner_plug-in) |
| | WinShell for NSIS, 20121005 | Anders | "Freeware", says its page | [WinShell](https://nsis.sourceforge.io/WinShell_plug-in) |
| Every installer | The scripts that install, start and remove the app (the Windows one with GetProcessInfo 1.1 by Sergius), and the picture behind the Mac's disk image, from electron-builder 26.15.3 | Copyright (c) 2015 Loopline Systems | MIT | [electron-builder](https://github.com/electron-userland/electron-builder) |
| Mac app, part of Electron | Squirrel.Mac, with code from Sparkle, bsdiff and sais-lite | Copyright (c) 2013 GitHub, and others | MIT, bsdiff BSD-2-Clause | [Squirrel.Mac](https://github.com/Squirrel/Squirrel.Mac) |
| | Mantle, with code from Proton and libextobjc | Copyright (c) GitHub, Inc.; Proton (c) 2012 Bitswift, Inc.; libextobjc (C) 2012 Justin Spahr-Summers | MIT, Proton BSD | [Mantle](https://github.com/Mantle/Mantle) |
| | ReactiveObjC, with code from libextobjc | Copyright (c) 2012 - 2016, GitHub, Inc.; libextobjc (C) 2012 Justin Spahr-Summers | MIT | [ReactiveObjC](https://github.com/ReactiveCocoa/ReactiveObjC) |

These are word for word in files of their own, beside this file in the installed app and under `build/licences` in the source: the LGPL in `LGPL-2.1.txt`, and the projects' own notices in `type2-runtime.txt`, `libfuse.txt`, `squashfuse.txt`, `zstandard.txt`, `musl.txt`, `nsis.txt`, `stdutils.txt`, `squirrel-mac.txt`, `mantle.txt` and `reactiveobjc.txt`. The MIT and Zlib texts for the others are below.

This product includes software developed by the Apache Group for use in the Apache HTTP server project (http://www.apache.org/).

## Names and logos

Claude, Codex, Muse, Grok, Kimi, OpenCode, Hermes, Pi and Antigravity, and their logos, belong to their owners. Toolstat shows them only to name the tool a line is about. It is not made, checked or supported by any of these companies.

## The MIT licence

For the model prices, the tool logos and each part above marked MIT, with its own copyright line there.

MIT License

Copyright (c) 2023 Berri AI (the model prices)

Copyright (c) 2023 LobeHub (the tool logos)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## The Zlib licence

For zlib and NSIS, with their copyright lines above.

This software is provided 'as-is', without any express or implied warranty. In no event will the authors be held liable for any damages arising from the use of this software.

Permission is granted to anyone to use this software for any purpose, including commercial applications, and to alter it and redistribute it freely, subject to the following restrictions:

1. The origin of this software must not be misrepresented; you must not claim that you wrote the original software. If you use this software in a product, an acknowledgment in the product documentation would be appreciated but is not required.
2. Altered source versions must be plainly marked as such, and must not be misrepresented as being the original software.
3. This notice may not be removed or altered from any source distribution.

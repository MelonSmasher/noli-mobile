# Third-party notices: noli-terminal

## Ghostty / libghostty-vt

The terminal state on both platforms is upstream Ghostty's `libghostty-vt`,
built from source by `scripts/libghostty-vt.ts` and vendored under
`vendor/libghostty-vt` (iOS device and simulator static libraries, Android
arm64-v8a and x86_64 shared libraries, C headers).

- Project: https://github.com/ghostty-org/ghostty
- Revision: `06d872fa663ba1edab65126ddbb2705c0d565468` (upstream, no fork)
- Toolchain: Zig 0.16.0; Android NDK 27.1.12297006
- Licence: MIT, `vendor/libghostty-vt/LICENSE`

## T3 Code

`scripts/patches/` changes three lines of Ghostty's build for Android
(link libc, no stderr logging, 16 KiB common page size), adapted from T3
Code's `apps/mobile/modules/t3-terminal/scripts/libghostty-android-patches`.
The module's structure (a JNI snapshot of the viewport for a Canvas view,
the accessory key bar) follows T3's terminal module.

- Project: https://github.com/pingdotgg/t3code
- Revision: `15903f11ab5e6252f543383b791c640a2dfbc5d1`
- Licence: MIT, `licences/t3code.txt`:

> MIT License
>
> Copyright (c) 2026 T3 Tools Inc.
>
> Permission is hereby granted, free of charge, to any person obtaining a copy
> of this software and associated documentation files (the "Software"), to deal
> in the Software without restriction, including without limitation the rights
> to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
> copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all
> copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
> IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
> FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
> AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
> LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
> OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
> SOFTWARE.

Linked into libghostty-vt:

- wuffs `7411f488fe2e2c205c3d3b3d28638b7356522930`, Apache-2.0 OR MIT (used
  under MIT): `licences/wuffs.txt`
- uucode `9d55524551411b493cca41ca06363625d90aff1e`, MIT, with Unicode data
  under the Unicode License v3: `licences/uucode.txt`
- Zig 0.16.0 compiler_rt and standard library, MIT: `licences/zig.txt`

The app's licence screen lists each of these (`third-party-licenses.json`).
Keep this file, the lock and the licence entries in
`scripts/lib/third-party-licences.ts` in step when the revision changes.

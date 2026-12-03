# Third-party components

GAIA Bots' first-party code is licensed under [MIT](LICENSE). Dependencies retain
their own licenses, copyright notices and attribution requirements; this project's
license does not replace those terms.

- The Yarn CLI in `.yarn/releases/` is distributed under the
  [BSD-2-Clause license](.yarn/releases/LICENSE-yarn.md).
- JavaScript dependencies are recorded in `yarn.lock`. All of them currently use
  permissive licenses (MIT, Apache-2.0, ISC, BSD and 0BSD). Keep their packaged
  license and notice files when redistributing installed dependencies.

## Container images

The published `gaia-framework/bots` images are built on the official
`node:<version>-alpine` image and add Alpine's `ffmpeg` package.

- **FFmpeg** is Alpine's GPL build (GPL-2.0-or-later and LGPL-2.1-or-later, with
  x264 and x265 enabled). The bots run it as a separate program for audio
  conversion and don't link to it. Alpine publishes the corresponding source with
  each package.
- **Node.js, Alpine Linux and other system packages** keep their own licenses. Their
  notices are inside the image, for example under `/usr/share/licenses` and
  `/usr/local/include/node`, and in each package's metadata (`apk info -a <package>`).

Check the exact lockfile and image digest of each release. This file is not an
exhaustive license inventory. GAIA names and artwork are covered by the
[Trademarks section of the README](README.md#trademarks).

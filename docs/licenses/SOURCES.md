# Sources for desktop notices

`npm-NOTICES.txt` in the desktop app records package names, versions and notices
from the installed lockfile. The Electron and Chromium notices come from the
installed Electron release. PDF.js supplies its font and codec notices in the
npm distribution. Built-in plugins retain their own attribution documents
alongside the plugin bundles.

## Fonts

- **JetBrains Mono** · SIL Open Font License 1.1. The built font files examined
  for this notice identify version 2.211. [Google Fonts licence](https://github.com/google/fonts/blob/2e05c1cf00a6e4f40a4b931600a90881c26e15cd/ofl/jetbrainsmono/OFL.txt).
- **Source Sans 3** · SIL Open Font License 1.1. The built font files examined
  for this notice identify version 3.052 and carry the copyright © 2023 Adobe,
  with Reserved Font Name ‘Source’. [Adobe’s licence for version 3.052](https://github.com/adobe-fonts/source-sans/blob/3.052R/LICENSE.md) and [Google Fonts metadata](https://github.com/google/fonts/blob/main/ofl/sourcesans3/METADATA.pb).
- **Computer Modern Unicode** · SIL Open Font License 1.1. The bundled
  `cmunbx.ttf` identifies version 0.7.0. The licence is supplied with
  the font in `public/fonts/OFL.txt`.
- **KaTeX fonts** · SIL Open Font License 1.1. The copyright and reserved
  font names are from the files distributed with KaTeX 0.18.2. The font licence
  is separate from the KaTeX library’s MIT licence. [KaTeX font source](https://github.com/KaTeX/KaTeX/tree/v0.18.2/fonts) and [SIL Open Font License 1.1](https://openfontlicense.org/documents/OFL.txt).

## Native software

- **resvg-js 2.6.2** and its platform modules · Mozilla Public License 2.0.
  Corresponding upstream source for the resvg-js module and its build
  configuration is available at [resvg-js 2.6.2](https://github.com/thx/resvg-js/tree/v2.6.2).
  Its native renderer is pinned to [resvg commit 3495d870](https://github.com/zimond/resvg/tree/3495d8705b302d6d266748516973606ca9657906).
- **@napi-rs/canvas 1.0.9** and its platform modules · MIT. The native add-on
  uses Skia and third-party libraries. `Skia-LICENSE.txt` and
  `Canvas-Native-NOTICES.txt` are based on the upstream release’s build
  configuration and dependency pins. [Canvas 1.0.9 source](https://github.com/Brooooooklyn/canvas/tree/v1.0.9) and [pinned Skia source](https://github.com/google/skia/tree/a9c42c9fce77cd748805df0ec67ef5718800b1e9).
- **sherpa-onnx and ONNX Runtime** · See `sherpa-onnx.txt`, `onnxruntime.txt`
  and `onnxruntime-third-party.txt` in this directory.

## Additional npm notices

The supplemental copies in `docs/licenses/npm` come from these upstream sources.
Their licence text is incorporated into the generated npm notice file.

- For packages that declare MIT without shipping a separate notice, the
  build includes the package author or project and the [standard MIT terms
  from SPDX](https://github.com/spdx/license-list-data/blob/main/text/MIT.txt).
  No copyright holder or date is inferred from the template.
- Pi packages 1.10.0. [Pi 1.10.0 licence](https://github.com/earendil-works/pi/blob/v1.10.0/LICENSE).
- Puppeteer Core 25.8.0 and Puppeteer Browsers 3.2.1. [Puppeteer Core licence](https://github.com/puppeteer/puppeteer/blob/puppeteer-v25.8.0/LICENSE) and [Puppeteer Browsers licence](https://github.com/puppeteer/puppeteer/blob/browsers-v3.2.1/LICENSE).
- Rive React 4.32.1 and Rive WebGL2 2.40.1. [Rive React licence](https://github.com/rive-app/rive-react/blob/ed7b1933b6c7edd1e9c3bc7fb6f925dc4febe27d/LICENSE) and [Rive WebGL2 licence](https://github.com/rive-app/rive-wasm/blob/d1fa31259e16151742eb6ca42cc730dff4754d60/LICENSE).
- Embla Carousel packages 8.6.0. [Embla Carousel licence](https://github.com/davidjerleke/embla-carousel/blob/v8.6.0/LICENSE).
- data-uri-to-buffer 4.0.1. [Upstream package licence](https://github.com/TooTallNate/proxy-agents/blob/890a2080267b35f5accfa3ee0edd165f158a3c4d/packages/data-uri-to-buffer/LICENSE).
- remark-math 6.0.0 and rehype-katex 7.0.1. [remark-math licence](https://github.com/remarkjs/remark-math/blob/d5d0660b150810a535bbb07eac6cc96a4510aa24/license) and [rehype-katex licence](https://github.com/remarkjs/remark-math/blob/88a9497e1ede93b958237c85edbf5651faeca7af/license).

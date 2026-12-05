# Third-party effects used to test the external-effects workflow

Written for: the owner and anyone reviewing the test fixtures. These files are **test fixtures**, not part of the product. They exist to prove that real, legally licensed shader code written by someone else goes through the same import, off-air check, safety wrapping, saved looks, Show Builder and portable backup as anything else, and that the licence and attribution travel with it.

## glfx.js (five effects)

- Source: <https://github.com/evanw/glfx.js> (files `src/filters/adjust/vignette.js`, `adjust/sepia.js`, `fun/hexagonalpixelate.js`, `blur/zoomblur.js`, `fun/ink.js`).
- Author: Evan Wallace. Licence: **MIT**. Fetched 2026-12-02 from the project's own repository (raw files, read as data, nothing run).
- What was changed: the fragment code was moved from glfx.js's WebGL1 wrapper into Signal Control's single-pass form (`// @effect` header, `// @param` lines, `vec4 mainEffect(vec2 uv)` reading the picture with `fxSrc`). Names of uniforms became parameters; `texCoord` became `uv`; `texSize` became `uSize`; `texture2D(texture, …)` became `fxSrc(…)`. In Zoom Blur the missing `random` helper was replaced by a small local hash and the variable `sample` (a reserved word in newer GLSL) was renamed. The maths is otherwise as published. No other change was made, and each file's header names the original author, licence and source, and says it was adapted.
- The notice below is reproduced in full, as the licence requires, and is also carried in each effect's licence fields inside the app (shown in Custom Effects and kept in portable backups).

```
Copyright (C) 2011 by Evan Wallace

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the
Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

## What was deliberately not used

Shadertoy shaders (their default licence is non-commercial), libraries under the Prosperity or Patron licences, and any file whose licence could not be read from its own repository. The starter pack in the app is separate: ten original effects released as CC0.

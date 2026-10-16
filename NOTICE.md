# NOTICE

Stemina is an original work. This file records what it stands on.

## The model

Stemina performs no training of its own. It downloads and executes a published
ONNX model at run time, directly in the browser, from the Hugging Face CDN.

**`elicwhite/bs-roformer-sw-6stem-onnx`**
<https://huggingface.co/elicwhite/bs-roformer-sw-6stem-onnx>

That export exists because of a chain of prior work:

| Contribution                                                                                               | Project                                                                                                         |
| ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| The BS-RoFormer architecture — band-split transformer with rotary position embeddings                      | [`lucidrains/BS-RoFormer`](https://github.com/lucidrains/BS-RoFormer) (MIT)                                     |
| The training and inference framework the checkpoint came from                                              | [`ZFTurbo/Music-Source-Separation-Training`](https://github.com/ZFTurbo/Music-Source-Separation-Training) (MIT) |
| The six-stem `BS-ROFO-SW` checkpoint rehost                                                                | [`jarredou/BS-ROFO-SW-Fixed`](https://huggingface.co/jarredou/BS-ROFO-SW-Fixed)                                 |
| The ONNX export Stemina consumes, and the graph rewrites that make it run on the WebGPU execution provider | [`elicwhite/bs-roformer-sw-6stem-onnx`](https://huggingface.co/elicwhite/bs-roformer-sw-6stem-onnx)             |

The original `BS-ROFO-SW` checkpoint's provenance is not fully documented
upstream. Stemina passes that ambiguity along rather than papering over it: if
you intend to use separated output commercially, satisfy yourself about the
licence of the weights.

## On the reference application

A prior browser demo of this model exists at
[`elicwhite/bs-roformer-web`](https://github.com/elicwhite/bs-roformer-web).

Stemina is **not** derived from it, and shares no code with it. What Stemina
uses is the _model_ and its _published interface contract_ — tensor names,
tensor shapes, STFT parameters and stem ordering — all of which are documented
on the model card as the model's public interface. Reading a model card is not
deriving from an application.

Everything Stemina does with that contract is its own: the FFT, the real-pair
packing scheme, the streaming sink, the scheduler, the worker protocol, the
encoders, and the entire user interface. Several of these are deliberately
different in kind, not merely in expression — see
[`docs/adr/0003-original-implementation.md`](docs/adr/0003-original-implementation.md).

Credit is given here because the lineage is MIT and because it is the right
thing to do. Attribution is not an admission of derivation.

## Third-party software

Stemina ships the following at run time. Each retains its own licence.

| Package                                                                     | Purpose                                   | Licence    |
| --------------------------------------------------------------------------- | ----------------------------------------- | ---------- |
| [`onnxruntime-web`](https://github.com/microsoft/onnxruntime)               | Model execution on WebGPU and WebAssembly | MIT        |
| [`mediabunny`](https://github.com/Vanilagy/mediabunny)                      | Audio decoding and every export format    | MPL-2.0    |
| [`fflate`](https://github.com/101arrowz/fflate)                             | ZIP archiving                             | MIT        |
| [`realtime-bpm-analyzer`](https://github.com/dlepaux/realtime-bpm-analyzer) | Client-side tempo analysis                | Apache-2.0 |
| [`react`](https://github.com/facebook/react)                                | User interface                            | MIT        |
| [`zustand`](https://github.com/pmndrs/zustand)                              | State management                          | MIT        |

The Ableton Live 12 project skeleton is derived from the
[`Coestaris/alsparse`](https://github.com/Coestaris/alsparse) Live 12 test
fixture (MIT, Copyright © 2024 CowEstaris). Stemina replaces its tracks and
audio references at export time; retaining a complete Live-authored skeleton
avoids emitting partial project state that Ableton cannot safely load.

The strategy for populating that skeleton — clone the template's audio track and
arrangement clip, rewrite only their values, keep the return tracks and clip
slots, and reallocate every pointee id — follows the `stems2als` command-line
tool by the same author: https://github.com/webmaxru/stems2als

The fixture is distributed under the following terms:

> MIT License
>
> Copyright (c) 2024 CowEstaris
>
> Permission is hereby granted, free of charge, to any person obtaining a copy
> of this software and associated documentation files (the "Software"), to deal
> in the Software without restriction, including without limitation the rights
> to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
> copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in
> all copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
> IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
> FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
> AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
> LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
> OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
> SOFTWARE.

The ONNX Runtime WebAssembly binaries are copied into the deployed site rather
than loaded from a CDN, so the exact bytes that run are the exact bytes that
were built and reviewed.

## Sample track

`public/samples/start-again-alex-beroza-excerpt.mp3` is a 15-second excerpt
(0:24–0:39, trimmed and faded) of "Start Again" by Alex Beroza, which uses
"The Swing State" by Subliminal and "Give it Up" by Madam Snowflake.
Source: https://ccmixter.org/files/AlexBeroza/31670. Licensed under Creative
Commons Attribution 3.0 (https://creativecommons.org/licenses/by/3.0/). It is
not covered by the MIT licence below.

## Stemina

Copyright © Stemina contributors. Released under the MIT Licence.

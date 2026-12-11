# FAQ and prepared replies

Short, factual answers for the PH comment thread. Edit them into your own voice before using.

**Is my music uploaded anywhere?**
No. The file is read and processed by code running in your tab. The only download is the model itself, from Hugging Face, once.

**How big is the download?**
353 MB for the default (half-precision) model, cached after the first run. The full-precision model (701 MB) is an option in the settings and sounds the same in practice.

**Why is it slow on my machine?**
Without a usable GPU, Stemina runs the model on the CPU through WebAssembly. That works but is slow: about 2 minutes for a 15-second clip on a 4-core desktop. With WebGPU it's much faster. Chrome and Edge on desktop have WebGPU, and the status strip at the top shows which one you're on.

**Does it work in a private/incognito window?**
Yes. Chrome's private windows only let a site store about 520 MB (measured in Chrome 156), and Stemina now detects that: if storage fills up, it finishes in memory instead of failing. The model can't stay cached in a private window, so it downloads again next time.

**Which browsers?**
Any current browser runs it on the CPU (WebAssembly). WebGPU makes it fast. Chrome and Edge on desktop have it, and other browsers are rolling it out; the status strip at the top shows which path you're on. On phones it works but is slow and gets warm, and the first screen says so.

**What model is this?**
BS-RoFormer-SW, a band-split RoFormer trained for six stems, exported to ONNX (elicwhite/bs-roformer-sw-6stem-onnx on Hugging Face) and run with ONNX Runtime Web. The STFT and inverse STFT run in JavaScript workers.

**How good is the separation?**
Vocals, drums and bass are the strongest. Guitar and piano are harder, and some of them ends up in "other". Try the built-in sample or your own track. It's free.

**Can I use the stems in my DAW?**
Yes. Export WAV (16-bit, or 32-bit float to keep peaks above 0 dBFS), a ZIP of all stems, or an Ableton Live project with the stems already on tracks.

**Is it open source?**
_(Answer depends on your decision about the repo. While webmaxru/stemina is private, say "not yet" or leave the GitHub link out.)_

**What does it cost? What's the catch?**
It's free. There's no server doing the work, so there's nothing to meter.

**Can I separate a whole album?**
Yes. Drop several files and they run as a queue. Finished runs are saved on your device and can be reopened later.

**Mobile?**
It runs, but a phone GPU is a fraction of a laptop's and throttles when warm. Start with short clips.

## Replies to likely critical comments

- _"353 MB is huge for a web app."_ "Fair. That's the model. It downloads once and stays on your device, which is the price of not uploading your audio anywhere."
- _"Moises/LALAL already do this."_ "They're great. Stemina's difference is that your audio never leaves your machine and there's no account or credit system. The trade-off is that your own hardware does the work."
- _"It's slow."_ "Which browser and GPU? If the strip at the top says WebAssembly, it's running on the CPU. Chrome or Edge with WebGPU is the fast path."

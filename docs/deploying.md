# Deploying

The site is a folder of static files, but not any host will do.

## The one hard requirement

Every response must carry:

```
Cross-Origin-Opener-Policy:   same-origin
Cross-Origin-Embedder-Policy: require-corp
```

Those are what make `SharedArrayBuffer` available, which is what lets the
runtime use more than one WebAssembly thread. GitHub Pages cannot set response
headers, which is why this is on **Azure Static Web Apps**, configured in
[`public/staticwebapp.config.json`](../public/staticwebapp.config.json).

The headers must exist in three places or local and production diverge:
`vite.config.ts` `server.headers`, the same for `preview`, and the Static Web
Apps `globalHeaders`. `npm run check:build` asserts the third after every build.

Isolation does **not** break the model download — the resource policy check
applies only to `no-cors` requests, and Hugging Face's CDN sends
`Access-Control-Allow-Origin: *`. It **does** break font CDNs, which is why the
fonts are self-hosted through `@fontsource/*`. See
[ADR-0004](adr/0004-cross-origin-isolation.md).

## First deploy

```sh
az staticwebapp create -n <name> -g <group> --sku Free
```

Then add the deployment token as a repository secret and let
`.github/workflows/deploy.yml` do the rest. The free tier is
ample: the app is 31 MB and the 336 MB model comes from Hugging Face's CDN, not
from the host.

### Model host configuration

The build accepts an optional `VITE_MODEL_BASE_URL` environment variable. It
is the directory containing both `bs_roformer_sw_6stem_fp16.onnx` and
`bs_roformer_sw_6stem_fp32.onnx`; the filenames are appended automatically.
When unset, it defaults to the current Hugging Face directory:

```sh
VITE_MODEL_BASE_URL=https://models.example.com/stemina npm run build
```

The model host must support HTTPS, CORS, byte ranges, and the exact filenames.
The default remains Hugging Face until a self-hosted directory is configured.

## Deploy after every change

### Optional PostHog EU analytics

Set `VITE_POSTHOG_KEY` to the EU project's **public browser token** and
`VITE_POSTHOG_HOST` to `https://yes.salnikov.no` in the repository's Actions
**variables**. Never use a personal API key. Both values are build-time
inputs: rebuild and deploy after changing them. If either is absent or the
proxy does not match, analytics stays disabled. There is no direct-host fallback.
Remove the token and redeploy to disable it site-wide.

In the matching EU project, enable **Settings → Project → Web analytics →
Enable cookieless tracking** and save. In a fresh browser, check that neither
the app nor a guide contacts the proxy before opt-in. Enable usage sharing,
verify a cookieless pageview at the proxy, and confirm the event under Live
Events in the intended project. A successful proxy HTTP response alone is
not proof that PostHog stored it. See [what is sent, and why it needs consent](adr/0010-legal-basis-for-usage-counts.md).

### Release checks

Every code or documentation change intended for users must be committed and
pushed to `main`. The `Verify` and `Deploy` workflows run automatically on
every push; wait for both to succeed before considering the change released.
After deployment, verify the live origin and its isolation headers:

```sh
gh run list --repo webmaxru/stemina --branch main --limit 2
curl -sSI https://yellow-bush-0458c3e03.7.azurestaticapps.net/
```

`Azure/static-web-apps-deploy@v1` accepts `skip_app_build` but there is no
`skip_api_build`. The way to say "there is no backend" is `api_location: ''`.
The action does not fail on unknown inputs, so a typo there is invisible unless
you read the run annotations.

## A custom domain

Create a `CNAME` from your subdomain to the app's generated hostname, then:

```sh
node scripts/add-domain.mjs sub.example.com
```

That waits for the record, registers it with Azure, waits for the certificate,
and then checks the live origin really does serve the isolation headers.

If your DNS is on **Cloudflare**, set the record to **DNS only** — the grey
cloud, not the orange one — and leave it that way. A proxied record hides the
CNAME, so Azure cannot validate the domain; and because the certificate
re-validates every time it renews, turning the proxy on later breaks the site
months afterwards.

One warning if you debug DNS by hand: **Cloudflare's own `1.1.1.1` reports no
CNAME** for names in a Cloudflare-hosted zone when asked for that record type
specifically, even though the record is there and every other resolver returns
it. Ask `8.8.8.8` before concluding anything.

## Being found

A single-page app has one page, so its metadata is static and lives in
[`index.html`](../index.html): canonical URL, description, Open Graph and
Twitter cards, a `WebApplication` + `Person` JSON-LD graph, and a `<noscript>`
block that describes the app in prose for anyone — or anything — arriving
without JavaScript. `public/` carries `robots.txt`, `sitemap.xml`,
`site.webmanifest` and an [`llms.txt`](../public/llms.txt) written for agents
rather than crawlers. AI crawlers are allowed; there is nothing here to protect,
because there is no user content on the server.

The icons and the 1200×630 social card are generated from one vector mark by
`npm run brand`, which rasterises through the Chromium that Playwright has
already downloaded — no image dependency, and no dependency in CI, because the
results are committed.

## The trap on this host

Static Web Apps answers any path not listed in `navigationFallback.exclude` with
`index.html` and a **200**. A file missing from the exclusion list does not
404 — it serves an HTML page to a crawler that asked for `robots.txt`, at a
plausible length, and looks fine in a browser. Before the `/ort/*` exclusion
existed, a `HEAD` of the runtime glue returned 200 while serving an 817-byte
HTML document, which the runtime then tried to execute.

**Check the content type or the length, never the status alone.**

`npm run check:build` asserts every discovery file exists in `dist/` and is
excluded. Against a deployed site:

```sh
npm run check:discovery        # ORIGIN=… for another host
```

fetches each one and checks the bytes — PNG signatures, the ICO header, the
card's actual pixel dimensions, valid JSON in the manifest — rather than the
status code, which on this host proves nothing.

## Anything under `public/` needs registering in three places

The SPA fallback exclusion, a cache route if it should be cached, and the guard
in `scripts/check-isolation.mjs`. Adding a file and forgetting the guard means
the next silent loss goes unnoticed.

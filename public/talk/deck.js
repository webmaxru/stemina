/*
 * Stemina — talk deck.
 *
 * A classic script on purpose. No modules, no build step, relative paths: the
 * deck has to open from a USB stick over file:// on a conference laptop as
 * readily as it does from the deployed origin, and ES modules do not load from
 * file://.
 *
 * Two things live here. The first is ordinary deck navigation. The second is
 * the hero, which synthesises six instrument parts with the Web Audio API,
 * renders them offline to get real waveforms, and lets you solo one — because
 * a talk about splitting a record into six stems should open by doing it
 * rather than by describing it.
 */

(function () {
  'use strict';

  /* ── the six acts, in the order the model emits its stems ─────────────── */

  var ACTS = [
    { id: 'bass', color: '#6e5bff', name: 'Locked in the record' },
    { id: 'drums', color: '#ff3d6e', name: 'How it works' },
    { id: 'other', color: '#3fa8bd', name: 'The obvious library' },
    { id: 'vocals', color: '#ffc244', name: 'Isolation gives and takes' },
    { id: 'guitar', color: '#7fd44c', name: 'Three things I was sure of' },
    { id: 'piano', color: '#e07bff', name: 'Take the record apart' },
  ];

  var root = document.documentElement;
  var slides = Array.prototype.slice.call(document.querySelectorAll('.slide'));
  var railEl = document.querySelector('[data-rail]');
  var counterEl = document.querySelector('[data-counter]');
  var channelNo = document.querySelector('[data-channel-no]');
  var channelName = document.querySelector('[data-channel-name]');

  var current = -1;

  /* ── navigation ───────────────────────────────────────────────────────── */

  function actOf(i) {
    return Number(slides[i].getAttribute('data-act')) || 0;
  }

  /** Slides belonging to an act, as [firstIndex, count]. */
  function actSpan(act) {
    var first = -1;
    var count = 0;
    for (var i = 0; i < slides.length; i++) {
      if (actOf(i) === act) {
        if (first === -1) first = i;
        count++;
      }
    }
    return [first, count];
  }

  function buildRail() {
    ACTS.forEach(function (act, a) {
      var li = document.createElement('li');
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'rail__lane';
      button.style.setProperty('--stem', act.color);
      button.setAttribute('aria-label', 'Go to ' + act.name);

      var meter = document.createElement('span');
      meter.className = 'rail__meter';
      meter.appendChild(document.createElement('i'));

      var label = document.createElement('span');
      label.className = 'rail__label';
      label.textContent = act.id;

      button.appendChild(meter);
      button.appendChild(label);
      button.addEventListener('click', function () {
        goTo(actSpan(a)[0]);
      });

      li.appendChild(button);
      railEl.appendChild(li);
    });
  }

  function pad(n) {
    return (n < 10 ? '0' : '') + n;
  }

  function setCurrent(i) {
    if (i === current || i < 0) return;
    current = i;

    var act = actOf(i);
    root.style.setProperty('--act', ACTS[act].color);
    channelNo.textContent = pad(act + 1);
    channelName.textContent = ACTS[act].name;
    counterEl.textContent = pad(i + 1) + ' / ' + pad(slides.length);

    var lanes = railEl.querySelectorAll('.rail__lane');
    for (var a = 0; a < ACTS.length; a++) {
      var span = actSpan(a);
      var fill = a < act ? 100 : a > act ? 0 : ((i - span[0] + 1) / span[1]) * 100;
      lanes[a].querySelector('i').style.width = fill + '%';
      lanes[a].setAttribute('aria-current', a === act ? 'true' : 'false');
    }

    rememberSlide(i);
  }

  function goTo(i) {
    var target = slides[Math.max(0, Math.min(slides.length - 1, i))];
    if (target) target.scrollIntoView({ block: 'start' });
  }

  /** `#12` addresses a slide, so a link can point at one and a reload keeps it. */
  function rememberSlide(i) {
    try {
      history.replaceState(null, '', '#' + (i + 1));
    } catch {
      // file:// refuses replaceState in some builds. The deck works without it.
    }
  }

  function slideFromHash() {
    var n = parseInt(String(location.hash).slice(1), 10);
    return isFinite(n) && n >= 1 && n <= slides.length ? n - 1 : 0;
  }

  /*
   * Which slide is on screen is decided by the observer rather than by the
   * key handler, so scrolling, clicking the rail and the arrow keys can never
   * disagree about where we are.
   */
  var observer = new IntersectionObserver(
    function (entries) {
      entries.forEach(function (entry) {
        var i = slides.indexOf(entry.target);
        if (entry.isIntersecting) {
          entry.target.classList.add('is-live');
          if (entry.intersectionRatio > 0.55) setCurrent(i);
        }
      });
    },
    { threshold: [0.15, 0.6] },
  );
  slides.forEach(function (slide) {
    var act = Number(slide.getAttribute('data-act')) || 0;
    slide.style.setProperty('--act', ACTS[act].color);
    observer.observe(slide);
  });

  var NEXT = { ArrowRight: 1, ArrowDown: 1, PageDown: 1, ' ': 1, Spacebar: 1 };
  var PREV = { ArrowLeft: 1, ArrowUp: 1, PageUp: 1 };

  document.addEventListener('keydown', function (event) {
    if (event.metaKey || event.ctrlKey || event.altKey) return;

    /*
     * The play button is a real button, so space and enter already activate it
     * when it has focus. Without this guard the same keypress would also page
     * the deck — the two-global-handlers bug this project already shipped once.
     */
    if (event.target && event.target.closest && event.target.closest('button, a, input')) {
      if (NEXT[event.key] || PREV[event.key]) return;
    }

    if (NEXT[event.key]) {
      event.preventDefault();
      goTo(current + 1);
    } else if (PREV[event.key]) {
      event.preventDefault();
      goTo(current - 1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      goTo(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      goTo(slides.length - 1);
    } else if (event.key === 'f' || event.key === 'F') {
      if (document.fullscreenElement) document.exitFullscreen();
      else if (root.requestFullscreen) root.requestFullscreen();
    }
  });

  buildRail();

  var opening = slideFromHash();
  slides[opening].classList.add('is-live');
  setCurrent(opening);
  if (opening > 0) {
    // Instant, not smooth: this is a restore, not a navigation.
    slides[opening].scrollIntoView({ block: 'start', behavior: 'auto' });
  }

  /* ═══ the signature: six stems, synthesised here ═══════════════════════ */

  var BPM = 124;
  var STEP = 60 / BPM / 4; // one sixteenth
  var STEPS = 32; // two bars
  var LOOP = STEP * STEPS;
  var SR = 44100;
  var TAIL = 0.6; // let the last piano note ring rather than clip it

  /** Equal temperament, in semitones from a given root. */
  function hz(root, semitones) {
    return root * Math.pow(2, semitones / 12);
  }

  /**
   * Attack–decay envelope.
   *
   * `exponentialRampToValueAtTime` cannot start from or reach zero, so the
   * curve runs between a floor and the peak and is only then pinned to silence.
   */
  function shape(param, at, peak, attack, decay) {
    var end = at + attack + decay;
    param.setValueAtTime(0.0001, at);
    param.linearRampToValueAtTime(peak, at + attack);
    param.exponentialRampToValueAtTime(0.0001, end);
    param.setValueAtTime(0, end);
  }

  function noise(ctx, seconds) {
    var buffer = ctx.createBuffer(1, Math.ceil(seconds * ctx.sampleRate), ctx.sampleRate);
    var data = buffer.getChannelData(0);
    for (var i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    return buffer;
  }

  function hit(ctx, buffer, at, gain) {
    var src = ctx.createBufferSource();
    src.buffer = buffer;
    var g = ctx.createGain();
    src.connect(g);
    g.connect(gain);
    src.start(at);
    return g.gain;
  }

  /* Each part is one function, and each is deliberately a caricature of its
     instrument: what matters is that six lanes read as six different things
     at a glance, from the back of a room, with the sound off. */

  var PARTS = {
    bass: function (ctx, out) {
      var notes = [
        [0, 0],
        [3, 0],
        [6, 7],
        [8, 0],
        [11, 0],
        [14, 3],
        [16, 0],
        [19, 0],
        [22, 7],
        [24, 0],
        [27, -2],
        [30, 3],
      ];
      notes.forEach(function (note) {
        var at = note[0] * STEP;
        var osc = ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.value = hz(55, note[1]);
        var filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.Q.value = 7;
        filter.frequency.setValueAtTime(900, at);
        filter.frequency.exponentialRampToValueAtTime(220, at + 0.18);
        var g = ctx.createGain();
        shape(g.gain, at, 0.55, 0.006, 0.24);
        osc.connect(filter);
        filter.connect(g);
        g.connect(out);
        osc.start(at);
        osc.stop(at + 0.35);
      });
    },

    drums: function (ctx, out) {
      var white = noise(ctx, 0.35);
      var s;
      for (s = 0; s < STEPS; s += 4) {
        var at = s * STEP;
        var kick = ctx.createOscillator();
        kick.type = 'sine';
        kick.frequency.setValueAtTime(155, at);
        kick.frequency.exponentialRampToValueAtTime(44, at + 0.09);
        var kg = ctx.createGain();
        shape(kg.gain, at, 0.95, 0.002, 0.26);
        kick.connect(kg);
        kg.connect(out);
        kick.start(at);
        kick.stop(at + 0.32);
      }
      for (s = 2; s < STEPS; s += 4) {
        var hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = 7800;
        hp.connect(out);
        shape(hit(ctx, white, s * STEP, hp), s * STEP, 0.22, 0.001, 0.035);
      }
      for (s = 8; s < STEPS; s += 16) {
        var bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = 1700;
        bp.Q.value = 1.1;
        bp.connect(out);
        shape(hit(ctx, white, s * STEP, bp), s * STEP, 0.5, 0.003, 0.13);
      }
    },

    other: function (ctx, out) {
      // Everything the model could not name: a wash with no clear attack.
      var src = ctx.createBufferSource();
      src.buffer = noise(ctx, LOOP + TAIL);
      var bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.value = 1.6;
      bp.frequency.setValueAtTime(420, 0);
      bp.frequency.linearRampToValueAtTime(2400, LOOP * 0.5);
      bp.frequency.linearRampToValueAtTime(500, LOOP);
      var g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, 0);
      g.gain.linearRampToValueAtTime(0.32, 0.6);
      g.gain.linearRampToValueAtTime(0.16, LOOP * 0.55);
      g.gain.linearRampToValueAtTime(0.3, LOOP);
      src.connect(bp);
      bp.connect(g);
      g.connect(out);
      src.start(0);
    },

    vocals: function (ctx, out) {
      var phrase = [
        [0, 8, 12],
        [8, 6, 7],
        [16, 8, 12],
        [24, 8, 15],
      ];
      phrase.forEach(function (note) {
        var at = note[0] * STEP;
        var len = note[1] * STEP;
        var g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, at);
        g.gain.linearRampToValueAtTime(0.3, at + 0.14);
        g.gain.setValueAtTime(0.3, at + len - 0.12);
        g.gain.linearRampToValueAtTime(0.0001, at + len);
        var lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = 1500;
        lp.connect(g);
        g.connect(out);

        var lfo = ctx.createOscillator();
        lfo.frequency.value = 5.2;
        var lfoGain = ctx.createGain();
        lfoGain.gain.value = 9;
        lfo.connect(lfoGain);
        lfo.start(at);
        lfo.stop(at + len);

        [-6, 6].forEach(function (cents) {
          var osc = ctx.createOscillator();
          osc.type = 'triangle';
          osc.frequency.value = hz(220, note[2]);
          osc.detune.value = cents;
          lfoGain.connect(osc.detune);
          osc.connect(lp);
          osc.start(at);
          osc.stop(at + len);
        });
      });
    },

    guitar: function (ctx, out) {
      for (var s = 2; s < STEPS; s += 8) {
        var at = s * STEP;
        [0, 7, 12].forEach(function (semi) {
          var osc = ctx.createOscillator();
          osc.type = 'sawtooth';
          osc.frequency.value = hz(220, semi);
          var bp = ctx.createBiquadFilter();
          bp.type = 'bandpass';
          bp.frequency.value = 1500;
          bp.Q.value = 2.6;
          var g = ctx.createGain();
          shape(g.gain, at, 0.16, 0.004, 0.19);
          osc.connect(bp);
          bp.connect(g);
          g.connect(out);
          osc.start(at);
          osc.stop(at + 0.3);
        });
      }
    },

    piano: function (ctx, out) {
      var stabs = [
        [0, [0, 4, 7]],
        [14, [-5, 0, 4]],
        [16, [0, 4, 7]],
        [26, [2, 7, 11]],
      ];
      stabs.forEach(function (stab) {
        var at = stab[0] * STEP;
        stab[1].forEach(function (semi, voice) {
          var f = hz(261.6, semi);
          [1, 2.004].forEach(function (mult, partial) {
            var osc = ctx.createOscillator();
            osc.type = 'sine';
            osc.frequency.value = f * mult;
            var g = ctx.createGain();
            shape(g.gain, at, (partial ? 0.09 : 0.24) / (voice * 0.4 + 1), 0.004, 1.1);
            osc.connect(g);
            g.connect(out);
            osc.start(at);
            osc.stop(at + 1.3);
          });
        });
      });
    },
  };

  var STEM_IDS = ['bass', 'drums', 'other', 'vocals', 'guitar', 'piano'];

  var lanesEl = document.querySelector('[data-lanes]');
  var playBtn = document.querySelector('[data-play]');
  var playGlyph = document.querySelector('[data-play-glyph]');
  var playLabel = document.querySelector('[data-play-label]');
  var stripNote = document.querySelector('[data-strip-note]');

  var lanes = [];
  var buffers = [];
  var audio = null;
  var voices = [];
  var startedAt = 0;
  var playing = false;
  var solo = -1;

  function buildLanes() {
    STEM_IDS.forEach(function (id, i) {
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'lane';
      button.dataset.state = 'on';
      button.style.setProperty('--stem', ACTS[i].color);
      button.setAttribute('aria-pressed', 'false');
      button.setAttribute('aria-label', 'Solo ' + id);

      var name = document.createElement('span');
      name.className = 'lane__name';
      name.textContent = id;

      var wave = document.createElement('span');
      wave.className = 'lane__wave';
      var dim = document.createElement('canvas');
      var lit = document.createElement('span');
      lit.className = 'lane__lit';
      var bright = document.createElement('canvas');
      lit.appendChild(bright);
      wave.appendChild(dim);
      wave.appendChild(lit);

      button.appendChild(name);
      button.appendChild(wave);
      button.addEventListener('click', function () {
        solo = solo === i ? -1 : i;
        applyMix();
      });

      lanesEl.appendChild(button);
      lanes.push({ button: button, wave: wave, dim: dim, bright: bright, lit: lit, peaks: null });
    });
  }

  function applyMix() {
    lanes.forEach(function (lane, i) {
      var on = solo === -1 || solo === i;
      lane.button.dataset.state = on ? 'on' : 'dim';
      lane.button.setAttribute('aria-pressed', solo === i ? 'true' : 'false');
      if (voices[i] && audio) {
        /*
         * A ramp rather than a jump. Setting a gain instantaneously mid-waveform
         * leaves a step, and a step is a click — the same reason every cut on
         * the slice bench is tapered.
         */
        voices[i].gain.gain.setTargetAtTime(on ? 1 : 0, audio.currentTime, 0.012);
      }
    });
  }

  /** Max absolute sample per bucket, across both channels, normalised per lane. */
  function peaksOf(buffer, buckets) {
    var left = buffer.getChannelData(0);
    var right = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : left;
    var out = new Float32Array(buckets);
    var per = Math.floor(left.length / buckets) || 1;
    var max = 0;
    for (var b = 0; b < buckets; b++) {
      var peak = 0;
      var from = b * per;
      var to = Math.min(left.length, from + per);
      for (var i = from; i < to; i++) {
        var v = Math.abs(left[i]);
        if (v > peak) peak = v;
        v = Math.abs(right[i]);
        if (v > peak) peak = v;
      }
      out[b] = peak;
      if (peak > max) max = peak;
    }
    if (max > 0) for (var k = 0; k < buckets; k++) out[k] = Math.pow(out[k] / max, 0.8);
    return out;
  }

  function drawLane(lane, index) {
    var rect = lane.wave.getBoundingClientRect();
    if (rect.width < 2) return;
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var w = Math.round(rect.width);
    var h = Math.round(rect.height);

    [
      [lane.dim, 'rgba(237, 230, 218, 0.16)'],
      [lane.bright, ACTS[index].color],
    ].forEach(function (pair) {
      var canvas = pair[0];
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      canvas.style.width = w + 'px';
      var ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = pair[1];

      var peaks = lane.peaks;
      var mid = h / 2;
      var col = 3;
      for (var x = 0; x < w; x += col) {
        var v = peaks[Math.floor((x / w) * peaks.length)] || 0;
        var half = Math.max(0.6, v * (h / 2 - 1));
        ctx.fillRect(x, mid - half, col - 1, half * 2);
      }
    });
  }

  function drawAll() {
    lanes.forEach(function (lane, i) {
      if (lane.peaks) drawLane(lane, i);
    });
  }

  /** A believable envelope when Web Audio is unavailable, so the hero still reads. */
  function fallbackPeaks(index, buckets) {
    var out = new Float32Array(buckets);
    var seed = index * 977 + 13;
    for (var b = 0; b < buckets; b++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      var r = (seed / 0x7fffffff) * 0.5 + 0.5;
      var beat = (b / buckets) * STEPS;
      var pulse =
        index === 1 ? (beat % 4 < 0.6 ? 1 : 0.18) : 0.55 + 0.45 * Math.sin(beat * 0.7 + index);
      out[b] = Math.min(1, r * pulse);
    }
    return out;
  }

  function render() {
    var Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!Offline) return Promise.reject(new Error('no OfflineAudioContext'));

    return Promise.all(
      STEM_IDS.map(function (id) {
        var ctx = new Offline(2, Math.ceil((LOOP + TAIL) * SR), SR);
        var out = ctx.createGain();
        out.gain.value = 0.9;
        out.connect(ctx.destination);
        PARTS[id](ctx, out);
        return ctx.startRendering();
      }),
    );
  }

  function stop() {
    voices.forEach(function (voice) {
      try {
        voice.src.stop();
      } catch {
        // Already stopped, or never started. Either way there is nothing to do.
      }
    });
    voices = [];
    playing = false;
    playGlyph.textContent = '▶';
    playLabel.textContent = 'Play';
    lanes.forEach(function (lane) {
      lane.lit.style.width = '0px';
    });
  }

  function play() {
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!audio) audio = new Ctx();
    if (audio.state === 'suspended') audio.resume();

    var master = audio.createGain();
    master.gain.value = 0.7;
    master.connect(audio.destination);

    var at = audio.currentTime + 0.08;
    voices = buffers.map(function (buffer) {
      var src = audio.createBufferSource();
      src.buffer = buffer;
      src.loop = true;
      src.loopEnd = LOOP;
      var gain = audio.createGain();
      src.connect(gain);
      gain.connect(master);
      src.start(at);
      return { src: src, gain: gain };
    });

    startedAt = at;
    playing = true;
    playGlyph.textContent = '❚❚';
    playLabel.textContent = 'Stop';
    applyMix();
    requestAnimationFrame(tick);
  }

  function tick() {
    if (!playing) return;
    var elapsed = audio.currentTime - startedAt;
    var fraction = elapsed <= 0 ? 0 : (elapsed % LOOP) / LOOP;
    var width = lanes[0] ? lanes[0].wave.getBoundingClientRect().width : 0;
    lanes.forEach(function (lane) {
      lane.lit.style.width = fraction * width + 'px';
    });
    requestAnimationFrame(tick);
  }

  function disable(message) {
    playBtn.disabled = true;
    playLabel.textContent = 'No audio';
    if (stripNote) stripNote.textContent = message;
    lanes.forEach(function (lane, i) {
      lane.peaks = fallbackPeaks(i, 400);
    });
    drawAll();
  }

  if (lanesEl && playBtn) {
    buildLanes();

    playBtn.addEventListener('click', function () {
      if (playing) stop();
      else play();
    });

    render().then(
      function (rendered) {
        buffers = rendered;
        lanes.forEach(function (lane, i) {
          lane.peaks = peaksOf(rendered[i], 400);
        });
        drawAll();
        // The button ships disabled: rendering six parts takes a moment, and a
        // click before the buffers exist would flip the label to Stop and play
        // silence. Found on the deployed origin, where the load is not instant.
        playBtn.disabled = false;
      },
      function () {
        disable(
          'This browser would not render the parts, so the shapes above are drawn rather than played.',
        );
      },
    );

    var resizeTimer = 0;
    window.addEventListener('resize', function () {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(drawAll, 120);
    });

    /* Draw when the lanes actually have a size, not when the script happens to
       run. On a cold load over the network the stylesheet can still be pending
       when the offline render resolves, and an unstyled <button> shrink-wraps
       to nothing — so every canvas got measured at zero width and painted
       blank, and the playhead never moved. Only the deployed build showed it;
       locally the CSS always won the race. This also covers the font swap and
       entering fullscreen. */
    if (window.ResizeObserver) {
      var lastWidth = 0;
      new ResizeObserver(function (entries) {
        var width = Math.round(entries[0].contentRect.width);
        if (width < 2 || width === lastWidth) return;
        lastWidth = width;
        drawAll();
      }).observe(lanesEl);
    }
  }

  /* The keyboard hint has done its job once you have used the keyboard. */
  var hint = document.querySelector('[data-hint]');
  if (hint) {
    document.addEventListener(
      'keydown',
      function () {
        hint.style.transition = 'opacity 500ms';
        hint.style.opacity = '0';
      },
      { once: true },
    );
  }
})();

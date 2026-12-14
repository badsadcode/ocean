// Procedural soundscape, no audio files: everything is synthesised with
// WebAudio. Starts on the first user gesture (browser autoplay rules).
//   surf   — low-passed noise, swelling with a slow LFO; louder in big seas
//   wind   — band-passed noise that whistles higher as the wind rises
//   engine — two detuned sawtooths through a low-pass, pitched by throttle

export class SoundScape {
  private ctx: AudioContext | null = null;
  private surfGain!: GainNode;
  private surfFilter!: BiquadFilterNode;
  private windGain!: GainNode;
  private windFilter!: BiquadFilterNode;
  private engGain!: GainNode;
  private engOsc: OscillatorNode[] = [];
  private engFilter!: BiquadFilterNode;
  private master!: GainNode;
  muted = false;

  constructor() {
    const start = () => {
      if (!this.ctx) this.init();
      else if (this.ctx.state === 'suspended') this.ctx.resume();
    };
    window.addEventListener('keydown', start);
    window.addEventListener('pointerdown', start);
  }

  private noiseBuffer(ctx: AudioContext, seconds: number) {
    const buf = ctx.createBuffer(1, ctx.sampleRate * seconds, ctx.sampleRate);
    const d = buf.getChannelData(0);
    // Brown-ish noise: integrated white noise sounds more like water.
    let last = 0;
    for (let i = 0; i < d.length; i++) {
      last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02;
      d[i] = last * 3.5;
    }
    return buf;
  }

  private init() {
    const ctx = new AudioContext();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.7;
    this.master.connect(ctx.destination);
    const noise = this.noiseBuffer(ctx, 4);

    // Surf
    const surfSrc = ctx.createBufferSource();
    surfSrc.buffer = noise;
    surfSrc.loop = true;
    this.surfFilter = ctx.createBiquadFilter();
    this.surfFilter.type = 'lowpass';
    this.surfFilter.frequency.value = 600;
    this.surfGain = ctx.createGain();
    this.surfGain.gain.value = 0.3;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.12;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 0.15;
    lfo.connect(lfoGain).connect(this.surfGain.gain);
    lfo.start();
    surfSrc.connect(this.surfFilter).connect(this.surfGain).connect(this.master);
    surfSrc.start();

    // Wind
    const windSrc = ctx.createBufferSource();
    windSrc.buffer = noise;
    windSrc.loop = true;
    windSrc.playbackRate.value = 1.7;
    this.windFilter = ctx.createBiquadFilter();
    this.windFilter.type = 'bandpass';
    this.windFilter.Q.value = 4;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0;
    windSrc.connect(this.windFilter).connect(this.windGain).connect(this.master);
    windSrc.start(0, 1.3);

    // Engine
    this.engFilter = ctx.createBiquadFilter();
    this.engFilter.type = 'lowpass';
    this.engFilter.frequency.value = 300;
    this.engGain = ctx.createGain();
    this.engGain.gain.value = 0;
    for (const detune of [0, 7]) {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = 40;
      o.detune.value = detune;
      o.connect(this.engFilter);
      o.start();
      this.engOsc.push(o);
    }
    this.engFilter.connect(this.engGain).connect(this.master);
  }

  /** Ship's horn: two detuned low saws, bigger boats blow deeper. */
  horn(boatLength: number) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    const f = 220 * Math.pow(6.5 / boatLength, 0.5);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.25, t + 0.08);
    g.gain.setValueAtTime(0.25, t + 1.3);
    g.gain.linearRampToValueAtTime(0, t + 1.6);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = f * 5;
    for (const m of [1, 1.26]) {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = f * m;
      o.connect(lp);
      o.start(t);
      o.stop(t + 1.7);
    }
    lp.connect(g).connect(this.master);
  }

  /** Purr: low noise chopped ~26 times a second (that's roughly how cats do it). */
  purr(seconds = 2.5) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer(ctx, seconds + 0.2);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 260;
    const chop = ctx.createGain();
    chop.gain.value = 0.5;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 26;
    const depth = ctx.createGain();
    depth.gain.value = 0.5;
    lfo.connect(depth).connect(chop.gain);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(0.55, t + 0.3);
    env.gain.setValueAtTime(0.55, t + seconds - 0.5);
    env.gain.linearRampToValueAtTime(0, t + seconds);
    src.connect(lp).connect(chop).connect(env).connect(this.master);
    src.start(t);
    lfo.start(t);
    src.stop(t + seconds + 0.1);
    lfo.stop(t + seconds + 0.1);
  }

  /** Meow: a sawtooth that glides up then down, through a sweeping vowel formant ("mi-aow"). */
  meow() {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    const d = 0.55 + Math.random() * 0.3;
    const f0 = 480 + Math.random() * 160;
    const o = ctx.createOscillator();
    o.type = 'sawtooth';
    o.frequency.setValueAtTime(f0 * 0.8, t);
    o.frequency.linearRampToValueAtTime(f0 * 1.25, t + d * 0.35);
    o.frequency.linearRampToValueAtTime(f0 * 0.7, t + d);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 4;
    bp.frequency.setValueAtTime(700, t); // "m-i"
    bp.frequency.linearRampToValueAtTime(1700, t + d * 0.4); // "a"
    bp.frequency.linearRampToValueAtTime(800, t + d); // "ow"
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(0.18, t + 0.06);
    env.gain.setValueAtTime(0.18, t + d * 0.7);
    env.gain.linearRampToValueAtTime(0, t + d);
    o.connect(bp).connect(env).connect(this.master);
    o.start(t);
    o.stop(t + d + 0.05);
  }

  setMuted(m: boolean) {
    this.muted = m;
    if (this.ctx) this.master.gain.setTargetAtTime(m ? 0 : 0.7, this.ctx.currentTime, 0.1);
  }

  /**
   * @param wind m/s
   * @param hs significant wave height, m
   * @param throttle -0.4..1, engineOn false when out of fuel
   * @param boatSize boat length in metres (big diesels rumble lower)
   */
  update(wind: number, hs: number, throttle: number, engineOn: boolean, boatSize: number) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    const k = 0.4;
    this.surfGain.gain.setTargetAtTime(0.18 + Math.min(0.5, hs * 0.08), t, k);
    this.surfFilter.frequency.setTargetAtTime(350 + hs * 120, t, k);
    const w = Math.max(0, (wind - 6) / 18);
    this.windGain.gain.setTargetAtTime(w * w * 0.35, t, k);
    this.windFilter.frequency.setTargetAtTime(500 + wind * 45, t, k);
    const thr = engineOn ? Math.abs(throttle) : 0;
    const idle = engineOn ? 1 : 0;
    const base = 46 * Math.pow(6.5 / boatSize, 0.35);
    for (const o of this.engOsc) o.frequency.setTargetAtTime(base * (1 + thr * 1.6), t, 0.3);
    this.engFilter.frequency.setTargetAtTime(180 + thr * 900, t, 0.3);
    this.engGain.gain.setTargetAtTime(idle * (0.05 + thr * 0.12), t, 0.3);
  }
}

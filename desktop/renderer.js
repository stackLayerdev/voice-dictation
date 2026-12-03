(function() {
  const vd = Object.assign({
    log: (...args) => console.log('[Renderer]', ...args),
    sendChunk: () => {},
    onState: () => () => {},
    onCaptureStart: () => () => {},
    onCaptureStop: () => () => {},
    getSettings: () => ({})
  }, window.voiceDict || {});

  const TARGET_RATE = 16000;

  const WORKLET_SOURCE = `
class VoiceStackTaps extends AudioWorkletProcessor {
  process(inputs) {
    const channels = inputs[0];
    if (!channels || channels.length === 0) return true;
    const source = channels[0];
    const copy = new Float32Array(source.length);
    copy.set(source);
    this.port.postMessage(copy, [copy.buffer]);
    return true;
  }
}
registerProcessor('voice-stack-taps', VoiceStackTaps);
`;

  let context = null, node = null, source = null, stream = null, mute = null;
  let listening = false;
  let starting = false;
  let wantListening = false;
  let rate = TARGET_RATE;

  if (vd.log) vd.log('renderer.js audio engine loaded in widget');

  function emitLevel(samples) {
    if (!samples || samples.length === 0) return;
    let sum = 0;
    for (let i = 0; i < samples.length; i += 4) sum += samples[i] * samples[i];
    const rms = Math.sqrt(sum / Math.max(1, Math.ceil(samples.length / 4)));
    const level = Math.min(1, rms * 10);
    window.dispatchEvent(new CustomEvent('vd-audio-level', { detail: level }));
  }

  async function openMicStream(media, deviceId, rawMic) {
    const baseAudio = {
      channelCount: { ideal: 1 },
      echoCancellation: { ideal: !rawMic },
      noiseSuppression: { ideal: !rawMic },
      autoGainControl: { ideal: !rawMic },
    };
    if (deviceId && deviceId !== 'default') {
      try {
        return await media.getUserMedia({ audio: { ...baseAudio, deviceId: { exact: deviceId } } });
      } catch (err) {
        if (vd.log) vd.log('Could not open exact mic device', deviceId, 'falling back to default:', err && err.message);
      }
    }
    return await media.getUserMedia({ audio: baseAudio });
  }

  async function cleanupAudio() {
    try {
      if (node) {
        try { node.disconnect(); } catch (e) {}
        if (node.port && node.port.close) try { node.port.close(); } catch (e) {}
        node = null;
      }
      if (mute) {
        try { mute.disconnect(); } catch (e) {}
        mute = null;
      }
      if (source) {
        try { source.disconnect(); } catch (e) {}
        source = null;
      }
      if (stream) {
        try { stream.getTracks().forEach((t) => t.stop()); } catch (e) {}
        stream = null;
      }
      if (context && context.state !== 'closed') {
        try { await context.close(); } catch (e) {}
        context = null;
      }
    } catch (e) {}
  }

  async function startCapture(deviceId) {
    if (listening || starting) return;
    starting = true;
    wantListening = true;
    if (vd.log) vd.log('startCapture called, deviceId:', deviceId || 'default');

    try {
      const media = navigator.mediaDevices;
      if (!media || !media.getUserMedia) throw new Error('navigator.mediaDevices.getUserMedia not available');

      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) throw new Error('Web Audio API not supported');

      const s = (typeof vd.getSettings === 'function') ? vd.getSettings() : {};
      const rawMic = s && s.voiceBoost === 'off';
      stream = await openMicStream(media, deviceId, rawMic);
      if (!wantListening) { await cleanupAudio(); return; }

      if (!context || context.state === 'closed') {
        context = new AudioContextClass();
        if (context.state !== 'running') await context.resume();
      }
      rate = context.sampleRate || TARGET_RATE;
      source = context.createMediaStreamSource(stream);

      let chunkCount = 0;
      let workletSuccess = false;

      try {
        if (!context.audioWorklet || typeof AudioWorkletNode === 'undefined') throw new Error('no worklet');
        const url = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: 'application/javascript' }));
        await context.audioWorklet.addModule(url);
        URL.revokeObjectURL(url);
        if (!wantListening) { await cleanupAudio(); return; }

        const worklet = new AudioWorkletNode(context, 'voice-stack-taps', {
          numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1,
          channelCountMode: 'explicit', outputChannelCount: [1],
        });
        worklet.port.onmessage = (event) => {
          if (!wantListening) return;
          chunkCount++;
          if (chunkCount === 1 && vd.log) vd.log('First audio chunk received via Worklet');
          emitLevel(event.data);
          if (typeof vd.sendChunk === 'function') vd.sendChunk(event.data, rate);
        };
        source.connect(worklet);
        mute = context.createGain(); mute.gain.value = 0;
        worklet.connect(mute); mute.connect(context.destination);
        node = worklet;
        workletSuccess = true;
      } catch (e) {
        if (vd.log) vd.log('Worklet fallback to ScriptProcessor:', e.message);
      }

      if (!workletSuccess) {
        try {
          const processor = context.createScriptProcessor(4096, 1, 1);
          processor.onaudioprocess = (ev) => {
            if (!wantListening) return;
            chunkCount++;
            if (chunkCount === 1 && vd.log) vd.log('First audio chunk received via ScriptProcessor');
            const ch = ev.inputBuffer.getChannelData(0);
            emitLevel(ch);
            if (typeof vd.sendChunk === 'function') vd.sendChunk(new Float32Array(ch), rate);
          };
          source.connect(processor);
          mute = context.createGain(); mute.gain.value = 0;
          processor.connect(mute); mute.connect(context.destination);
          node = processor;
        } catch (procErr) {
          if (vd.log) vd.log('ScriptProcessor setup fallback error:', procErr.message);
        }
      }

      listening = true;
      if (vd.log) vd.log('Audio capture started at', rate, 'Hz');
    } catch (err) {
      if (vd.log) vd.log('Audio capture failed:', err && err.name, err && err.message);
      await cleanupAudio();
    } finally {
      starting = false;
    }
  }

  async function stopCapture() {
    wantListening = false;
    if (!listening && !starting) return;
    listening = false;
    await cleanupAudio();
    if (vd.log) vd.log('Audio capture stopped');
  }

  if (typeof vd.onState === 'function') {
    vd.onState((state) => {
      const listeningNow = !!(state && state.listening);
      if (listeningNow && !wantListening) {
        const s = (typeof vd.getSettings === 'function') ? vd.getSettings() : {};
        startCapture(s && s.deviceId);
      }
      if (!listeningNow && wantListening) {
        stopCapture();
      }
    });
  }

  if (typeof vd.onCaptureStart === 'function') {
    vd.onCaptureStart(({ deviceId }) => startCapture(deviceId));
  }
  if (typeof vd.onCaptureStop === 'function') {
    vd.onCaptureStop(() => stopCapture());
  }
})();

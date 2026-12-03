'use client';

import React, { useState, useEffect, useRef, useMemo } from 'react';

const DICTATION_MODES = [
  { id: 'auto', label: '✨ Smart Auto', desc: 'Punctuation, math, dots & commands' },
  { id: 'sentence', label: '📝 Sentence', desc: 'Clean sentence & paragraph capitalization' },
  { id: 'numbered', label: '1️⃣ 1. 2. List', desc: 'Converts "one dot ... two dot ..." to 1. 2.' },
  { id: 'heading', label: '🏷️ Heading & Keywords', desc: 'Formats # Headings & keyword bullets' },
  { id: 'math', label: '🔢 Math & Dots', desc: 'Numbers, decimals, operators & extensions' },
];

function useCountUp(target, duration = 700, triggerKey = 0) {
  const [val, setVal] = useState(0);
  useEffect(() => {
    let raf = 0;
    const start = performance.now();
    const to = Number(target) || 0;
    const step = (now) => {
      const p = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      setVal(to * eased);
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, duration, triggerKey]);
  return val;
}

export default function DashboardPage() {
  const [activeTab, setActiveTab] = useState('overview');
  const [animKey, setAnimKey] = useState(1);
  const [history, setHistory] = useState([]);
  const [settings, setSettings] = useState({
    hotkey: 'F8',
    autoPaste: true,
    autoCopy: true,
    showPill: true,
    smartFormat: true,
    autoStart: true,
    idleMode: true,
    language: 'en',
    deviceId: 'default',
    dictationMode: 'auto',
    voiceBoost: 'auto',
    modelType: 'sensevoice',
    customDictionary: [],
  });
  const [appStatus, setAppStatus] = useState({ engine: 'idle', modelType: 'sensevoice', recognizerReady: false });
  const [modelStatus, setModelStatus] = useState({ ready: true, sizeMB: '0' });
  const [dlProgress, setDlProgress] = useState(null);
  const [devices, setDevices] = useState([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [isRecordingHotkey, setIsRecordingHotkey] = useState(false);
  const [isTestingMic, setIsTestingMic] = useState(false);
  const [testMicLevels, setTestMicLevels] = useState(Array(16).fill(4));
  const [copiedId, setCopiedId] = useState(null);
  const [editingId, setEditingId] = useState(null);
  const [editText, setEditText] = useState('');
  const [learnedToast, setLearnedToast] = useState('');
  const [dictFrom, setDictFrom] = useState('');
  const [dictTo, setDictTo] = useState('');
  const [barsReady, setBarsReady] = useState(false);

  const audioCtxRef = useRef(null);
  const micStreamRef = useRef(null);
  const rafRef = useRef(null);

  const getVd = () => (typeof window !== 'undefined' && window.voiceDict ? window.voiceDict : null);

  useEffect(() => {
    const vd = getVd();
    if (vd) {
      try {
        const s = vd.getSettings();
        if (s) setSettings((prev) => ({ ...prev, ...s }));
        const h = vd.getHistory();
        if (Array.isArray(h)) setHistory(h);
        const st = vd.getAppStatus();
        if (st) setAppStatus(st);
        const hk = vd.getHotkeyStatus();
        if (hk && hk.activeHotkey) setSettings((prev) => ({ ...prev, hotkey: hk.activeHotkey }));
        if (typeof vd.getModelStatus === 'function') {
          vd.getModelStatus(s?.modelType).then((ms) => ms && setModelStatus(ms)).catch(() => {});
        }
      } catch (e) {
        console.warn('Bridge init error:', e);
      }

      const unsubs = [
        vd.onHistory && vd.onHistory((h) => Array.isArray(h) && setHistory(h)),
        vd.onAppStatus && vd.onAppStatus((st) => st && setAppStatus(st)),
        vd.onSettingsUpdate && vd.onSettingsUpdate((s) => s && setSettings((prev) => ({ ...prev, ...s }))),
        vd.onHotkeyStatus && vd.onHotkeyStatus((hk) => hk?.activeHotkey && setSettings((prev) => ({ ...prev, hotkey: hk.activeHotkey }))),
        vd.onModelProgress && vd.onModelProgress((prog) => {
          setDlProgress(prog);
          if (prog?.status === 'completed' || prog?.status === 'error' || prog?.status === 'cancelled') {
            if (typeof vd.getModelStatus === 'function') {
              vd.getModelStatus(settings.modelType).then((ms) => ms && setModelStatus(ms)).catch(() => {});
            }
          }
        }),
      ].filter(Boolean);

      if (navigator?.mediaDevices?.enumerateDevices) {
        navigator.mediaDevices.enumerateDevices().then((devs) => {
          setDevices(devs.filter((d) => d.kind === 'audioinput'));
        }).catch(() => {});
      }

      return () => unsubs.forEach((u) => { try { u(); } catch {} });
    }
  }, []);

  useEffect(() => {
    if (activeTab === 'overview') {
      setBarsReady(false);
      setAnimKey((k) => k + 1);
      const t = setTimeout(() => setBarsReady(true), 60);
      return () => clearTimeout(t);
    }
  }, [activeTab]);

  const updateSetting = (patch) => {
    setSettings((prev) => ({ ...prev, ...patch }));
    const vd = getVd();
    if (vd) {
      vd.setSettings(patch);
      if (patch.modelType && typeof vd.getModelStatus === 'function') {
        vd.getModelStatus(patch.modelType).then((ms) => ms && setModelStatus(ms)).catch(() => {});
      }
    }
  };

  // Hotkey capture
  useEffect(() => {
    if (!isRecordingHotkey) return;
    const onKey = (e) => {
      e.preventDefault();
      if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return;
      const parts = [];
      if (e.ctrlKey) parts.push('Control');
      if (e.altKey) parts.push('Alt');
      if (e.shiftKey) parts.push('Shift');
      const k = e.key.length === 1 ? e.key.toUpperCase() : e.key;
      parts.push(k);
      updateSetting({ hotkey: parts.join('+') });
      setIsRecordingHotkey(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isRecordingHotkey]);

  // Live Mic Test
  const toggleMicTest = async () => {
    if (isTestingMic) {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      if (micStreamRef.current) micStreamRef.current.getTracks().forEach((t) => t.stop());
      if (audioCtxRef.current) audioCtxRef.current.close().catch(() => {});
      setIsTestingMic(false);
      setTestMicLevels(Array(16).fill(4));
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: settings.deviceId && settings.deviceId !== 'default'
          ? { deviceId: { exact: settings.deviceId } }
          : true,
      });
      micStreamRef.current = stream;
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      audioCtxRef.current = ctx;
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 64;
      src.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);
      setIsTestingMic(true);

      const loop = () => {
        analyser.getByteFrequencyData(data);
        const bars = Array.from({ length: 16 }, (_, i) => Math.max(4, Math.round((data[i] / 255) * 32)));
        setTestMicLevels(bars);
        rafRef.current = requestAnimationFrame(loop);
      };
      loop();
    } catch {
      setIsTestingMic(false);
    }
  };

  // Real Analytics computed from spoken_history.json
  const analytics = useMemo(() => {
    const totalCount = history.length;
    let totalWords = 0;
    let totalSec = 0;
    let validDurationWords = 0;
    let uneditedCount = 0;

    for (const item of history) {
      const w = item.words || (item.text ? item.text.trim().split(/\s+/).filter(Boolean).length : 0);
      totalWords += w;
      if (!item.edited) uneditedCount += 1;
      const d = parseFloat(item.duration);
      if (!isNaN(d) && d > 0.2) {
        totalSec += d;
        validDurationWords += w;
      }
    }

    const savedHours = Math.max(0, (totalWords / 40 - totalWords / 150) / 60);
    const wpm = totalSec > 0 ? Math.min(240, Math.round(validDurationWords / (totalSec / 60))) : 0;
    const accuracy = totalCount > 0 ? Math.round((uneditedCount / totalCount) * 100) : 0;

    // Real 7-day activity buckets
    const days = [];
    const now = new Date();
    for (let i = 6; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const label = i === 0 ? 'Today' : d.toLocaleDateString(undefined, { weekday: 'short' });
      days.push({ key, label, words: 0, count: 0 });
    }
    const dayMap = Object.fromEntries(days.map((d) => [d.key, d]));
    for (const item of history) {
      if (!item.timestamp) continue;
      const dt = new Date(item.timestamp);
      if (isNaN(dt.getTime())) continue;
      const key = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
      if (dayMap[key]) {
        dayMap[key].words += (item.words || 0);
        dayMap[key].count += 1;
      }
    }
    const maxDayWords = Math.max(10, ...days.map((d) => d.words));

    return { totalCount, totalWords, savedHours, wpm, accuracy, days, maxDayWords };
  }, [history]);

  // Animated values from 0 -> current
  const animCount = Math.round(useCountUp(analytics.totalCount, 650, animKey));
  const animWords = Math.round(useCountUp(analytics.totalWords, 750, animKey));
  const animHours = useCountUp(analytics.savedHours, 750, animKey);
  const animAcc = Math.round(useCountUp(analytics.accuracy, 800, animKey));
  const animWpm = Math.round(useCountUp(analytics.wpm, 800, animKey));

  const ringCirc = 2 * Math.PI * 36; // ~226.19
  const accOffset = ringCirc * (1 - (barsReady ? animAcc : 0) / 100);
  const pacePct = Math.min(100, Math.round((animWpm / 200) * 100));
  const paceOffset = ringCirc * (1 - (barsReady ? pacePct : 0) / 100);

  const filteredHistory = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    if (!q) return history;
    return history.filter((h) => h.text && h.text.toLowerCase().includes(q));
  }, [history, searchQuery]);

  const handleCopy = (id, text) => {
    const vd = getVd();
    if (vd) vd.copyText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1200);
  };

  const handleSaveEdit = async (item) => {
    const trimmed = editText.trim();
    if (!trimmed) return;
    const vd = getVd();
    if (vd && typeof vd.updateHistoryItem === 'function') {
      const res = await vd.updateHistoryItem({ id: item.id, newText: trimmed, learn: true });
      if (res?.learnedRule) {
        setLearnedToast(`Learned: "${res.learnedRule.from}" → "${res.learnedRule.to}"`);
        setTimeout(() => setLearnedToast(''), 3500);
      }
    }
    setEditingId(null);
  };

  const addDictRule = () => {
    const from = dictFrom.trim();
    const to = dictTo.trim();
    if (!from || !to) return;
    const next = [{ from, to, learned: false, enabled: true }, ...(settings.customDictionary || [])];
    updateSetting({ customDictionary: next });
    setDictFrom('');
    setDictTo('');
  };

  const engineBadge = () => {
    if (appStatus.engine === 'ready') return { label: `Active (${appStatus.modelType === 'whisper-base-en' ? 'Whisper Base' : 'SenseVoice'})`, color: '#34d399', bg: 'rgba(52,211,153,0.14)' };
    if (appStatus.engine === 'loading') return { label: 'Warming Model...', color: '#fbbf24', bg: 'rgba(251,191,36,0.14)' };
    if (appStatus.engine === 'needs-model') return { label: 'Model Required', color: '#fb7185', bg: 'rgba(251,113,133,0.14)' };
    return { label: 'Idle (0% CPU until hotkey)', color: '#22d3ee', bg: 'rgba(34,211,238,0.12)' };
  };
  const badge = engineBadge();

  return (
    <div style={styles.shell}>
      {/* Sidebar */}
      <aside style={styles.sidebar}>
        <div style={styles.brand}>
          <div style={styles.brandIcon}>🎙️</div>
          <div>
            <div style={styles.brandTitle}>Voice Dictation</div>
            <div style={styles.brandSub}>Next.js Local AI</div>
          </div>
        </div>

        <nav style={styles.nav}>
          {[
            { id: 'overview', icon: '📊', label: 'Overview' },
            { id: 'settings', icon: '⚙️', label: 'Settings' },
            { id: 'history', icon: '📜', label: 'Spoken History', count: history.length },
          ].map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                style={{
                  ...styles.navBtn,
                  background: active ? 'linear-gradient(90deg, rgba(99,102,241,0.28), rgba(34,211,238,0.08))' : 'transparent',
                  borderColor: active ? 'rgba(129,140,248,0.45)' : 'transparent',
                  color: active ? '#ffffff' : '#94a3b8',
                }}
              >
                <span>{tab.icon} {tab.label}</span>
                {tab.count !== undefined && (
                  <span style={styles.navCount}>{tab.count}</span>
                )}
              </button>
            );
          })}
        </nav>

        <div style={styles.sidebarFooter}>
          <div style={{ ...styles.statusPill, color: badge.color, background: badge.bg }}>
            <span style={{ ...styles.statusDot, background: badge.color }} />
            {badge.label}
          </div>
          <button
            onClick={() => getVd()?.toggle()}
            style={styles.dictateBtn}
          >
            🎙️ Dictate ({settings.hotkey.replace(/Control/g, 'Ctrl')})
          </button>
        </div>
      </aside>

      {/* Main Area */}
      <div style={styles.mainWrap}>
        {/* Custom Frameless Titlebar */}
        <header style={styles.titlebar}>
          <div style={{ fontSize: 12, color: '#64748b', WebkitAppRegion: 'drag', flex: 1 }}>
            Voice Dictation Workspace • Local Offline Engine
          </div>
          <div style={{ display: 'flex', gap: 6, WebkitAppRegion: 'no-drag' }}>
            <button onClick={() => getVd()?.windowMinimize()} style={styles.winBtn} title="Minimize">─</button>
            <button onClick={() => getVd()?.windowMaximize()} style={styles.winBtn} title="Maximize">□</button>
            <button onClick={() => getVd()?.windowClose()} style={{ ...styles.winBtn, color: '#fda4af' }} title="Hide to Tray">✕</button>
          </div>
        </header>

        <main style={styles.content}>
          {/* ================= OVERVIEW ================= */}
          {activeTab === 'overview' && (
            <div key={`ov-${animKey}`} className="tab-animate" style={styles.stack}>
              <div style={styles.headerRow}>
                <div>
                  <h1 style={styles.h1}>Overview</h1>
                  <p style={styles.sub}>Real-time analytics from your local dictation logs</p>
                </div>
              </div>

              {/* Active Dictation Mode Switcher */}
              <div style={styles.card}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                  <div>
                    <div style={styles.cardTitle}>Active Dictation Mode</div>
                    <div style={{ fontSize: 12, color: '#94a3b8' }}>
                      {DICTATION_MODES.find((m) => m.id === (settings.dictationMode || 'auto'))?.desc}
                    </div>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {DICTATION_MODES.map((m) => {
                      const active = (settings.dictationMode || 'auto') === m.id;
                      return (
                        <button
                          key={m.id}
                          onClick={() => updateSetting({ dictationMode: m.id })}
                          style={{
                            ...styles.chipBtn,
                            background: active ? 'rgba(99,102,241,0.34)' : 'rgba(255,255,255,0.04)',
                            borderColor: active ? 'rgba(129,140,248,0.8)' : 'rgba(255,255,255,0.1)',
                            color: active ? '#fff' : '#cbd5e1',
                          }}
                        >
                          {m.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* KPI Grid */}
              <div style={styles.kpiGrid}>
                <div style={styles.card}>
                  <div style={styles.kpiLabel}>Total Transcriptions</div>
                  <div style={styles.kpiValue}>{animCount.toLocaleString()}</div>
                  <div style={styles.kpiHint}>Logged in spoken_history.json</div>
                </div>
                <div style={styles.card}>
                  <div style={styles.kpiLabel}>Words Dictated</div>
                  <div style={{ ...styles.kpiValue, color: '#22d3ee' }}>{animWords.toLocaleString()}</div>
                  <div style={styles.kpiHint}>Across all sessions</div>
                </div>
                <div style={styles.card}>
                  <div style={styles.kpiLabel}>Estimated Time Saved</div>
                  <div style={{ ...styles.kpiValue, color: '#34d399' }}>{animHours.toFixed(1)} hrs</div>
                  <div style={styles.kpiHint}>150 WPM voice vs 40 WPM typing</div>
                </div>
              </div>

              {/* Charts Row */}
              <div style={styles.twoCol}>
                {/* 7-Day Activity Bar Chart */}
                <div style={styles.card}>
                  <div style={styles.cardTitle}>7-Day Dictation Activity (Words)</div>
                  <div style={styles.barChartWrap}>
                    {analytics.days.map((d) => {
                      const pct = analytics.maxDayWords > 0 ? Math.round((d.words / analytics.maxDayWords) * 100) : 0;
                      const heightPx = barsReady ? Math.max(d.words > 0 ? 10 : 4, Math.round((pct / 100) * 116)) : 0;
                      return (
                        <div key={d.key} style={styles.barCol} title={`${d.label}: ${d.words} words (${d.count} sessions)`}>
                          <div style={{ fontSize: 10, color: '#94a3b8', marginBottom: 4 }}>{d.words > 0 ? d.words : ''}</div>
                          <div style={styles.barTrack}>
                            <div
                              style={{
                                ...styles.barFill,
                                height: `${heightPx}px`,
                                opacity: d.words > 0 ? 1 : 0.28,
                              }}
                            />
                          </div>
                          <span style={styles.barLabel}>{d.label}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Animated Progress Rings */}
                <div style={styles.card}>
                  <div style={styles.cardTitle}>Speaking Fluency &amp; Pace</div>
                  <div style={styles.ringsRow}>
                    <div style={styles.ringBox}>
                      <div style={styles.ringSvgWrap}>
                        <svg width="88" height="88" viewBox="0 0 82 82">
                          <defs>
                            <linearGradient id="gAcc" x1="0%" y1="0%" x2="100%" y2="100%">
                              <stop offset="0%" stopColor="#22d3ee" />
                              <stop offset="100%" stopColor="#6366f1" />
                            </linearGradient>
                          </defs>
                          <circle cx="41" cy="41" r="36" fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth="7" />
                          <circle
                            cx="41"
                            cy="41"
                            r="36"
                            fill="none"
                            stroke="url(#gAcc)"
                            strokeWidth="7"
                            strokeLinecap="round"
                            strokeDasharray={ringCirc}
                            strokeDashoffset={accOffset}
                            transform="rotate(-90 41 41)"
                            style={{ transition: 'stroke-dashoffset 0.8s cubic-bezier(0.22,1,0.36,1)' }}
                          />
                        </svg>
                        <div style={styles.ringVal}>{animAcc}%</div>
                      </div>
                      <span style={styles.ringCap}>Unedited Accuracy</span>
                    </div>

                    <div style={styles.ringBox}>
                      <div style={styles.ringSvgWrap}>
                        <svg width="88" height="88" viewBox="0 0 82 82">
                          <defs>
                            <linearGradient id="gPace" x1="0%" y1="0%" x2="100%" y2="100%">
                              <stop offset="0%" stopColor="#6366f1" />
                              <stop offset="100%" stopColor="#a855f7" />
                            </linearGradient>
                          </defs>
                          <circle cx="41" cy="41" r="36" fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth="7" />
                          <circle
                            cx="41"
                            cy="41"
                            r="36"
                            fill="none"
                            stroke="url(#gPace)"
                            strokeWidth="7"
                            strokeLinecap="round"
                            strokeDasharray={ringCirc}
                            strokeDashoffset={paceOffset}
                            transform="rotate(-90 41 41)"
                            style={{ transition: 'stroke-dashoffset 0.8s cubic-bezier(0.22,1,0.36,1)' }}
                          />
                        </svg>
                        <div style={styles.ringVal}>
                          <span>{animWpm}</span>
                          <span style={{ fontSize: 8, display: 'block', color: '#94a3b8' }}>WPM</span>
                        </div>
                      </div>
                      <span style={styles.ringCap}>Avg Speaking Pace</span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Recent Transcriptions */}
              <div style={styles.card}>
                <div style={styles.cardTitle}>Recent Transcriptions</div>
                {history.length === 0 ? (
                  <div style={styles.empty}>No transcriptions yet. Press {settings.hotkey} to start dictating.</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {history.slice(0, 6).map((item) => (
                      <div
                        key={item.id}
                        onClick={() => handleCopy(item.id, item.text)}
                        style={styles.recentRow}
                        title="Click to copy"
                      >
                        <div style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 13 }}>
                          {item.text}
                        </div>
                        <span style={{ fontSize: 11, color: copiedId === item.id ? '#34d399' : '#64748b', flexShrink: 0 }}>
                          {copiedId === item.id ? '✓ Copied!' : `${item.words || 0}w • ${item.timeFormatted || 'Recent'}`}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ================= SETTINGS ================= */}
          {activeTab === 'settings' && (
            <div className="tab-animate" style={styles.stack}>
              <div style={styles.headerRow}>
                <div>
                  <h1 style={styles.h1}>Settings</h1>
                  <p style={styles.sub}>Configure hotkeys, soft-voice boost, dictation modes, and AI model</p>
                </div>
              </div>

              <div style={styles.twoCol}>
                {/* Input & Recognition */}
                <div style={styles.card}>
                  <div style={styles.eyebrow}>Input &amp; Recognition</div>

                  <div style={styles.formGroup}>
                    <label style={styles.label}>Global Hotkey (Click to record)</label>
                    <button
                      onClick={() => setIsRecordingHotkey(true)}
                      style={{
                        ...styles.input,
                        textAlign: 'left',
                        borderColor: isRecordingHotkey ? '#22d3ee' : 'rgba(255,255,255,0.12)',
                      }}
                    >
                      {isRecordingHotkey ? 'Press any key combination...' : settings.hotkey}
                    </button>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
                      {['F8', 'F9', 'Control+Shift+V', 'Alt+V', 'Control+Alt+V'].map((k) => (
                        <button
                          key={k}
                          onClick={() => updateSetting({ hotkey: k })}
                          style={{
                            ...styles.chipBtn,
                            background: settings.hotkey === k ? 'rgba(99,102,241,0.32)' : 'rgba(255,255,255,0.04)',
                          }}
                        >
                          {k.replace(/Control/g, 'Ctrl')}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div style={styles.formGroup}>
                    <label style={styles.label}>Microphone Device</label>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <select
                        value={settings.deviceId || 'default'}
                        onChange={(e) => updateSetting({ deviceId: e.target.value })}
                        style={{ ...styles.input, flex: 1 }}
                      >
                        <option value="default">Default System Microphone</option>
                        {devices.map((d, i) => (
                          <option key={d.deviceId || i} value={d.deviceId}>{d.label || `Microphone ${i + 1}`}</option>
                        ))}
                      </select>
                      <button onClick={toggleMicTest} style={styles.secondaryBtn}>
                        {isTestingMic ? 'Stop' : 'Test Mic'}
                      </button>
                    </div>
                    {isTestingMic && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 3, height: 34, marginTop: 8 }}>
                        {testMicLevels.map((h, i) => (
                          <div key={i} style={{ width: 4, height: h, borderRadius: 2, background: '#22d3ee', transition: 'height 0.06s' }} />
                        ))}
                      </div>
                    )}
                  </div>

                  <div style={styles.formGroup}>
                    <label style={styles.label}>Dictation Formatting Mode</label>
                    <select
                      value={settings.dictationMode || 'auto'}
                      onChange={(e) => updateSetting({ dictationMode: e.target.value })}
                      style={styles.input}
                    >
                      {DICTATION_MODES.map((m) => (
                        <option key={m.id} value={m.id}>{m.label} — {m.desc}</option>
                      ))}
                    </select>
                  </div>

                  <div style={styles.formGroup}>
                    <label style={styles.label}>Soft-Voice Boost (Low-Volume Sounds)</label>
                    <select
                      value={settings.voiceBoost || 'auto'}
                      onChange={(e) => updateSetting({ voiceBoost: e.target.value })}
                      style={styles.input}
                    >
                      <option value="auto">Auto Normalize (Recommended)</option>
                      <option value="high">High Boost (For Quiet / Soft Voice)</option>
                      <option value="off">Off (Raw Mic Signal)</option>
                    </select>
                  </div>

                  <div style={{ ...styles.formGroup, marginBottom: 0 }}>
                    <label style={styles.label}>Recognition Language</label>
                    <select
                      value={settings.language || 'en'}
                      onChange={(e) => updateSetting({ language: e.target.value })}
                      style={styles.input}
                    >
                      <option value="en">English</option>
                      <option value="auto">Auto-detect</option>
                      <option value="zh">Chinese (Mandarin)</option>
                      <option value="es">Spanish</option>
                      <option value="fr">French</option>
                      <option value="de">German</option>
                      <option value="ja">Japanese</option>
                    </select>
                  </div>
                </div>

                {/* Behavior & Resource Idle */}
                <div style={styles.card}>
                  <div style={styles.eyebrow}>Behavior &amp; Resource Control</div>
                  {[
                    { key: 'autoPaste', label: 'Auto-paste into active field' },
                    { key: 'autoCopy', label: 'Copy transcription to clipboard' },
                    { key: 'showPill', label: 'Show floating pill above taskbar' },
                    { key: 'smartFormat', label: 'Smart math, dots & formatting' },
                    { key: 'idleMode', label: 'Stay idle until hotkey pressed (0% CPU/RAM idle)' },
                    { key: 'autoStart', label: 'Launch minimized on Windows startup' },
                  ].map((item) => (
                    <label key={item.key} style={styles.switchRow}>
                      <span style={{ fontSize: 13, color: '#e2e8f0' }}>{item.label}</span>
                      <input
                        type="checkbox"
                        checked={settings[item.key] !== false}
                        onChange={(e) => updateSetting({ [item.key]: e.target.checked })}
                        style={{ width: 17, height: 17, accentColor: '#6366f1', cursor: 'pointer' }}
                      />
                    </label>
                  ))}
                </div>
              </div>

              {/* AI Model Card */}
              <div style={styles.card}>
                <div style={styles.eyebrow}>AI Speech Recognition Model (Local &amp; Lightweight)</div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
                  <div style={{ flex: 1, minWidth: 240 }}>
                    <select
                      value={settings.modelType || 'sensevoice'}
                      onChange={(e) => updateSetting({ modelType: e.target.value })}
                      style={styles.input}
                    >
                      <option value="sensevoice">SenseVoice Small (Int8 • ~228 MB • Multilingual + Fast)</option>
                      <option value="whisper-base-en">Whisper Base.en (Int8 • ~107 MB • Higher English Accuracy)</option>
                    </select>
                    <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 6 }}>
                      Status: {modelStatus.ready ? `✅ Ready on disk (${modelStatus.sizeMB} MB)` : '⬇️ Not downloaded yet'}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    {!modelStatus.ready && (
                      <button
                        onClick={() => getVd()?.startModelDownload(settings.modelType || 'sensevoice')}
                        style={styles.primaryBtn}
                      >
                        Download Model
                      </button>
                    )}
                    {dlProgress?.status === 'downloading' && (
                      <button onClick={() => getVd()?.cancelModelDownload()} style={styles.secondaryBtn}>
                        Cancel ({dlProgress.percent || 0}%)
                      </button>
                    )}
                  </div>
                </div>
                {dlProgress?.status === 'downloading' && (
                  <div style={{ marginTop: 10 }}>
                    <div style={{ height: 6, borderRadius: 4, background: 'rgba(255,255,255,0.08)', overflow: 'hidden' }}>
                      <div style={{ width: `${dlProgress.percent || 0}%`, height: '100%', background: 'linear-gradient(90deg, #6366f1, #22d3ee)' }} />
                    </div>
                    <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 4 }}>
                      Downloading {dlProgress.file} — {dlProgress.percent || 0}% ({dlProgress.speed || ''})
                    </div>
                  </div>
                )}
              </div>

              {/* Self-Learning Dictionary */}
              <div style={styles.card}>
                <div style={styles.eyebrow}>Self-Learning Dictionary &amp; Auto-Corrections</div>
                <div style={{ fontSize: 12, color: '#94a3b8', marginBottom: 10 }}>
                  Add custom replacements or edit any transcript in Spoken History — corrections are learned automatically.
                </div>
                <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
                  <input
                    value={dictFrom}
                    onChange={(e) => setDictFrom(e.target.value)}
                    placeholder="Heard as (e.g. dot P file)"
                    style={{ ...styles.input, flex: 1, minWidth: 160 }}
                  />
                  <input
                    value={dictTo}
                    onChange={(e) => setDictTo(e.target.value)}
                    placeholder="Replace with (e.g. .pdf)"
                    style={{ ...styles.input, flex: 1, minWidth: 160 }}
                  />
                  <button onClick={addDictRule} style={styles.primaryBtn}>+ Add Rule</button>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 170, overflowY: 'auto' }}>
                  {(settings.customDictionary || []).length === 0 ? (
                    <div style={{ fontSize: 12, color: '#64748b' }}>No custom or learned rules yet.</div>
                  ) : (
                    (settings.customDictionary || []).map((rule, idx) => (
                      <div key={idx} style={styles.dictRow}>
                        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                          <span style={{ color: '#fb7185', textDecoration: 'line-through' }}>{rule.from}</span>
                          <span style={{ color: '#64748b' }}>→</span>
                          <span style={{ color: '#34d399', fontWeight: 600 }}>{rule.to}</span>
                          {rule.learned && <span style={styles.learnedBadge}>Learned</span>}
                        </div>
                        <button
                          onClick={() => updateSetting({ customDictionary: (settings.customDictionary || []).filter((_, i) => i !== idx) })}
                          style={styles.delBtn}
                        >
                          Remove
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}

          {/* ================= HISTORY ================= */}
          {activeTab === 'history' && (
            <div className="tab-animate" style={styles.stack}>
              <div style={styles.headerRow}>
                <div>
                  <h1 style={styles.h1}>Spoken History</h1>
                  <p style={styles.sub}>{history.length} saved transcriptions</p>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button onClick={() => getVd()?.exportHistory()} style={styles.secondaryBtn}>Export JSON</button>
                  <button onClick={() => getVd()?.importHistory()} style={styles.secondaryBtn}>Import</button>
                  <button onClick={() => getVd()?.openHistoryFile()} style={styles.secondaryBtn}>Open File</button>
                  <button
                    onClick={() => { if (confirm('Clear all spoken history?')) getVd()?.clearHistory(); }}
                    style={{ ...styles.secondaryBtn, color: '#fda4af', borderColor: 'rgba(251,113,133,0.3)' }}
                  >
                    Clear All
                  </button>
                </div>
              </div>

              {learnedToast && (
                <div style={styles.toast}>✨ {learnedToast}</div>
              )}

              <input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search spoken history..."
                style={styles.input}
              />

              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {filteredHistory.length === 0 ? (
                  <div style={styles.empty}>No matching transcriptions found.</div>
                ) : (
                  filteredHistory.map((item) => (
                    <div key={item.id} style={styles.card}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ display: 'flex', gap: 8, fontSize: 11, color: '#94a3b8', marginBottom: 6, flexWrap: 'wrap' }}>
                            <span>{item.dateFormatted ? `${item.dateFormatted}, ` : ''}{item.timeFormatted}</span>
                            <span style={styles.metaChip}>{item.words || 0} words</span>
                            <span style={styles.metaChip}>{item.duration || '0s'}</span>
                            {item.mode && item.mode !== 'auto' && <span style={{ ...styles.metaChip, color: '#a5b4fc' }}>{item.mode}</span>}
                          </div>
                          {editingId === item.id ? (
                            <div>
                              <textarea
                                value={editText}
                                onChange={(e) => setEditText(e.target.value)}
                                style={{ ...styles.input, minHeight: 74, resize: 'vertical' }}
                              />
                              <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                                <button onClick={() => handleSaveEdit(item)} style={styles.primaryBtn}>✓ Save &amp; Learn</button>
                                <button onClick={() => setEditingId(null)} style={styles.secondaryBtn}>Cancel</button>
                              </div>
                            </div>
                          ) : (
                            <div style={{ fontSize: 13.5, lineHeight: 1.55, color: '#f1f5f9', whiteSpace: 'pre-wrap' }}>
                              {item.text}
                            </div>
                          )}
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flexShrink: 0 }}>
                          <button
                            onClick={() => { setEditingId(item.id); setEditText(item.text); }}
                            style={styles.secondaryBtn}
                          >
                            ✏️ Edit &amp; Learn
                          </button>
                          <button onClick={() => handleCopy(item.id, item.text)} style={styles.secondaryBtn}>
                            {copiedId === item.id ? '✓ Copied!' : '📋 Copy'}
                          </button>
                          <button
                            onClick={() => getVd()?.deleteHistoryItem(item.id)}
                            style={styles.delBtn}
                          >
                            🗑️ Delete
                          </button>
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}

const styles = {
  shell: { display: 'flex', width: '100vw', height: '100vh', overflow: 'hidden' },
  sidebar: {
    width: 224,
    background: 'rgba(10, 15, 29, 0.92)',
    borderRight: '1px solid rgba(255,255,255,0.08)',
    display: 'flex',
    flexDirection: 'column',
    padding: 16,
    gap: 16,
  },
  brand: { display: 'flex', alignItems: 'center', gap: 10, paddingBottom: 8 },
  brandIcon: {
    width: 34, height: 34, borderRadius: 10,
    background: 'linear-gradient(135deg, #6366f1, #22d3ee)',
    display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 17,
  },
  brandTitle: { fontSize: 14, fontWeight: 700, color: '#f8fafc' },
  brandSub: { fontSize: 11, color: '#64748b' },
  nav: { display: 'flex', flexDirection: 'column', gap: 6, flex: 1 },
  navBtn: {
    display: 'flex', justifyContent: 'space-between', alignItems: 'center',
    padding: '10px 12px', borderRadius: 10, border: '1px solid transparent',
    fontSize: 13, fontWeight: 500, textAlign: 'left',
  },
  navCount: {
    fontSize: 11, padding: '2px 7px', borderRadius: 999,
    background: 'rgba(255,255,255,0.08)', color: '#cbd5e1',
  },
  sidebarFooter: { display: 'flex', flexDirection: 'column', gap: 8 },
  statusPill: {
    display: 'flex', alignItems: 'center', gap: 7, fontSize: 11, fontWeight: 600,
    padding: '7px 10px', borderRadius: 8,
  },
  statusDot: { width: 7, height: 7, borderRadius: 999, animation: 'pulseDot 2s infinite' },
  dictateBtn: {
    padding: '10px 12px', borderRadius: 10, border: 'none',
    background: 'linear-gradient(90deg, #6366f1, #4f46e5)',
    color: '#fff', fontSize: 12.5, fontWeight: 600,
  },
  mainWrap: { flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0 },
  titlebar: {
    height: 36, display: 'flex', alignItems: 'center', padding: '0 14px',
    borderBottom: '1px solid rgba(255,255,255,0.06)',
    background: 'rgba(8, 12, 24, 0.7)',
  },
  winBtn: {
    width: 26, height: 22, borderRadius: 6, border: '1px solid rgba(255,255,255,0.08)',
    background: 'rgba(255,255,255,0.04)', color: '#cbd5e1', fontSize: 11,
  },
  content: { flex: 1, overflowY: 'auto', padding: 22 },
  stack: { display: 'flex', flexDirection: 'column', gap: 16, maxWidth: 1040, margin: '0 auto' },
  headerRow: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 },
  h1: { fontSize: 22, fontWeight: 700, color: '#f8fafc' },
  sub: { fontSize: 12.5, color: '#94a3b8', marginTop: 2 },
  card: {
    background: 'rgba(13, 19, 36, 0.78)',
    border: '1px solid rgba(255,255,255,0.08)',
    borderRadius: 14, padding: 16,
    backdropFilter: 'blur(12px)',
  },
  cardTitle: { fontSize: 13.5, fontWeight: 600, color: '#f1f5f9', marginBottom: 10 },
  eyebrow: { fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', color: '#818cf8', marginBottom: 12 },
  kpiGrid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 14 },
  kpiLabel: { fontSize: 12, color: '#94a3b8' },
  kpiValue: { fontSize: 28, fontWeight: 800, color: '#f8fafc', margin: '4px 0' },
  kpiHint: { fontSize: 11, color: '#64748b' },
  twoCol: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 14 },
  barChartWrap: { display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: 10, height: 164, paddingTop: 12 },
  barCol: { flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', height: '100%', justifyContent: 'flex-end' },
  barTrack: { width: '100%', maxWidth: 34, height: 118, display: 'flex', alignItems: 'flex-end', justifyContent: 'center', background: 'rgba(255,255,255,0.03)', borderRadius: 8, padding: 3 },
  barFill: {
    width: '100%', borderRadius: 6,
    background: 'linear-gradient(180deg, #22d3ee, #6366f1)',
    transition: 'height 0.75s cubic-bezier(0.22, 1, 0.36, 1)',
  },
  barLabel: { fontSize: 11, color: '#94a3b8', marginTop: 6 },
  ringsRow: { display: 'flex', justifyContent: 'space-around', alignItems: 'center', padding: '14px 0' },
  ringBox: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 },
  ringSvgWrap: { position: 'relative', width: 88, height: 88, display: 'flex', alignItems: 'center', justifyContent: 'center' },
  ringVal: { position: 'absolute', fontSize: 16, fontWeight: 700, color: '#f8fafc', textAlign: 'center' },
  ringCap: { fontSize: 12, color: '#94a3b8' },
  recentRow: {
    display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12,
    padding: '9px 12px', borderRadius: 8, background: 'rgba(255,255,255,0.03)',
    border: '1px solid rgba(255,255,255,0.05)', cursor: 'pointer',
  },
  chipBtn: {
    padding: '6px 11px', borderRadius: 8, border: '1px solid rgba(255,255,255,0.1)',
    fontSize: 12, fontWeight: 500, color: '#cbd5e1',
  },
  formGroup: { marginBottom: 14 },
  label: { display: 'block', fontSize: 12, color: '#94a3b8', marginBottom: 6 },
  input: {
    width: '100%', padding: '9px 12px', borderRadius: 8,
    background: 'rgba(6, 9, 19, 0.8)', border: '1px solid rgba(255,255,255,0.12)',
    color: '#f8fafc', fontSize: 13, outline: 'none',
  },
  switchRow: {
    display: 'flex', justifyContent: 'space-between', alignItems: 'center',
    padding: '9px 0', borderBottom: '1px solid rgba(255,255,255,0.05)', cursor: 'pointer',
  },
  primaryBtn: {
    padding: '8px 14px', borderRadius: 8, border: 'none',
    background: 'linear-gradient(90deg, #6366f1, #4f46e5)', color: '#fff', fontSize: 12.5, fontWeight: 600,
  },
  secondaryBtn: {
    padding: '7px 12px', borderRadius: 8, border: '1px solid rgba(255,255,255,0.12)',
    background: 'rgba(255,255,255,0.05)', color: '#e2e8f0', fontSize: 12, fontWeight: 500,
  },
  delBtn: {
    padding: '6px 10px', borderRadius: 8, border: '1px solid rgba(251,113,133,0.28)',
    background: 'rgba(251,113,133,0.1)', color: '#fda4af', fontSize: 11.5,
  },
  dictRow: {
    display: 'flex', justifyContent: 'space-between', alignItems: 'center',
    padding: '7px 10px', borderRadius: 8, background: 'rgba(6,9,19,0.6)',
    border: '1px solid rgba(255,255,255,0.06)', fontSize: 12.5,
  },
  learnedBadge: { fontSize: 10, padding: '2px 6px', borderRadius: 999, background: 'rgba(99,102,241,0.25)', color: '#a5b4fc' },
  metaChip: { padding: '2px 7px', borderRadius: 999, background: 'rgba(255,255,255,0.06)' },
  toast: { padding: '10px 14px', borderRadius: 10, background: 'rgba(52,211,153,0.14)', border: '1px solid rgba(52,211,153,0.35)', color: '#34d399', fontSize: 13 },
  empty: { padding: 24, textAlign: 'center', color: '#64748b', fontSize: 13 },
};

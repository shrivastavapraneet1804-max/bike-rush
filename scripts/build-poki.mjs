import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const SRC_HTML = path.join(ROOT, 'bike_rush.html');
const DIST_DIR = path.join(ROOT, 'dist-poki');
const DIST_HTML = path.join(DIST_DIR, 'index.html');
const ZIP_PATH = path.join(ROOT, 'bike-rush-poki.zip');

function replaceExact(source, target, replacement, label) {
  if (!source.includes(target)) {
    throw new Error(`[build-poki] Could not find anchor for: ${label}`);
  }
  return source.replace(target, replacement);
}

const crcTable = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function createZip(files, outZipPath) {
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  for (const file of files) {
    const raw = fs.readFileSync(file.fullPath);
    const compressed = zlib.deflateRawSync(raw, { level: 9 });
    const nameBuf = Buffer.from(file.relPath, 'utf8');
    const crc = crc32(raw);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localChunks.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralChunks.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralSize = centralChunks.reduce((acc, b) => acc + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  fs.writeFileSync(outZipPath, Buffer.concat([...localChunks, ...centralChunks, eocd]));
}

let html = fs.readFileSync(SRC_HTML, 'utf8');

// 1. Add Poki SDK v2 script in <head>
html = replaceExact(
  html,
  '<title>CHROMA RUSH — Solar Horizon Motorcycle Arcade</title>\n<style>',
  '<title>CHROMA RUSH — Solar Horizon Motorcycle Arcade</title>\n<script src="https://game-cdn.poki.com/scripts/v2/poki-sdk.js"></script>\n<style>',
  'Poki SDK script tag'
);

// 2. Add AudioEngine.platformMuted & suspend/resume support
html = replaceExact(
  html,
  `    enabled: true,
    unlocked: false,
    init() {
      if (this.unlocked) return;`,
  `    enabled: true,
    platformMuted: false,
    unlocked: false,
    setPlatformMuted(muted) {
      this.platformMuted = Boolean(muted);
      if (!this.ctx) return;
      if (this.platformMuted && this.ctx.state === 'running') {
        this.ctx.suspend().catch(() => {});
      } else if (!this.platformMuted && this.enabled && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
    },
    init() {
      if (this.unlocked || this.platformMuted) return;`,
  'AudioEngine platformMuted'
);

html = replaceExact(
  html,
  'const vol = (active && this.enabled) ? (boosting ? 0.085 : 0.048) : 0.0;',
  'const vol = (active && this.enabled && !this.platformMuted) ? (boosting ? 0.085 : 0.048) : 0.0;',
  'AudioEngine updateEngine mute check'
);

html = replaceExact(
  html,
  '    tone(freq, dur, type = \'sine\', vol = 0.12, slideTo = null) {\n      if (!this.enabled || !this.ctx) return;',
  '    tone(freq, dur, type = \'sine\', vol = 0.12, slideTo = null) {\n      if (!this.enabled || this.platformMuted || !this.ctx) return;',
  'AudioEngine tone mute check'
);

// 3. Add Game.platformPaused & step pause check + Poki lifecycle hooks
html = replaceExact(
  html,
  "    state: 'menu', // menu | garage | playing | paused | gameover",
  `    state: 'menu', // menu | garage | playing | paused | gameover
    platformPaused: false,
    setPlatformPaused(paused) {
      this.platformPaused = Boolean(paused);
      if (!this.platformPaused) {
        this.lastTime = performance.now();
      } else {
        AudioEngine.updateEngine(false, 0, false, 0);
      }
    },`,
  'Game platformPaused'
);

html = replaceExact(
  html,
  `      this.state = 'playing';
      UI.showScreen(null);
      UI.setHUD(true);
      UI.showRegionBanner(REGIONS[this.currentRegionIdx].name, this.mode === 'daily' ? \`DAILY SEED \${getTodayString()}\` : 'ENTERING REGION');
      AudioEngine.region();`,
  `      this.state = 'playing';
      pokiGameplayStart();
      UI.showScreen(null);
      UI.setHUD(true);
      UI.showRegionBanner(REGIONS[this.currentRegionIdx].name, this.mode === 'daily' ? \`DAILY SEED \${getTodayString()}\` : 'ENTERING REGION');
      AudioEngine.region();`,
  'Game startRun gameplayStart'
);

html = replaceExact(
  html,
  `    endRun(reason) {
      if (this.state !== 'playing') return;
      this.state = 'gameover';`,
  `    endRun(reason) {
      if (this.state !== 'playing') return;
      this.state = 'gameover';
      pokiGameplayStop();`,
  'Game endRun gameplayStop'
);

html = replaceExact(
  html,
  `    step(now) {
      requestAnimationFrame(t => this.step(t));
      const dt = Math.min(0.05, (now - (this.lastTime || now)) / 1000);`,
  `    step(now) {
      requestAnimationFrame(t => this.step(t));
      if (this.platformPaused) {
        this.lastTime = now;
        return;
      }
      const dt = Math.min(0.05, (now - (this.lastTime || now)) / 1000);`,
  'Game step pause check'
);

// 4. Wire pause, quit, restart, commercialBreak, and prevent arrow/space scrolling
html = replaceExact(
  html,
  `      document.getElementById('btn-restart-pause').addEventListener('click', () => Game.startRun(Game.mode));
      document.getElementById('btn-quit-menu').addEventListener('click', () => {
        Game.state = 'menu';
        this.setHUD(false);
        this.showScreen('menu-screen');
      });
      document.getElementById('btn-restart-go').addEventListener('click', () => Game.startRun(Game.mode));`,
  `      document.getElementById('btn-restart-pause').addEventListener('click', async () => {
        pokiGameplayStop();
        await pokiCommercialBreak();
        Game.startRun(Game.mode);
      });
      document.getElementById('btn-quit-menu').addEventListener('click', () => {
        pokiGameplayStop();
        Game.state = 'menu';
        this.setHUD(false);
        this.showScreen('menu-screen');
      });
      document.getElementById('btn-restart-go').addEventListener('click', async () => {
        await pokiCommercialBreak();
        Game.startRun(Game.mode);
      });`,
  'UI pause/restart/quit Poki hooks'
);

html = replaceExact(
  html,
  `      window.addEventListener('keydown', (e) => {
        if (e.code === 'ArrowLeft' || e.code === 'KeyA') Game.keys.left = true;
        if (e.code === 'ArrowRight' || e.code === 'KeyD') Game.keys.right = true;
        if (e.code === 'Space' || e.code === 'ShiftLeft' || e.code === 'ShiftRight' || e.code === 'ArrowUp' || e.code === 'KeyW') {
          if (Game.state === 'playing') { e.preventDefault(); Game.triggerBoost(); }
        }
        if (e.code === 'KeyP' || e.code === 'Escape') {
          if (Game.state === 'playing' || Game.state === 'paused') this.togglePause();
        }
        if ((e.code === 'KeyR' || e.code === 'Enter') && Game.state === 'gameover') {
          Game.startRun(Game.mode);
        }
      });`,
  `      window.addEventListener('keydown', (e) => {
        if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) {
          e.preventDefault();
        }
        if (e.code === 'ArrowLeft' || e.code === 'KeyA') Game.keys.left = true;
        if (e.code === 'ArrowRight' || e.code === 'KeyD') Game.keys.right = true;
        if (e.code === 'Space' || e.code === 'ShiftLeft' || e.code === 'ShiftRight' || e.code === 'ArrowUp' || e.code === 'KeyW') {
          if (Game.state === 'playing') Game.triggerBoost();
        }
        if (e.code === 'KeyP' || e.code === 'Escape') {
          if (Game.state === 'playing' || Game.state === 'paused') this.togglePause();
        }
        if ((e.code === 'KeyR' || e.code === 'Enter') && Game.state === 'gameover') {
          pokiCommercialBreak().then(() => Game.startRun(Game.mode));
        }
      });`,
  'UI keydown Poki & scroll prevention'
);

html = replaceExact(
  html,
  `    togglePause() {
      if (Game.state === 'playing') {
        Game.state = 'paused';
        document.getElementById('pause-mode-pill').textContent = Game.mode.toUpperCase();
        this.showScreen('pause-screen');
      } else if (Game.state === 'paused') {
        Game.state = 'playing';
        this.showScreen(null);
      }
    },`,
  `    togglePause() {
      if (Game.state === 'playing') {
        Game.state = 'paused';
        pokiGameplayStop();
        document.getElementById('pause-mode-pill').textContent = Game.mode.toUpperCase();
        this.showScreen('pause-screen');
      } else if (Game.state === 'paused') {
        Game.state = 'playing';
        pokiGameplayStart();
        this.showScreen(null);
      }
    },`,
  'UI togglePause Poki hooks'
);

// 5. Add PokiSDK bootstrap & lifecycle helpers
html = replaceExact(
  html,
  `  /* =========================================================================
     13. BOOTSTRAP
     ========================================================================= */
  window.addEventListener('load', () => {
    SaveSystem.load();
    AudioEngine.enabled = SaveSystem.data.settings.sound;
    Game.currentRegionIdx = SaveSystem.data.selectedRegion || 0;
    Game.prevRegionIdx = Game.currentRegionIdx;

    const ok = Renderer.init(document.getElementById('gl-canvas'));
    FX.init(document.getElementById('fx-canvas'));
    UI.init();
    World.reset(null);

    if (!ok) {
      UI.toast('WEBGL UNAVAILABLE', 'Enable hardware acceleration to render 3D graphics.');
    }
    requestAnimationFrame(t => Game.step(t));
  });`,
  `  /* =========================================================================
     13. POKI SDK & BOOTSTRAP
     ========================================================================= */
  let pokiReady = false;
  let pokiGameplayActive = false;
  let pokiAdRunning = false;

  function pokiGameplayStart() {
    if (!pokiReady || pokiGameplayActive || !window.PokiSDK?.gameplayStart) return;
    pokiGameplayActive = true;
    try { window.PokiSDK.gameplayStart(); } catch (_) {}
  }

  function pokiGameplayStop() {
    if (!pokiReady || !pokiGameplayActive || !window.PokiSDK?.gameplayStop) return;
    pokiGameplayActive = false;
    try { window.PokiSDK.gameplayStop(); } catch (_) {}
  }

  async function pokiCommercialBreak() {
    if (!pokiReady || pokiAdRunning || !window.PokiSDK?.commercialBreak) return;
    pokiAdRunning = true;
    Game.setPlatformPaused(true);
    AudioEngine.setPlatformMuted(true);
    try {
      await window.PokiSDK.commercialBreak();
    } catch (_) {}
    AudioEngine.setPlatformMuted(false);
    Game.setPlatformPaused(false);
    pokiAdRunning = false;
  }

  async function initPokiSDK() {
    if (typeof window.PokiSDK === 'undefined' || !window.PokiSDK?.init) return;
    try {
      await Promise.race([
        window.PokiSDK.init(),
        new Promise((resolve) => setTimeout(resolve, 4000))
      ]);
      pokiReady = true;
    } catch (_) {
      pokiReady = false;
    }
  }

  window.addEventListener('load', async () => {
    await initPokiSDK();
    SaveSystem.load();
    AudioEngine.enabled = SaveSystem.data.settings.sound;
    Game.currentRegionIdx = SaveSystem.data.selectedRegion || 0;
    Game.prevRegionIdx = Game.currentRegionIdx;

    const ok = Renderer.init(document.getElementById('gl-canvas'));
    FX.init(document.getElementById('fx-canvas'));
    UI.init();
    World.reset(null);

    if (!ok) {
      UI.toast('WEBGL UNAVAILABLE', 'Enable hardware acceleration to render 3D graphics.');
    }
    requestAnimationFrame(t => {
      Game.step(t);
      if (pokiReady && window.PokiSDK?.gameLoadingFinished) {
        try { window.PokiSDK.gameLoadingFinished(); } catch (_) {}
      }
    });
  });`,
  'PokiSDK bootstrap'
);

fs.rmSync(DIST_DIR, { recursive: true, force: true });
fs.mkdirSync(DIST_DIR, { recursive: true });
fs.writeFileSync(DIST_HTML, html, 'utf8');

createZip([{ fullPath: DIST_HTML, relPath: 'index.html' }], ZIP_PATH);
const sizeKb = (fs.statSync(ZIP_PATH).size / 1024).toFixed(1);
console.log(`[build-poki] Built Poki package into ${ZIP_PATH} (${sizeKb} KB)`);

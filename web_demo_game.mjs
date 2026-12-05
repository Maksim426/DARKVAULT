// DarkVault — Playable Monochrome Noir Web Demo (HTML5 Canvas 2D + WebAudio)
// Self-contained browser demo matching the real game's floor-only shadows, hooded NPC dialogue,
// corner music terminal, Eclipse Nova resonance, and boss intro cutscene.

const LOGICAL_W = 960;
const LOGICAL_H = 540;
const ARENA = { x: 88, y: 66, w: 784, h: 408 };

const DEMO_TRACKS = [
  { name: "Tape 01 · Lantern Hum", notes: [110, 130.8, 164.8, 146.8, 110, 98, 130.8, 146.8], tempo: 340 },
  { name: "Tape 02 · Ash Cathedral", notes: [146.8, 174.6, 220, 196, 164.8, 174.6, 146.8, 130.8], tempo: 300 },
  { name: "Tape 03 · Clockwork Crypt", notes: [164.8, 196, 246.9, 220, 196, 164.8, 146.8, 164.8], tempo: 240 },
  { name: "Tape 04 · Eclipse Pulse", notes: [98, 116.5, 146.8, 130.8, 98, 146.8, 174.6, 146.8], tempo: 270 },
];

export function mountDarkVaultDemo(canvas, options = {}) {
  if (!canvas || !canvas.getContext) return () => {};
  const ctx = canvas.getContext("2d");
  canvas.width = LOGICAL_W;
  canvas.height = LOGICAL_H;

  const statusEl = options.statusEl || null;
  let rafId = 0;
  let running = true;
  let lastTs = performance.now();
  let timeAcc = 0;

  // WebAudio synth (lazy-unlocked on first user gesture)
  let audioCtx = null;
  let audioMuted = false;
  let nextNoteAt = 0;
  let noteStep = 0;

  function unlockAudio() {
    if (audioMuted) return;
    try {
      if (!audioCtx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC) audioCtx = new AC();
      }
      if (audioCtx && audioCtx.state === "suspended") audioCtx.resume();
    } catch (_) {}
  }

  function playTone(freq, dur = 0.08, vol = 0.05, type = "triangle") {
    if (audioMuted || !audioCtx || audioCtx.state !== "running") return;
    try {
      const now = audioCtx.currentTime;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(vol, now + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(now);
      osc.stop(now + dur + 0.02);
    } catch (_) {}
  }

  // Input state
  const keys = new Set();
  const mouse = { x: LOGICAL_W / 2, y: LOGICAL_H / 2, down: false };
  const touchState = { mx: 0, my: 0, ax: 0, ay: 0 };

  function makeRooms() {
    return [
      {
        id: 0,
        name: "ВХОД · ПОДВАЛ",
        type: "start",
        cleared: true,
        torches: [
          { x: ARENA.x + 170, y: ARENA.y + 8 },
          { x: ARENA.x + ARENA.w - 170, y: ARENA.y + 8 },
        ],
        obstacles: [
          { x: ARENA.x + 210, y: ARENA.y + 115, r: 22, kind: "brazier" },
          { x: ARENA.x + ARENA.w - 210, y: ARENA.y + 115, r: 22, kind: "brazier" },
        ],
        terminal: { x: ARENA.x + 68, y: ARENA.y + 52, playing: true, track: 0 },
        npc: {
          x: ARENA.x + ARENA.w - 128,
          y: ARENA.y + ARENA.h - 92,
          talked: false,
          used: false,
          name: "БЛЕДНЫЙ СТРАННИК",
        },
        enemies: [],
        boss: null,
        pickups: [],
        doors: { right: 1 },
      },
      {
        id: 1,
        name: "КАТАКОМБЫ · ЗАЛ ТЕНЕЙ",
        type: "combat",
        cleared: false,
        torches: [
          { x: ARENA.x + 190, y: ARENA.y + 8 },
          { x: ARENA.x + ARENA.w - 190, y: ARENA.y + 8 },
        ],
        obstacles: [
          { x: ARENA.x + 210, y: ARENA.y + 120, r: 24, kind: "pillar" },
          { x: ARENA.x + ARENA.w - 210, y: ARENA.y + 120, r: 24, kind: "pillar" },
          { x: ARENA.x + 210, y: ARENA.y + ARENA.h - 120, r: 24, kind: "pillar" },
          { x: ARENA.x + ARENA.w - 210, y: ARENA.y + ARENA.h - 120, r: 24, kind: "pillar" },
          { x: ARENA.x + ARENA.w / 2, y: ARENA.y + 100, r: 20, kind: "pit" },
          { x: ARENA.x + ARENA.w / 2, y: ARENA.y + ARENA.h - 100, r: 20, kind: "pit" },
        ],
        terminal: null,
        npc: null,
        enemies: [
          { x: ARENA.x + 300, y: ARENA.y + 204, r: 15, hp: 14, maxHp: 14, kind: "fly", cd: 45, flash: 0 },
          { x: ARENA.x + 490, y: ARENA.y + 145, r: 16, hp: 18, maxHp: 18, kind: "spider", cd: 60, flash: 0 },
          { x: ARENA.x + 560, y: ARENA.y + 275, r: 16, hp: 18, maxHp: 18, kind: "spider", cd: 80, flash: 0 },
          { x: ARENA.x + 650, y: ARENA.y + 204, r: 18, hp: 22, maxHp: 22, kind: "watcher", cd: 75, flash: 0 },
        ],
        boss: null,
        pickups: [],
        doors: { left: 0, right: 2 },
      },
      {
        id: 2,
        name: "ЗАЛ СТРАЖА · БОСС",
        type: "boss",
        cleared: false,
        introSeen: false,
        torches: [
          { x: ARENA.x + 130, y: ARENA.y + 8 },
          { x: ARENA.x + ARENA.w / 2, y: ARENA.y + 8 },
          { x: ARENA.x + ARENA.w - 130, y: ARENA.y + 8 },
        ],
        obstacles: [
          { x: ARENA.x + 170, y: ARENA.y + 110, r: 22, kind: "pillar" },
          { x: ARENA.x + ARENA.w - 170, y: ARENA.y + 110, r: 22, kind: "pillar" },
          { x: ARENA.x + 170, y: ARENA.y + ARENA.h - 110, r: 22, kind: "pillar" },
          { x: ARENA.x + ARENA.w - 170, y: ARENA.y + ARENA.h - 110, r: 22, kind: "pillar" },
        ],
        terminal: null,
        npc: null,
        enemies: [],
        boss: {
          name: "СТРАЖ ЗАТМЕНИЯ",
          sub: "Хранитель Первого Порога",
          x: ARENA.x + ARENA.w * 0.68,
          y: ARENA.y + ARENA.h * 0.5,
          r: 34,
          hp: 135,
          maxHp: 135,
          cd: 70,
          pattern: 0,
          flash: 0,
          tpGlow: 0,
        },
        pickups: [],
        doors: { left: 1 },
      },
    ];
  }

  let rooms, roomIdx, player, tears, eproj, particles, banner, cutscene, gameState;

  function resetGame() {
    rooms = makeRooms();
    roomIdx = 0;
    player = {
      x: ARENA.x + ARENA.w * 0.48,
      y: ARENA.y + ARENA.h * 0.52,
      r: 14,
      hp: 6,
      maxHp: 6,
      soul: 2,
      dmg: 4.5,
      spd: 3.8,
      fireCd: 0,
      dashCd: 0,
      dashT: 0,
      invuln: 0,
      fx: 1,
      fy: 0,
      coins: 3,
      resonance: 35,
      novaFlash: 0,
      kills: 0,
    };
    tears = [];
    eproj = [];
    particles = [];
    banner = { title: "DARKVAULT · ВЕБ-ДЕМО", sub: "WASD — шаг · Стрелки/Мышь — слёзы · G — действие / Затмение", t: 210 };
    cutscene = null;
    gameState = "playing";
    syncStatus();
  }

  function showBanner(title, sub = "", t = 150) {
    banner = { title, sub, t };
  }

  function spawnBurst(x, y, count, lum = 235, spd = 2.6) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const v = (0.4 + Math.random() * 0.9) * spd;
      particles.push({
        x, y,
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v,
        life: 16 + Math.random() * 18,
        maxLife: 34,
        r: 1.5 + Math.random() * 2.5,
        lum,
      });
    }
  }

  function triggerNova() {
    if (player.resonance < 100 || gameState !== "playing") return false;
    player.resonance = 0;
    player.novaFlash = 34;
    player.invuln = Math.max(player.invuln, 50);
    eproj = [];
    spawnBurst(player.x, player.y, 32, 255, 5.4);
    playTone(196, 0.28, 0.08, "sawtooth");
    playTone(392, 0.34, 0.06, "triangle");
    const rm = rooms[roomIdx];
    for (const e of rm.enemies) {
      e.hp -= 16;
      e.flash = 12;
    }
    if (rm.boss && rm.boss.hp > 0) {
      rm.boss.hp -= 24;
      rm.boss.flash = 14;
    }
    showBanner("ЗАТМЕНИЕ · ECLIPSE NOVA", "Снаряды стерты, враги ослеплены!", 110);
    return true;
  }

  function interactAction() {
    unlockAudio();
    if (cutscene) {
      cutscene = null;
      return;
    }
    if (gameState !== "playing") {
      resetGame();
      return;
    }
    const rm = rooms[roomIdx];
    if (rm.terminal && Math.hypot(player.x - rm.terminal.x, player.y - rm.terminal.y) < 68) {
      rm.terminal.track = (rm.terminal.track + 1) % DEMO_TRACKS.length;
      rm.terminal.playing = true;
      noteStep = 0;
      playTone(330, 0.09, 0.05);
      showBanner("ТЕРМИНАЛ", DEMO_TRACKS[rm.terminal.track].name, 110);
      return;
    }
    if (rm.npc && Math.hypot(player.x - rm.npc.x, player.y - rm.npc.y) < 70) {
      if (!rm.npc.talked) {
        rm.npc.talked = true;
        playTone(261.6, 0.12, 0.05);
        showBanner(rm.npc.name, "«Немногие доходят сюда со светом. Нажми [G] снова — дам пламя.»", 180);
      } else if (!rm.npc.used) {
        rm.npc.used = true;
        player.soul += 2;
        player.dmg += 1.2;
        player.resonance = Math.min(100, player.resonance + 35);
        spawnBurst(rm.npc.x, rm.npc.y, 18, 250, 2.8);
        playTone(440, 0.16, 0.06);
        showBanner(rm.npc.name, "+1 Сердце Души · +1.2 Урон · +35% Резонанс", 160);
      } else {
        showBanner(rm.npc.name, "«Иди вправо — Страж уже слышит твои шаги.»", 120);
      }
      return;
    }
    if (player.resonance >= 100) {
      triggerNova();
    }
  }

  function syncStatus() {
    if (!statusEl) return;
    const rm = rooms[roomIdx];
    statusEl.textContent = `${rm.name} · HP ${Math.ceil(player.hp / 2)}/${Math.ceil(player.maxHp / 2)} · Резонанс ${Math.floor(player.resonance)}%`;
  }

  function enterRoom(nextId, fromSide) {
    roomIdx = nextId;
    tears = [];
    eproj = [];
    if (fromSide === "left") {
      player.x = ARENA.x + 42;
    } else if (fromSide === "right") {
      player.x = ARENA.x + ARENA.w - 42;
    }
    player.y = ARENA.y + ARENA.h / 2;
    const rm = rooms[roomIdx];
    if (rm.type === "boss" && rm.boss && rm.boss.hp > 0 && !rm.introSeen) {
      rm.introSeen = true;
      cutscene = { t: 0, dur: 115, boss: rm.boss };
      playTone(82.4, 0.45, 0.08, "sawtooth");
    } else {
      showBanner(rm.name, rm.cleared ? "Путь свободен" : "Зачистите зал", 90);
    }
    syncStatus();
  }

  function damagePlayer(amount = 1) {
    if (player.invuln > 0 || gameState !== "playing") return;
    if (player.hp + player.soul <= amount && player.resonance >= 100) {
      triggerNova();
      showBanner("ПОСЛЕДНИЙ СВЕТ", "Фонарь спас вас от гибели!", 130);
      return;
    }
    if (player.soul > 0) {
      player.soul = Math.max(0, player.soul - amount);
    } else {
      player.hp = Math.max(0, player.hp - amount);
    }
    player.invuln = 48;
    spawnBurst(player.x, player.y, 12, 180, 2.8);
    playTone(110, 0.14, 0.07, "sawtooth");
    if (player.hp + player.soul <= 0) {
      gameState = "gameover";
      showBanner("ТЬМА ПОГЛОТИЛА ВАС", "Нажмите [G] или [R] чтобы начать заново", 999);
    }
    syncStatus();
  }

  function update(dt) {
    timeAcc += dt;

    // Gentle non-overlapping music sequencer (terminal in start room plays cleanly, otherwise subtle crypt pulse)
    const rm = rooms[roomIdx];
    const nowMs = performance.now();
    if (!audioMuted && audioCtx && audioCtx.state === "running" && nowMs >= nextNoteAt) {
      if (rm.terminal && rm.terminal.playing) {
        const trk = DEMO_TRACKS[rm.terminal.track];
        const freq = trk.notes[noteStep % trk.notes.length];
        playTone(freq, 0.22, 0.028, "triangle");
        nextNoteAt = nowMs + trk.tempo;
        noteStep++;
      } else {
        const base = rm.type === "boss" && !rm.cleared ? [73.4, 82.4, 87.3, 73.4] : [65.4, 73.4, 82.4, 65.4];
        playTone(base[noteStep % base.length], 0.38, 0.018, "sine");
        nextNoteAt = nowMs + (rm.type === "boss" && !rm.cleared ? 360 : 620);
        noteStep++;
      }
    }

    if (banner && banner.t > 0) banner.t -= dt;
    if (player.novaFlash > 0) player.novaFlash = Math.max(0, player.novaFlash - dt);

    if (cutscene) {
      cutscene.t += dt;
      if (cutscene.t >= cutscene.dur) cutscene = null;
      return;
    }
    if (gameState !== "playing") return;

    if (player.fireCd > 0) player.fireCd -= dt;
    if (player.dashCd > 0) player.dashCd -= dt;
    if (player.dashT > 0) player.dashT -= dt;
    if (player.invuln > 0) player.invuln -= dt;

    let mx = (keys.has("KeyD") ? 1 : 0) - (keys.has("KeyA") ? 1 : 0) + touchState.mx;
    let my = (keys.has("KeyS") ? 1 : 0) - (keys.has("KeyW") ? 1 : 0) + touchState.my;
    const ml = Math.hypot(mx, my);
    if (ml > 1) { mx /= ml; my /= ml; }
    if (ml > 0.05) { player.fx = mx; player.fy = my; }

    if ((keys.has("ShiftLeft") || keys.has("ShiftRight")) && player.dashCd <= 0 && ml > 0.1) {
      player.dashT = 10;
      player.dashCd = 46;
      player.invuln = Math.max(player.invuln, 14);
      spawnBurst(player.x, player.y, 7, 220, 1.8);
      playTone(220, 0.06, 0.03);
    }
    const spdMul = player.dashT > 0 ? 2.45 : 1.0;
    player.x += mx * player.spd * spdMul * dt;
    player.y += my * player.spd * spdMul * dt;

    // Door transitions when cleared
    if (rm.cleared) {
      const midY = ARENA.y + ARENA.h / 2;
      if (rm.doors.right !== undefined && player.x > ARENA.x + ARENA.w - 14 && Math.abs(player.y - midY) < 34) {
        enterRoom(rm.doors.right, "left");
        return;
      }
      if (rm.doors.left !== undefined && player.x < ARENA.x + 14 && Math.abs(player.y - midY) < 34) {
        enterRoom(rm.doors.left, "right");
        return;
      }
    }

    // Clamp inside walls & obstacles
    player.x = Math.max(ARENA.x + player.r, Math.min(ARENA.x + ARENA.w - player.r, player.x));
    player.y = Math.max(ARENA.y + player.r, Math.min(ARENA.y + ARENA.h - player.r, player.y));
    for (const o of rm.obstacles) {
      const dx = player.x - o.x;
      const dy = player.y - o.y;
      const d = Math.hypot(dx, dy) || 0.01;
      const minD = player.r + o.r;
      if (d < minD) {
        player.x = o.x + (dx / d) * minD;
        player.y = o.y + (dy / d) * minD;
      }
    }

    // Firing tears (arrows, touch aim, or mouse hold)
    let ax = (keys.has("ArrowRight") ? 1 : 0) - (keys.has("ArrowLeft") ? 1 : 0) + touchState.ax;
    let ay = (keys.has("ArrowDown") ? 1 : 0) - (keys.has("ArrowUp") ? 1 : 0) + touchState.ay;
    if (ax === 0 && ay === 0 && mouse.down) {
      ax = mouse.x - player.x;
      ay = mouse.y - player.y;
    }
    const al = Math.hypot(ax, ay);
    if (al > 0.1 && player.fireCd <= 0) {
      const ux = ax / al, uy = ay / al;
      player.fx = ux; player.fy = uy;
      tears.push({
        x: player.x + ux * 14,
        y: player.y + uy * 14,
        vx: ux * 7.4 + mx * 0.9,
        vy: uy * 7.4 + my * 0.9,
        r: 5.5,
        life: 54,
        dmg: player.dmg,
      });
      player.fireCd = 13;
      playTone(480 + Math.random() * 60, 0.045, 0.025, "sine");
    }

    // Update tears
    for (let i = tears.length - 1; i >= 0; i--) {
      const t = tears[i];
      t.x += t.vx * dt;
      t.y += t.vy * dt;
      t.life -= dt;
      let hit = t.life <= 0 || t.x < ARENA.x || t.x > ARENA.x + ARENA.w || t.y < ARENA.y || t.y > ARENA.y + ARENA.h;
      if (!hit) {
        for (const o of rm.obstacles) {
          if (o.kind !== "pit" && Math.hypot(t.x - o.x, t.y - o.y) < o.r + t.r) {
            hit = true;
            break;
          }
        }
      }
      if (!hit) {
        for (const e of rm.enemies) {
          if (Math.hypot(t.x - e.x, t.y - e.y) < e.r + t.r) {
            e.hp -= t.dmg;
            e.flash = 8;
            hit = true;
            playTone(180, 0.04, 0.03);
            break;
          }
        }
      }
      if (!hit && rm.boss && rm.boss.hp > 0) {
        if (Math.hypot(t.x - rm.boss.x, t.y - rm.boss.y) < rm.boss.r + t.r) {
          rm.boss.hp -= t.dmg;
          rm.boss.flash = 6;
          player.resonance = Math.min(100, player.resonance + 2.2);
          hit = true;
          playTone(140, 0.05, 0.03);
        }
      }
      if (hit) {
        spawnBurst(t.x, t.y, 4, 235, 1.5);
        tears.splice(i, 1);
      }
    }

    // Enemies AI
    for (let i = rm.enemies.length - 1; i >= 0; i--) {
      const e = rm.enemies[i];
      if (e.flash > 0) e.flash -= dt;
      if (e.hp <= 0) {
        spawnBurst(e.x, e.y, 14, 210, 2.8);
        player.kills++;
        player.resonance = Math.min(100, player.resonance + 18);
        if (Math.random() < 0.6) rm.pickups.push({ x: e.x, y: e.y, kind: Math.random() < 0.5 ? "heart" : "coin" });
        rm.enemies.splice(i, 1);
        syncStatus();
        continue;
      }
      const dx = player.x - e.x, dy = player.y - e.y;
      const d = Math.hypot(dx, dy) || 1;
      const spd = e.kind === "spider" ? 1.85 : (e.kind === "fly" ? 1.45 : 0.85);
      e.x += (dx / d) * spd * dt + Math.sin(timeAcc * 0.09 + i) * 0.4;
      e.y += (dy / d) * spd * dt + Math.cos(timeAcc * 0.09 + i) * 0.4;
      e.cd -= dt;
      if (e.kind === "watcher" && e.cd <= 0) {
        e.cd = 92;
        for (const off of [-0.28, 0, 0.28]) {
          const a = Math.atan2(dy, dx) + off;
          eproj.push({ x: e.x, y: e.y, vx: Math.cos(a) * 3.4, vy: Math.sin(a) * 3.4, r: 5.5, life: 130 });
        }
      }
      if (d < e.r + player.r) damagePlayer(1);
    }

    // Boss AI (diverse patterns: radial volley, side-spread, teleport!)
    if (rm.boss && rm.boss.hp > 0) {
      const b = rm.boss;
      if (b.flash > 0) b.flash -= dt;
      if (b.tpGlow > 0) b.tpGlow -= dt;
      const dx = player.x - b.x, dy = player.y - b.y;
      const d = Math.hypot(dx, dy) || 1;
      b.x += (dx / d) * 0.95 * dt;
      b.y += (dy / d) * 0.95 * dt;
      b.cd -= dt;
      if (b.cd <= 0) {
        const pat = b.pattern % 3;
        b.pattern++;
        if (pat === 0) {
          // 8-way radial eclipse ring
          for (let k = 0; k < 8; k++) {
            const a = (Math.PI * 2 * k) / 8 + timeAcc * 0.02;
            eproj.push({ x: b.x, y: b.y, vx: Math.cos(a) * 3.5, vy: Math.sin(a) * 3.5, r: 6, life: 150 });
          }
          playTone(130, 0.14, 0.05, "square");
          b.cd = 76;
        } else if (pat === 1) {
          // Aimed 5-shot fan
          const baseA = Math.atan2(dy, dx);
          for (let k = -2; k <= 2; k++) {
            const a = baseA + k * 0.22;
            eproj.push({ x: b.x, y: b.y, vx: Math.cos(a) * 4.2, vy: Math.sin(a) * 4.2, r: 5.5, life: 130 });
          }
          playTone(164, 0.12, 0.05, "triangle");
          b.cd = 64;
        } else {
          // Shadow teleport + cross burst
          spawnBurst(b.x, b.y, 16, 200, 3.0);
          b.x = ARENA.x + 150 + Math.random() * (ARENA.w - 300);
          b.y = ARENA.y + 110 + Math.random() * (ARENA.h - 220);
          b.tpGlow = 24;
          spawnBurst(b.x, b.y, 16, 250, 2.6);
          for (let k = 0; k < 4; k++) {
            const a = k * (Math.PI / 2);
            eproj.push({ x: b.x, y: b.y, vx: Math.cos(a) * 4.4, vy: Math.sin(a) * 4.4, r: 6.5, life: 140 });
          }
          playTone(98, 0.22, 0.06, "sawtooth");
          b.cd = 82;
        }
      }
      if (d < b.r + player.r) damagePlayer(1);
    } else if (rm.boss && rm.boss.hp <= 0 && !rm.cleared) {
      rm.cleared = true;
      eproj = [];
      spawnBurst(rm.boss.x, rm.boss.y, 44, 255, 4.6);
      playTone(523.2, 0.35, 0.07, "triangle");
      gameState = "victory";
      showBanner("ПОБЕДА · СТРАЖ ПОВЕРЖЕН", "Скачайте полную версию DarkVault (66 боссов, LAN кооп, моды!) · [R] заново", 999);
      syncStatus();
    }

    if (!rm.cleared && rm.type === "combat" && rm.enemies.length === 0) {
      rm.cleared = true;
      player.resonance = Math.min(100, player.resonance + 25);
      showBanner("ЗАЛ ЗАЧИЩЕН", "Дверь к боссу открыта справа →", 130);
      playTone(392, 0.18, 0.05);
      syncStatus();
    }

    // Enemy projectiles
    for (let i = eproj.length - 1; i >= 0; i--) {
      const p = eproj[i];
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.life -= dt;
      let gone = p.life <= 0 || p.x < ARENA.x || p.x > ARENA.x + ARENA.w || p.y < ARENA.y || p.y > ARENA.y + ARENA.h;
      if (!gone && Math.hypot(p.x - player.x, p.y - player.y) < p.r + player.r - 2) {
        damagePlayer(1);
        gone = true;
      }
      if (gone) eproj.splice(i, 1);
    }

    // Pickups
    for (let i = rm.pickups.length - 1; i >= 0; i--) {
      const pk = rm.pickups[i];
      if (Math.hypot(pk.x - player.x, pk.y - player.y) < player.r + 14) {
        if (pk.kind === "heart" && player.hp < player.maxHp) {
          player.hp = Math.min(player.maxHp, player.hp + 2);
          playTone(440, 0.1, 0.04);
        } else {
          player.coins++;
          playTone(660, 0.08, 0.035);
        }
        rm.pickups.splice(i, 1);
        syncStatus();
      }
    }

    // Particles
    for (let i = particles.length - 1; i >= 0; i--) {
      const pt = particles[i];
      pt.x += pt.vx * dt;
      pt.y += pt.vy * dt;
      pt.vx *= 0.94;
      pt.vy *= 0.94;
      pt.life -= dt;
      if (pt.life <= 0) particles.splice(i, 1);
    }
  }

  function drawCastShadow(ox, oy, orad, lx, ly, reach = 270, alpha = 0.42) {
    const dx = ox - lx, dy = oy - ly;
    const dist = Math.hypot(dx, dy);
    if (dist < 10 || dist > reach) return;
    const ux = dx / dist, uy = dy / dist;
    const px = -uy, py = ux;
    const len = 32 + (1 - dist / reach) * 78;
    const a = alpha * (1 - dist / reach);
    ctx.fillStyle = `rgba(0,0,0,${a.toFixed(3)})`;
    ctx.beginPath();
    ctx.moveTo(ox + px * orad * 0.85, oy + py * orad * 0.85);
    ctx.lineTo(ox + ux * len + px * orad * 1.15, oy + uy * len + py * orad * 1.15);
    ctx.lineTo(ox + ux * len - px * orad * 1.15, oy + uy * len - py * orad * 1.15);
    ctx.lineTo(ox - px * orad * 0.85, oy - py * orad * 0.85);
    ctx.closePath();
    ctx.fill();
  }

  function draw() {
    const rm = rooms[roomIdx];
    ctx.fillStyle = "#080808";
    ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);

    // Chiseled ashlar stone outer walls
    ctx.fillStyle = "#191919";
    ctx.fillRect(ARENA.x - 28, ARENA.y - 28, ARENA.w + 56, ARENA.h + 56);
    ctx.strokeStyle = "#484848";
    ctx.lineWidth = 2;
    ctx.strokeRect(ARENA.x - 1, ARENA.y - 1, ARENA.w + 2, ARENA.h + 2);

    // Floor flagstones
    ctx.fillStyle = "#2b2b2b";
    ctx.fillRect(ARENA.x, ARENA.y, ARENA.w, ARENA.h);
    const tw = 56, th = 51;
    for (let gy = 0; gy < ARENA.h; gy += th) {
      const off = ((gy / th) % 2) * 24;
      for (let gx = -off; gx < ARENA.w; gx += tw) {
        const x0 = Math.max(ARENA.x, ARENA.x + gx);
        const w0 = Math.min(ARENA.x + ARENA.w, ARENA.x + gx + tw) - x0;
        if (w0 < 4) continue;
        const hash = ((gx * 37 + gy * 17 + roomIdx * 53) & 15) - 8;
        const lum = 44 + hash;
        ctx.fillStyle = `rgb(${lum},${lum},${lum})`;
        ctx.fillRect(x0 + 1, ARENA.y + gy + 1, w0 - 2, Math.min(th, ARENA.h - gy) - 2);
      }
    }

    // Start room compass medallion & terminal alcove plinth
    if (rm.type === "start") {
      const cx = ARENA.x + ARENA.w / 2, cy = ARENA.y + ARENA.h / 2;
      ctx.strokeStyle = "rgba(210,210,210,0.22)";
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(cx, cy, 62, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.arc(cx, cy, 48, 0, Math.PI * 2); ctx.stroke();
    }
    if (rm.terminal) {
      ctx.fillStyle = "#171717";
      ctx.strokeStyle = "#666";
      ctx.lineWidth = 1;
      ctx.fillRect(rm.terminal.x - 32, rm.terminal.y - 20, 64, 44);
      ctx.strokeRect(rm.terminal.x - 32, rm.terminal.y - 20, 64, 44);
      ctx.strokeStyle = "#111";
      ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(rm.terminal.x, rm.terminal.y - 20); ctx.lineTo(rm.terminal.x, ARENA.y); ctx.stroke();
    }

    // Flat pits on floor
    for (const o of rm.obstacles) {
      if (o.kind !== "pit") continue;
      ctx.fillStyle = "#060606";
      ctx.beginPath(); ctx.roundRect(o.x - o.r, o.y - o.r, o.r * 2, o.r * 2, 6); ctx.fill();
      ctx.strokeStyle = "#525252";
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    // === LAYER 2: FLOOR-ONLY DIRECTIONAL SHADOWS (UNDER objects, NPCs, enemies, player!) ===
    const lights = [{ x: player.x, y: player.y, r: 300, a: 0.44 }];
    for (const trc of rm.torches) lights.push({ x: trc.x, y: trc.y, r: 220, a: 0.28 });
    for (const o of rm.obstacles) {
      if (o.kind === "brazier") lights.push({ x: o.x, y: o.y, r: 210, a: 0.28 });
    }
    for (const l of lights) {
      for (const o of rm.obstacles) {
        if (o.kind !== "pit" && o.kind !== "brazier") drawCastShadow(o.x, o.y + 8, o.r * 0.9, l.x, l.y, l.r, l.a);
      }
      if (rm.npc) drawCastShadow(rm.npc.x, rm.npc.y + 12, 12, l.x, l.y, l.r, l.a * 0.72);
      for (const e of rm.enemies) drawCastShadow(e.x, e.y + 10, e.r * 0.75, l.x, l.y, l.r, l.a * 0.7);
      if (rm.boss && rm.boss.hp > 0) drawCastShadow(rm.boss.x, rm.boss.y + 20, rm.boss.r * 0.8, l.x, l.y, l.r, l.a * 0.8);
    }

    // Doors
    const midY = ARENA.y + ARENA.h / 2;
    if (rm.doors.left !== undefined) {
      ctx.fillStyle = rm.cleared ? "#111" : "#3a3a3a";
      ctx.strokeStyle = rm.cleared ? "#e5e5e5" : "#666";
      ctx.lineWidth = 2;
      ctx.fillRect(ARENA.x - 16, midY - 28, 18, 56);
      ctx.strokeRect(ARENA.x - 16, midY - 28, 18, 56);
    }
    if (rm.doors.right !== undefined) {
      ctx.fillStyle = rm.cleared ? "#111" : "#3a3a3a";
      ctx.strokeStyle = rm.cleared ? (rm.doors.right === 2 ? "#ffffff" : "#e5e5e5") : "#666";
      ctx.lineWidth = 2;
      ctx.fillRect(ARENA.x + ARENA.w - 2, midY - 28, 18, 56);
      ctx.strokeRect(ARENA.x + ARENA.w - 2, midY - 28, 18, 56);
    }

    // Wall torches
    for (let i = 0; i < rm.torches.length; i++) {
      const trc = rm.torches[i];
      const f = 5 + Math.sin(timeAcc * 0.25 + i * 2) * 1.6;
      ctx.fillStyle = "#f2f2f2";
      ctx.beginPath(); ctx.arc(trc.x, trc.y, f, 0, Math.PI * 2); ctx.fill();
    }

    // === LAYER 3: STANDING OBJECTS (cleanly ABOVE shadows!) ===
    for (const o of rm.obstacles) {
      if (o.kind === "pit") continue;
      if (o.kind === "brazier") {
        ctx.fillStyle = "#3c3c3c";
        ctx.beginPath(); ctx.arc(o.x, o.y, o.r, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = "#b0b0b0"; ctx.lineWidth = 2; ctx.stroke();
        const fl = 9 + Math.sin(timeAcc * 0.28 + o.x) * 2.5;
        ctx.fillStyle = "#ffffff";
        ctx.beginPath(); ctx.arc(o.x, o.y - 2, fl, 0, Math.PI * 2); ctx.fill();
      } else {
        ctx.fillStyle = "#5c5c5c";
        ctx.beginPath(); ctx.roundRect(o.x - o.r, o.y - o.r - 6, o.r * 2, o.r * 2 + 6, 5); ctx.fill();
        ctx.fillStyle = "#8a8a8a";
        ctx.fillRect(o.x - o.r + 3, o.y - o.r - 4, o.r * 2 - 6, 8);
        ctx.strokeStyle = "#141414"; ctx.lineWidth = 2;
        ctx.strokeRect(o.x - o.r, o.y - o.r - 6, o.r * 2, o.r * 2 + 6);
      }
    }

    // Music Terminal
    if (rm.terminal) {
      const tm = rm.terminal;
      ctx.fillStyle = "#7a7a7a";
      ctx.beginPath(); ctx.roundRect(tm.x - 18, tm.y - 16, 36, 28, 4); ctx.fill();
      ctx.fillStyle = "#101010";
      ctx.fillRect(tm.x - 13, tm.y - 11, 26, 15);
      for (let b = 0; b < 5; b++) {
        const bh = 3 + Math.abs(Math.sin(timeAcc * 0.16 + b * 1.1 + tm.track)) * 10;
        ctx.fillStyle = "#f0f0f0";
        ctx.fillRect(tm.x - 10 + b * 4.5, tm.y + 3 - bh, 3, bh);
      }
      if (Math.hypot(player.x - tm.x, player.y - tm.y) < 70) {
        ctx.fillStyle = "#e8e8e8";
        ctx.font = "11px monospace";
        ctx.textAlign = "center";
        ctx.fillText("[G] ТРЕК", tm.x, tm.y - 22);
      }
    }

    // Detailed hooded cloaked Pale Wanderer NPC
    if (rm.npc) {
      const n = rm.npc;
      const bob = Math.sin(timeAcc * 0.08) * 1.8;
      // Soft rounded foot shadow
      ctx.fillStyle = "rgba(0,0,0,0.45)";
      ctx.beginPath(); ctx.ellipse(n.x, n.y + 16, 15, 6, 0, 0, Math.PI * 2); ctx.fill();
      // Draped cloak + mantle
      ctx.fillStyle = "#c8c8c8";
      ctx.strokeStyle = "#111"; ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(n.x - 13, n.y + 15 + bob);
      ctx.lineTo(n.x - 9, n.y - 5 + bob);
      ctx.lineTo(n.x + 9, n.y - 5 + bob);
      ctx.lineTo(n.x + 13, n.y + 15 + bob);
      ctx.closePath(); ctx.fill(); ctx.stroke();
      // Pointed hood + shadowed cavity + glowing eyes
      ctx.fillStyle = "#e6e6e6";
      ctx.beginPath();
      ctx.moveTo(n.x - 10, n.y - 4 + bob);
      ctx.lineTo(n.x, n.y - 22 + bob);
      ctx.lineTo(n.x + 10, n.y - 4 + bob);
      ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.fillStyle = "#121212";
      ctx.beginPath(); ctx.arc(n.x, n.y - 9 + bob, 5.5, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(n.x - 3, n.y - 10 + bob, 2, 2);
      ctx.fillRect(n.x + 1, n.y - 10 + bob, 2, 2);
      // Staff + hanging lantern
      ctx.strokeStyle = "#ddd"; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(n.x + 13, n.y + 15 + bob); ctx.lineTo(n.x + 13, n.y - 19 + bob); ctx.stroke();
      ctx.fillStyle = "#fff";
      ctx.beginPath(); ctx.arc(n.x + 17, n.y - 13 + bob, 3.2, 0, Math.PI * 2); ctx.fill();
      if (!n.used) {
        ctx.fillStyle = "#121212"; ctx.strokeStyle = "#eee"; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.roundRect(n.x - 11, n.y - 36 + bob, 22, 12, 3); ctx.fill(); ctx.stroke();
        ctx.fillStyle = "#fff"; ctx.font = "10px monospace"; ctx.textAlign = "center";
        ctx.fillText(n.talked ? "!" : "...", n.x, n.y - 27 + bob);
      }
      if (Math.hypot(player.x - n.x, player.y - n.y) < 74) {
        ctx.fillStyle = "#f0f0f0"; ctx.font = "11px monospace"; ctx.textAlign = "center";
        ctx.fillText("[G] ПОГОВОРИТЬ", n.x, n.y + 32);
      }
    }

    // Pickups
    for (const pk of rm.pickups) {
      ctx.fillStyle = pk.kind === "heart" ? "#f5f5f5" : "#d4d4d4";
      ctx.beginPath(); ctx.arc(pk.x, pk.y, 6.5, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = "#111"; ctx.lineWidth = 1.5; ctx.stroke();
    }

    // Enemies
    for (const e of rm.enemies) {
      ctx.fillStyle = "rgba(0,0,0,0.42)";
      ctx.beginPath(); ctx.ellipse(e.x, e.y + e.r - 2, e.r * 0.9, 5, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = e.flash > 0 ? "#ffffff" : (e.kind === "watcher" ? "#b4b4b4" : "#3a3a3a");
      ctx.strokeStyle = "#e0e0e0"; ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.arc(e.x, e.y, e.r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = e.kind === "watcher" ? "#111" : "#fff";
      ctx.beginPath(); ctx.arc(e.x - 4, e.y - 2, 2.3, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(e.x + 4, e.y - 2, 2.3, 0, Math.PI * 2); ctx.fill();
    }

    // Boss
    if (rm.boss && rm.boss.hp > 0) {
      const b = rm.boss;
      ctx.fillStyle = "rgba(0,0,0,0.5)";
      ctx.beginPath(); ctx.ellipse(b.x, b.y + b.r - 2, b.r * 0.95, 10, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = b.flash > 0 ? "#ffffff" : "#222222";
      ctx.strokeStyle = "#f2f2f2"; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      // Orbiting eclipse halo
      ctx.strokeStyle = "rgba(255,255,255,0.65)"; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(b.x, b.y, b.r + 9 + Math.sin(timeAcc * 0.12) * 3, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = "#ffffff";
      ctx.beginPath(); ctx.arc(b.x - 11, b.y - 5, 5, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(b.x + 11, b.y - 5, 5, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#111";
      ctx.beginPath(); ctx.arc(b.x - 11, b.y - 5, 2, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(b.x + 11, b.y - 5, 2, 0, Math.PI * 2); ctx.fill();
    }

    // Player
    if (player.invuln <= 0 || Math.floor(player.invuln / 4) % 2 === 0) {
      ctx.fillStyle = "rgba(0,0,0,0.45)";
      ctx.beginPath(); ctx.ellipse(player.x, player.y + 13, 12, 5, 0, 0, Math.PI * 2); ctx.fill();
      if (player.resonance >= 100) {
        ctx.strokeStyle = "rgba(255,255,255,0.85)";
        ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.arc(player.x, player.y, 22 + Math.sin(timeAcc * 0.25) * 3, 0, Math.PI * 2); ctx.stroke();
      }
      ctx.fillStyle = "#eaeaea"; ctx.strokeStyle = "#111"; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(player.x, player.y - 2, player.r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = "#111";
      ctx.beginPath(); ctx.arc(player.x - 4 + player.fx * 2, player.y - 3 + player.fy * 1.5, 2.4, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(player.x + 4 + player.fx * 2, player.y - 3 + player.fy * 1.5, 2.4, 0, Math.PI * 2); ctx.fill();
    }

    // Tears & Enemy projectiles
    for (const t of tears) {
      ctx.fillStyle = "#ffffff";
      ctx.beginPath(); ctx.arc(t.x, t.y, t.r, 0, Math.PI * 2); ctx.fill();
    }
    for (const p of eproj) {
      ctx.fillStyle = "#141414"; ctx.strokeStyle = "#f2f2f2"; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }

    // Particles
    for (const pt of particles) {
      const a = Math.max(0, pt.life / pt.maxLife);
      ctx.fillStyle = `rgba(${pt.lum},${pt.lum},${pt.lum},${a.toFixed(2)})`;
      ctx.beginPath(); ctx.arc(pt.x, pt.y, pt.r, 0, Math.PI * 2); ctx.fill();
    }

    // === LAYER 4: SOFT ATMOSPHERIC VIGNETTE & LANTERN GLOW (NO dark shadows painted over sprites!) ===
    const rad = player.novaFlash > 0 ? 520 : 320;
    const vg = ctx.createRadialGradient(player.x, player.y, 55, player.x, player.y, rad);
    vg.addColorStop(0, "rgba(0,0,0,0)");
    vg.addColorStop(1, "rgba(0,0,0,0.62)");
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);

    if (player.novaFlash > 0) {
      ctx.fillStyle = `rgba(255,255,255,${((player.novaFlash / 34) * 0.42).toFixed(2)})`;
      ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);
    }

    // HUD: Hearts, Resonance, Minimap
    ctx.fillStyle = "rgba(10,10,10,0.78)";
    ctx.strokeStyle = "#666"; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.roundRect(14, 12, 232, 46, 6); ctx.fill(); ctx.stroke();
    ctx.fillStyle = "#f2f2f2"; ctx.font = "bold 12px monospace"; ctx.textAlign = "left";
    let heartsStr = "";
    for (let h = 0; h < Math.ceil(player.maxHp / 2); h++) heartsStr += player.hp >= (h + 1) * 2 ? "♥ " : (player.hp === h * 2 + 1 ? "♡ " : "· ");
    for (let s = 0; s < Math.ceil(player.soul / 2); s++) heartsStr += "◆ ";
    ctx.fillText(heartsStr.trim(), 24, 30);
    ctx.fillStyle = "#9c9c9c"; ctx.font = "10px monospace";
    ctx.fillText(`¢ ${player.coins} · DMG ${player.dmg.toFixed(1)} · KILLS ${player.kills}`, 24, 48);

    // Resonance bar
    ctx.fillStyle = "rgba(10,10,10,0.78)";
    ctx.beginPath(); ctx.roundRect(260, 12, 186, 46, 6); ctx.fill(); ctx.stroke();
    ctx.fillStyle = player.resonance >= 100 ? "#ffffff" : "#bdbdbd";
    ctx.font = "10px monospace";
    ctx.fillText(player.resonance >= 100 ? "ЗАТМЕНИЕ ГОТОВО [G]!" : `РЕЗОНАНС ${Math.floor(player.resonance)}%`, 270, 29);
    ctx.fillStyle = "#1c1c1c";
    ctx.fillRect(270, 36, 166, 10);
    ctx.fillStyle = player.resonance >= 100 ? "#ffffff" : "#9e9e9e";
    ctx.fillRect(270, 36, (166 * player.resonance) / 100, 10);

    // 3-room minimap
    ctx.fillStyle = "rgba(10,10,10,0.78)";
    ctx.beginPath(); ctx.roundRect(LOGICAL_W - 134, 12, 120, 46, 6); ctx.fill(); ctx.stroke();
    for (let r = 0; r < 3; r++) {
      ctx.fillStyle = r === roomIdx ? "#f5f5f5" : (rooms[r].cleared ? "#555" : "#282828");
      ctx.strokeStyle = "#888";
      ctx.fillRect(LOGICAL_W - 120 + r * 32, 24, 26, 20);
      ctx.strokeRect(LOGICAL_W - 120 + r * 32, 24, 26, 20);
      if (r === 2) {
        ctx.fillStyle = r === roomIdx ? "#111" : "#eee";
        ctx.font = "10px monospace"; ctx.textAlign = "center";
        ctx.fillText("☠", LOGICAL_W - 120 + r * 32 + 13, 38);
      }
    }

    // Boss HP Bar
    if (rm.boss && rm.boss.hp > 0 && !cutscene) {
      const bw = 420, bx = (LOGICAL_W - bw) / 2, by = LOGICAL_H - 36;
      ctx.fillStyle = "rgba(10,10,10,0.86)";
      ctx.fillRect(bx - 4, by - 16, bw + 8, 30);
      ctx.fillStyle = "#f2f2f2"; ctx.font = "bold 11px monospace"; ctx.textAlign = "center";
      ctx.fillText(rm.boss.name, LOGICAL_W / 2, by - 4);
      ctx.fillStyle = "#262626"; ctx.fillRect(bx, by + 2, bw, 8);
      ctx.fillStyle = "#f5f5f5"; ctx.fillRect(bx, by + 2, bw * Math.max(0, rm.boss.hp / rm.boss.maxHp), 8);
    }

    // Floating Banner
    if (banner && banner.t > 0 && !cutscene) {
      const alpha = Math.min(1, banner.t / 24);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.fillStyle = "rgba(8,8,8,0.88)";
      ctx.strokeStyle = "#d0d0d0"; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.roundRect(LOGICAL_W / 2 - 260, 74, 520, 52, 8); ctx.fill(); ctx.stroke();
      ctx.fillStyle = "#ffffff"; ctx.font = "bold 14px monospace"; ctx.textAlign = "center";
      ctx.fillText(banner.title, LOGICAL_W / 2, 96);
      ctx.fillStyle = "#bcbcbc"; ctx.font = "11px monospace";
      ctx.fillText(banner.sub, LOGICAL_W / 2, 115);
      ctx.restore();
    }

    // Dramatic Letterbox Boss Intro Cutscene
    if (cutscene) {
      const p = Math.min(1, cutscene.t / 22);
      const ease = 1 - Math.pow(1 - p, 3);
      ctx.fillStyle = "rgba(5,5,5,0.94)";
      ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);
      ctx.fillStyle = "#181818";
      ctx.beginPath(); ctx.moveTo(0, 120); ctx.lineTo(LOGICAL_W, 190); ctx.lineTo(LOGICAL_W, 360); ctx.lineTo(0, 420); ctx.closePath(); ctx.fill();
      ctx.strokeStyle = "#dcdcdc"; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(0, 120); ctx.lineTo(LOGICAL_W, 190); ctx.moveTo(0, 420); ctx.lineTo(LOGICAL_W, 360); ctx.stroke();
      const hx = 240 - (1 - ease) * 260;
      const bx = LOGICAL_W - 240 + (1 - ease) * 260;
      ctx.fillStyle = "#ededed"; ctx.beginPath(); ctx.arc(hx, LOGICAL_H / 2, 42, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#111"; ctx.beginPath(); ctx.arc(hx - 12, LOGICAL_H / 2 - 4, 6, 0, Math.PI * 2); ctx.arc(hx + 12, LOGICAL_H / 2 - 4, 6, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#202020"; ctx.strokeStyle = "#fff"; ctx.lineWidth = 4;
      ctx.beginPath(); ctx.arc(bx, LOGICAL_H / 2, 54, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = "#fff"; ctx.beginPath(); ctx.arc(bx - 16, LOGICAL_H / 2 - 6, 8, 0, Math.PI * 2); ctx.arc(bx + 16, LOGICAL_H / 2 - 6, 8, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#fff"; ctx.font = "bold 40px monospace"; ctx.textAlign = "center";
      ctx.fillText("VS", LOGICAL_W / 2, LOGICAL_H / 2 + 12);
      ctx.font = "bold 18px monospace";
      ctx.fillText("КОРВИН", hx, LOGICAL_H / 2 + 78);
      ctx.fillText(cutscene.boss.name, bx, LOGICAL_H / 2 + 82);
      ctx.fillStyle = "#aaa"; ctx.font = "12px monospace";
      ctx.fillText(cutscene.boss.sub, bx, LOGICAL_H / 2 + 104);
      ctx.fillText("◆  СТРАЖ ЯРУСА  ◆", LOGICAL_W / 2, 34);
      ctx.fillText("[G / ПРОБЕЛ / КЛИК] ПРОПУСТИТЬ", LOGICAL_W / 2, LOGICAL_H - 22);
    }
  }

  function loop(ts) {
    if (!running) return;
    const dt = Math.min(2.5, Math.max(0.25, (ts - lastTs) / 16.6667));
    lastTs = ts;
    update(dt);
    draw();
    rafId = requestAnimationFrame(loop);
  }

  // Event listeners
  function onKeyDown(e) {
    if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space"].includes(e.code)) {
      if (document.activeElement === canvas || canvas.offsetParent !== null) {
        const tag = (document.activeElement && document.activeElement.tagName) || "";
        if (tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT") e.preventDefault();
      }
    }
    const tag = (document.activeElement && document.activeElement.tagName) || "";
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    unlockAudio();
    keys.add(e.code);
    if (e.code === "KeyG" || e.code === "KeyE" || e.code === "Enter") interactAction();
    if (e.code === "Space" && cutscene) cutscene = null;
    if (e.code === "KeyR" && gameState !== "playing") resetGame();
  }
  function onKeyUp(e) { keys.delete(e.code); }
  function updateMousePos(e) {
    const rect = canvas.getBoundingClientRect();
    mouse.x = ((e.clientX - rect.left) / Math.max(1, rect.width)) * LOGICAL_W;
    mouse.y = ((e.clientY - rect.top) / Math.max(1, rect.height)) * LOGICAL_H;
  }
  function onMouseDown(e) {
    unlockAudio();
    updateMousePos(e);
    if (cutscene) { cutscene = null; return; }
    mouse.down = true;
  }
  function onMouseUp() { mouse.down = false; }

  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);
  canvas.addEventListener("mousemove", updateMousePos);
  canvas.addEventListener("mousedown", onMouseDown);
  window.addEventListener("mouseup", onMouseUp);

  resetGame();
  rafId = requestAnimationFrame(loop);

  return {
    restart: resetGame,
    interact: interactAction,
    triggerNova,
    toggleMute: () => { audioMuted = !audioMuted; return audioMuted; },
    setTouchMove: (mx, my) => { touchState.mx = mx; touchState.my = my; },
    setTouchAim: (ax, ay) => { touchState.ax = ax; touchState.ay = ay; },
    destroy: () => {
      running = false;
      cancelAnimationFrame(rafId);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      canvas.removeEventListener("mousemove", updateMousePos);
      canvas.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("mouseup", onMouseUp);
    },
  };
}

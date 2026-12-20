import { invoke } from '@tauri-apps/api/core';
import { TeaserWandBT } from './teaserWandBT';
import { TeaserWandComicVfx } from './teaserWandVfx';
import {
  createDefaultTeaserWandSnapshot,
  type TeaserWandMoodTier,
  type TeaserWandScreenState,
  type TeaserWandSnapshot,
  type TeaserWandTrajectoryKind,
  type TeaserWandVisualState,
} from './teaserWandTypes';

export type { TeaserWandVisualState };

export interface TeaserWandControllerCallbacks {
  onActiveChange?: (active: boolean) => void;
  onStart?: () => void;
  onAttempt?: (hit: boolean) => void;
  onSnapshotChanged?: (snapshot: TeaserWandSnapshot) => void;
  onAutoExit?: (reason: TeaserWandSnapshot['exitReason'], snapshot: TeaserWandSnapshot) => void;
  onWallBonk?: () => void;
  onVisualsUpdate?: (visuals: TeaserWandVisualState) => void;
}

const MOOD_BADGE_ZH: Record<TeaserWandMoodTier, string> = {
  calm: '🟢冷静',
  heated: '🟡上头',
  grumpy: '🔴暴躁',
};

const TRAJ_LABELS_ZH: Record<TeaserWandTrajectoryKind, string> = {
  parabola: '抛物线扑',
  curved_arc: '弧线绕扑',
  flat_dash: '贴地冲刺',
  overshoot: '过冲滑刹',
};

/**
 * Low-memory full-screen Teaser Wand controller.
 * - Never resizes the WebGL/2D pet window to fullscreen (keeps compact memory footprint).
 * - Polls OS cursor & monitor work area via Rust Win32 GetCursorPos (~0 extra RAM).
 * - Moves the compact pet window toward snapshotted pounceTarget during Pounce.
 * - Shows a click-through feather overlay beside the Windows cursor.
 */
export class TeaserWandController {
  private active = false;
  private bt: TeaserWandBT | null = null;
  private snapshot: TeaserWandSnapshot = createDefaultTeaserWandSnapshot();
  private rafId: number | null = null;
  private lastFrameMs = 0;
  private pollInFlight = false;
  private moveInFlight = false;
  private pendingMovePos: { x: number; y: number } | null = null;
  private lastScreenState: TeaserWandScreenState | null = null;
  private session = 0;
  private lastSyncMs = 0;
  private hideHud = false;
  private hudEl: HTMLDivElement | null = null;
  private trainingStatus: HTMLDivElement | null = null;
  private readonly vfx = new TeaserWandComicVfx();
  private prevCatCenter: { x: number; y: number } | null = null;
  private lastFacing: -1 | 1 = 1;
  private keydownHandler: ((ev: KeyboardEvent) => void) | null = null;
  private readonly callbacks: TeaserWandControllerCallbacks;
  private readonly isTauriRuntime: boolean;

  constructor(isTauriRuntime: boolean, callbacks: TeaserWandControllerCallbacks = {}, private readonly stage?: HTMLElement) {
    this.isTauriRuntime = isTauriRuntime;
    this.callbacks = callbacks;
  }

  public isActive(): boolean {
    return this.active;
  }

  public getSnapshot(): TeaserWandSnapshot {
    return { ...this.snapshot, hideHud: this.hideHud };
  }

  private stageCenterOffset(screen: TeaserWandScreenState) {
    const stage = this.stage?.getBoundingClientRect();
    if (!stage?.width || !stage.height) return { x: screen.winW * .5, y: screen.winH * .5 };
    return {
      x: (stage.left + stage.width * .5) * screen.winW / window.innerWidth,
      y: (stage.top + stage.height * .5) * screen.winH / window.innerHeight,
    };
  }

  public setTrainingStatus(text: string): void {
    if (this.trainingStatus && this.trainingStatus.textContent !== text) this.trainingStatus.textContent = text;
  }

  public setHideHud(hide: boolean): void {
    this.hideHud = Boolean(hide);
    this.snapshot.hideHud = this.hideHud;
    if (this.hudEl) {
      this.hudEl.style.display = this.hideHud ? 'none' : 'flex';
    }
    this.callbacks.onSnapshotChanged?.(this.getSnapshot());
  }

  public async start(): Promise<void> {
    if (this.active) return;
    const session = ++this.session;
    this.active = true;
    this.snapshot = createDefaultTeaserWandSnapshot();
    this.snapshot.active = true;
    this.lastScreenState = null;

    if (this.isTauriRuntime) {
      const allowed = await invoke<boolean>('set_teaser_wand_active', { active: true }).catch(() => false);
      if (session !== this.session) return;
      if (!allowed) {
        this.active = false;
        this.snapshot.active = false;
        return;
      }
      const st = await invoke<TeaserWandScreenState | null>('get_teaser_wand_screen_state').catch(
        () => null,
      );
      if (session !== this.session) return;
      if (!st) { this.stop(); return; }
      this.lastScreenState = st;
    }

    if (!this.active) return;

    this.callbacks.onActiveChange?.(true);
    const st = this.lastScreenState;
    const offset = st ? this.stageCenterOffset(st) : undefined;
    const initCenter = st && offset ? { x: st.winX + offset.x, y: st.winY + offset.y }
      : { x: window.innerWidth * .5, y: window.innerHeight * .5 };

    this.bt = new TeaserWandBT(initCenter, {
      onStateChange: (_prev, next) => {
        if (next !== 'rage_quit') {
          this.syncSnapshotFromBT(true);
        }
      },
      onWatchModeChange: () => {
        this.syncSnapshotFromBT(true);
      },
      onCatch: () => {
        this.callbacks.onAttempt?.(true);
        this.syncSnapshotFromBT(true);
      },
      onMiss: (_target, _delta, _dist, bb) => {
        this.callbacks.onAttempt?.(false);
        if (bb.state !== 'rage_quit') {
          this.syncSnapshotFromBT(true);
        }
      },
      onWallBonk: () => {
        this.callbacks.onWallBonk?.();
        this.syncSnapshotFromBT(true);
      },
    });

    this.mountHud();
    this.callbacks.onStart?.();
    this.vfx.mount(this.stage);
    this.prevCatCenter = { ...initCenter };
    this.lastFacing = 1;
    this.bindExitHotkeys();
    this.syncSnapshotFromBT(true);

    this.lastFrameMs = performance.now();
    this.scheduleNextFrame();
  }

  public stop(reason: TeaserWandSnapshot['exitReason'] = 'manual'): void {
    if (!this.active) return;
    this.active = false;
    ++this.session;

    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.unbindExitHotkeys();
    this.unmountHud();
    this.vfx.unmount();
    this.prevCatCenter = null;

    this.pendingMovePos = null;
    this.bt = null;
    this.lastScreenState = null;

    this.snapshot = {
      ...this.snapshot,
      active: false,
      state: reason === 'rage_quit' ? 'rage_quit' : 'watch',
      exitReason: reason,
    };

    if (this.isTauriRuntime) {
      void invoke('set_teaser_wand_active', { active: false }).catch(() => {});
    }

    this.callbacks.onVisualsUpdate?.({
      active: false,
      btState: 'watch',
      moodTier: 'calm',
      aloof: false,
      stalkMode: 'crouch_wiggle',
      stalkProgress: 0,
      creepStep: 0,
      maxCreepSteps: 0,
      trajectory: 'parabola',
      pounceProgress: 0,
      facing: 1,
      velX: 0,
      velY: 0,
      isDrifting: false,
      isSkidding: false,
      gazeX: 0,
      gazeYUp: 0,
    });
    this.callbacks.onActiveChange?.(false);
    this.callbacks.onSnapshotChanged?.(this.getSnapshot());
    this.callbacks.onAutoExit?.(reason, this.getSnapshot());
  }

  public dispose(): void {
    this.stop('manual');
  }

  private scheduleNextFrame(): void {
    if (!this.active) return;
    this.rafId = requestAnimationFrame((now) => {
      this.rafId = null;
      this.tickFrame(now);
    });
  }

  private queueWindowMove(x: number, y: number): void {
    if (!this.isTauriRuntime || !this.active) return;
    this.pendingMovePos = { x, y };
    if (this.moveInFlight) return;
    const flush = () => {
      const next = this.pendingMovePos;
      if (!next || !this.active) {
        this.moveInFlight = false;
        return;
      }
      this.pendingMovePos = null;
      this.moveInFlight = true;
      void invoke('set_teaser_wand_window_pos', { x: next.x, y: next.y })
        .catch(() => {})
        .finally(() => {
          if (this.pendingMovePos && this.active) {
            flush();
          } else {
            this.moveInFlight = false;
          }
        });
    };
    flush();
  }

  private tickFrame(now: number): void {
    if (!this.active || !this.bt) return;
    const dt = Math.max(0.001, Math.min(0.1, (now - this.lastFrameMs) / 1000));
    this.lastFrameMs = now;

    // Kick off non-blocking screen cursor poll (~60Hz, zero backlog)
    if (this.isTauriRuntime && !this.pollInFlight) {
      this.pollInFlight = true;
      const session = this.session;
      void invoke<TeaserWandScreenState | null>('get_teaser_wand_screen_state')
        .then((st) => {
          if (st && this.active && session === this.session) {
            const isMoving =
              this.moveInFlight ||
              this.pendingMovePos !== null ||
              this.bt?.bb.state === 'pounce' ||
              this.bt?.bb.state === 'chase' ||
              this.bt?.bb.state === 'bonk' ||
              (this.bt?.bb.state === 'stalk' && this.bt?.bb.stalkMode === 'creep_ambush');
            if (isMoving && this.lastScreenState) {
              // Keep our smooth local window coords during active flight so stale polls never cause flicker/teleport!
              this.lastScreenState = {
                ...st,
                winX: this.lastScreenState.winX,
                winY: this.lastScreenState.winY,
              };
            } else {
              this.lastScreenState = st;
            }
          }
        })
        .catch(() => {})
        .finally(() => {
          this.pollInFlight = false;
        });
    }

    const st = this.lastScreenState;
    if (st) {
      // The native window also contains the HUD. Anchor movement to the cat's canvas.
      const offset = this.stageCenterOffset(st);
      const catCenter = {
        x: st.winX + offset.x,
        y: st.winY + offset.y,
      };
      const maxWinX = Math.max(st.monitorLeft, st.monitorRight - st.winW);
      const maxWinY = Math.max(st.monitorTop, st.monitorBottom - st.winH);
      const bounds = {
        minX: st.monitorLeft + offset.x,
        maxX: maxWinX + offset.x,
        minY: st.monitorTop + offset.y,
        maxY: maxWinY + offset.y,
      };
      const out = this.bt.tick({ x: st.cursorX, y: st.cursorY }, catCenter, dt, bounds);

      if (out.desiredCatCenter && this.isTauriRuntime) {
        const targetWinX = Math.max(
          st.monitorLeft,
          Math.min(maxWinX, Math.round(out.desiredCatCenter.x - offset.x)),
        );
        const targetWinY = Math.max(
          st.monitorTop,
          Math.min(maxWinY, Math.round(out.desiredCatCenter.y - offset.y)),
        );
        if (targetWinX !== st.winX || targetWinY !== st.winY) {
          st.winX = targetWinX;
          st.winY = targetWinY;
          this.queueWindowMove(targetWinX, targetWinY);
        }
      }

      if (out.shouldExitRageQuit) {
        this.stop('rage_quit');
        return;
      }

      // Update cat eye gaze, symmetric 3D body pose & 2D comic VFX
      const bb = this.bt.bb;
      const isAloof = bb.state === 'watch' && bb.watchMode === 'aloof';
      const rawGx = Math.max(-1, Math.min(1, (st.cursorX - catCenter.x) / 280));
      const rawGyUp = Math.max(-1, Math.min(1, (catCenter.y - st.cursorY) / 240));
      let gazeX = rawGx;
      let gazeYUp = rawGyUp;
      if (isAloof) {
        // Deliberately avert eyes in the OPPOSITE direction of the cursor (ignoring the player!)
        gazeX =
          Math.abs(rawGx) < 0.22
            ? rawGx >= 0
              ? -0.92
              : 0.92
            : Math.max(-1, Math.min(1, -rawGx * 1.15));
        gazeYUp = Math.max(-0.75, Math.min(0.75, -rawGyUp * 0.75));
      }

      // Compute instantaneous cat velocity & symmetric left/right facing
      const curCenter = out.desiredCatCenter ?? catCenter;
      const prevC = this.prevCatCenter ?? curCenter;
      const instVx = (curCenter.x - prevC.x) / dt;
      const instVy = (curCenter.y - prevC.y) / dt;
      this.prevCatCenter = { x: curCenter.x, y: curCenter.y };

      const screenRefSpeed = Math.max(
        900,
        Math.hypot(st.monitorRight - st.monitorLeft, st.monitorBottom - st.monitorTop) * 0.65,
      );
      const velX = Math.max(-1, Math.min(1, instVx / screenRefSpeed));
      const velY = Math.max(-1, Math.min(1, instVy / screenRefSpeed));

      if (bb.state === 'pounce' || bb.state === 'chase') {
        if (Math.abs(instVx) > 65) {
          this.lastFacing = instVx >= 0 ? 1 : -1;
        }
      } else if (Math.abs(st.cursorX - catCenter.x) > 24) {
        this.lastFacing = st.cursorX >= catCenter.x ? 1 : -1;
      }

      const pounceProgress =
        bb.state === 'pounce'
          ? Math.max(0, Math.min(1, bb.pounceElapsed / Math.max(0.05, bb.pounceDuration)))
          : 0;
      const isSkidding =
        bb.state === 'pounce' && bb.trajectory === 'overshoot' && pounceProgress > 0.58;

      // Detect chase drift U-turn when velocity direction diverges sharply from cursor direction!
      let isDrifting = false;
      if (bb.state === 'chase') {
        const spd = Math.hypot(instVx, instVy);
        const toCx = st.cursorX - curCenter.x;
        const toCy = st.cursorY - curCenter.y;
        const toD = Math.hypot(toCx, toCy);
        if (spd > 280 && toD > 30) {
          const cosAng = (instVx * toCx + instVy * toCy) / (spd * toD);
          isDrifting = cosAng < 0.35;
        }
      }

      const visuals: TeaserWandVisualState = {
        active: true,
        btState: bb.state,
        moodTier: bb.moodTier,
        aloof: isAloof,
        stalkMode: bb.stalkMode,
        stalkProgress: bb.stalkProgress,
        creepStep: bb.creepStep,
        maxCreepSteps: bb.maxCreepSteps,
        trajectory: bb.trajectory,
        pounceProgress,
        facing: this.lastFacing,
        velX,
        velY,
        isDrifting,
        isSkidding,
        gazeX,
        gazeYUp,
      };
      this.vfx.step(visuals, dt);
      this.callbacks.onVisualsUpdate?.(visuals);

      if (now - this.lastSyncMs >= 100) {
        this.lastSyncMs = now;
        this.syncSnapshotFromBT(false);
      }
      this.updateHud();
    }

    this.scheduleNextFrame();
  }

  private syncSnapshotFromBT(emitBackend: boolean): void {
    if (!this.bt) return;
    const bb = this.bt.bb;
    this.snapshot = {
      active: this.active && bb.state !== 'rage_quit',
      moodTier: bb.moodTier,
      state: bb.state,
      watchMode: bb.watchMode,
      stalkMode: bb.stalkMode,
      creepStep: bb.creepStep,
      maxCreepSteps: bb.maxCreepSteps,
      trajectory: bb.trajectory,
      comboStep: bb.comboStep,
      maxCombo: bb.maxCombo,
      anger: bb.anger,
      caution: bb.caution,
      stalkProgress: Math.round(bb.stalkProgress * 100) / 100,
      aloofBreakProgress: Math.round(bb.aloofBreakProgress * 100) / 100,
      chaseProgress: Math.round(bb.chaseProgress * 100) / 100,
      missStreak: bb.missStreak,
      catchCount: bb.catchCount,
      missCount: bb.missCount,
      wiggleScore: Math.round(bb.wiggleScore * 100) / 100,
      lastAngerDelta: bb.lastAngerDelta,
      lastJumpDist: bb.lastJumpDist,
      hideHud: this.hideHud,
    };
    if (emitBackend) {
      this.callbacks.onSnapshotChanged?.(this.getSnapshot());
    }
  }

  private mountHud(): void {
    if (this.hudEl) return;
    const el = document.createElement('div');
    el.id = 'teaser-wand-hud';
    el.style.cssText = [
      'position:fixed',
      'left:50%',
      'bottom:4px',
      'transform:translateX(-50%)',
      'z-index:9999',
      'pointer-events:none',
      'padding:4px 8px',
      'border-radius:12px',
      'background:rgba(16,20,30,0.86)',
      'color:#f4f6fb',
      'font:600 11px/1.3 system-ui,-apple-system,sans-serif',
      'width:min(236px, calc(100% - 8px))',
      'box-shadow:0 3px 12px rgba(0,0,0,0.38)',
      'border:1px solid rgba(255,255,255,0.14)',
      'display:' + (this.hideHud ? 'none' : 'flex'),
      'flex-direction:column',
      'gap:4px',
    ].join(';');
    document.body.appendChild(el);
    this.hudEl = el;
    this.trainingStatus = document.createElement('div');
    this.trainingStatus.id = 'teaser-wand-training-status';
    this.trainingStatus.style.cssText = 'opacity:.9;font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
    el.append(this.trainingStatus);
    this.updateHud();
  }

  private updateHud(): void {
    if (!this.hudEl || !this.bt) return;
    const bb = this.bt.bb;
    const moodText =
      bb.anger >= 100 ? '💢满怒' : (MOOD_BADGE_ZH[bb.moodTier] ?? '🟢冷静');
    let stateText = '观察中';
    if (bb.state === 'watch') {
      stateText = bb.watchMode === 'aloof' ? '高冷不理' : '专注盯梢';
    } else if (bb.state === 'stalk') {
      stateText =
        bb.stalkMode === 'creep_ambush'
          ? bb.maxCreepSteps > 1
            ? `潜行靠近 ${bb.creepStep}/${bb.maxCreepSteps}`
            : '潜行靠近'
          : '飞机耳蓄力';
    } else if (bb.state === 'pounce') {
      const traj = TRAJ_LABELS_ZH[bb.trajectory] ?? '扑击';
      stateText = bb.maxCombo > 1 ? `${traj} ${bb.comboStep}/${bb.maxCombo}` : traj;
    } else if (bb.state === 'chase') {
      const rem = Math.max(0, bb.chaseDuration - bb.chaseElapsed);
      stateText = `追着跑 ${rem.toFixed(1)}s`;
    } else if (bb.state === 'bonk') {
      stateText = `💥撞墙戳鼻！+${bb.lastAngerDelta}怒`;
    } else if (bb.state === 'rebound') {
      stateText = `追扑蓄势 ${bb.comboStep + 1}/${bb.maxCombo}`;
    } else if (bb.state === 'catch') {
      stateText = '扑中！怒气清零';
    } else if (bb.state === 'miss') {
      stateText = '扑空！';
    } else if (bb.state === 'rage_quit') {
      stateText = '气炸退出！';
    }

    const isAloof = bb.state === 'watch' && bb.watchMode === 'aloof';
    const isChase = bb.state === 'chase';
    const isBonk = bb.state === 'bonk';
    const bar1Label = isAloof ? '破功' : isChase ? '追击' : isBonk ? '缓神' : '蓄力';
    const bar1Raw = isAloof
      ? bb.aloofBreakProgress
      : isChase
        ? bb.chaseProgress
        : isBonk
          ? 1 - bb.bonkTimer / Math.max(0.1, bb.bonkDuration)
          : bb.stalkProgress;
    const bar1Pct = Math.round(Math.max(0, Math.min(1, bar1Raw)) * 100);
    const bar1Color = isAloof
      ? '#74c0fc'
      : isBonk
        ? '#ff8787'
        : isChase || bb.state === 'pounce' || bb.state === 'rebound'
          ? '#ff9f43'
          : '#63e6be';

    const angerPct = Math.round(Math.max(0, Math.min(100, bb.anger)));
    const angerColor = angerPct >= 75 ? '#ff6b6b' : angerPct >= 10 ? '#ffd166' : '#8ce99a';
    this.hudEl.innerHTML =
      `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">` +
      `<span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${moodText} · ${stateText}</span>` +
      `<span style="opacity:0.78;font-weight:500;white-space:nowrap;">中${bb.catchCount} 空${bb.missCount}</span>` +
      `</div>` +
      `<div style="display:flex;align-items:center;gap:6px;">` +
      `<span style="width:28px;opacity:0.85;">${bar1Label}</span>` +
      `<div style="flex:1;height:6px;border-radius:999px;background:rgba(255,255,255,0.14);overflow:hidden;">` +
      `<div style="width:${bar1Pct}%;height:100%;border-radius:999px;background:${bar1Color};transition:width 40ms linear;"></div>` +
      `</div>` +
      `<span style="width:32px;text-align:right;font-variant-numeric:tabular-nums;">${bar1Pct}%</span>` +
      `</div>` +
      `<div style="display:flex;align-items:center;gap:6px;">` +
      `<span style="width:28px;opacity:0.85;">怒气</span>` +
      `<div style="flex:1;height:6px;border-radius:999px;background:rgba(255,255,255,0.14);overflow:hidden;">` +
      `<div style="width:${angerPct}%;height:100%;border-radius:999px;background:${angerColor};transition:width 80ms ease-out;"></div>` +
      `</div>` +
      `<span style="width:32px;text-align:right;color:${angerColor};font-variant-numeric:tabular-nums;">${angerPct}%</span>` +
      `</div>`;
    if (this.trainingStatus?.textContent) this.hudEl.append(this.trainingStatus);
  }

  private unmountHud(): void {
    if (this.hudEl) {
      this.hudEl.remove();
      this.hudEl = null;
    }
    this.trainingStatus?.remove();
    this.trainingStatus = null;
  }

  private bindExitHotkeys(): void {
    this.keydownHandler = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && this.active) {
        ev.preventDefault();
        this.stop('escape');
      }
    };
    window.addEventListener('keydown', this.keydownHandler, true);
  }

  private unbindExitHotkeys(): void {
    if (this.keydownHandler) {
      window.removeEventListener('keydown', this.keydownHandler, true);
      this.keydownHandler = null;
    }
  }
}

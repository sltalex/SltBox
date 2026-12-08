import { invoke } from '@tauri-apps/api/core';
import { KuroCatEngine } from '../../vendor/kurocat/src/catEngine';
import { KuroCatEngine3D } from '../../vendor/kurocat/src/catEngine3d';
import {
  cloneFishingSnapshot, consumeFishingTreatOnSnapshot, normalizeFishingSnapshot,
  recordTypingKeyOnSnapshot, type DesktopFishingLike, type FishingTreatFlavor,
} from '../../vendor/kurocat/src/fishingTypes';
import { normalizeKnittingPersisted } from '../../vendor/kurocat/src/knittingState';
import { setActiveLocaleAsync } from '../../vendor/kurocat/src/i18n';
import type { CatInput } from '../types';
import { keyCodeToVk } from './kuroAppearance';
import './catActivities.css';

type Engine = KuroCatEngine | KuroCatEngine3D;
type Region = [number, number, number, number];
const flavors = ['chicken', 'salmon', 'lobster'] as const;
const native = '__TAURI_INTERNALS__' in window || '__TAURI__' in window;

export interface CatActivityCommand {
  id: string;
  action: string;
  flavor?: FishingTreatFlavor;
}

export class CatActivities {
  private fishing = normalizeFishingSnapshot(null);
  private knitting = normalizeKnittingPersisted(null);
  private engine?: Engine;
  private controller?: DesktopFishingLike;
  private loadController?: Promise<DesktopFishingLike | undefined>;
  private saveTimer = 0;
  private saving = Promise.resolve();
  private publishing = Promise.resolve();
  private commands = Promise.resolve();
  private readonly heartbeat: number;
  private result?: { id: string; message: string };
  private privacy = false;
  private enabled = true;
  private allowed = !native;
  private accessRevision = 0;
  private hydrated = false;
  private feeding?: FishingTreatFlavor;
  private readonly hud = document.createElement('canvas');
  private readonly toolbar = document.createElement('div');
  private readonly choice = document.createElement('div');
  private readonly ready: Promise<void>;

  constructor(host: HTMLElement, private readonly refresh: () => void) {
    this.hud.className = 'fishing-hud-canvas hidden';
    this.toolbar.className = 'fishing-top-bar hidden';
    this.toolbar.setAttribute('role', 'toolbar');
    this.toolbar.setAttribute('aria-label', '钓鱼操作');
    this.choice.className = 'fishing-crown-choice hidden';
    for (const element of [this.hud, this.toolbar, this.choice]) {
      element.addEventListener('pointerdown', event => event.stopPropagation());
      host.append(element);
    }
    this.ready = this.loadProgress();
    this.heartbeat = native ? window.setInterval(() => { if (this.allowed) this.publishStatus(); }, 2000) : 0;
    window.addEventListener('pagehide', () => { if (this.saveTimer) this.save(); }, { once: true });
  }

  private async loadProgress() {
    const stored = await (native
      ? invoke<{ fishing?: unknown; knitting?: unknown } | null>('get_cat_activities').catch(() => null)
      : Promise.resolve(null));
    this.fishing = { ...normalizeFishingSnapshot(stored?.fishing), active: false };
    this.knitting = normalizeKnittingPersisted(stored?.knitting);
    this.hydrated = true;
    this.applyWearables();
    this.publishStatus();
    await setActiveLocaleAsync('zh-CN');
  }

  private scheduleSave() {
    if (!this.saveTimer) this.saveTimer = window.setTimeout(() => this.save(), 1000);
  }

  private save() {
    window.clearTimeout(this.saveTimer);
    this.saveTimer = 0;
    if (!native || !this.hydrated) return;
    const progress = { fishing: { ...cloneFishingSnapshot(this.fishing), active: false }, knitting: { ...this.knitting } };
    this.saving = this.saving.then(() => invoke<void>('save_cat_activities', { progress }))
      .catch(error => console.warn('[SevenPaws] 保存玩法进度失败', error));
    this.publishStatus();
  }

  private publishStatus() {
    if (!native) return;
    const status = {
      ready: this.hydrated && !!this.engine,
      enabled: this.allowed && this.enabled && !this.privacy && !!this.engine,
      supportsKnitting: this.engine instanceof KuroCatEngine3D,
      fishing: { ...cloneFishingSnapshot(this.fishing), active: this.controller?.isActive() ?? false },
      knitting: { ...this.knitting, enabled: this.allowed && this.knitting.enabled },
      result: this.result,
      timestamp: Math.floor(Date.now() / 1000),
    };
    this.publishing = this.publishing.then(() => invoke<void>('publish_cat_activity_status', { status }))
      .catch(error => console.warn('[SevenPaws] 更新玩法状态失败', error));
  }

  attach(engine: Engine) {
    this.detach();
    this.engine = engine;
    this.applyWearables();
    if (engine instanceof KuroCatEngine3D) {
      engine.onKnittingChange = (snapshot, reason) => {
        if (!this.allowed || !this.hydrated) return;
        this.knitting = normalizeKnittingPersisted(snapshot);
        if (reason === 'unlocked') this.save();
        else this.scheduleSave();
      };
    }
    let fedCount = engine.getTreatStatus().fedCount;
    engine.onTreatUpdate = status => {
      if (this.feeding && status.fedCount > fedCount) {
        consumeFishingTreatOnSnapshot(this.fishing, this.feeding);
        this.fishing.luckyCastsLeft = 3;
        this.feeding = undefined;
        this.controller?.applySnapshotFromStore(this.fishing);
        this.save();
      } else if (!status.active) {
        this.feeding = undefined;
      }
      fedCount = status.fedCount;
    };
    this.publishStatus();
  }

  detach() {
    if (this.engine) {
      this.engine.onTreatUpdate = null;
      if (this.engine instanceof KuroCatEngine3D) this.engine.onKnittingChange = null;
    }
    this.feeding = undefined;
    this.controller?.dispose();
    this.controller = undefined;
    this.loadController = undefined;
    this.engine = undefined;
    this.fishing.active = false;
  }

  destroy() {
    window.clearInterval(this.heartbeat);
    this.detach();
    if (this.saveTimer) this.save();
    for (const element of [this.hud, this.toolbar, this.choice]) element.remove();
  }

  setPolicy(enabled: boolean, privacy: boolean) {
    const changed = this.enabled !== enabled || this.privacy !== privacy;
    this.enabled = enabled;
    this.privacy = privacy;
    if (!enabled || privacy) {
      this.controller?.stop();
    }
    if (changed) this.publishStatus();
  }

  setAccess(allowed: boolean) {
    if (this.allowed === allowed) return;
    if (!allowed) this.controller?.stop();
    this.allowed = allowed;
    this.accessRevision++;
    this.result = undefined;
    if (!allowed) {
      this.controller?.dispose();
      this.controller = undefined;
      this.loadController = undefined;
      if (this.feeding) {
        this.feeding = undefined;
        this.engine?.stopTreatMode();
      }
      if (this.engine instanceof KuroCatEngine3D) this.engine.stopKnitting();
    }
    this.applyWearables();
    this.publishStatus();
    this.refresh();
  }

  private applyWearables() {
    if (!this.engine) return;
    if (this.engine instanceof KuroCatEngine3D) {
      this.engine.setKnittingState(this.allowed ? this.knitting : { ...this.knitting, enabled: false, wearSantaHat: false });
    }
    const crown = this.allowed && this.fishing.crownUnlocked && this.fishing.wearCrown;
    this.engine.setCrownVisible(crown);
    if (!(this.engine instanceof KuroCatEngine3D)) {
      this.engine.setSantaHatVisible(this.allowed && !crown && this.knitting.santaHatUnlocked && this.knitting.wearSantaHat);
    }
  }

  private ensureController() {
    if (this.controller) return Promise.resolve(this.controller);
    if (this.loadController) return this.loadController;
    const engine = this.engine;
    if (!engine || !this.allowed) return Promise.resolve(undefined);
    const revision = this.accessRevision;
    const available = () => this.allowed && this.accessRevision === revision && this.engine === engine;
    const pending = this.ready.then(async () => {
      const callbacks = {
        onSnapshotChange: (snapshot: typeof this.fishing) => {
          if (!available()) return;
          this.fishing = cloneFishingSnapshot(snapshot);
          this.scheduleSave();
          this.refresh();
        },
        onStartTreatFeeding: (flavor: FishingTreatFlavor) => {
          if (!available() || !this.enabled || this.privacy) return;
          this.controller?.stop();
          this.feeding = flavor;
          engine.startTreatMode(flavor);
          engine.setTreatAutoDemo(true);
        },
        onExitRequested: () => this.controller?.stop(),
        onWearCrownChange: (wear: boolean) => {
          if (!available()) return;
          this.fishing.wearCrown = wear && this.fishing.crownUnlocked;
          if (wear) this.knitting.wearSantaHat = false;
          this.applyWearables();
          this.save();
        },
        isSoundMuted: () => true,
        getSoundVolume: () => 0,
      };
      if (engine instanceof KuroCatEngine3D) {
        const { DesktopFishingController } = await import('../../vendor/kurocat/src/fishingDesktop');
        if (available()) {
          this.controller = new DesktopFishingController(engine, this.hud, this.toolbar, this.choice, this.fishing, callbacks);
        }
      } else {
        const { DesktopFishingController2D } = await import('../../vendor/kurocat/src/fishingDesktop2d');
        if (available()) {
          this.controller = new DesktopFishingController2D(engine, this.hud, this.toolbar, this.choice, this.fishing, callbacks);
        }
      }
      return available() ? this.controller : undefined;
    }).finally(() => { if (this.loadController === pending) this.loadController = undefined; });
    this.loadController = pending;
    return pending;
  }

  recordInput(event: CatInput) {
    if (!this.allowed || !this.hydrated || !this.enabled || this.privacy || document.hidden) return;
    if (event.kind !== 'keyDown' && event.kind !== 'mouseDown') return;
    const previous = this.fishing.typingTotalKeys;
    const gained = recordTypingKeyOnSnapshot(this.fishing, event.kind === 'keyDown'
      ? { vk: keyCodeToVk(event.code), repeat: event.repeat, privacyActive: false }
      : { kind: 'mouse', privacyActive: false });
    if (previous === this.fishing.typingTotalKeys) return;
    this.controller?.applySnapshotFromStore(this.fishing);
    if (gained) this.controller?.notifyEarnedCast(gained);
    this.scheduleSave();
  }

  performCommand(command: CatActivityCommand) {
    const revision = this.accessRevision;
    this.commands = this.commands.then(async () => {
      try {
        await this.ready;
        if (!this.allowed || this.accessRevision !== revision) return;
        const message = await this.executeCommand(command);
        if (!this.allowed || this.accessRevision !== revision) return;
        this.result = { id: command.id, message };
        this.save();
      } catch (error) {
        if (!this.allowed || this.accessRevision !== revision) return;
        console.warn('[SevenPaws] 猫咪玩法操作失败', error);
        this.result = { id: command.id, message: '猫咪玩法操作失败，请重试。' };
        this.publishStatus();
      }
      this.refresh();
    });
    return this.commands;
  }

  private async executeCommand({ action, flavor }: CatActivityCommand): Promise<string> {
    const engine = this.engine;
    if (!engine || !this.allowed || !this.enabled || this.privacy) return '小猫暂时无法进行活动，请先恢复桌面陪伴。';
    if (action === 'startKnitting' || action === 'stopKnitting') {
      if (!(engine instanceof KuroCatEngine3D)) return '织帽需要使用 3D 猫咪。';
      engine.setKnittingEnabled(action === 'startKnitting');
      this.knitting.enabled = action === 'startKnitting';
      return this.knitting.enabled ? '已开启织帽。' : '已暂停织帽。';
    }
    if (action === 'wearSantaHat' || action === 'removeSantaHat') {
      if (!this.knitting.santaHatUnlocked) return '尚未解锁圣诞帽。';
      this.knitting.wearSantaHat = action === 'wearSantaHat';
      if (this.knitting.wearSantaHat) {
        this.fishing.wearCrown = false;
        this.controller?.applySnapshotFromStore(this.fishing);
      }
      this.applyWearables();
      return this.knitting.wearSantaHat ? '已戴上圣诞帽。' : '已摘下圣诞帽。';
    }
    if (action === 'stopFishing') {
      this.controller?.stop();
      return '已结束钓鱼。';
    }
    const controller = await this.ensureController();
    if (!controller || this.engine !== engine || !this.allowed || !this.enabled || this.privacy) return '小猫暂时无法进行活动。';
    switch (action) {
      case 'startFishing':
        if (!controller.isActive()) { this.feeding = undefined; engine.stopTreatMode(); controller.start(); }
        return controller.isActive() ? '已开启钓鱼。' : '暂时无法开启钓鱼。';
      case 'setFishingCasual':
      case 'setFishingFocus':
        controller.setRuleMode(action === 'setFishingCasual' ? 'casual' : 'focus');
        return '已切换钓鱼模式。';
      case 'wearCrown':
      case 'removeCrown':
        if (!this.fishing.crownUnlocked) return '尚未解锁黄金皇冠。';
        controller.setWearCrown(action === 'wearCrown');
        return action === 'wearCrown' ? '已戴上黄金皇冠。' : '已摘下黄金皇冠。';
      case 'useGoldRod':
      case 'useNormalRod':
        if (!this.fishing.goldRodUnlocked) return '尚未解锁黄金鱼竿。';
        controller.setUseGoldRod(action === 'useGoldRod');
        return '已切换鱼竿。';
      case 'exchangeTreat':
        if (!flavor || !flavors.includes(flavor)) return '请选择猫条口味。';
        return controller.exchangeTreat(flavor) ? '已兑换猫条。' : '食材不足，暂时无法兑换。';
      case 'feedTreat':
        if (!flavor || !flavors.includes(flavor)) return '请选择猫条口味。';
        if (this.feeding) return '小猫正在吃猫条。';
        return controller.feedTreat(flavor) ? '小猫开始吃猫条。' : '暂时无法喂猫条。';
      default:
        return '未知猫咪玩法操作。';
    }
  }

  hitRegions(host: HTMLElement): Region[] {
    const { left, top, width, height } = host.getBoundingClientRect();
    if (!width || !height) return [];
    const regions: Region[] = [];
    for (const element of [this.toolbar, this.choice]) {
      const rect = element.getBoundingClientRect();
      if (rect.width && rect.height) regions.push([(rect.left - left) / width, (rect.top - top) / height, rect.width / width, rect.height / height]);
    }
    const bounds = this.controller?.isActive() ? this.controller.getVisualHorizontalBounds?.() : null;
    if (bounds) {
      const start = Math.max(0, bounds.left / width);
      const end = Math.min(1, bounds.right / width);
      if (end > start) regions.push([start, 0, end - start, 1]);
    }
    return regions;
  }
}

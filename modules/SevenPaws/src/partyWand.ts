import { invoke } from '@tauri-apps/api/core';
import type { SocialState } from './socialBridge';
import type { Vec2 } from './pounceTrajectories';
import { PARTY_WAND_BEAT_MS, planPartyAttempt, samplePartyFeather } from './partyWandMotion';
import './partyWand.css';

export interface WandCue {
  number: number; at_ms: number; from: number; dodge: number; target: number;
  open_ms: number; close_ms: number; drift: number; pattern: number;
}

export interface WandScore {
  user_id: string; name: string; rank: number; catches: number; attempts: number;
  last_beat: number; last_hit: number;
}

export interface WandRound {
  id: string; mode: 'party' | 'practice' | 'free'; starts_at: number; ends_at: number;
  beats?: WandCue[]; rankings?: WandScore[]; last_beat?: number; first_beat?: number;
  bonuses?: { early_ms: number; late_ms: number };
}

export interface WandState {
  server_ms: number; received_ms?: number; owned: boolean; round: WandRound | null;
  free_practice?: boolean;
  free_practice_goal?: { min_attempts: number; max_catches: number };
  training: { points: number; reach: number; timing: number; daily_points: number; daily_limit?: number };
  last_practice: { id: string; attempts: number; catches: number; point: boolean; cancelled: boolean } | null;
}

export interface PartyWandFrame {
  round: WandRound;
  cue: WandCue;
  previous?: WandCue;
  elapsed: number;
  feather: Vec2;
  owner: string;
  localHit?: boolean;
}

export function createPartyWand(stage: HTMLElement, canPlay: () => boolean,
  onPhase: (phase: 'idle' | 'countdown' | 'playing') => void, renderCats: (frame: PartyWandFrame) => void) {
  const status = document.createElement('div');
  status.className = 'party-wand';
  status.hidden = true;
  stage.append(status);

  let round: WandRound | null = null;
  let owner = '';
  let clock = 0;
  let syncedAt = 0;
  let receivedServer = -1;
  let attempted = -1;
  let localResult: { beat: number; hit: boolean } | undefined;
  let frame = 0;
  let phase: 'idle' | 'countdown' | 'playing' = 'idle';
  const cues = new Map<number, WandCue>();
  let featherPosition: Vec2 | null = null;
  let overlayBusy = false;
  let overlayShown = false;
  let overlayUpdated = -Infinity;

  function syncOverlay() {
    if (overlayBusy || (!featherPosition && !overlayShown)) return;
    const point = featherPosition;
    overlayShown = !!point;
    overlayBusy = true;
    overlayUpdated = performance.now();
    void invoke('set_party_wand_position', { point: point ? [point.x, point.y] : null })
      .catch(() => undefined).finally(() => {
        overlayBusy = false;
        if (!featherPosition && overlayShown) syncOverlay();
      });
  }

  function changePhase(next: typeof phase) {
    if (phase === next) return;
    phase = next;
    onPhase(next);
  }

  function suspend() {
    cancelAnimationFrame(frame);
    frame = 0;
    status.hidden = true;
    featherPosition = null;
    syncOverlay();
    changePhase('idle');
  }

  function draw() {
    frame = 0;
    const now = clock + performance.now() - syncedAt;
    if (!canPlay() || !round || now >= round.ends_at * 1000) { suspend(); return; }
    const started = now >= round.starts_at * 1000;
    changePhase(started ? 'playing' : 'countdown');
    status.hidden = false;
    const seconds = Math.max(0, Math.ceil(((started ? round.ends_at : round.starts_at) * 1000 - now) / 1000));
    const time = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
    const score = round.rankings?.find(item => item.user_id === owner)?.catches ?? 0;
    const text = '整点逗猫棒 · ' + (started ? `剩余 ${time} · 扑中 ${score}` : `${time} 后开始`);
    if (status.textContent !== text) status.textContent = text;
    status.classList.toggle('party-wand-ending', started && seconds <= 10);
    if (started) {
      const beat = Math.floor((now - round.starts_at * 1000) / PARTY_WAND_BEAT_MS);
      const cue = cues.get(beat);
      const previous = cues.get(beat - 1);
      for (const index of cues.keys()) if (index < beat - 1) cues.delete(index);
      if (cue) {
        const elapsed = now - cue.at_ms;
        const feather = samplePartyFeather(cue, elapsed, previous);
        const bounds = stage.getBoundingClientRect();
        featherPosition = { x: (bounds.left + bounds.width * feather.x / 1000) / innerWidth,
          y: (bounds.top + bounds.height * feather.y) / innerHeight };
        if (performance.now() - overlayUpdated >= 32) syncOverlay();
        renderCats({ round, cue, previous, elapsed, feather, owner,
          localHit: localResult?.beat === beat ? localResult.hit : undefined });
        const attempt = planPartyAttempt(round.id, cue, owner);
        if (beat > attempted && beat >= (round.first_beat ?? 0) && elapsed >= attempt.landing &&
            elapsed - attempt.landing < 420) {
          attempted = beat;
          const roundId = round.id;
          const account = owner;
          void invoke<{ hit: boolean }>('submit_wand_pounce', { command: {
            round: roundId, beat, aim: attempt.aim, at_ms: cue.at_ms + attempt.landing,
          } }).then(result => {
            if (owner === account && round?.id === roundId && attempted === beat) localResult = { beat, hit: result.hit };
          }).catch(error => console.warn('[SevenPaws] 聚会扑抓未同步', error));
        }
      } else {
        featherPosition = null;
        syncOverlay();
      }
    }
    frame = requestAnimationFrame(draw);
  }

  return {
    update(state: SocialState) {
      const nextOwner = state.connected ? state.me?.user_id ?? '' : '';
      const wand = nextOwner ? state.wand : undefined;
      const next = wand?.round?.mode === 'party' ? wand.round : null;
      if (nextOwner !== owner || next?.id !== round?.id) {
        attempted = -1;
        localResult = undefined;
        receivedServer = -1;
        cues.clear();
        suspend();
      }
      owner = nextOwner;
      round = next;
      attempted = Math.max(attempted, round?.last_beat ?? -1);
      for (const cue of round?.beats ?? []) cues.set(cue.number, cue);
      if (wand && wand.server_ms !== receivedServer) {
        receivedServer = wand.server_ms;
        const received = wand.received_ms ? Math.max(0, Date.now() - wand.received_ms) : 0;
        clock = wand.server_ms + received;
        syncedAt = performance.now();
      }
      if (!frame) draw();
    },
    suspend,
    destroy() { suspend(); status.remove(); },
  };
}

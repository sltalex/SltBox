export type PartyTouch = 'head' | 'chin' | 'nose' | 'pat' | 'tail';
export type PartyProp = 'none' | 'cushion' | 'book' | 'scratcher';
export type PartyPairMode = 'groom' | 'fight' | 'beside' | 'cotype';

export interface PartyPair {
  id: string;
  kind: PartyPairMode;
  actor: string;
  target: string;
  started_ms: number;
  expires_ms: number | null;
}

export interface PartyYarn {
  id: string;
  turn: number;
  from: string;
  to: string;
  started_ms: number;
  ready_ms: number;
  expires_ms: number;
}

export interface PartyTouchEvent {
  id: string;
  kind: PartyTouch;
  actor: string;
  target: string;
  pet_x: number;
  at_ms: number;
}

export interface PartyInteractions {
  server_ms: number;
  received_ms?: number;
  pair: PartyPair | null;
  yarn: PartyYarn | null;
  yarn_owned: boolean;
  props: Record<string, Exclude<PartyProp, 'none'>>;
  touches: PartyTouchEvent[];
}

export type PartyInteractionCommand =
  | { kind: 'touch'; target: string; gesture: PartyTouch; pet_x: number }
  | { kind: 'pair'; target: string; mode: PartyPairMode }
  | { kind: 'pair_end'; pair: string }
  | { kind: 'prop'; mode: PartyProp }
  | { kind: 'yarn_start' }
  | { kind: 'yarn_pass'; ball: string; turn: number };

export const partyProps = [
  ['none', '无道具'], ['cushion', '猫窝'], ['book', '翻页小书'], ['scratcher', '猫抓板'],
] as const;

export const partyPairs = [
  ['groom', '互相舔毛'], ['fight', '快速拍爪'], ['beside', '并排陪坐'], ['cotype', '共敲键盘'],
] as const;

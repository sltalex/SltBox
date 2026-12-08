import type { StandaloneAccessoryPayload } from './plazaAccessory';

// Standalone accessory catalog from KuroCat v5.2.2 (MIT).
export const STANDALONE_ACCESSORY_CATALOG: Record<string, StandaloneAccessoryPayload> = {
  'KCA-WITCH': {
    slot: 'headTop',
    accessoryId: 'witch-hat',
    name: '星夜小巫师帽',
    color: '#2d214a',
    accent: '#f5c842',
    dimensions: ['3d', '2d'],
  },
  'KCA-BERET': {
    slot: 'headTop',
    accessoryId: 'beret',
    name: '法式奶油贝雷帽',
    color: '#c44552',
    accent: '#f5d27a',
    dimensions: ['3d', '2d'],
  },
  'KCA-SPROUT': {
    slot: 'headTop',
    accessoryId: 'sprout',
    name: '幸运小发芽',
    color: '#66cc52',
    accent: '#b4f06c',
    dimensions: ['3d', '2d'],
  },
  'KCA-HALO': {
    slot: 'headTop',
    accessoryId: 'halo',
    name: '浮空天使光环',
    color: '#ffe066',
    accent: '#fff6c2',
    dimensions: ['3d'],
  },
  'KCA-STRAW': {
    slot: 'headTop',
    accessoryId: 'straw-hat',
    name: '夏日海风草帽',
    color: '#e9c87b',
    accent: '#d9483b',
    dimensions: ['3d', '2d'],
  },
  'KCA-FISH': {
    slot: 'headTop',
    accessoryId: 'fish-clip',
    name: '招财小鱼发卡',
    color: '#48b8e8',
    accent: '#ffe27a',
    dimensions: ['2d'],
  },
  'KCA-CHEF': {
    slot: 'headTop',
    accessoryId: 'chef-hat',
    name: '小主厨高帽',
    color: '#f8f9fc',
    accent: '#e2e6f0',
    dimensions: ['3d', '2d'],
  },
  'KCA-BUCKET': {
    slot: 'headTop',
    accessoryId: 'bucket-hat',
    name: '软萌奶酪渔夫帽',
    color: '#f0d89c',
    accent: '#c45b47',
    dimensions: ['3d', '2d'],
  },
  'KCA-SHADES': {
    slot: 'face',
    accessoryId: 'pixel-shades',
    name: '大佬像素黑超墨镜',
    color: '#111218',
    accent: '#ffffff',
    dimensions: ['3d', '2d'],
  },
  'KCA-GLASSES': {
    slot: 'face',
    accessoryId: 'round-glasses',
    name: '学霸金丝圆框眼镜',
    color: '#e6be5a',
    accent: '#9fdcff',
    dimensions: ['3d', '2d'],
  },
  'KCA-BLUSH': {
    slot: 'face',
    accessoryId: 'heart-blush',
    name: '星光爱心腮红贴',
    color: '#ff7fa8',
    accent: '#ffe27a',
    dimensions: ['2d'],
  },
  'KCA-BOWTIE': {
    slot: 'neck',
    accessoryId: 'red-bowtie',
    name: '绅士丝绒蝴蝶领结',
    color: '#d93b48',
    accent: '#f5c842',
    dimensions: ['3d', '2d'],
  },
};

export const STANDALONE_ACCESSORY_BY_ID: Record<string, StandaloneAccessoryPayload> = Object.fromEntries(
  Object.values(STANDALONE_ACCESSORY_CATALOG).map((item) => [item.accessoryId, item]),
);


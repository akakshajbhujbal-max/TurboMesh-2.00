import type { GameLength, ModelQuality, ProjectKind } from '../../shared/types';
import type { IconName } from './ui';

export interface KindInfo {
  title: string;
  hint: string;
  icon: IconName;
  placeholder: string;
  examples: string[];
  /** The label of the assets tab. */
  assets: string;
}

export const KINDS: Record<ProjectKind, KindInfo> = {
  game3d: {
    title: '3D game',
    hint: 'Unreal Engine game with models made in Blender',
    icon: 'game3d',
    assets: 'Models',
    placeholder: 'A third-person adventure on a small island at dusk. Collect three lanterns and light the old beacon…',
    examples: [
      'A cozy third-person island game: collect three lanterns and light the beacon',
      'A first-person escape room inside a clockwork tower with five puzzles',
      'A story-driven exploration game across six chapters in a drowned city',
    ],
  },
  game2d: {
    title: '2D game',
    hint: 'Playable in the studio, made with web technology (2D, or 3D with three.js)',
    icon: 'game2d',
    assets: 'Art',
    placeholder: 'A pixel-art platformer where a fox collects stars and avoids bats across ten levels…',
    examples: [
      'A neon space shooter with waves, upgrades and a boss every fifth wave',
      'A top-down dungeon crawler with keys, doors and three enemy types',
      'A cozy puzzle game about pushing crates, with 20 handcrafted levels',
    ],
  },
  model3d: {
    title: '3D model',
    hint: 'Dense, game-ready models you can download',
    icon: 'model3d',
    assets: 'Models',
    placeholder: 'A weathered bronze lantern with glass panes and a candle, very detailed…',
    examples: [
      'An ornate treasure chest with iron straps, studs and a brass lock',
      'A mossy boulder with cracks and layered strata',
      'A set of five medieval tavern props: mug, barrel, stool, candle, plate',
    ],
  },
  model2d: {
    title: '2D art',
    hint: 'Sprites, icons and illustrations as SVG and PNG',
    icon: 'model2d',
    assets: 'Art',
    placeholder: 'A set of eight fantasy potion icons with a consistent glossy style…',
    examples: [
      'A cute robot character sprite in four poses',
      'Twelve tile-able dungeon floor and wall tiles',
      'A sunset mountain landscape background for a game menu',
    ],
  },
};

export const LENGTHS: { id: GameLength; title: string; hint: string }[] = [
  { id: 'short', title: 'Short', hint: 'About 10 to 20 minutes. Fewest tokens.' },
  { id: 'standard', title: 'Standard', hint: 'About 30 to 60 minutes.' },
  { id: 'long', title: 'Long', hint: 'About 2 to 4 hours, built from chapters and data.' },
  { id: 'epic', title: 'Epic', hint: '8 hours or more, built from systems and data.' },
];

export const QUALITIES: { id: ModelQuality; title: string; hint: string }[] = [
  { id: 'standard', title: 'Standard', hint: 'Clean game-ready meshes. Props up to about 30k triangles.' },
  { id: 'high', title: 'High', hint: 'Dense and smooth. Props 60k to 250k triangles.' },
  { id: 'ultra', title: 'Ultra', hint: 'Showcase density. Hero props up to 1.2M triangles.' },
];

/** Each kind of project has its own accent colour. */
export const KIND_COLOR: Record<ProjectKind, string> = { game3d: '#3ecf9b', game2d: '#7aa2ff', model3d: '#ffb454', model2d: '#ff7eb6' };

export const isGame = (kind: ProjectKind) => kind === 'game3d' || kind === 'game2d';
export const is3d = (kind: ProjectKind) => kind === 'game3d' || kind === 'model3d';


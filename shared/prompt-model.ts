/**
 * Turns a sentence such as "a tall weathered oak barrel with four hoops, very detailed" into one of the
 * studio's model recipes and its settings. It is plain keyword matching: it contains no model and
 * cannot understand anything outside the recipes, and it says so when nothing matches. The result is
 * shown to the person before anything is built, so a wrong reading is seen and corrected.
 */
import type { ModelQuality, ModelTemplate } from './types';

export interface Interpretation {
  template: string;
  title: string;
  params: Record<string, number | string>;
  quality: ModelQuality | null;
  name: string;
  /** What was understood, in plain words. */
  notes: string[];
}

export type Interpreted = { ok: true; value: Interpretation } | { ok: false; reason: string };

const WORDS: Record<string, string[]> = {
  vase: ['vase', 'urn', 'amphora', 'bottle', 'jar', 'pot', 'jug', 'bowl', 'pitcher', 'flask', 'potion', 'vessel', 'pottery'],
  rock: ['rock', 'boulder', 'stone', 'pebble', 'cliff', 'crag', 'rubble'],
  crate: ['crate', 'box', 'cargo', 'container', 'shipping'],
  barrel: ['barrel', 'keg', 'cask', 'drum', 'tun'],
  chest: ['chest', 'treasure', 'trunk', 'coffer', 'strongbox'],
  column: ['column', 'pillar', 'colonnade', 'greek', 'roman', 'doric', 'temple'],
  sword: ['sword', 'blade', 'dagger', 'knife', 'saber', 'sabre', 'katana', 'falchion', 'longsword', 'rapier', 'weapon'],
  mushroom: ['mushroom', 'toadstool', 'fungus', 'fungi', 'shroom', 'amanita'],
  lantern: ['lantern', 'lamp', 'light', 'candle'],
};

/** Words that pick an option of a recipe's choice setting. */
const OPTION_WORDS: Record<string, Record<string, string[]>> = {
  glaze: { terracotta: ['terracotta', 'clay', 'red', 'orange'], celadon: ['celadon', 'green', 'jade'], cobalt: ['cobalt', 'blue', 'navy'], ivory: ['ivory', 'white', 'cream'], obsidian: ['obsidian', 'black', 'dark'] },
  wood: { oak: ['oak', 'wooden', 'wood'], pine: ['pine', 'light', 'pale', 'fresh', 'new'], walnut: ['walnut', 'dark'], driftwood: ['driftwood', 'weathered', 'old', 'worn', 'grey', 'gray', 'rotten'], mahogany: ['mahogany', 'red', 'reddish', 'rich'] },
  metal: { iron: ['iron', 'rusty', 'cast'], bronze: ['bronze', 'copper'], brass: ['brass', 'yellow'], gold: ['gold', 'golden'], steel: ['steel', 'silver', 'shiny', 'polished'], 'black steel': ['black', 'dark', 'blackened'] },
  fittings: { brass: ['brass'], gold: ['gold', 'golden'], bronze: ['bronze'], iron: ['iron'] },
  stone: { granite: ['granite', 'grey', 'gray'], sandstone: ['sandstone', 'sandy', 'tan', 'desert'], slate: ['slate', 'bluish'], basalt: ['basalt', 'volcanic', 'black', 'dark'], mossy: ['mossy', 'moss', 'green', 'overgrown'] },
  marble: { white: ['white', 'pure'], cream: ['cream', 'beige', 'ivory'], grey: ['grey', 'gray'], rose: ['rose', 'pink'] },
  variety: { amanita: ['amanita', 'red', 'spotted', 'fly', 'poisonous'], brown: ['brown', 'edible', 'porcini'], purple: ['purple', 'violet', 'magic'], orange: ['orange', 'chanterelle'] },
  style: {
    amphora: ['amphora', 'handles'], urn: ['urn'], bottle: ['bottle', 'flask', 'potion'], bowl: ['bowl', 'dish'],
    boulder: ['boulder', 'big'], shard: ['shard', 'spike', 'spire', 'jagged', 'crystal'], pebble: ['pebble', 'smooth', 'river'],
    arming: ['arming'], longsword: ['longsword', 'long'], falchion: ['falchion', 'curved', 'machete'], dagger: ['dagger', 'knife', 'short'],
  },
};

const SIZE_KEYS = ['height', 'length', 'size', 'width'];
const UNIT_METRES: Record<string, number> = { m: 1, meter: 1, meters: 1, metre: 1, metres: 1, cm: 0.01, centimeter: 0.01, centimeters: 0.01, mm: 0.001, ft: 0.3048, foot: 0.3048, feet: 0.3048, inch: 0.0254, inches: 0.0254, in: 0.0254 };
const NUMBERS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, twenty: 20 };

const tokens = (text: string) => text.toLowerCase().replace(/[^a-z0-9.\s-]+/g, ' ').split(/\s+/).filter(Boolean);
const clamp = (v: number, low: number, high: number) => Math.max(low, Math.min(high, v));
const titleCase = (text: string) => text.replace(/\b\w/g, (c) => c.toUpperCase());

export function interpretPrompt(prompt: string, templates: ModelTemplate[]): Interpreted {
  const words = tokens(prompt);
  if (words.length < 1) return { ok: false, reason: 'Describe what you want, for example “a weathered oak barrel with four hoops”.' };
  // The recipe whose word appears first (and most) wins; the noun is usually near the end, so later words weigh more.
  let best: { id: string; score: number; word: string } | null = null;
  for (const template of templates) {
    for (const word of WORDS[template.id] ?? [template.id]) {
      const at = words.findIndex((w) => w === word || w === `${word}s` || w === `${word}es`);
      if (at >= 0) {
        const score = 1 + at / words.length + (word === template.id ? 0.5 : 0);
        if (!best || score > best.score) best = { id: template.id, score, word };
      }
    }
  }
  if (!best) {
    const known = templates.map((t) => t.title.toLowerCase()).join(', ');
    return {
      ok: false,
      reason: `No built-in recipe matches this. The recipes are: ${known}. For anything else, use “From image” with a picture of it, or ask the agent in the chat.`,
    };
  }
  const template = templates.find((t) => t.id === best!.id)!;
  const notes: string[] = [`Matched “${best.word}” to the ${template.title.toLowerCase()} recipe.`];
  const params: Record<string, number | string> = {};
  for (const p of template.params) params[p.key] = p.default;

  // Choice settings: the option named most specifically in the text.
  for (const p of template.params) {
    if (p.type !== 'choice' || !p.options) continue;
    const table = OPTION_WORDS[p.key] ?? {};
    let hit: { option: string; score: number } | null = null;
    for (const option of p.options) {
      const own = tokens(option);
      const synonyms = [...own, ...(table[option] ?? [])];
      for (const word of synonyms) {
        const at = words.indexOf(word);
        if (at < 0) continue;
        // The option's own name beats a loose synonym such as "dark" or "red".
        const score = (own.includes(word) ? 2 : 1) + (1 - at / words.length) * 0.1;
        if (!hit || score > hit.score) hit = { option, score };
      }
    }
    if (hit) {
      params[p.key] = hit.option;
      notes.push(`${p.label}: ${hit.option}.`);
    }
  }

  // Size: "1.2 m", "30 cm", "6 feet".
  const sizeKey = SIZE_KEYS.find((k) => template.params.some((p) => p.key === k && p.type === 'number'));
  const sizeParam = template.params.find((p) => p.key === sizeKey);
  const measured = /(\d+(?:\.\d+)?)\s*(m|meters?|metres?|cm|centimeters?|mm|ft|feet|foot|inch(?:es)?|in)\b/i.exec(prompt);
  if (sizeParam && measured) {
    const metres = Number(measured[1]) * (UNIT_METRES[measured[2]!.toLowerCase()] ?? 1);
    params[sizeParam.key] = clamp(metres, sizeParam.min!, sizeParam.max!);
    notes.push(`${sizeParam.label}: ${Number(Number(params[sizeParam.key]).toFixed(2))}.`);
  } else if (sizeParam) {
    const factor = words.some((w) => ['huge', 'giant', 'enormous', 'massive', 'large', 'big', 'tall', 'long'].includes(w))
      ? words.some((w) => ['huge', 'giant', 'enormous', 'massive'].includes(w)) ? 1.8 : 1.4
      : words.some((w) => ['tiny', 'miniature'].includes(w)) ? 0.4
        : words.some((w) => ['small', 'little', 'short', 'compact'].includes(w)) ? 0.65 : 1;
    if (factor !== 1) {
      params[sizeParam.key] = clamp(Number(sizeParam.default) * factor, sizeParam.min!, sizeParam.max!);
      notes.push(`${sizeParam.label}: ${Number(Number(params[sizeParam.key]).toFixed(2))} (from the size words).`);
    }
  }
  const wide = words.some((w) => ['wide', 'fat', 'round', 'plump', 'broad'].includes(w)), slim = words.some((w) => ['slim', 'thin', 'narrow', 'slender'].includes(w));
  const width = template.params.find((p) => p.key === 'width' && p.key !== sizeKey);
  if (width && (wide || slim)) {
    params[width.key] = clamp(Number(width.default) * (wide ? 1.35 : 0.7), width.min!, width.max!);
    notes.push(`${width.label}: ${Number(Number(params[width.key]).toFixed(2))}.`);
  }

  // Counts: "four hoops", "20 flutes", "no lock", "three mushrooms".
  for (const p of template.params) {
    if (p.type !== 'number' || SIZE_KEYS.includes(p.key)) continue;
    const names = [p.key, ...tokens(p.label).filter((w) => w.length > 3 && !['smooth', 'size'].includes(w))].map((w) => w.replace(/s$/, ''));
    for (let i = 0; i < words.length; i++) {
      const word = words[i]!.replace(/s$/, '');
      if (!names.includes(word) && !(p.key === 'clusters' && word === 'mushroom') && !(p.key === 'braces' && word === 'brace')) continue;
      // The number may stand a word or two earlier: "four iron hoops".
      const back = [words[i - 1], words[i - 2], words[i - 3]];
      const numeric = back.map((w) => (w === undefined ? NaN : (NUMBERS[w] ?? (/^\d+$/.test(w) ? Number(w) : NaN)))).find((n) => Number.isFinite(n));
      const before = back.find((w) => w === 'no' || w === 'without');
      const n = numeric ?? NaN;
      if (Number.isFinite(n)) {
        params[p.key] = clamp(Math.round(n), p.min!, p.max!);
        notes.push(`${p.label}: ${params[p.key]}.`);
      } else if (before === 'no' || before === 'without') {
        params[p.key] = p.min!;
        notes.push(`${p.label}: none.`);
      }
    }
  }
  if (template.id === 'chest' && /\b(no|without)\s+(a\s+)?lock\b/i.test(prompt)) params.lock = 0;

  let quality: ModelQuality | null = null;
  if (/\b(ultra|extremely detailed|insanely|showcase|hero|max(imum)? detail)\b/i.test(prompt)) quality = 'ultra';
  else if (/\b(low[- ]poly|simple|basic|light)\b/i.test(prompt)) quality = 'standard';
  else if (/\b(detailed|high[- ]poly|high[- ]quality|realistic|dense|intricate)\b/i.test(prompt)) quality = 'high';
  if (quality) notes.push(`Detail: ${quality}.`);

  const name = titleCase(words.filter((w) => !['a', 'an', 'the', 'with', 'and', 'of', 'very', 'make', 'me'].includes(w) && !/^\d/.test(w)).slice(0, 4).join(' ')) || template.title;
  return { ok: true, value: { template: template.id, title: template.title, params, quality, name: name.slice(0, 60), notes } };
}

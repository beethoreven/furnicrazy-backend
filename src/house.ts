import { ContentError, createMatch, loadScene, type SceneFile } from 'furnicrazy-core';
import { allModes, makeRules, objectRules, readyFurniture } from 'furnicrazy-core/content';

const MOST_ISSUES = 8;

/** Reads a house that a player brought, and tries whether a full match can begin in it. */
export function checkedHouse(text: string): { house: SceneFile; issues: [] } | { house: null; issues: string[] } {
  try {
    const scene = loadScene(text, objectRules);
    const kinds = readyFurniture();
    const eight = Array.from({ length: 8 }, (_, i) => kinds[i % kinds.length]!);
    for (const mode of allModes) createMatch(scene, makeRules({ ...mode.rules, furniture: 12 }), eight, kinds, 1);
    return { house: JSON.parse(text) as SceneFile, issues: [] };
  } catch (error) {
    if (!(error instanceof ContentError)) throw error;
    const { issues } = error;
    const rest = issues.length - MOST_ISSUES;
    return { house: null, issues: rest > 0 ? [...issues.slice(0, MOST_ISSUES), `and ${rest} more`] : issues };
  }
}

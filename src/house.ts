import type { SceneFile } from 'furnicrazy-core';
import { problemsWith } from 'furnicrazy-core/content';

const MOST_ISSUES = 8;

/** Reads a house that a player brought. Tells only the first problems if there are many. */
export function checkedHouse(text: string): { house: SceneFile; issues: [] } | { house: null; issues: string[] } {
  const issues = problemsWith(text);
  if (issues.length === 0) return { house: JSON.parse(text) as SceneFile, issues: [] };
  const rest = issues.length - MOST_ISSUES;
  return { house: null, issues: rest > 0 ? [...issues.slice(0, MOST_ISSUES), `and ${rest} more`] : issues };
}

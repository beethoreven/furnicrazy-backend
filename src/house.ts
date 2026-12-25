import type { SceneFile } from 'furnicrazy-core';
import { problemsWith } from 'furnicrazy-core/content';

const MOST_ISSUES = 8;
/** Names from the file are part of what is told about it, however long they are there. */
const LONGEST_ISSUE = 200;

/** Of many problems with a file only the first ones, and none longer than it takes to find what is meant. */
export function inShort(issues: string[]): string[] {
  const rest = issues.length - MOST_ISSUES;
  const first = issues.slice(0, MOST_ISSUES).map((issue) => (issue.length > LONGEST_ISSUE ? `${issue.slice(0, LONGEST_ISSUE - 1)}…` : issue));
  return rest > 0 ? [...first, `and ${rest} more`] : first;
}

/** Reads a house that a player brought. */
export function checkedHouse(text: string): { house: SceneFile; issues: [] } | { house: null; issues: string[] } {
  const issues = problemsWith(text);
  return issues.length === 0 ? { house: JSON.parse(text) as SceneFile, issues: [] } : { house: null, issues: inShort(issues) };
}

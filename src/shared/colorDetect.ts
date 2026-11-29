import type { ChapterMeta, CourseColor, CourseNode } from './types';

function countBranching(node: CourseNode, counts: { wBranches: number; bBranches: number }) {
  if (node.children.length > 1) {
    if (node.turn === 'w') {
      counts.wBranches += node.children.length - 1;
    } else {
      counts.bBranches += node.children.length - 1;
    }
  }
  for (const child of node.children) {
    countBranching(child, counts);
  }
}

export function detectChapterColor(
  headers: Record<string, string>,
  root: CourseNode,
): CourseColor {
  const headerText = [
    headers.ChapterName,
    headers.Event,
    headers.Annotator,
    headers.Opening,
    headers.Variation,
  ]
    .filter(Boolean)
    .join(' ');

  const explicitWhite = /\b(for\s+white|white\s+repertoire|play(?:ing)?\s+(?:as\s+)?white)\b/i.test(
    headerText,
  );
  const explicitBlack = /\b(for\s+black|black\s+repertoire|play(?:ing)?\s+(?:as\s+)?black)\b/i.test(
    headerText,
  );

  if (explicitWhite && !explicitBlack) return 'white';
  if (explicitBlack && !explicitWhite) return 'black';

  // Check branching asymmetry: repertoire side typically has 1 move per node, opponent branches.
  const counts = { wBranches: 0, bBranches: 0 };
  countBranching(root, counts);

  if (counts.bBranches > counts.wBranches) {
    return 'white';
  }
  if (counts.wBranches > counts.bBranches) {
    return 'black';
  }

  // Secondary header hint: standalone "White" or "Black" keyword in Event/Annotator
  const softWhite = /\bwhite\b/i.test(headerText);
  const softBlack = /\bblack\b/i.test(headerText);
  if (softWhite && !softBlack) return 'white';
  if (softBlack && !softWhite) return 'black';

  // Check start turn for custom FEN positions
  if (root.ply === 0 && root.children.length === 1 && root.turn === 'b') {
    return 'black';
  }

  return 'white';
}

export function detectCourseColor(chapters: Pick<ChapterMeta, 'detectedColor'>[]): CourseColor {
  if (chapters.length === 0) return 'white';
  let whiteCount = 0;
  let blackCount = 0;
  for (const ch of chapters) {
    if (ch.detectedColor === 'white') whiteCount++;
    else if (ch.detectedColor === 'black') blackCount++;
    else if (ch.detectedColor === 'both') return 'both';
  }
  const totalColored = whiteCount + blackCount;
  if (whiteCount > 0 && blackCount > 0 && totalColored > 0) {
    const dominantRatio = Math.max(whiteCount, blackCount) / totalColored;
    if (dominantRatio < 0.75) {
      return 'both';
    }
  }
  return blackCount > whiteCount ? 'black' : 'white';
}

export function resolveChapterColor(
  courseColor: CourseColor,
  chapterColorOverride?: CourseColor | null,
  chapterDetectedColor?: CourseColor,
): CourseColor {
  return (
    chapterColorOverride ??
    (courseColor === 'both' && chapterDetectedColor && chapterDetectedColor !== 'both'
      ? chapterDetectedColor
      : courseColor)
  );
}

export interface TextChunk {
  index: number;
  content: string;
  charStart: number;
  charEnd: number;
}

export interface ChunkOptions {
  maxChars?: number;
  overlapChars?: number;
}

/**
 * Placeholder document chunking interface for Flux Nex Core (study & research).
 * Full semantic/structural chunking will be implemented in a subsequent milestone.
 */
export function chunkDocument(text: string, _options?: ChunkOptions): TextChunk[] {
  const trimmed = text.trim();
  if (!trimmed) {
    return [];
  }
  return [
    {
      index: 0,
      content: trimmed,
      charStart: 0,
      charEnd: trimmed.length,
    },
  ];
}

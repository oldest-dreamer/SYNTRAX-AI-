import {
  memo,
  useEffect,
  useId,
  useMemo,
  useState,
  type KeyboardEvent,
} from 'react';
import {
  Activity,
  ChevronLeft,
  ChevronRight,
  GitBranch,
  Grid3X3,
  Network,
  Pause,
  Play,
  RotateCcw,
} from 'lucide-react';
import { useTheme } from './ThemeContext';

export type FluxVizType = 'dp_table' | 'graph' | 'tree';

export interface NormalizedVizNode {
  id: string;
  label: string;
  value?: string;
  x?: number;
  y?: number;
}

export interface NormalizedVizEdge {
  from: string;
  to: string;
  weight?: string;
  directed?: boolean;
  relaxed?: boolean;
  active?: boolean;
}

export interface NormalizedCellCoord {
  row: number;
  col: number;
}

export interface NormalizedVizStep {
  title: string;
  explanation: string;
  /** 2D matrix of display strings; 1D DP arrays are normalized to a 1-row matrix */
  table?: string[][];
  isOneDimensional?: boolean;
  rowLabels?: string[];
  colLabels?: string[];
  targetCells: NormalizedCellCoord[];
  sourceCells: NormalizedCellCoord[];
  nodes: NormalizedVizNode[];
  edges: NormalizedVizEdge[];
  visited: Set<string>;
  current: Set<string>;
  frontierLabel: string;
  queueOrStack?: string[];
  relaxedEdgeKeys: Set<string>;
  activeEdgeKeys: Set<string>;
}

export interface NormalizedFluxViz {
  type: FluxVizType;
  title: string;
  directed: boolean;
  weighted: boolean;
  rootId?: string;
  steps: NormalizedVizStep[];
}

const SPEED_OPTIONS = [
  { label: '0.5x', multiplier: 0.5, intervalMs: 2400 },
  { label: '1x', multiplier: 1, intervalMs: 1200 },
  { label: '2x', multiplier: 2, intervalMs: 600 },
] as const;

function asSafeString(value: unknown, maxLen = 120): string {
  if (typeof value === 'string') return value.trim().slice(0, maxLen);
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return '';
}

function formatCellValue(value: unknown): string {
  if (value === null || value === undefined) return '·';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '∞';
    if (Math.abs(value) >= 1e9) return value > 0 ? '∞' : '-∞';
    return String(value);
  }
  if (typeof value === 'boolean') return value ? 'T' : 'F';
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return '·';
    if (/^(inf|infinity|\+inf)$/i.test(trimmed)) return '∞';
    if (/^(-inf|-infinity)$/i.test(trimmed)) return '-∞';
    return trimmed.slice(0, 18);
  }
  return '·';
}

function edgeKey(from: string, to: string, directed: boolean): string {
  if (directed) return `${from}->${to}`;
  return from <= to ? `${from}--${to}` : `${to}--${from}`;
}

function parseNodesList(raw: unknown): NormalizedVizNode[] {
  if (!Array.isArray(raw)) return [];
  const result: NormalizedVizNode[] = [];
  const seen = new Set<string>();

  for (const item of raw) {
    if (typeof item === 'string' || typeof item === 'number') {
      const id = String(item).trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      result.push({ id, label: id });
      continue;
    }
    if (typeof item !== 'object' || item === null) continue;
    const rec = item as Record<string, unknown>;
    const id = asSafeString(rec.id ?? rec.node ?? rec.name ?? rec.label, 32);
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const label = asSafeString(rec.label ?? rec.name ?? id, 32) || id;
    const rawVal = rec.value ?? rec.dist ?? rec.distance ?? rec.cost ?? rec.sublabel ?? rec.dp;
    const value =
      rawVal !== undefined && rawVal !== null && String(rawVal).trim() !== ''
        ? formatCellValue(rawVal)
        : undefined;
    const x = typeof rec.x === 'number' && Number.isFinite(rec.x) ? rec.x : undefined;
    const y = typeof rec.y === 'number' && Number.isFinite(rec.y) ? rec.y : undefined;

    result.push({ id, label, value, x, y });
  }
  return result.slice(0, 24);
}

function parseEdgesList(raw: unknown): NormalizedVizEdge[] {
  if (!Array.isArray(raw)) return [];
  const result: NormalizedVizEdge[] = [];

  for (const item of raw) {
    if (Array.isArray(item) && item.length >= 2) {
      const from = asSafeString(item[0], 32);
      const to = asSafeString(item[1], 32);
      if (!from || !to) continue;
      const weight =
        item.length >= 3 && item[2] !== undefined && item[2] !== null
          ? asSafeString(item[2], 16)
          : undefined;
      result.push({ from, to, weight });
      continue;
    }
    if (typeof item !== 'object' || item === null) continue;
    const rec = item as Record<string, unknown>;
    const from = asSafeString(rec.from ?? rec.u ?? rec.source ?? rec.parent, 32);
    const to = asSafeString(rec.to ?? rec.v ?? rec.target ?? rec.child, 32);
    if (!from || !to) continue;

    const rawW = rec.weight ?? rec.w ?? rec.cost ?? rec.label;
    const weight =
      rawW !== undefined && rawW !== null && String(rawW).trim() !== ''
        ? asSafeString(rawW, 16)
        : undefined;

    result.push({
      from,
      to,
      weight,
      directed: typeof rec.directed === 'boolean' ? rec.directed : undefined,
      relaxed: rec.relaxed === true || rec.inPath === true || rec.highlight === true,
      active: rec.active === true || rec.current === true,
    });
  }
  return result.slice(0, 64);
}

function parseEdgeKeySet(raw: unknown, directed: boolean): Set<string> {
  const keys = new Set<string>();
  if (!Array.isArray(raw)) return keys;
  for (const item of raw) {
    if (Array.isArray(item) && item.length >= 2) {
      const u = asSafeString(item[0], 32);
      const v = asSafeString(item[1], 32);
      if (u && v) keys.add(edgeKey(u, v, directed));
    } else if (typeof item === 'object' && item !== null) {
      const rec = item as Record<string, unknown>;
      const u = asSafeString(rec.from ?? rec.u ?? rec.source, 32);
      const v = asSafeString(rec.to ?? rec.v ?? rec.target, 32);
      if (u && v) keys.add(edgeKey(u, v, directed));
    }
  }
  return keys;
}

function parseCoord(item: unknown, is1D: boolean): NormalizedCellCoord | null {
  if (typeof item === 'number' && Number.isInteger(item) && item >= 0) {
    return { row: 0, col: item };
  }
  if (Array.isArray(item)) {
    if (item.length >= 2 && Number.isInteger(item[0]) && Number.isInteger(item[1])) {
      return { row: Number(item[0]), col: Number(item[1]) };
    }
    if (item.length === 1 && Number.isInteger(item[0])) {
      return { row: 0, col: Number(item[0]) };
    }
    return null;
  }
  if (typeof item === 'object' && item !== null) {
    const rec = item as Record<string, unknown>;
    const r = rec.row ?? rec.r ?? rec.i;
    const c = rec.col ?? rec.c ?? rec.j ?? rec.index ?? rec.idx;
    if (typeof r === 'number' && typeof c === 'number' && Number.isInteger(r) && Number.isInteger(c)) {
      return { row: r, col: c };
    }
    if (is1D && typeof c === 'number' && Number.isInteger(c)) {
      return { row: 0, col: c };
    }
    if (is1D && typeof r === 'number' && Number.isInteger(r)) {
      return { row: 0, col: r };
    }
  }
  return null;
}

function parseActiveCells(
  raw: unknown,
  is1D: boolean
): { targetCells: NormalizedCellCoord[]; sourceCells: NormalizedCellCoord[] } {
  const targetCells: NormalizedCellCoord[] = [];
  const sourceCells: NormalizedCellCoord[] = [];

  if (!raw) return { targetCells, sourceCells };

  // Preferred structured object: { target: [r, c], sources: [[r1, c1], ...] }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    const rawTarget = rec.target ?? rec.current ?? rec.computed ?? rec.dest;
    if (rawTarget !== undefined) {
      if (
        Array.isArray(rawTarget) &&
        rawTarget.length > 0 &&
        (Array.isArray(rawTarget[0]) || typeof rawTarget[0] === 'object')
      ) {
        for (const item of rawTarget) {
          const coord = parseCoord(item, is1D);
          if (coord) targetCells.push(coord);
        }
      } else {
        const single = parseCoord(rawTarget, is1D);
        if (single) targetCells.push(single);
      }
    }

    const rawSources = rec.sources ?? rec.from ?? rec.transitions ?? rec.deps ?? rec.parents;
    if (Array.isArray(rawSources)) {
      // Distinguish single [r, c] coordinate vs array of coords [[r, c], ...]
      if (
        !is1D &&
        rawSources.length === 2 &&
        typeof rawSources[0] === 'number' &&
        typeof rawSources[1] === 'number'
      ) {
        const single = parseCoord(rawSources, false);
        if (single) sourceCells.push(single);
      } else {
        for (const item of rawSources) {
          const coord = parseCoord(item, is1D);
          if (coord) sourceCells.push(coord);
        }
      }
    } else if (rawSources !== undefined) {
      const single = parseCoord(rawSources, is1D);
      if (single) sourceCells.push(single);
    }

    return { targetCells, sourceCells };
  }

  // Array form: either [{ row, col, role: 'source'|'target' }, ...] or [[r, c], ...]
  if (Array.isArray(raw)) {
    const hasExplicitRoles = raw.some(
      (item) => typeof item === 'object' && item !== null && !Array.isArray(item) && ('role' in item || 'type' in item)
    );

    if (hasExplicitRoles) {
      for (const item of raw) {
        if (typeof item !== 'object' || item === null) continue;
        const rec = item as Record<string, unknown>;
        const coord = parseCoord(rec, is1D);
        if (!coord) continue;
        const role = String(rec.role ?? rec.type ?? '').toLowerCase();
        if (role === 'source' || role === 'from' || role === 'prev' || role === 'dependency') {
          sourceCells.push(coord);
        } else {
          targetCells.push(coord);
        }
      }
      return { targetCells, sourceCells };
    }

    const parsedCoords: NormalizedCellCoord[] = [];
    for (const item of raw) {
      const coord = parseCoord(item, is1D);
      if (coord) parsedCoords.push(coord);
    }
    // If multiple unlabeled coords are given, treat the last one as the newly computed cell and earlier ones as sources
    if (parsedCoords.length === 1) {
      targetCells.push(parsedCoords[0]);
    } else if (parsedCoords.length > 1) {
      targetCells.push(parsedCoords[parsedCoords.length - 1]);
      sourceCells.push(...parsedCoords.slice(0, -1));
    }
  }

  return { targetCells, sourceCells };
}

function parseTableData(raw: unknown): { table: string[][]; is1D: boolean } | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;

  const is2D = raw.some((item) => Array.isArray(item));
  if (!is2D) {
    const row = raw.slice(0, 20).map((cell) => formatCellValue(cell));
    return row.length > 0 ? { table: [row], is1D: true } : null;
  }

  const rows: string[][] = [];
  let maxCols = 0;
  for (const rowItem of raw.slice(0, 14)) {
    if (!Array.isArray(rowItem)) continue;
    const formatted = rowItem.slice(0, 20).map((cell) => formatCellValue(cell));
    maxCols = Math.max(maxCols, formatted.length);
    rows.push(formatted);
  }
  if (rows.length === 0 || maxCols === 0) return null;
  for (const row of rows) {
    while (row.length < maxCols) {
      row.push('·');
    }
  }
  return { table: rows, is1D: rows.length === 1 };
}

function parseFrontier(raw: unknown): { label: string; items?: string[] } {
  if (raw === undefined || raw === null) {
    return { label: 'Frontier' };
  }
  if (Array.isArray(raw)) {
    return {
      label: 'Queue / Stack',
      items: raw
        .slice(0, 24)
        .map((item) => {
          if (typeof item === 'object' && item !== null) {
            const rec = item as Record<string, unknown>;
            const node = asSafeString(rec.node ?? rec.id ?? rec.label, 20);
            const dist = rec.dist ?? rec.d ?? rec.cost ?? rec.weight ?? rec.priority;
            if (node && dist !== undefined) return `${node} (${formatCellValue(dist)})`;
            return asSafeString(JSON.stringify(item), 24);
          }
          return formatCellValue(item);
        })
        .filter(Boolean),
    };
  }
  if (typeof raw === 'object') {
    const rec = raw as Record<string, unknown>;
    const label = asSafeString(rec.label ?? rec.type ?? rec.name, 28) || 'Queue / Stack';
    const itemsRaw = rec.items ?? rec.values ?? rec.elements;
    if (Array.isArray(itemsRaw)) {
      return {
        label,
        items: itemsRaw.slice(0, 24).map((it) => formatCellValue(it)),
      };
    }
  }
  return { label: 'Frontier' };
}

function tryCleanJsonParse(rawCode: string): unknown {
  const trimmed = rawCode.trim().replace(/^\uFEFF/, '');
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    // Minor repair: strip trailing commas before } or ]
    const withoutTrailingCommas = trimmed.replace(/,\s*([}\]])/g, '$1');
    try {
      return JSON.parse(withoutTrailingCommas);
    } catch {
      return null;
    }
  }
}

export function parseFluxVizPayload(rawCode: string): NormalizedFluxViz | null {
  const parsed = tryCleanJsonParse(rawCode);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return null;
  }

  const root = parsed as Record<string, unknown>;
  const rawType = String(root.type ?? '').trim().toLowerCase();
  if (rawType !== 'dp_table' && rawType !== 'graph' && rawType !== 'tree') {
    return null;
  }
  const type = rawType as FluxVizType;

  if (!Array.isArray(root.steps) || root.steps.length === 0) {
    return null;
  }

  const topNodes = parseNodesList(root.nodes);
  const topEdges = parseEdgesList(root.edges);
  const topRowLabels = Array.isArray(root.rowLabels)
    ? root.rowLabels.map((l) => asSafeString(l, 20))
    : undefined;
  const topColLabels = Array.isArray(root.colLabels)
    ? root.colLabels.map((l) => asSafeString(l, 20))
    : undefined;

  const hasAnyDirectedEdge =
    root.directed === true ||
    topEdges.some((e) => e.directed === true);
  const directed = type === 'tree' ? false : hasAnyDirectedEdge;

  let weighted = root.weighted === true || topEdges.some((e) => Boolean(e.weight));
  const steps: NormalizedVizStep[] = [];
  let lastTable: { table: string[][]; is1D: boolean } | null = null;
  let lastNodes: NormalizedVizNode[] = topNodes;
  let lastEdges: NormalizedVizEdge[] = topEdges;

  for (let i = 0; i < root.steps.length && steps.length < 40; i++) {
    const rawStep = root.steps[i];
    if (typeof rawStep !== 'object' || rawStep === null) continue;
    const s = rawStep as Record<string, unknown>;

    const title = asSafeString(s.title, 120) || `Step ${i + 1}`;
    const explanation = asSafeString(s.explanation ?? s.note ?? s.description, 480);

    // Table parsing (carry forward prior table if omitted on a commentary step)
    const parsedTable = parseTableData(s.table);
    const activeTable = parsedTable ?? lastTable;
    if (parsedTable) {
      lastTable = parsedTable;
    }

    const rowLabels = Array.isArray(s.rowLabels)
      ? s.rowLabels.map((l) => asSafeString(l, 20))
      : topRowLabels;
    const colLabels = Array.isArray(s.colLabels)
      ? s.colLabels.map((l) => asSafeString(l, 20))
      : topColLabels;

    const { targetCells, sourceCells } = parseActiveCells(
      s.activeCells,
      Boolean(activeTable?.is1D)
    );

    // Graph/Tree nodes & edges (merge step updates cleanly with top-level topology)
    const stepNodes = parseNodesList(s.nodes);
    const stepEdges = parseEdgesList(s.edges);
    if (stepEdges.some((e) => Boolean(e.weight))) {
      weighted = true;
    }

    let resolvedNodes = stepNodes.length > 0 ? stepNodes : lastNodes;
    const resolvedEdges = stepEdges.length > 0 ? stepEdges : lastEdges;

    // Auto-derive nodes from edges if the model only emitted edges
    if (resolvedNodes.length === 0 && resolvedEdges.length > 0) {
      const derivedIds = new Set<string>();
      for (const e of resolvedEdges) {
        derivedIds.add(e.from);
        derivedIds.add(e.to);
      }
      resolvedNodes = Array.from(derivedIds).map((id) => ({ id, label: id }));
    } else if (resolvedNodes.length > 0 && resolvedEdges.length > 0) {
      // Ensure any endpoint referenced by an edge exists in resolvedNodes
      const existingIds = new Set(resolvedNodes.map((n) => n.id));
      const extras: NormalizedVizNode[] = [];
      for (const e of resolvedEdges) {
        if (!existingIds.has(e.from)) {
          existingIds.add(e.from);
          extras.push({ id: e.from, label: e.from });
        }
        if (!existingIds.has(e.to)) {
          existingIds.add(e.to);
          extras.push({ id: e.to, label: e.to });
        }
      }
      if (extras.length > 0) {
        resolvedNodes = [...resolvedNodes, ...extras].slice(0, 24);
      }
    }

    if (stepNodes.length > 0) lastNodes = resolvedNodes;
    if (stepEdges.length > 0) lastEdges = resolvedEdges;

    const visited = new Set<string>();
    if (Array.isArray(s.visited)) {
      for (const v of s.visited) {
        const id = asSafeString(v, 32);
        if (id) visited.add(id);
      }
    }

    const current = new Set<string>();
    if (Array.isArray(s.current)) {
      for (const c of s.current) {
        const id = asSafeString(c, 32);
        if (id) current.add(id);
      }
    } else if (s.current !== undefined && s.current !== null) {
      const id = asSafeString(s.current, 32);
      if (id) current.add(id);
    }

    const stepDirected =
      directed || resolvedEdges.some((e) => e.directed === true);
    const relaxedEdgeKeys = parseEdgeKeySet(s.relaxedEdges, stepDirected);
    const activeEdgeKeys = parseEdgeKeySet(s.activeEdges, stepDirected);
    for (const e of resolvedEdges) {
      const k = edgeKey(e.from, e.to, e.directed ?? stepDirected);
      if (e.relaxed) relaxedEdgeKeys.add(k);
      if (e.active) activeEdgeKeys.add(k);
    }

    const frontier = parseFrontier(s.queueOrStack ?? s.queue ?? s.stack ?? s.frontier);

    if (type === 'dp_table' && !activeTable) {
      continue;
    }
    if ((type === 'graph' || type === 'tree') && resolvedNodes.length === 0) {
      continue;
    }

    steps.push({
      title,
      explanation,
      table: activeTable?.table,
      isOneDimensional: activeTable?.is1D,
      rowLabels,
      colLabels,
      targetCells,
      sourceCells,
      nodes: resolvedNodes,
      edges: resolvedEdges,
      visited,
      current,
      frontierLabel: frontier.label,
      queueOrStack: frontier.items,
      relaxedEdgeKeys,
      activeEdgeKeys,
    });
  }

  if (steps.length === 0) {
    return null;
  }

  const defaultTitle =
    type === 'dp_table'
      ? 'Dynamic Programming Dry-Run'
      : type === 'tree'
        ? 'Tree Traversal Dry-Run'
        : 'Graph Algorithm Dry-Run';

  return {
    type,
    title: asSafeString(root.title, 100) || defaultTitle,
    directed,
    weighted,
    rootId: asSafeString(root.root ?? root.rootId, 32) || undefined,
    steps,
  };
}

interface NodePosition {
  x: number;
  y: number;
}

const SVG_WIDTH = 640;
const SVG_HEIGHT = 320;

/**
 * Deterministic, collision-free auto-layout for Trees (hierarchical BFS levels)
 * and Graphs (explicit coordinates if supplied, else balanced circular/spring layout).
 */
function computeLayout(
  type: 'graph' | 'tree',
  nodes: readonly NormalizedVizNode[],
  edges: readonly NormalizedVizEdge[],
  preferredRootId?: string
): Map<string, NodePosition> {
  const positions = new Map<string, NodePosition>();
  if (nodes.length === 0) return positions;

  // Respect explicit coordinates if all nodes provide numeric x & y
  const allHaveCoords = nodes.every(
    (n) => typeof n.x === 'number' && typeof n.y === 'number'
  );
  if (allHaveCoords) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const n of nodes) {
      minX = Math.min(minX, n.x!);
      maxX = Math.max(maxX, n.x!);
      minY = Math.min(minY, n.y!);
      maxY = Math.max(maxY, n.y!);
    }
    const spanX = Math.max(1, maxX - minX);
    const spanY = Math.max(1, maxY - minY);
    const padX = 72;
    const padY = 56;
    for (const n of nodes) {
      const nx = nodes.length === 1 ? SVG_WIDTH / 2 : padX + ((n.x! - minX) / spanX) * (SVG_WIDTH - padX * 2);
      const ny = nodes.length === 1 ? SVG_HEIGHT / 2 : padY + ((n.y! - minY) / spanY) * (SVG_HEIGHT - padY * 2);
      positions.set(n.id, { x: nx, y: ny });
    }
    return positions;
  }

  if (type === 'tree') {
    const inDegree = new Map<string, number>();
    const adj = new Map<string, string[]>();
    for (const n of nodes) {
      inDegree.set(n.id, 0);
      adj.set(n.id, []);
    }
    for (const e of edges) {
      if (adj.has(e.from) && adj.has(e.to)) {
        adj.get(e.from)!.push(e.to);
        adj.get(e.to)!.push(e.from);
        inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1);
      }
    }

    const rootId =
      (preferredRootId && adj.has(preferredRootId) ? preferredRootId : null) ??
      nodes.find((n) => (inDegree.get(n.id) ?? 0) === 0)?.id ??
      nodes[0].id;

    // BFS levels from root (also handles disconnected forests cleanly)
    const levels: string[][] = [];
    const seen = new Set<string>();
    const queue: Array<{ id: string; depth: number }> = [{ id: rootId, depth: 0 }];
    seen.add(rootId);

    const enqueueComponent = (startId: string) => {
      queue.push({ id: startId, depth: 0 });
      seen.add(startId);
    };

    while (queue.length > 0 || seen.size < nodes.length) {
      if (queue.length === 0) {
        const nextUnseen = nodes.find((n) => !seen.has(n.id));
        if (!nextUnseen) break;
        enqueueComponent(nextUnseen.id);
      }
      const curr = queue.shift()!;
      if (!levels[curr.depth]) levels[curr.depth] = [];
      levels[curr.depth].push(curr.id);
      for (const nbr of adj.get(curr.id) ?? []) {
        if (!seen.has(nbr)) {
          seen.add(nbr);
          queue.push({ id: nbr, depth: curr.depth + 1 });
        }
      }
    }

    const padX = 58;
    const padY = 48;
    const usableW = SVG_WIDTH - padX * 2;
    const usableH = SVG_HEIGHT - padY * 2;
    const depthCount = Math.max(1, levels.length);

    levels.forEach((levelNodes, depth) => {
      const y =
        depthCount === 1
          ? SVG_HEIGHT / 2
          : padY + (depth / (depthCount - 1)) * usableH;
      const count = levelNodes.length;
      levelNodes.forEach((nodeId, idx) => {
        const x =
          count === 1
            ? SVG_WIDTH / 2
            : padX + ((idx + 0.5) / count) * usableW;
        positions.set(nodeId, { x, y });
      });
    });

    return positions;
  }

  // Graph Mode: Clean symmetrical ellipse layout (guaranteed zero overlap, crisp edge readability)
  const count = nodes.length;
  if (count === 1) {
    positions.set(nodes[0].id, { x: SVG_WIDTH / 2, y: SVG_HEIGHT / 2 });
    return positions;
  }
  if (count === 2) {
    positions.set(nodes[0].id, { x: SVG_WIDTH * 0.3, y: SVG_HEIGHT / 2 });
    positions.set(nodes[1].id, { x: SVG_WIDTH * 0.7, y: SVG_HEIGHT / 2 });
    return positions;
  }

  const cx = SVG_WIDTH / 2;
  const cy = SVG_HEIGHT / 2;
  const rx = Math.min(235, 130 + count * 14);
  const ry = Math.min(115, 76 + count * 5);

  nodes.forEach((n, idx) => {
    // Start at top-left (-150 deg) so node 0 / S naturally sits on the left/top
    const angle = -Math.PI * 0.85 + (idx / count) * Math.PI * 2;
    positions.set(n.id, {
      x: cx + rx * Math.cos(angle),
      y: cy + ry * Math.sin(angle),
    });
  });

  return positions;
}

export interface AlgoVisualizerProps {
  code: string;
  isStreamingIncomplete?: boolean;
  printMode?: boolean;
}

export const AlgoVisualizer = memo(function AlgoVisualizer({
  code,
  isStreamingIncomplete = false,
  printMode = false,
}: AlgoVisualizerProps) {
  const { theme } = useTheme();
  const isDark = theme === 'dark';
  const reactId = useId().replace(/[^a-zA-Z0-9_-]/g, '');

  const parsed = useMemo(() => {
    if (isStreamingIncomplete) return null;
    return parseFluxVizPayload(code);
  }, [code, isStreamingIncomplete]);

  const [stepIndex, setStepIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [speedIdx, setSpeedIdx] = useState<number>(1); // Default 1x

  // Clamp stepIndex when payload changes
  useEffect(() => {
    setStepIndex(0);
    setIsPlaying(false);
  }, [code]);

  const totalSteps = parsed?.steps.length ?? 0;
  const safeStepIndex = totalSteps > 0 ? Math.min(stepIndex, totalSteps - 1) : 0;
  const currentStep = parsed?.steps[safeStepIndex] ?? null;

  // Auto-playback timer
  useEffect(() => {
    if (!isPlaying || !parsed || totalSteps <= 1) return;
    const intervalMs = SPEED_OPTIONS[speedIdx]?.intervalMs ?? 1200;
    const timer = window.setInterval(() => {
      setStepIndex((prev) => {
        if (prev >= totalSteps - 1) {
          setIsPlaying(false);
          return prev;
        }
        return prev + 1;
      });
    }, intervalMs);

    return () => window.clearInterval(timer);
  }, [isPlaying, parsed, speedIdx, totalSteps]);

  // Memoize SVG layout using union of all step nodes/edges so node positions never jump between steps
  const stableGraphLayout = useMemo(() => {
    if (!parsed || (parsed.type !== 'graph' && parsed.type !== 'tree')) {
      return new Map<string, NodePosition>();
    }
    const mergedNodeMap = new Map<string, NormalizedVizNode>();
    const mergedEdges: NormalizedVizEdge[] = [];
    const seenEdge = new Set<string>();
    for (const st of parsed.steps) {
      for (const n of st.nodes) {
        if (!mergedNodeMap.has(n.id)) {
          mergedNodeMap.set(n.id, n);
        }
      }
      for (const e of st.edges) {
        const k = edgeKey(e.from, e.to, e.directed ?? parsed.directed);
        if (!seenEdge.has(k)) {
          seenEdge.add(k);
          mergedEdges.push(e);
        }
      }
    }
    return computeLayout(
      parsed.type,
      Array.from(mergedNodeMap.values()),
      mergedEdges,
      parsed.rootId
    );
  }, [parsed]);

  // Mid-stream calm placeholder (never flashes raw broken JSON while streaming)
  if (isStreamingIncomplete) {
    if (printMode) return null;
    return (
      <div className="my-3.5 max-w-full rounded-2xl overflow-hidden border border-[var(--flux-border)] dark:border-cyan-400/25 bg-[var(--flux-surface-solid)] dark:bg-[#070c18] px-4 py-3 flex items-center gap-2.5 text-xs text-[var(--flux-ink-muted)]">
        <Activity
          className="w-4 h-4 text-cyan-500 dark:text-cyan-400 animate-pulse shrink-0"
          aria-hidden="true"
        />
        <span className="font-medium text-[var(--flux-ink-secondary)]">
          Building interactive algorithm dry-run trace…
        </span>
      </div>
    );
  }

  // Graceful fallback: hide malformed JSON blocks cleanly without crashing the message
  if (!parsed || !currentStep) {
    return null;
  }

  // Clean light-mode print snapshot for PDF export
  if (printMode) {
    return (
      <div className="my-3 p-3.5 rounded-xl border border-slate-300 bg-slate-50 space-y-2 text-xs text-slate-900">
        <div className="font-semibold text-slate-900">
          Algorithm Dry-Run: {parsed.title} ({parsed.steps.length} steps)
        </div>
        <ol className="list-decimal list-outside pl-9 tabular-nums overflow-visible space-y-1 text-[11.5px] leading-relaxed text-slate-700">
          {parsed.steps.map((st, idx) => (
            <li key={idx}>
              <span className="font-semibold text-slate-900">{st.title}</span>
              {st.explanation ? ` — ${st.explanation}` : ''}
            </li>
          ))}
        </ol>
      </div>
    );
  }

  const TypeIcon =
    parsed.type === 'dp_table'
      ? Grid3X3
      : parsed.type === 'tree'
        ? GitBranch
        : Network;

  const typeLabel =
    parsed.type === 'dp_table'
      ? 'DP Table'
      : parsed.type === 'tree'
        ? 'Tree Trace'
        : 'Graph Trace';

  function handleTogglePlay() {
    if (totalSteps <= 1) return;
    if (isPlaying) {
      setIsPlaying(false);
    } else {
      if (safeStepIndex >= totalSteps - 1) {
        setStepIndex(0);
      }
      setIsPlaying(true);
    }
  }

  function handleStepBack() {
    setIsPlaying(false);
    setStepIndex((prev) => Math.max(0, prev - 1));
  }

  function handleStepForward() {
    setIsPlaying(false);
    setStepIndex((prev) => Math.min(totalSteps - 1, prev + 1));
  }

  function handleReset() {
    setIsPlaying(false);
    setStepIndex(0);
  }

  function handleCardKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      handleStepBack();
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      handleStepForward();
    } else if (event.key === ' ') {
      event.preventDefault();
      handleTogglePlay();
    }
  }

  // Build quick lookup sets for DP cells
  const targetCellSet = new Set(
    currentStep.targetCells.map((c) => `${c.row}:${c.col}`)
  );
  const sourceCellSet = new Set(
    currentStep.sourceCells.map((c) => `${c.row}:${c.col}`)
  );

  // Build frontier set for graph/tree node highlighting
  const frontierNodeIds = new Set<string>();
  if (currentStep.queueOrStack) {
    for (const item of currentStep.queueOrStack) {
      const token = item.split(/[\s(:]/)[0]?.trim();
      if (token) frontierNodeIds.add(token);
      frontierNodeIds.add(item.trim());
    }
  }

  // Bidirectional edge detection so curved arcs/offset labels never collide
  const directedEdgePresence = new Set<string>();
  if (parsed.type === 'graph') {
    for (const e of currentStep.edges) {
      directedEdgePresence.add(`${e.from}->${e.to}`);
    }
  }

  const arrowDefaultId = `flux-arrow-def-${reactId}`;
  const arrowActiveId = `flux-arrow-act-${reactId}`;
  const glowFilterId = `flux-viz-glow-${reactId}`;

  return (
    <section
      aria-label={`Interactive dry-run visualizer: ${parsed.title}`}
      tabIndex={0}
      onKeyDown={handleCardKeyDown}
      className="my-3.5 max-w-full min-w-0 rounded-2xl overflow-hidden border border-[var(--flux-border-strong)] dark:border-cyan-400/30 bg-[#ffffff] dark:bg-[#070c18] shadow-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/70"
    >
      {/* Top Header Strip */}
      <div className="relative flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-[var(--flux-border)] bg-[#f4f8ff] dark:bg-[#0b1326]">
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-[1.5px] bg-gradient-to-r from-cyan-400/70 via-violet-500/70 to-emerald-400/70"
        />
        <div className="flex items-center gap-2 min-w-0">
          <TypeIcon
            className="w-4 h-4 text-cyan-600 dark:text-cyan-400 shrink-0"
            aria-hidden="true"
          />
          <h4 className="text-xs sm:text-[13px] font-semibold text-[var(--flux-ink-primary)] truncate">
            {parsed.title}
          </h4>
        </div>

        {/* Clean Unboxed Metadata */}
        <div className="flex items-center gap-2 text-[11px] text-[var(--flux-ink-muted)] font-mono tabular-nums shrink-0">
          <span>{typeLabel}</span>
          <span aria-hidden="true">·</span>
          <span className="text-[var(--flux-accent-ink)] font-semibold">
            Step {safeStepIndex + 1} / {totalSteps}
          </span>
        </div>
      </div>

      {/* Main Visual Stage */}
      <div className="p-4 sm:p-5 space-y-4">
        {/* DP TABLE MODE */}
        {parsed.type === 'dp_table' && currentStep.table && (
          <div className="space-y-3">
            {/* Non-hue-only Legend */}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[var(--flux-ink-muted)]">
              <span className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="inline-block w-3 h-3 rounded border border-violet-500 bg-violet-500/25"
                />
                <span>Source transition (from)</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="inline-block w-3 h-3 rounded border border-cyan-500 dark:border-emerald-400 bg-cyan-500/25 dark:bg-emerald-500/25 shadow-[0_0_8px_rgba(0,240,255,0.5)]"
                />
                <span>Computed cell (new)</span>
              </span>
            </div>

            <div className="overflow-x-auto pb-1">
              <table className="border-separate border-spacing-1.5 mx-auto font-mono tabular-nums text-xs sm:text-sm">
                <thead>
                  <tr>
                    {!currentStep.isOneDimensional && (
                      <th className="min-w-[2rem] px-2 py-1 text-[10px] font-medium text-[var(--flux-ink-muted)] text-right whitespace-nowrap tabular-nums">
                        i \ j
                      </th>
                    )}
                    {currentStep.table[0].map((_cell, colIdx) => (
                      <th
                        key={`col-${colIdx}`}
                        className="min-w-[46px] px-2 py-1 text-[11px] font-medium text-[var(--flux-ink-muted)] text-center whitespace-nowrap tabular-nums"
                      >
                        {currentStep.colLabels?.[colIdx] || String(colIdx)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {currentStep.table.map((row, rowIdx) => (
                    <tr key={`row-${rowIdx}`}>
                      {!currentStep.isOneDimensional && (
                        <th className="min-w-[2rem] px-2 py-1.5 text-[11px] font-medium text-[var(--flux-ink-muted)] text-right whitespace-nowrap tabular-nums">
                          {currentStep.rowLabels?.[rowIdx] || String(rowIdx)}
                        </th>
                      )}
                      {row.map((cellVal, colIdx) => {
                        const key = `${rowIdx}:${colIdx}`;
                        const isTarget = targetCellSet.has(key);
                        const isSource = !isTarget && sourceCellSet.has(key);

                        let cellClasses =
                          'border-[var(--flux-border)] bg-[#f8fbff] dark:bg-[#0d152a] text-[var(--flux-ink-primary)]';
                        if (isTarget) {
                          cellClasses =
                            'border-cyan-500 dark:border-emerald-400 bg-cyan-500/15 dark:bg-emerald-500/20 text-cyan-950 dark:text-emerald-100 font-bold shadow-[0_0_18px_-4px_rgba(0,240,255,0.65)] scale-[1.03]';
                        } else if (isSource) {
                          cellClasses =
                            'border-violet-500 dark:border-violet-400 bg-violet-500/15 dark:bg-violet-500/25 text-violet-950 dark:text-violet-100 font-semibold shadow-[0_0_14px_-5px_rgba(168,85,247,0.65)]';
                        }

                        return (
                          <td
                            key={key}
                            className={`relative min-w-[48px] h-11 px-2.5 py-1.5 text-center whitespace-nowrap tabular-nums rounded-xl border transition-all duration-200 ${cellClasses}`}
                          >
                            <span>{cellVal}</span>
                            {isTarget && (
                              <span
                                className="block text-[9px] leading-none font-sans font-semibold text-cyan-700 dark:text-emerald-300 mt-0.5"
                                aria-label="Newly computed cell"
                              >
                                new
                              </span>
                            )}
                            {isSource && (
                              <span
                                className="block text-[9px] leading-none font-sans font-semibold text-violet-700 dark:text-violet-300 mt-0.5"
                                aria-label="Transition source cell"
                              >
                                src
                              </span>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TREE & GRAPH MODE */}
        {(parsed.type === 'graph' || parsed.type === 'tree') && (
          <div className="space-y-3">
            {/* Non-hue-only Legend */}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[var(--flux-ink-muted)]">
              <span className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="inline-block w-3 h-3 rounded-full border-2 border-cyan-500 bg-cyan-500/25"
                />
                <span>Active node</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="inline-block w-3 h-3 rounded-full border-2 border-emerald-500 bg-emerald-500/25"
                />
                <span>Visited / settled</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="inline-block w-3 h-3 rounded-full border-2 border-violet-500 bg-violet-500/25"
                />
                <span>In frontier</span>
              </span>
            </div>

            <div className="rounded-xl border border-[var(--flux-border)] bg-[#f8fbff] dark:bg-[#090f20] overflow-hidden">
              <svg
                viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
                role="img"
                aria-label={`${parsed.title} — ${currentStep.title}`}
                className="w-full h-auto max-h-[340px] block select-none"
              >
                <defs>
                  <marker
                    id={arrowDefaultId}
                    viewBox="0 0 10 10"
                    refX="9"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto-start-reverse"
                  >
                    <path
                      d="M 0 1.5 L 9 5 L 0 8.5 z"
                      fill={isDark ? '#475569' : '#94a3b8'}
                    />
                  </marker>
                  <marker
                    id={arrowActiveId}
                    viewBox="0 0 10 10"
                    refX="9"
                    refY="5"
                    markerWidth="6.5"
                    markerHeight="6.5"
                    orient="auto-start-reverse"
                  >
                    <path
                      d="M 0 1.5 L 9 5 L 0 8.5 z"
                      fill={isDark ? '#00f0ff' : '#0891b2'}
                    />
                  </marker>
                  <filter id={glowFilterId} x="-35%" y="-35%" width="170%" height="170%">
                    <feGaussianBlur stdDeviation="3.2" result="blur" />
                    <feMerge>
                      <feMergeNode in="blur" />
                      <feMergeNode in="SourceGraphic" />
                    </feMerge>
                  </filter>
                </defs>

                {/* Subtle Blueprint Dot Grid */}
                <g opacity={isDark ? 0.14 : 0.2}>
                  {Array.from({ length: 13 }).map((_, gx) =>
                    Array.from({ length: 6 }).map((__, gy) => (
                      <circle
                        key={`g-${gx}-${gy}`}
                        cx={32 + gx * 48}
                        cy={28 + gy * 52}
                        r="1"
                        fill={isDark ? '#38bdf8' : '#64748b'}
                      />
                    ))
                  )}
                </g>

                {/* Edges */}
                <g>
                  {currentStep.edges.map((edge, idx) => {
                    const p1 = stableGraphLayout.get(edge.from);
                    const p2 = stableGraphLayout.get(edge.to);
                    if (!p1 || !p2) return null;

                    const isDirectedEdge = edge.directed ?? parsed.directed;
                    const k = edgeKey(edge.from, edge.to, isDirectedEdge);
                    const isRelaxed =
                      Boolean(edge.relaxed) || currentStep.relaxedEdgeKeys.has(k);
                    const isActiveEdge =
                      Boolean(edge.active) || currentStep.activeEdgeKeys.has(k);
                    const isHighlighted = isRelaxed || isActiveEdge;

                    const dx = p2.x - p1.x;
                    const dy = p2.y - p1.y;
                    const dist = Math.hypot(dx, dy) || 1;
                    const ux = dx / dist;
                    const uy = dy / dist;

                    const nodeRadius = 21;
                    const startX = p1.x + ux * nodeRadius;
                    const startY = p1.y + uy * nodeRadius;
                    const endOffset = isDirectedEdge ? nodeRadius + 5 : nodeRadius;
                    const endX = p2.x - ux * endOffset;
                    const endY = p2.y - uy * endOffset;

                    // Offset curved path slightly if reverse edge also exists
                    const hasReverse =
                      isDirectedEdge &&
                      directedEdgePresence.has(`${edge.to}->${edge.from}`);
                    const perpX = -uy;
                    const perpY = ux;
                    const curveOffset = hasReverse ? 22 : 0;
                    const midX = (startX + endX) / 2 + perpX * curveOffset;
                    const midY = (startY + endY) / 2 + perpY * curveOffset;

                    const strokeColor = isRelaxed
                      ? isDark
                        ? '#10b981'
                        : '#059669'
                      : isActiveEdge
                        ? isDark
                          ? '#00f0ff'
                          : '#0284c7'
                        : isDark
                          ? '#334155'
                          : '#cbd5e1';

                    const pathD = hasReverse
                      ? `M ${startX} ${startY} Q ${midX} ${midY} ${endX} ${endY}`
                      : `M ${startX} ${startY} L ${endX} ${endY}`;

                    const labelX = hasReverse ? midX : (startX + endX) / 2 + perpX * 10;
                    const labelY = hasReverse ? midY : (startY + endY) / 2 + perpY * 10;

                    return (
                      <g key={`edge-${idx}-${edge.from}-${edge.to}`}>
                        <path
                          d={pathD}
                          fill="none"
                          stroke={strokeColor}
                          strokeWidth={isHighlighted ? 2.8 : 1.75}
                          strokeLinecap="round"
                          markerEnd={
                            isDirectedEdge
                              ? `url(#${isHighlighted ? arrowActiveId : arrowDefaultId})`
                              : undefined
                          }
                          filter={isHighlighted && isDark ? `url(#${glowFilterId})` : undefined}
                        />
                        {edge.weight && (
                          <g transform={`translate(${labelX}, ${labelY})`}>
                            <rect
                              x={-Math.max(12, edge.weight.length * 4.5 + 6)}
                              y={-9}
                              width={Math.max(24, edge.weight.length * 9 + 12)}
                              height={18}
                              rx={6}
                              fill={
                                isHighlighted
                                  ? isDark
                                    ? '#082f49'
                                    : '#ecfeff'
                                  : isDark
                                    ? '#0f172a'
                                    : '#ffffff'
                              }
                              stroke={strokeColor}
                              strokeWidth={1}
                            />
                            <text
                              textAnchor="middle"
                              dominantBaseline="central"
                              fontSize="10.5"
                              fontFamily="JetBrains Mono, ui-monospace, monospace"
                              fontWeight={isHighlighted ? 700 : 500}
                              fill={
                                isHighlighted
                                  ? isDark
                                    ? '#67e8f9'
                                    : '#0e7490'
                                  : isDark
                                    ? '#cbd5e1'
                                    : '#334155'
                              }
                            >
                              {edge.weight}
                            </text>
                          </g>
                        )}
                      </g>
                    );
                  })}
                </g>

                {/* Nodes */}
                <g>
                  {currentStep.nodes.map((node) => {
                    const pos = stableGraphLayout.get(node.id);
                    if (!pos) return null;

                    const isCurrent = currentStep.current.has(node.id);
                    const isVisited = currentStep.visited.has(node.id);
                    const isFrontier =
                      !isCurrent && !isVisited && frontierNodeIds.has(node.id);

                    const fill = isCurrent
                      ? isDark
                        ? '#083344'
                        : '#cffafe'
                      : isVisited
                        ? isDark
                          ? '#064e3b'
                          : '#d1fae5'
                        : isFrontier
                          ? isDark
                            ? '#2e1065'
                            : '#ede9fe'
                          : isDark
                            ? '#111933'
                            : '#ffffff';

                    const stroke = isCurrent
                      ? isDark
                        ? '#00f0ff'
                        : '#0891b2'
                      : isVisited
                        ? isDark
                          ? '#10b981'
                          : '#059669'
                        : isFrontier
                          ? isDark
                            ? '#a855f7'
                            : '#7c3aed'
                          : isDark
                            ? '#475569'
                            : '#94a3b8';

                    const textFill = isCurrent
                      ? isDark
                        ? '#ecfeff'
                        : '#083344'
                      : isVisited
                        ? isDark
                          ? '#d1fae5'
                          : '#064e3b'
                        : isFrontier
                          ? isDark
                            ? '#f3e8ff'
                            : '#4c1d95'
                          : isDark
                            ? '#e2e8f0'
                            : '#0f172a';

                    return (
                      <g key={`node-${node.id}`} transform={`translate(${pos.x}, ${pos.y})`}>
                        {isCurrent && (
                          <circle
                            r={26}
                            fill="none"
                            stroke={stroke}
                            strokeWidth={1.6}
                            strokeOpacity={0.5}
                            strokeDasharray="4 3"
                          />
                        )}
                        <circle
                          r={20}
                          fill={fill}
                          stroke={stroke}
                          strokeWidth={isCurrent ? 2.6 : 2}
                          filter={isCurrent && isDark ? `url(#${glowFilterId})` : undefined}
                        />
                        <text
                          textAnchor="middle"
                          dominantBaseline="central"
                          fontSize="12.5"
                          fontFamily="JetBrains Mono, ui-monospace, monospace"
                          fontWeight={700}
                          fill={textFill}
                        >
                          {node.label.slice(0, 6)}
                        </text>
                        {node.value && (
                          <g transform="translate(0, 29)">
                            <rect
                              x={-Math.max(18, node.value.length * 4 + 8)}
                              y={-8}
                              width={Math.max(36, node.value.length * 8 + 16)}
                              height={16}
                              rx={5}
                              fill={isDark ? '#0b1326' : '#f1f5f9'}
                              stroke={stroke}
                              strokeOpacity={0.65}
                              strokeWidth={0.9}
                            />
                            <text
                              textAnchor="middle"
                              dominantBaseline="central"
                              fontSize="9.5"
                              fontFamily="JetBrains Mono, ui-monospace, monospace"
                              fontWeight={600}
                              fill={isDark ? '#cbd5e1' : '#1e293b'}
                            >
                              {node.value}
                            </text>
                          </g>
                        )}
                      </g>
                    );
                  })}
                </g>
              </svg>
            </div>

            {/* Active Frontier / Queue / Stack Strip */}
            {currentStep.queueOrStack !== undefined && (
              <div className="flex flex-wrap items-center gap-2 px-3 py-2 rounded-xl border border-[var(--flux-border)] bg-[#f4f8ff] dark:bg-[#0b1326] text-xs">
                <span className="font-semibold text-[var(--flux-ink-secondary)] shrink-0">
                  {currentStep.frontierLabel}:
                </span>
                {currentStep.queueOrStack.length === 0 ? (
                  <span className="font-mono text-[11px] text-[var(--flux-ink-muted)]">
                    [ empty ]
                  </span>
                ) : (
                  <div className="flex flex-wrap items-center gap-1.5 font-mono tabular-nums">
                    {currentStep.queueOrStack.map((item, qIdx) => (
                      <span
                        key={`${item}-${qIdx}`}
                        className={`min-w-[2rem] px-2 py-0.5 text-center whitespace-nowrap tabular-nums rounded-lg text-[11px] border ${
                          qIdx === 0
                            ? 'border-violet-500/60 bg-violet-500/15 text-violet-900 dark:text-violet-200 font-semibold'
                            : 'border-[var(--flux-border)] bg-[#ffffff] dark:bg-[#101933] text-[var(--flux-ink-primary)]'
                        }`}
                      >
                        {item}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Step Recurrence / Transition Note */}
        <div className="px-3.5 py-2.5 rounded-xl border border-[var(--flux-border)] bg-[#f4f8ff] dark:bg-[#0c1428] space-y-1">
          <div className="text-xs font-semibold text-[var(--flux-ink-primary)]">
            {currentStep.title}
          </div>
          {currentStep.explanation && (
            <p className="text-xs sm:text-[13px] leading-relaxed text-[var(--flux-ink-secondary)]">
              {currentStep.explanation}
            </p>
          )}
        </div>

        {/* Step Scrubber Bar */}
        {totalSteps > 1 && (
          <div className="flex items-center gap-1" role="group" aria-label="Step progress">
            {parsed.steps.map((st, idx) => {
              const active = idx === safeStepIndex;
              const passed = idx < safeStepIndex;
              return (
                <button
                  key={idx}
                  type="button"
                  onClick={() => {
                    setIsPlaying(false);
                    setStepIndex(idx);
                  }}
                  title={`Jump to Step ${idx + 1}: ${st.title}`}
                  aria-label={`Jump to Step ${idx + 1}: ${st.title}`}
                  className={`h-2 flex-1 rounded-full transition-all cursor-pointer ${
                    active
                      ? 'bg-cyan-500 dark:bg-cyan-400 shadow-[0_0_10px_rgba(0,240,255,0.7)]'
                      : passed
                        ? 'bg-violet-500/65 hover:bg-violet-400'
                        : 'bg-[var(--flux-surface-muted)] hover:bg-[var(--flux-border-strong)]'
                  }`}
                />
              );
            })}
          </div>
        )}

        {/* Playback Controls Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-[var(--flux-border)]/80">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleTogglePlay}
              disabled={totalSteps <= 1}
              aria-label={isPlaying ? 'Pause dry-run' : 'Play dry-run'}
              className="flux-tactile inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] hover:opacity-95 cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-45 disabled:cursor-not-allowed"
            >
              {isPlaying ? (
                <>
                  <Pause className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Pause</span>
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Play</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={handleStepBack}
              disabled={safeStepIndex <= 0}
              aria-label="Step back"
              title="Step Back (Left Arrow)"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs font-medium border border-[var(--flux-border)] bg-[#f4f8ff] dark:bg-[#0e1528] text-[var(--flux-ink-primary)] hover:border-[var(--flux-accent-border)] transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Back</span>
            </button>

            <button
              type="button"
              onClick={handleStepForward}
              disabled={safeStepIndex >= totalSteps - 1}
              aria-label="Step forward"
              title="Step Forward (Right Arrow)"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs font-medium border border-[var(--flux-border)] bg-[#f4f8ff] dark:bg-[#0e1528] text-[var(--flux-ink-primary)] hover:border-[var(--flux-accent-border)] transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <span className="hidden sm:inline">Next</span>
              <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={handleReset}
              disabled={safeStepIndex === 0 && !isPlaying}
              aria-label="Reset dry-run"
              title="Reset to Step 1"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs font-medium border border-[var(--flux-border)] bg-[#f4f8ff] dark:bg-[#0e1528] text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] hover:border-[var(--flux-border-strong)] transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Reset</span>
            </button>
          </div>

          {/* Speed Slider & Explicit Labels (0.5x / 1x / 2x) */}
          <div className="flex items-center gap-2.5 shrink-0">
            <label
              htmlFor={`flux-viz-speed-${reactId}`}
              className="text-[11px] font-medium text-[var(--flux-ink-muted)] whitespace-nowrap"
            >
              Speed:{' '}
              <span className="font-mono tabular-nums font-semibold text-[var(--flux-ink-primary)]">
                {SPEED_OPTIONS[speedIdx]?.label ?? '1x'}
              </span>
            </label>
            <input
              id={`flux-viz-speed-${reactId}`}
              type="range"
              min={0}
              max={2}
              step={1}
              value={speedIdx}
              onChange={(e) => setSpeedIdx(Number(e.target.value))}
              aria-label="Playback speed"
              className="w-20 accent-[var(--flux-accent)] cursor-pointer"
            />
            <div className="hidden sm:inline-flex items-center gap-0.5 p-0.5 rounded-lg border border-[var(--flux-border)] bg-[#f4f8ff] dark:bg-[#0e1528]">
              {SPEED_OPTIONS.map((opt, idx) => (
                <button
                  key={opt.label}
                  type="button"
                  onClick={() => setSpeedIdx(idx)}
                  className={`px-1.5 py-0.5 rounded-md text-[10px] font-mono tabular-nums transition-colors cursor-pointer ${
                    speedIdx === idx
                      ? 'bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)] font-semibold'
                      : 'text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
});

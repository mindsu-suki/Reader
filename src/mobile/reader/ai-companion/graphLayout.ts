import type { GraphEdge, GraphNode } from '../../../types/reader';

export const GRAPH_MARGIN = 48;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function collisionRadius(tier: string): number {
  if (tier === 'S') return 30;
  if (tier === 'A') return 28;
  if (tier === 'B') return 25;
  return 22;
}

export function computeForceLayout(
  nodes: GraphNode[],
  edges: GraphEdge[],
  width: number,
  height: number,
  iterations = 120,
): Record<string, { x: number; y: number }> {
  const result: Record<string, { x: number; y: number }> = {};
  if (!Array.isArray(nodes) || nodes.length === 0) return result;

  const w = Number.isFinite(width) && width > 0 ? width : 800;
  const h = Number.isFinite(height) && height > 0 ? height : 520;
  const cx = w / 2;
  const cy = h / 2;
  if (nodes.length === 1) {
    result[nodes[0].id] = { x: cx, y: cy };
    return result;
  }

  const margin = Math.min(GRAPH_MARGIN, Math.min(w, h) / 2);
  const minX = margin;
  const maxX = Math.max(minX, w - margin);
  const minY = margin;
  const maxY = Math.max(minY, h - margin);

  const count = nodes.length;
  const xs = new Float64Array(count);
  const ys = new Float64Array(count);
  const radii = new Float64Array(count);
  const indexById = new Map<string, number>();
  const orbitRadius = Math.max(24, Math.min(w - 2 * margin, h - 2 * margin) * 0.36);

  let focusAssigned = false;
  let focusIndex = -1;
  for (let i = 0; i < count; i++) {
    const node = nodes[i];
    indexById.set(node.id, i);
    radii[i] = collisionRadius(node.tier);
    if (node.isFocus && !focusAssigned) {
      focusAssigned = true;
      focusIndex = i;
      xs[i] = cx;
      ys[i] = cy;
    } else {
      const angle = (2 * Math.PI * i) / count - Math.PI / 2;
      const jitter = ((i % 2 === 0 ? 1 : -1) * 4);
      xs[i] = clamp(cx + (orbitRadius + jitter) * Math.cos(angle), minX, maxX);
      ys[i] = clamp(cy + (orbitRadius + jitter) * Math.sin(angle), minY, maxY);
    }
  }

  const edgePairs: Array<[number, number]> = [];
  for (const edge of edges ?? []) {
    const s = indexById.get(edge.source);
    const t = indexById.get(edge.target);
    if (s !== undefined && t !== undefined && s !== t) {
      edgePairs.push([s, t]);
    }
  }

  const steps = Math.max(0, Math.floor(Number.isFinite(iterations) ? iterations : 120));
  const repulsion = Math.min(w, h) * 520;
  const idealLength = Math.max(72, Math.min(w, h) * 0.24);
  const fx = new Float64Array(count);
  const fy = new Float64Array(count);

  for (let iter = 0; iter < steps; iter++) {
    fx.fill(0);
    fy.fill(0);
    const temp = Math.max(1.5, 30 * (1 - iter / Math.max(1, steps)));

    for (let i = 0; i < count; i++) {
      for (let j = i + 1; j < count; j++) {
        let dx = xs[j] - xs[i];
        let dy = ys[j] - ys[i];
        let distSq = dx * dx + dy * dy;
        if (distSq < 0.01) {
          const angle = (i * 31 + j * 17) * 2.39996323;
          dx = Math.cos(angle) * 0.5;
          dy = Math.sin(angle) * 0.5;
          distSq = dx * dx + dy * dy;
        }
        const dist = Math.sqrt(distSq);
        const force = Math.min(240, repulsion / distSq);
        const ux = dx / dist;
        const uy = dy / dist;
        fx[i] -= ux * force;
        fy[i] -= uy * force;
        fx[j] += ux * force;
        fy[j] += uy * force;
      }
    }

    for (const [s, t] of edgePairs) {
      const dx = xs[t] - xs[s];
      const dy = ys[t] - ys[s];
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist < 0.001) continue;
      const force = (dist - idealLength) * 0.045;
      const ux = (dx / dist) * force;
      const uy = (dy / dist) * force;
      fx[s] += ux;
      fy[s] += uy;
      fx[t] -= ux;
      fy[t] -= uy;
    }

    for (let i = 0; i < count; i++) {
      if (i === focusIndex) {
        xs[i] = cx;
        ys[i] = cy;
        continue;
      }
      const gravity = nodes[i].isFocus ? 0.05 : 0.014;
      fx[i] += (cx - xs[i]) * gravity;
      fy[i] += (cy - ys[i]) * gravity;
      xs[i] = clamp(xs[i] + clamp(fx[i], -temp, temp), minX, maxX);
      ys[i] = clamp(ys[i] + clamp(fy[i], -temp, temp), minY, maxY);
    }
  }

  const relaxRounds = count > 40 ? 320 : 120;
  for (let round = 0; round < relaxRounds; round++) {
    let maxOverlap = 0;
    const slideSign = round % 2 === 0 ? 1 : -1;
    for (let i = 0; i < count; i++) {
      for (let j = i + 1; j < count; j++) {
        const dx = xs[j] - xs[i];
        const dy = ys[j] - ys[i];
        const dist = Math.sqrt(dx * dx + dy * dy);
        const minDist = radii[i] + radii[j] + 8;
        if (dist < minDist) {
          const overlap = minDist - dist;
          if (overlap > maxOverlap) maxOverlap = overlap;
          let ux: number;
          let uy: number;
          if (dist < 0.001) {
            const angle = (i + 1) * 2.39996323 + j;
            ux = Math.cos(angle);
            uy = Math.sin(angle);
          } else {
            ux = dx / dist;
            uy = dy / dist;
          }
          if (i === focusIndex) {
            xs[j] = clamp(xs[j] + ux * (overlap + 1.5), minX, maxX);
            ys[j] = clamp(ys[j] + uy * (overlap + 1.5), minY, maxY);
          } else if (j === focusIndex) {
            xs[i] = clamp(xs[i] - ux * (overlap + 1.5), minX, maxX);
            ys[i] = clamp(ys[i] - uy * (overlap + 1.5), minY, maxY);
          } else {
            const push = overlap / 2 + 0.5;
            const nextXi = clamp(xs[i] - ux * push, minX, maxX);
            const nextYi = clamp(ys[i] - uy * push, minY, maxY);
            const nextXj = clamp(xs[j] + ux * push, minX, maxX);
            const nextYj = clamp(ys[j] + uy * push, minY, maxY);
            const lost =
              Math.abs(nextXi - xs[i]) + Math.abs(nextYi - ys[i]) +
              Math.abs(nextXj - xs[j]) + Math.abs(nextYj - ys[j]);
            const slide = lost < push * 0.9 ? Math.min(12, overlap + 1) * slideSign : 0;
            xs[i] = clamp(nextXi - uy * slide, minX, maxX);
            ys[i] = clamp(nextYi + ux * slide, minY, maxY);
            xs[j] = clamp(nextXj + uy * slide, minX, maxX);
            ys[j] = clamp(nextYj - ux * slide, minY, maxY);
          }
        }
      }
    }
    if (maxOverlap < 0.05) break;
  }

  for (let i = 0; i < count; i++) {
    result[nodes[i].id] = {
      x: Math.round(clamp(xs[i], minX, maxX) * 100) / 100,
      y: Math.round(clamp(ys[i], minY, maxY) * 100) / 100,
    };
  }
  return result;
}

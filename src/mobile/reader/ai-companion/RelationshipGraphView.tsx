import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, RefreshCw, Sparkles } from 'lucide-react';
import { api } from '../../../services/api';
import type { GraphEdge, GraphNode, RelationshipGraphResponse } from '../../../types/reader';
import type { MobileReadingTheme } from '../../mobileThemes';
import {
  TIER_LABELS,
  formatChapterRange,
  formatErrorMessage,
  polarityColor,
  polarityKind,
  polarityLabel,
  tierBadgeColors,
  tierSolidFill,
} from './characterUtils';
import { computeForceLayout } from './graphLayout';

export interface RelationshipGraphViewProps {
  bookId: string;
  currentChapter: number;
  theme: MobileReadingTheme;
  centerCharacterId?: string | null;
  onBack: () => void;
  onOpenCharacter: (characterId: string) => void;
  onDeepAnalyze?: (prompt: string, opts: { focusCharacterId?: string }) => void;
}

const LOGICAL_WIDTH = 800;
const LOGICAL_HEIGHT = 520;
const MIN_ZOOM = 0.4;
const MAX_ZOOM = 3;

type Selection = { type: 'node'; id: string } | { type: 'edge'; id: string } | null;

function clampZoom(z: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
}

function nodeRadius(tier: string): number {
  if (tier === 'S') return 28;
  if (tier === 'A') return 24;
  if (tier === 'B') return 20;
  return 16;
}

function shortName(name: string): string {
  const clean = (name ?? '').trim();
  return clean.length > 5 ? `${clean.slice(0, 5)}…` : clean;
}

interface PinchAnchor {
  dist: number;
  midX: number;
  midY: number;
  zoom: number;
  panX: number;
  panY: number;
}

export const RelationshipGraphView: React.FC<RelationshipGraphViewProps> = ({
  bookId,
  currentChapter,
  theme,
  centerCharacterId,
  onBack,
  onOpenCharacter,
  onDeepAnalyze,
}) => {
  const [activeCenterId, setActiveCenterId] = useState<string | null>(centerCharacterId ?? null);
  const [depth, setDepth] = useState<1 | 2>(1);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [data, setData] = useState<RelationshipGraphResponse | null>(null);
  const [loadedContextKey, setLoadedContextKey] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const [selection, setSelection] = useState<Selection>(null);

  const [zoom, setZoom] = useState(1);
  const [panX, setPanX] = useState(0);
  const [panY, setPanY] = useState(0);

  const svgRef = useRef<SVGSVGElement | null>(null);
  const seqRef = useRef(0);
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchRef = useRef<PinchAnchor | null>(null);
  const gestureRef = useRef({ downX: 0, downY: 0, lastX: 0, lastY: 0 });
  const movedRef = useRef(false);
  const viewRef = useRef({ zoom, panX, panY });
  viewRef.current = { zoom, panX, panY };

  const isPersonal = Boolean(activeCenterId);
  const contextKey = `${bookId}:${currentChapter}:${activeCenterId ?? ''}:${activeCenterId ? depth : 1}:${includeArchived}`;
  const isCurrentContext = loadedContextKey === contextKey;
  const subtleBg = theme.isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.035)';
  const accentSoft = theme.isDark ? 'rgba(250, 132, 60, 0.16)' : 'rgba(234, 88, 12, 0.11)';

  useEffect(() => {
    setActiveCenterId(centerCharacterId ?? null);
  }, [centerCharacterId]);

  const resetView = useCallback(() => {
    setZoom(1);
    setPanX(0);
    setPanY(0);
  }, []);

  useEffect(() => {
    resetView();
  }, [activeCenterId, includeArchived, bookId, resetView]);

  useEffect(() => {
    const seq = ++seqRef.current;
    setLoading(true);
    setError(null);
    api
      .aiGetRelationshipGraph({
        bookId,
        currentChapter,
        centerCharacterId: activeCenterId,
        depth: activeCenterId ? depth : 1,
        includeArchived,
      })
      .then((res) => {
        if (seq !== seqRef.current) return;
        setData({
          nodes: Array.isArray(res.nodes) ? res.nodes : [],
          edges: Array.isArray(res.edges) ? res.edges : [],
          currentChapter: res.currentChapter ?? currentChapter,
        });
        setLoadedContextKey(contextKey);
        setSelection((prev) => {
          if (!prev) return prev;
          if (prev.type === 'node' && res.nodes.some((n) => n.id === prev.id)) return prev;
          if (prev.type === 'edge' && res.edges.some((e) => e.id === prev.id)) return prev;
          return null;
        });
      })
      .catch((err) => {
        if (seq !== seqRef.current) return;
        setError(formatErrorMessage(err));
      })
      .finally(() => {
        if (seq === seqRef.current) setLoading(false);
      });
  }, [bookId, currentChapter, activeCenterId, depth, includeArchived, retryNonce]);

  const nodes = isCurrentContext ? data?.nodes ?? [] : [];
  const edges = useMemo(() => {
    const all = data?.edges ?? [];
    const ids = new Set(nodes.map((n) => n.id));
    return all.filter(
      (e) =>
        ids.has(e.source) &&
        ids.has(e.target) &&
        e.firstChapter <= currentChapter,
    );
  }, [data, nodes, currentChapter]);

  const positions = useMemo(
    () => computeForceLayout(nodes, edges, LOGICAL_WIDTH, LOGICAL_HEIGHT, 120),
    [nodes, edges],
  );

  const nodeMap = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);

  const markerColors = useMemo(
    () => ({
      positive: polarityColor('positive', theme.isDark),
      negative: polarityColor('negative', theme.isDark),
      neutral: polarityColor('neutral', theme.isDark),
    }),
    [theme.isDark],
  );

  const toLogicalPoint = useCallback((clientX: number, clientY: number) => {
    const svg = svgRef.current;
    if (!svg) return { x: clientX, y: clientY };
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return { x: clientX, y: clientY };
    return {
      x: ((clientX - rect.left) / rect.width) * LOGICAL_WIDTH,
      y: ((clientY - rect.top) / rect.height) * LOGICAL_HEIGHT,
    };
  }, []);

  const handleWheel = useCallback((e: React.WheelEvent<SVGSVGElement>) => {
    if (e.cancelable) e.preventDefault();
    const { zoom: curZoom, panX: curPanX, panY: curPanY } = viewRef.current;
    const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
    const nextZoom = clampZoom(curZoom * factor);
    const p = toLogicalPoint(e.clientX, e.clientY);
    const nextPanX = p.x - ((p.x - curPanX) / curZoom) * nextZoom;
    const nextPanY = p.y - ((p.y - curPanY) / curZoom) * nextZoom;
    setZoom(nextZoom);
    setPanX(nextPanX);
    setPanY(nextPanY);
  }, [toLogicalPoint]);

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Pointer capture may be unavailable in synthetic test environments.
    }
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointersRef.current.size === 1) {
      movedRef.current = false;
      gestureRef.current = {
        downX: e.clientX,
        downY: e.clientY,
        lastX: e.clientX,
        lastY: e.clientY,
      };
      pinchRef.current = null;
    } else if (pointersRef.current.size === 2) {
      movedRef.current = true;
      const [a, b] = Array.from(pointersRef.current.values());
      const pa = toLogicalPoint(a.x, a.y);
      const pb = toLogicalPoint(b.x, b.y);
      const { zoom: curZoom, panX: curPanX, panY: curPanY } = viewRef.current;
      pinchRef.current = {
        dist: Math.max(1, Math.hypot(pb.x - pa.x, pb.y - pa.y)),
        midX: (pa.x + pb.x) / 2,
        midY: (pa.y + pb.y) / 2,
        zoom: curZoom,
        panX: curPanX,
        panY: curPanY,
      };
    }
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!pointersRef.current.has(e.pointerId)) return;
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointersRef.current.size >= 2 && pinchRef.current) {
      const [a, b] = Array.from(pointersRef.current.values());
      const pa = toLogicalPoint(a.x, a.y);
      const pb = toLogicalPoint(b.x, b.y);
      const dist = Math.max(1, Math.hypot(pb.x - pa.x, pb.y - pa.y));
      const midX = (pa.x + pb.x) / 2;
      const midY = (pa.y + pb.y) / 2;
      const anchor = pinchRef.current;
      const nextZoom = clampZoom((anchor.zoom * dist) / anchor.dist);
      const worldX = (anchor.midX - anchor.panX) / anchor.zoom;
      const worldY = (anchor.midY - anchor.panY) / anchor.zoom;
      viewRef.current = { zoom: nextZoom, panX: midX - worldX * nextZoom, panY: midY - worldY * nextZoom };
      setZoom(nextZoom);
      setPanX(viewRef.current.panX);
      setPanY(viewRef.current.panY);
      movedRef.current = true;
      return;
    }

    if (pointersRef.current.size === 1) {
      const g = gestureRef.current;
      const dxPx = e.clientX - g.lastX;
      const dyPx = e.clientY - g.lastY;
      g.lastX = e.clientX;
      g.lastY = e.clientY;
      if (Math.hypot(e.clientX - g.downX, e.clientY - g.downY) >= 5) {
        movedRef.current = true;
      }
      if (!movedRef.current) return;
      const rect = svgRef.current?.getBoundingClientRect();
      const scaleX = rect && rect.width > 0 ? LOGICAL_WIDTH / rect.width : 1;
      const scaleY = rect && rect.height > 0 ? LOGICAL_HEIGHT / rect.height : 1;
      const nextPanX = viewRef.current.panX + dxPx * scaleX;
      const nextPanY = viewRef.current.panY + dyPx * scaleY;
      viewRef.current = { ...viewRef.current, panX: nextPanX, panY: nextPanY };
      setPanX(nextPanX);
      setPanY(nextPanY);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    pointersRef.current.delete(e.pointerId);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore if not captured.
    }
    if (pointersRef.current.size < 2) {
      pinchRef.current = null;
    }
    const remaining = Array.from(pointersRef.current.values())[0];
    if (remaining) {
      gestureRef.current.lastX = remaining.x;
      gestureRef.current.lastY = remaining.y;
    }
    window.setTimeout(() => {
      if (pointersRef.current.size === 0) movedRef.current = false;
    }, 0);
  };

  const handleBackgroundClick = () => {
    if (movedRef.current) {
      movedRef.current = false;
      return;
    }
    setSelection(null);
  };

  const handleNodeClick = (nodeId: string) => {
    if (movedRef.current) {
      movedRef.current = false;
      return;
    }
    setSelection({ type: 'node', id: nodeId });
  };

  const handleEdgeClick = (edgeId: string) => {
    if (movedRef.current) {
      movedRef.current = false;
      return;
    }
    setSelection({ type: 'edge', id: edgeId });
  };

  const switchToPersonal = () => {
    const fallback =
      (selection?.type === 'node' ? selection.id : null) ??
      nodes.find((n) => n.isFocus)?.id ??
      nodes[0]?.id ??
      centerCharacterId ??
      null;
    setActiveCenterId(fallback);
  };

  const switchToAll = () => {
    setActiveCenterId(null);
  };

  const zoomByButton = (factor: number) => {
    const nextZoom = clampZoom(zoom * factor);
    const cx = LOGICAL_WIDTH / 2;
    const cy = LOGICAL_HEIGHT / 2;
    setPanX(cx - ((cx - panX) / zoom) * nextZoom);
    setPanY(cy - ((cy - panY) / zoom) * nextZoom);
    setZoom(nextZoom);
  };

  const selectedNode =
    selection?.type === 'node'
      ? nodes.find((n) => n.id === selection.id) ?? null
      : null;
  const selectedEdge =
    selection?.type === 'edge'
      ? edges.find((e) => e.id === selection.id) ?? null
      : null;
  const edgeSource = selectedEdge ? nodeMap.get(selectedEdge.source) : null;
  const edgeTarget = selectedEdge ? nodeMap.get(selectedEdge.target) : null;

  return (
    <div className="h-full flex flex-col min-h-0" style={{ backgroundColor: theme.bg, color: theme.text }}>
      <div
        className="shrink-0 border-b"
        style={{ backgroundColor: theme.surface, borderColor: theme.border }}
      >
        <div className="h-11 px-3 flex items-center gap-2">
          <button
            type="button"
            onClick={onBack}
            className="h-9 pr-2 -ml-1 rounded-full text-xs font-semibold active:opacity-70 shrink-0"
            style={{ color: theme.text }}
          >
            ‹ 返回
          </button>
          <h2 className="flex-1 min-w-0 text-[15px] font-bold truncate">人物关系图</h2>
          <button
            type="button"
            onClick={() => setRetryNonce((n) => n + 1)}
            aria-label="刷新关系图"
            className="w-8 h-8 rounded-full flex items-center justify-center active:opacity-70 shrink-0"
            style={{ color: theme.secondary }}
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        <div className="px-3 pb-2 flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center rounded-full p-0.5 border" style={{ backgroundColor: subtleBg, borderColor: theme.border }}>
            <button
              type="button"
              onClick={switchToPersonal}
              className="h-6 px-2.5 rounded-full text-[11px] font-semibold"
              style={{
                backgroundColor: isPersonal ? theme.accent : 'transparent',
                color: isPersonal ? '#FFFFFF' : theme.secondary,
              }}
            >
              个人关系
            </button>
            <button
              type="button"
              onClick={switchToAll}
              className="h-6 px-2.5 rounded-full text-[11px] font-semibold"
              style={{
                backgroundColor: !isPersonal ? theme.accent : 'transparent',
                color: !isPersonal ? '#FFFFFF' : theme.secondary,
              }}
            >
              全书关系
            </button>
          </div>

          <div className="flex items-center gap-2">
            {isPersonal && (
              <div className="flex items-center rounded-full p-0.5 border" style={{ backgroundColor: subtleBg, borderColor: theme.border }}>
                {([1, 2] as const).map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setDepth(d)}
                    className="h-6 px-2 rounded-full text-[11px] font-semibold"
                    style={{
                      backgroundColor: depth === d ? theme.accent : 'transparent',
                      color: depth === d ? '#FFFFFF' : theme.secondary,
                    }}
                  >
                    {d} 层
                  </button>
                ))}
              </div>
            )}
            <button
              type="button"
              onClick={() => setIncludeArchived((v) => !v)}
              aria-pressed={includeArchived}
              className="h-7 px-2.5 rounded-full text-[11px] font-medium border"
              style={{
                backgroundColor: includeArchived ? accentSoft : subtleBg,
                borderColor: includeArchived ? theme.accent : theme.border,
                color: includeArchived ? theme.accent : theme.secondary,
              }}
            >
              含已归档{includeArchived ? ' ✓' : ''}
            </button>
          </div>
        </div>

        <div className="px-3 pb-2 flex items-center justify-between gap-2 text-[11px]" style={{ color: theme.secondary }}>
          <div className="flex items-center gap-3 min-w-0">
            <span className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-full" style={{ backgroundColor: markerColors.positive }} />
              正向
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-full" style={{ backgroundColor: markerColors.negative }} />
              负向
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-full" style={{ backgroundColor: markerColors.neutral }} />
              中性
            </span>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => zoomByButton(1.2)}
              aria-label="放大"
              className="w-7 h-7 rounded-lg border flex items-center justify-center text-sm font-bold active:opacity-70"
              style={{ borderColor: theme.border, backgroundColor: subtleBg, color: theme.text }}
            >
              +
            </button>
            <button
              type="button"
              onClick={() => zoomByButton(1 / 1.2)}
              aria-label="缩小"
              className="w-7 h-7 rounded-lg border flex items-center justify-center text-sm font-bold active:opacity-70"
              style={{ borderColor: theme.border, backgroundColor: subtleBg, color: theme.text }}
            >
              -
            </button>
            <button
              type="button"
              onClick={resetView}
              className="h-7 px-2 rounded-lg border text-[11px] font-medium active:opacity-70"
              style={{ borderColor: theme.border, backgroundColor: subtleBg, color: theme.text }}
            >
              复位
            </button>
          </div>
        </div>
      </div>

      <div className="flex-1 min-h-[200px] relative overflow-hidden">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${LOGICAL_WIDTH} ${LOGICAL_HEIGHT}`}
          preserveAspectRatio="xMidYMid meet"
          onWheel={handleWheel}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          className="w-full h-full block select-none"
          style={{ touchAction: 'none', cursor: 'grab' }}
        >
          <defs>
            {(['positive', 'negative', 'neutral'] as const).map((kind) => (
              <marker
                key={kind}
                id={`rel-arrow-${kind}`}
                viewBox="0 0 10 10"
                refX="8.5"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto"
              >
                <path d="M 0 1.2 L 9.5 5 L 0 8.8 z" fill={markerColors[kind]} />
              </marker>
            ))}
          </defs>

          <rect
            x={0}
            y={0}
            width={LOGICAL_WIDTH}
            height={LOGICAL_HEIGHT}
            fill={theme.bg}
            onClick={handleBackgroundClick}
          />

          <g transform={`translate(${panX}, ${panY}) scale(${zoom})`}>
            {edges.map((edge) => {
              const s = positions[edge.source];
              const t = positions[edge.target];
              if (!s || !t) return null;
              const color = polarityColor(edge.polarity, theme.isDark);
              const sR = nodeRadius(nodeMap.get(edge.source)?.tier ?? 'C');
              const tR = nodeRadius(nodeMap.get(edge.target)?.tier ?? 'C');
              const dx = t.x - s.x;
              const dy = t.y - s.y;
              const len = Math.hypot(dx, dy);
              const ux = len > 0.01 ? dx / len : 0;
              const uy = len > 0.01 ? dy / len : -1;
              const x1 = s.x + ux * (sR + 2);
              const y1 = s.y + uy * (sR + 2);
              const x2 = t.x - ux * (tR + (edge.directed ? 7 : 2));
              const y2 = t.y - uy * (tR + (edge.directed ? 7 : 2));
              const midX = (s.x + t.x) / 2;
              const midY = (s.y + t.y) / 2;
              const isSelected = selection?.type === 'edge' && selection.id === edge.id;
              const labelText = edge.label ? (edge.label.length > 8 ? `${edge.label.slice(0, 8)}…` : edge.label) : '';

              return (
                <g
                  key={edge.id}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleEdgeClick(edge.id);
                  }}
                  className="cursor-pointer"
                  style={{ cursor: 'pointer' }}
                >
                  <line
                    x1={x1}
                    y1={y1}
                    x2={x2}
                    y2={y2}
                    stroke="transparent"
                    strokeWidth={14}
                  />
                  <line
                    x1={x1}
                    y1={y1}
                    x2={x2}
                    y2={y2}
                    stroke={color}
                    strokeWidth={isSelected ? 3.5 : 1.8}
                    strokeOpacity={isSelected ? 1 : 0.8}
                    markerEnd={edge.directed ? `url(#rel-arrow-${polarityKind(edge.polarity)})` : undefined}
                  />
                  {labelText && (
                    <text
                      x={midX}
                      y={midY}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fontSize={11}
                      fill={isSelected ? theme.accent : theme.text}
                      stroke={theme.bg}
                      strokeWidth={4}
                      strokeLinejoin="round"
                      paintOrder="stroke"
                      style={{ pointerEvents: 'none', userSelect: 'none' }}
                    >
                      {labelText}
                    </text>
                  )}
                </g>
              );
            })}

            {nodes.map((node) => {
              const pos = positions[node.id];
              if (!pos) return null;
              const r = nodeRadius(node.tier);
              const isSelected = selection?.type === 'node' && selection.id === node.id;
              const highlight = node.isFocus || isSelected;
              const badge = tierBadgeColors(node.tier, theme.isDark);
              const fill = node.archived ? subtleBg : tierSolidFill(node.tier, theme.isDark);
              return (
                <g
                  key={node.id}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleNodeClick(node.id);
                  }}
                  style={{ cursor: 'pointer' }}
                >
                  {highlight && (
                    <circle
                      cx={pos.x}
                      cy={pos.y}
                      r={r + 7}
                      fill="none"
                      stroke={theme.accent}
                      strokeWidth={isSelected ? 3 : 2}
                    />
                  )}
                  <circle
                    cx={pos.x}
                    cy={pos.y}
                    r={r}
                    fill={fill}
                    stroke={node.archived ? theme.secondary : badge.fg}
                    strokeWidth={2}
                  />
                  <circle cx={pos.x} cy={pos.y} r={Math.max(2, r - 5)} fill={badge.bg} stroke="none" />
                  <text
                    x={pos.x}
                    y={pos.y}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fontSize={node.tier === 'S' || node.tier === 'A' ? 13 : 12}
                    fontWeight={700}
                    fill={theme.text}
                    style={{ pointerEvents: 'none', userSelect: 'none' }}
                  >
                    {(node.label || '?').slice(0, 1)}
                  </text>
                  <text
                    x={pos.x}
                    y={pos.y + r + 15}
                    textAnchor="middle"
                    fontSize={12}
                    fontWeight={highlight ? 700 : 500}
                    fill={theme.text}
                    stroke={theme.bg}
                    strokeWidth={3.5}
                    strokeLinejoin="round"
                    paintOrder="stroke"
                    style={{ pointerEvents: 'none', userSelect: 'none' }}
                  >
                    {shortName(node.label)}
                  </text>
                </g>
              );
            })}
          </g>
        </svg>

        {nodes.length === 0 && (!isCurrentContext || (loading && !error)) && !error && (
          <div
            className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-xs pointer-events-none"
            style={{ backgroundColor: theme.bg, color: theme.secondary }}
          >
            <Loader2 className="w-5 h-5 animate-spin" style={{ color: theme.accent }} />
            <span>正在绘制人物关系图…</span>
          </div>
        )}

        {error && nodes.length === 0 && (
          <div className="absolute inset-0 flex flex-col items-center justify-center px-6 text-center">
            <p className="text-sm font-semibold" style={{ color: theme.text }}>
              关系图加载失败
            </p>
            <p className="text-xs mt-2 break-words" style={{ color: theme.secondary }}>
              {error}
            </p>
            <button
              type="button"
              onClick={() => setRetryNonce((n) => n + 1)}
              className="mt-4 h-9 px-4 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 border"
              style={{ borderColor: theme.accent, color: theme.accent, backgroundColor: accentSoft }}
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>重试</span>
            </button>
          </div>
        )}
      </div>

      <div
        className="shrink-0 max-h-[38%] overflow-y-auto border-t p-3"
        style={{ backgroundColor: theme.surface, borderColor: theme.border }}
      >
        {selectedNode ? (
          <div className="space-y-2.5">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[15px] font-bold">{selectedNode.label}</span>
              <span
                className="px-1.5 py-0.5 rounded text-[10px] font-semibold"
                style={{
                  backgroundColor: tierBadgeColors(selectedNode.tier, theme.isDark).bg,
                  color: tierBadgeColors(selectedNode.tier, theme.isDark).fg,
                }}
              >
                {selectedNode.tier}·{TIER_LABELS[selectedNode.tier] ?? selectedNode.tier}
              </span>
              {selectedNode.archived && (
                <span className="text-[10px]" style={{ color: theme.secondary }}>
                  已归档
                </span>
              )}
            </div>
            {selectedNode.role && (
              <p className="text-xs" style={{ color: theme.secondary }}>
                身份：{selectedNode.role}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => onOpenCharacter(selectedNode.id)}
                className="h-8 px-3 rounded-full text-xs font-semibold text-white active:opacity-85"
                style={{ backgroundColor: theme.accent }}
              >
                查看人物详情
              </button>
              <button
                type="button"
                onClick={() => setActiveCenterId(selectedNode.id)}
                disabled={activeCenterId === selectedNode.id}
                className="h-8 px-3 rounded-full text-xs font-medium border active:opacity-70 disabled:opacity-50"
                style={{ borderColor: theme.border, backgroundColor: subtleBg, color: theme.text }}
              >
                以此人物为中心
              </button>
              <button
                type="button"
                onClick={switchToAll}
                disabled={!isPersonal}
                className="h-8 px-3 rounded-full text-xs font-medium border active:opacity-70 disabled:opacity-50"
                style={{ borderColor: theme.border, backgroundColor: subtleBg, color: theme.text }}
              >
                全书视图
              </button>
            </div>
            {onDeepAnalyze && (
              <button
                type="button"
                onClick={() =>
                  onDeepAnalyze(
                    '请结合原文深入分析人物「' +
                      selectedNode.label +
                      '」的关键人际关系网、各方立场与亲疏变化、核心盟友与对手，以及关系演变背后的动机。',
                    { focusCharacterId: selectedNode.id },
                  )
                }
                className="w-full h-9 rounded-xl text-xs font-semibold border inline-flex items-center justify-center gap-1.5 active:opacity-80"
                style={{ borderColor: theme.accent, color: theme.accent, backgroundColor: accentSoft }}
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>深度分析TA的关系网</span>
              </button>
            )}
          </div>
        ) : selectedEdge ? (
          <div className="space-y-2">
            <div className="flex items-center gap-1.5 flex-wrap text-[14px] font-bold">
              <span>{edgeSource?.label ?? selectedEdge.source}</span>
              <span style={{ color: theme.secondary }}>{selectedEdge.directed ? '→' : '—'}</span>
              <span>{edgeTarget?.label ?? selectedEdge.target}</span>
              {selectedEdge.label && (
                <span
                  className="ml-1 px-1.5 py-0.5 rounded text-[11px] font-semibold"
                  style={{ backgroundColor: subtleBg, color: theme.text }}
                >
                  {selectedEdge.label}
                </span>
              )}
            </div>
            <div className="flex items-center gap-3 text-xs" style={{ color: theme.secondary }}>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="w-2 h-2 rounded-full"
                  style={{ backgroundColor: polarityColor(selectedEdge.polarity, theme.isDark) }}
                />
                {polarityLabel(selectedEdge.polarity)}
              </span>
              <span>
                {formatChapterRange(
                  selectedEdge.firstChapter,
                  Math.min(selectedEdge.lastChapter, currentChapter),
                )}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              {edgeSource && (
                <button
                  type="button"
                  onClick={() => onOpenCharacter(edgeSource.id)}
                  className="h-8 px-3 rounded-full text-xs font-medium border active:opacity-70"
                  style={{ borderColor: theme.accent, color: theme.accent, backgroundColor: accentSoft }}
                >
                  查看「{shortName(edgeSource.label)}」详情
                </button>
              )}
              {edgeTarget && edgeTarget.id !== edgeSource?.id && (
                <button
                  type="button"
                  onClick={() => onOpenCharacter(edgeTarget.id)}
                  className="h-8 px-3 rounded-full text-xs font-medium border active:opacity-70"
                  style={{ borderColor: theme.accent, color: theme.accent, backgroundColor: accentSoft }}
                >
                  查看「{shortName(edgeTarget.label)}」详情
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            <p className="text-xs font-semibold">
              共 {nodes.length} 个节点 · {edges.length} 条关系 · 截至第 {currentChapter + 1} 章
            </p>
            <p className="text-[11px] leading-relaxed" style={{ color: theme.secondary }}>
              点击节点或连线查看详情 · 拖动空白处平移画布 · 滚轮或双指捏合缩放（当前 {Math.round(zoom * 100)}%）
            </p>
            {error && (
              <div className="flex items-center justify-between text-[11px]" style={{ color: theme.secondary }}>
                <span className="truncate">刷新失败：{error}</span>
                <button
                  type="button"
                  onClick={() => setRetryNonce((n) => n + 1)}
                  className="font-semibold shrink-0"
                  style={{ color: theme.accent }}
                >
                  重试
                </button>
              </div>
            )}
            {nodes.length > 0 && (
              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pt-0.5">
                {nodes.map((n) => (
                  <button
                    key={n.id}
                    type="button"
                    onClick={() => setSelection({ type: 'node', id: n.id })}
                    className="shrink-0 px-2 py-1 rounded-full text-[11px] border active:opacity-70"
                    style={{ backgroundColor: subtleBg, borderColor: theme.border, color: theme.text }}
                  >
                    {shortName(n.label)}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

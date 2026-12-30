import React from 'react';
import { api, ResizeDir } from '../../services/api';

const HANDLES: { dir: ResizeDir; className: string }[] = [
  { dir: 'North', className: 'top-0 left-2 right-2 h-1 cursor-ns-resize' },
  { dir: 'South', className: 'bottom-0 left-2 right-2 h-1 cursor-ns-resize' },
  { dir: 'West', className: 'left-0 top-2 bottom-2 w-1 cursor-ew-resize' },
  { dir: 'East', className: 'right-0 top-2 bottom-2 w-1 cursor-ew-resize' },
  { dir: 'NorthWest', className: 'top-0 left-0 w-2 h-2 cursor-nwse-resize' },
  { dir: 'NorthEast', className: 'top-0 right-0 w-2 h-2 cursor-nesw-resize' },
  { dir: 'SouthWest', className: 'bottom-0 left-0 w-2 h-2 cursor-nesw-resize' },
  { dir: 'SouthEast', className: 'bottom-0 right-0 w-2 h-2 cursor-nwse-resize' },
];

/** Invisible 8-way resize edges placed under the toolbar (z-30 < z-40) so buttons stay clickable. */
export const ResizeHandles: React.FC = () => (
  <>
    {HANDLES.map((h) => (
      <div
        key={h.dir}
        onMouseDown={(e) => {
          if (e.button === 0) {
            e.preventDefault();
            e.stopPropagation();
            void api.windowStartResize(h.dir);
          }
        }}
        className={`fixed z-30 ${h.className}`}
      />
    ))}
  </>
);

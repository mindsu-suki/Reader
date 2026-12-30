import React, { useMemo } from 'react';
import { MobileReadingTheme } from '../../mobile/mobileThemes';
import { InlineNode, MarkdownBlock, parseInlineMarkdown, parseMarkdownBlocks } from '../../utils/markdown';

export interface SimpleMarkdownProps {
  content: string;
  theme: MobileReadingTheme;
  streaming?: boolean;
  className?: string;
}

function renderInline(
  nodes: InlineNode[],
  theme: MobileReadingTheme,
  keyPrefix: string,
): React.ReactNode[] {
  const inlineCodeBg = theme.isDark ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.06)';
  return nodes.map((node, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (node.type) {
      case 'text':
        return <React.Fragment key={key}>{node.text}</React.Fragment>;
      case 'code':
        return (
          <code
            key={key}
            className="font-mono text-[11.5px] px-1 py-0.5 rounded break-words"
            style={{ backgroundColor: inlineCodeBg }}
          >
            {node.text}
          </code>
        );
      case 'bold':
        return (
          <strong key={key} className="font-semibold">
            {renderInline(node.children, theme, key)}
          </strong>
        );
      case 'italic':
        return (
          <em key={key} className="italic">
            {renderInline(node.children, theme, key)}
          </em>
        );
      case 'strike':
        return (
          <del key={key} className="line-through opacity-75">
            {renderInline(node.children, theme, key)}
          </del>
        );
      case 'link':
        return (
          <a
            key={key}
            href={node.url}
            target="_blank"
            rel="noopener noreferrer"
            className="underline break-all"
            style={{ color: theme.accent }}
          >
            {node.text}
          </a>
        );
    }
  });
}

function renderTextWithBreaks(
  text: string,
  theme: MobileReadingTheme,
  keyPrefix: string,
): React.ReactNode {
  const lines = text.split('\n');
  return lines.map((line, idx) => (
    <React.Fragment key={`${keyPrefix}-l-${idx}`}>
      {idx > 0 && <br />}
      {renderInline(parseInlineMarkdown(line), theme, `${keyPrefix}-l-${idx}`)}
    </React.Fragment>
  ));
}

function renderBlock(
  block: MarkdownBlock,
  idx: number,
  theme: MobileReadingTheme,
  isLast: boolean,
  streaming: boolean,
): React.ReactNode {
  const caret = streaming && isLast ? (
    <span
      aria-hidden="true"
      className="inline-block w-1.5 h-3.5 align-middle ml-0.5 animate-pulse rounded-[1px]"
      style={{ backgroundColor: theme.accent }}
    />
  ) : null;

  const blockBg = theme.isDark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.04)';
  const key = `b-${idx}`;

  switch (block.type) {
    case 'heading': {
      const sizeClass =
        block.level === 1
          ? 'text-[15px]'
          : block.level === 2
            ? 'text-[14px]'
            : block.level === 3
              ? 'text-[13.5px]'
              : 'text-[13px]';
      return (
        <div
          key={key}
          className={`${sizeClass} font-semibold leading-snug break-words ${idx === 0 ? '' : 'mt-2.5'}`}
        >
          {renderInline(parseInlineMarkdown(block.text), theme, key)}
          {caret}
        </div>
      );
    }
    case 'hr':
      return (
        <hr
          key={key}
          className="my-2 border-0 border-t"
          style={{ borderColor: theme.border }}
        />
      );
    case 'code':
      return (
        <div
          key={key}
          className="my-1.5 rounded-lg border overflow-hidden"
          style={{ backgroundColor: blockBg, borderColor: theme.border }}
        >
          {block.lang && (
            <div
              className="px-2.5 py-1 text-[10px] font-mono border-b uppercase tracking-wide"
              style={{ borderColor: theme.border, color: theme.secondary }}
            >
              {block.lang}
            </div>
          )}
          <pre className="p-2.5 overflow-x-auto text-[11.5px] leading-relaxed font-mono m-0">
            <code>
              {block.code}
              {caret}
            </code>
          </pre>
        </div>
      );
    case 'blockquote':
      return (
        <blockquote
          key={key}
          className="my-1.5 pl-2.5 pr-2 py-1 border-l-2 rounded-r text-[12.5px] leading-relaxed break-words"
          style={{
            borderColor: theme.accent,
            backgroundColor: blockBg,
            color: theme.secondary,
          }}
        >
          {renderTextWithBreaks(block.lines.join('\n'), theme, key)}
          {caret}
        </blockquote>
      );
    case 'list': {
      const ListTag = block.ordered ? 'ol' : 'ul';
      const listClass = block.ordered ? 'list-decimal' : 'list-disc';
      return (
        <ListTag key={key} className={`${listClass} pl-4 space-y-1 text-[13px] leading-relaxed`}>
          {block.items.map((item, itemIdx) => (
            <li key={`${key}-i-${itemIdx}`} className="break-words">
              {renderInline(parseInlineMarkdown(item), theme, `${key}-i-${itemIdx}`)}
              {itemIdx === block.items.length - 1 ? caret : null}
            </li>
          ))}
        </ListTag>
      );
    }
    case 'table':
      return (
        <div
          key={key}
          className="my-1.5 overflow-x-auto rounded-lg border"
          style={{ borderColor: theme.border }}
        >
          <table className="w-full border-collapse text-[11.5px] leading-snug">
            <thead>
              <tr style={{ backgroundColor: blockBg }}>
                {block.headers.map((h, hIdx) => (
                  <th
                    key={`${key}-h-${hIdx}`}
                    className="px-2 py-1.5 text-left font-semibold border-b whitespace-nowrap"
                    style={{ borderColor: theme.border }}
                  >
                    {renderInline(parseInlineMarkdown(h), theme, `${key}-h-${hIdx}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, rIdx) => (
                <tr key={`${key}-r-${rIdx}`}>
                  {row.map((cell, cIdx) => (
                    <td
                      key={`${key}-r-${rIdx}-c-${cIdx}`}
                      className={`px-2 py-1.5 align-top break-words ${rIdx < block.rows.length - 1 ? 'border-b' : ''}`}
                      style={{ borderColor: theme.border }}
                    >
                      {renderInline(parseInlineMarkdown(cell), theme, `${key}-r-${rIdx}-c-${cIdx}`)}
                      {rIdx === block.rows.length - 1 && cIdx === row.length - 1 ? caret : null}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case 'paragraph':
      return (
        <p key={key} className="text-[13px] leading-relaxed break-words m-0">
          {renderTextWithBreaks(block.text, theme, key)}
          {caret}
        </p>
      );
  }
}

export const SimpleMarkdown: React.FC<SimpleMarkdownProps> = ({
  content,
  theme,
  streaming = false,
  className = '',
}) => {
  const blocks = useMemo(() => parseMarkdownBlocks(content), [content]);

  if (blocks.length === 0) {
    if (!streaming) return null;
    return (
      <div className={className}>
        <span
          aria-hidden="true"
          className="inline-block w-1.5 h-3.5 align-middle animate-pulse rounded-[1px]"
          style={{ backgroundColor: theme.accent }}
        />
      </div>
    );
  }

  return (
    <div className={`space-y-1.5 ${className}`}>
      {blocks.map((block, idx) =>
        renderBlock(block, idx, theme, idx === blocks.length - 1, streaming),
      )}
    </div>
  );
};

import React, { useEffect, useRef } from 'react';
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Globe,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import { useReaderStore } from '../../store/useReaderStore';
import { getThemeById } from '../../themes/ideThemes';
import { PanicCodeScreen } from './PanicCodeScreen';

export const ReaderCanvas: React.FC = () => {
  const {
    settings,
    books,
    activeBookId,
    chapters,
    currentContent,
    loadingChapter,
    chapterError,
    panicMode,
    autoScroll,
    stealthMode,
    loadChapter,
    saveProgress,
    setActiveModal,
    importLocalFile,
  } = useReaderStore();

  const scrollRef = useRef<HTMLDivElement>(null);
  const theme = getThemeById(settings.themeId);
  const activeBook = books.find((b) => b.id === activeBookId) ?? null;

  // Reset scroll to top (or saved ratio on initial open) when chapter changes
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !currentContent) return;
    el.scrollTop = 0;
  }, [currentContent?.bookId, currentContent?.chapterIndex]);

  // Smooth auto-scroll engine
  useEffect(() => {
    if (!autoScroll || panicMode) return;
    let rafId = 0;
    let lastTime = performance.now();

    const tick = (now: number) => {
      const dt = (now - lastTime) / 1000;
      lastTime = now;
      const el = scrollRef.current;
      if (el) {
        const pxPerSec = Math.max(8, settings.autoScrollSpeed);
        el.scrollTop += pxPerSec * dt;
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [autoScroll, panicMode, settings.autoScrollSpeed]);

  if (panicMode) {
    return <PanicCodeScreen />;
  }

  if (!activeBook) {
    return (
      <div
        className="flex-1 flex flex-col items-center justify-center p-8 text-center select-none"
        style={{ backgroundColor: 'var(--bg-editor)', color: 'var(--fg-secondary)' }}
      >
        <div
          className="text-4xl font-mono font-bold mb-4 opacity-25"
          style={{ color: 'var(--accent)' }}
        >
          {'</>'}
        </div>
        <h2 className="text-base font-medium mb-2" style={{ color: 'var(--fg-primary)' }}>
          Reader v4 — IDE 沉浸阅读工作区
        </h2>
        <p className="text-xs max-w-md mb-6 leading-relaxed" style={{ color: 'var(--fg-muted)' }}>
          打开本地 TXT / EPUB，或通过笔趣阁等书源无广告抓取小说正文，以当前 IDE 主题样式无缝阅读。
        </p>
        <div className="flex flex-wrap items-center justify-center gap-2.5 text-xs">
          <button
            onClick={() => setActiveModal('online')}
            className="px-4 py-2 rounded font-medium flex items-center gap-1.5"
            style={{ backgroundColor: 'var(--accent)', color: '#fff' }}
          >
            <Globe className="w-3.5 h-3.5" />
            <span>笔趣阁搜书 / 贴链接直连</span>
          </button>
          <button
            onClick={() => void importLocalFile()}
            className="px-4 py-2 rounded border hover:bg-[var(--bg-hover)] flex items-center gap-1.5"
            style={{ borderColor: 'var(--border-strong)', color: 'var(--fg-primary)' }}
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>打开本地 TXT / EPUB</span>
          </button>
        </div>
      </div>
    );
  }

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el || !currentContent) return;
    const maxScroll = Math.max(1, el.scrollHeight - el.clientHeight);
    saveProgress(currentContent.chapterIndex, el.scrollTop / maxScroll);
  };

  const curIdx = currentContent?.chapterIndex ?? activeBook.currentChapter;
  const hasPrev = curIdx > 0;
  const hasNext = chapters.length > 0 && curIdx + 1 < chapters.length;
  const baseLine = Math.max(1, settings.lineNumberOffset);
  const mode = settings.disguiseMode;

  const isCommentStyle = mode === 'line-comment' || mode === 'block-doc';
  const bodyColor = isCommentStyle ? 'var(--fg-comment)' : 'var(--fg-primary)';

  const renderLineRow = (lineNum: number, content: React.ReactNode, key: string) => (
    <div
      key={key}
      className="flex items-baseline rounded-xs px-2 hover:bg-[var(--bg-line-highlight)] transition-colors"
      style={{ marginBottom: `${settings.paragraphGap}px` }}
    >
      {settings.showLineNumbers && !stealthMode && (
        <span
          className="w-11 pr-4 text-right shrink-0 select-none font-mono text-[12px]"
          style={{ color: 'var(--fg-line-number)' }}
        >
          {lineNum}
        </span>
      )}
      <div className="flex-1 min-w-0 break-words">{content}</div>
    </div>
  );

  const fnIdent = `section_${String(curIdx + 1).padStart(3, '0')}`;

  return (
    <main
      ref={scrollRef}
      onScroll={handleScroll}
      className="flex-1 overflow-y-auto ide-selectable relative"
      style={{
        backgroundColor: stealthMode ? 'transparent' : 'var(--bg-editor)',
      }}
    >
      {loadingChapter && (
        <div
          className="sticky top-0 z-20 px-4 py-1.5 text-xs flex items-center gap-2 border-b backdrop-blur-sm"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border)',
            color: 'var(--accent)',
          }}
        >
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
          <span>正在抓取并净化网页正文（自动剥离广告与推广水印）...</span>
        </div>
      )}

      {chapterError && !loadingChapter ? (
        <div className="p-8 max-w-xl mx-auto text-center space-y-3">
          <div className="text-sm font-medium text-red-400">章节加载失败</div>
          <div
            className="text-xs p-3 rounded border font-mono text-left break-all"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-strong)',
              color: 'var(--fg-secondary)',
            }}
          >
            {chapterError}
          </div>
          <div className="flex items-center justify-center gap-2">
            <button
              onClick={() => void loadChapter(curIdx, true)}
              className="px-3 py-1.5 rounded text-xs flex items-center gap-1.5"
              style={{ backgroundColor: 'var(--accent)', color: '#fff' }}
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>重试抓取</span>
            </button>
            <button
              onClick={() => setActiveModal('sources')}
              className="px-3 py-1.5 rounded border text-xs hover:bg-[var(--bg-hover)]"
              style={{ borderColor: 'var(--border-strong)', color: 'var(--fg-primary)' }}
            >
              检查书源规则
            </button>
          </div>
        </div>
      ) : currentContent ? (
        <article
          className={stealthMode ? 'px-4 py-3 mx-auto' : 'px-4 sm:px-6 py-5 mx-auto'}
          style={{
            maxWidth: `${settings.contentMaxWidth}px`,
            fontFamily: settings.fontFamily,
            fontSize: `${settings.fontSize}px`,
            lineHeight: settings.lineHeight,
            letterSpacing: `${settings.letterSpacing}px`,
          }}
        >
          {/* Header block tailored to disguise mode */}
          {mode === 'clean' && (
            <div className="mb-5 pb-2 border-b" style={{ borderColor: 'var(--border)' }}>
              {renderLineRow(
                baseLine,
                <h1 className="font-semibold text-[1.15em]" style={{ color: 'var(--fg-function)' }}>
                  {currentContent.title}
                </h1>,
                'title',
              )}
            </div>
          )}

          {mode === 'line-comment' &&
            renderLineRow(
              baseLine,
              <div style={{ color: 'var(--fg-keyword)' }}>
                {'// #region '}
                <span style={{ color: 'var(--fg-function)' }}>{currentContent.title}</span>
              </div>,
              'title-lc',
            )}

          {mode === 'block-doc' && (
            <>
              {renderLineRow(
                baseLine,
                <div style={{ color: 'var(--fg-comment)' }}>{'/**'}</div>,
                'doc-open',
              )}
              {renderLineRow(
                baseLine + 1,
                <div style={{ color: 'var(--fg-comment)' }}>
                  {' * '}
                  <span style={{ color: 'var(--fg-keyword)' }}>@section</span>{' '}
                  <span style={{ color: 'var(--fg-function)' }}>{currentContent.title}</span>
                </div>,
                'doc-title',
              )}
              {renderLineRow(
                baseLine + 2,
                <div style={{ color: 'var(--fg-comment)' }}>{' *'}</div>,
                'doc-spacer',
              )}
            </>
          )}

          {mode === 'code-wrap' && (
            <>
              {renderLineRow(
                baseLine,
                <div>
                  <span style={{ color: 'var(--fg-keyword)' }}>
                    {theme.family === 'idea' ? 'public final void ' : 'export async function '}
                  </span>
                  <span style={{ color: 'var(--fg-function)' }}>{fnIdent}</span>
                  <span style={{ color: 'var(--fg-primary)' }}>{'() {'}</span>
                  <span className="ml-3" style={{ color: 'var(--fg-comment)' }}>
                    {'// '}
                    {currentContent.title}
                  </span>
                </div>,
                'cw-open',
              )}
            </>
          )}

          {mode === 'log-stream' &&
            renderLineRow(
              baseLine,
              <div style={{ color: 'var(--fg-muted)' }}>
                <span style={{ color: 'var(--fg-type)' }}>[SYSTEM]</span>{' '}
                <span style={{ color: 'var(--fg-function)' }}>--- {currentContent.title} ---</span>
              </div>,
              'log-title',
            )}

          {/* Paragraphs */}
          {currentContent.paragraphs.map((para, i) => {
            const lineNum =
              baseLine + (mode === 'block-doc' ? 3 : 1) + i;

            if (mode === 'line-comment') {
              return renderLineRow(
                lineNum,
                <p className="m-0" style={{ color: bodyColor }}>
                  <span className="opacity-75 select-none">{'// '}</span>
                  {para}
                </p>,
                `p-${i}`,
              );
            }

            if (mode === 'block-doc') {
              return renderLineRow(
                lineNum,
                <p className="m-0" style={{ color: bodyColor }}>
                  <span className="opacity-75 select-none">{' * '}</span>
                  {para}
                </p>,
                `p-${i}`,
              );
            }

            if (mode === 'code-wrap') {
              return renderLineRow(
                lineNum,
                <p className="m-0 pl-4" style={{ color: 'var(--fg-primary)' }}>
                  <span style={{ color: 'var(--fg-keyword)' }}>yield</span>{' '}
                  <span style={{ color: 'var(--fg-string)' }}>&quot;{para}&quot;</span>
                  <span style={{ color: 'var(--fg-muted)' }}>;</span>
                </p>,
                `p-${i}`,
              );
            }

            if (mode === 'log-stream') {
              const sec = String((12 + i * 3) % 60).padStart(2, '0');
              const ms = String((104 + i * 73) % 999).padStart(3, '0');
              return renderLineRow(
                lineNum,
                <p className="m-0" style={{ color: 'var(--fg-primary)' }}>
                  <span className="text-[0.88em] select-none mr-1.5" style={{ color: 'var(--fg-muted)' }}>
                    [10:15:{sec}.{ms}]
                  </span>
                  <span className="text-[0.88em] select-none mr-2" style={{ color: 'var(--fg-string)' }}>
                    INFO
                  </span>
                  <span>{para}</span>
                </p>,
                `p-${i}`,
              );
            }

            return renderLineRow(
              lineNum,
              <p
                className="m-0"
                style={{
                  color: bodyColor,
                  textIndent: settings.textIndent ? '2em' : undefined,
                }}
              >
                {para}
              </p>,
              `p-${i}`,
            );
          })}

          {/* Closing token for block-doc / code-wrap / line-comment */}
          {mode === 'block-doc' &&
            renderLineRow(
              baseLine + 3 + currentContent.paragraphs.length,
              <div style={{ color: 'var(--fg-comment)' }}>{' */'}</div>,
              'doc-close',
            )}
          {mode === 'code-wrap' &&
            renderLineRow(
              baseLine + 1 + currentContent.paragraphs.length,
              <div style={{ color: 'var(--fg-primary)' }}>{'}'}</div>,
              'cw-close',
            )}
          {mode === 'line-comment' &&
            renderLineRow(
              baseLine + 1 + currentContent.paragraphs.length,
              <div style={{ color: 'var(--fg-keyword)' }}>{'// #endregion'}</div>,
              'lc-close',
            )}

          {/* Discreet footer chapter navigation */}
          <div
            className="mt-8 pt-4 border-t flex items-center justify-between text-xs font-mono select-none"
            style={{ borderColor: 'var(--border)', color: 'var(--fg-secondary)' }}
          >
            <button
              onClick={() => void loadChapter(curIdx - 1)}
              disabled={!hasPrev}
              className="px-3 py-1.5 rounded border hover:bg-[var(--bg-hover)] disabled:opacity-30 flex items-center gap-1"
              style={{ borderColor: 'var(--border-strong)' }}
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              <span>上一章 (←)</span>
            </button>

            <span className="text-[11px]" style={{ color: 'var(--fg-muted)' }}>
              {curIdx + 1} / {chapters.length || activeBook.totalChapters}
              {currentContent.fromCache ? ' · cached' : ' · fetched'}
            </span>

            <button
              onClick={() => void loadChapter(curIdx + 1)}
              disabled={!hasNext}
              className="px-3 py-1.5 rounded border hover:bg-[var(--bg-hover)] disabled:opacity-30 flex items-center gap-1"
              style={{
                borderColor: hasNext ? 'var(--accent)' : 'var(--border-strong)',
                color: hasNext ? 'var(--fg-primary)' : undefined,
              }}
            >
              <span>下一章 (→)</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </article>
      ) : null}
    </main>
  );
};

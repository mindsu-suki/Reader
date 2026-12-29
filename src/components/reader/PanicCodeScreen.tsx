import React from 'react';
import { useReaderStore } from '../../store/useReaderStore';
import { getThemeById } from '../../themes/ideThemes';

interface CodeLine {
  tokens: { text: string; color?: string }[];
}

const TS_LINES: CodeLine[] = [
  { tokens: [{ text: 'import', color: 'var(--fg-keyword)' }, { text: ' { EventEmitter } ' }, { text: 'from', color: 'var(--fg-keyword)' }, { text: " 'node:events'", color: 'var(--fg-string)' }, { text: ';' }] },
  { tokens: [{ text: 'import', color: 'var(--fg-keyword)' }, { text: ' type { CachePolicy, ShardNode, LeaseToken } ' }, { text: 'from', color: 'var(--fg-keyword)' }, { text: " './cluster/types'", color: 'var(--fg-string)' }, { text: ';' }] },
  { tokens: [] },
  { tokens: [{ text: '/** Distributed adaptive rate limiter with sliding-window consensus. */', color: 'var(--fg-comment)' }] },
  { tokens: [{ text: 'export class', color: 'var(--fg-keyword)' }, { text: ' ' }, { text: 'SlidingWindowLimiter', color: 'var(--fg-type)' }, { text: ' extends ' }, { text: 'EventEmitter', color: 'var(--fg-type)' }, { text: ' {' }] },
  { tokens: [{ text: '  private readonly', color: 'var(--fg-keyword)' }, { text: ' buckets = ' }, { text: 'new', color: 'var(--fg-keyword)' }, { text: ' ' }, { text: 'Map', color: 'var(--fg-type)' }, { text: '<string, Uint32Array>();' }] },
  { tokens: [{ text: '  private', color: 'var(--fg-keyword)' }, { text: ' watermarkMs = 0;' }] },
  { tokens: [{ text: '  private', color: 'var(--fg-keyword)' }, { text: ' leaseEpoch = 1n;' }] },
  { tokens: [] },
  { tokens: [{ text: '  constructor', color: 'var(--fg-keyword)' }, { text: '(private readonly policy: ' }, { text: 'CachePolicy', color: 'var(--fg-type)' }, { text: ', private readonly ring: ' }, { text: 'ShardNode', color: 'var(--fg-type)' }, { text: '[]) {' }] },
  { tokens: [{ text: '    super', color: 'var(--fg-keyword)' }, { text: '();' }] },
  { tokens: [{ text: '    this.watermarkMs = Date.now();' }] },
  { tokens: [{ text: '  }' }] },
  { tokens: [] },
  { tokens: [{ text: '  public async', color: 'var(--fg-keyword)' }, { text: ' ' }, { text: 'acquirePermit', color: 'var(--fg-function)' }, { text: '(tenantId: string, weight = 1): ' }, { text: 'Promise', color: 'var(--fg-type)' }, { text: '<' }, { text: 'LeaseToken', color: 'var(--fg-type)' }, { text: '> {' }] },
  { tokens: [{ text: '    const', color: 'var(--fg-keyword)' }, { text: ' now = performance.now();' }] },
  { tokens: [{ text: '    const', color: 'var(--fg-keyword)' }, { text: ' slot = Math.floor(now / this.policy.granularityMs) % this.policy.windowSlots;' }] },
  { tokens: [{ text: '    let', color: 'var(--fg-keyword)' }, { text: ' ringBuf = this.buckets.get(tenantId);' }] },
  { tokens: [{ text: '    if', color: 'var(--fg-keyword)' }, { text: ' (!ringBuf) {' }] },
  { tokens: [{ text: '      ringBuf = ' }, { text: 'new', color: 'var(--fg-keyword)' }, { text: ' ' }, { text: 'Uint32Array', color: 'var(--fg-type)' }, { text: '(this.policy.windowSlots);' }] },
  { tokens: [{ text: '      this.buckets.set(tenantId, ringBuf);' }] },
  { tokens: [{ text: '    }' }] },
  { tokens: [] },
  { tokens: [{ text: '    // Aggregate weighted traffic across active sliding slots', color: 'var(--fg-comment)' }] },
  { tokens: [{ text: '    let', color: 'var(--fg-keyword)' }, { text: ' consumed = 0;' }] },
  { tokens: [{ text: '    for', color: 'var(--fg-keyword)' }, { text: ' (let i = 0; i < ringBuf.length; i++) consumed += ringBuf[i];' }] },
  { tokens: [{ text: '    if', color: 'var(--fg-keyword)' }, { text: ' (consumed + weight > this.policy.burstQuota) {' }] },
  { tokens: [{ text: '      this.emit(' }, { text: "'throttle'", color: 'var(--fg-string)' }, { text: ', { tenantId, consumed, limit: this.policy.burstQuota });' }] },
  { tokens: [{ text: '      throw new', color: 'var(--fg-keyword)' }, { text: ' ' }, { text: 'Error', color: 'var(--fg-type)' }, { text: '(`QuotaExceeded[${tenantId}]: ${consumed}/${this.policy.burstQuota}`);' }] },
  { tokens: [{ text: '    }' }] },
  { tokens: [{ text: '    ringBuf[slot] += weight;' }] },
  { tokens: [{ text: '    return', color: 'var(--fg-keyword)' }, { text: ' { tenantId, epoch: ++this.leaseEpoch, expiresAt: Date.now() + this.policy.ttlMs };' }] },
  { tokens: [{ text: '  }' }] },
  { tokens: [{ text: '}' }] },
];

const JAVA_LINES: CodeLine[] = [
  { tokens: [{ text: 'package', color: 'var(--fg-keyword)' }, { text: ' com.platform.core.scheduler.partition;' }] },
  { tokens: [] },
  { tokens: [{ text: 'import', color: 'var(--fg-keyword)' }, { text: ' java.time.Duration;' }] },
  { tokens: [{ text: 'import', color: 'var(--fg-keyword)' }, { text: ' java.util.concurrent.ConcurrentHashMap;' }] },
  { tokens: [{ text: 'import', color: 'var(--fg-keyword)' }, { text: ' java.util.concurrent.atomic.AtomicLong;' }] },
  { tokens: [] },
  { tokens: [{ text: '/**', color: 'var(--fg-comment)' }] },
  { tokens: [{ text: ' * Coordinates partition lease renewals and backpressure across worker nodes.', color: 'var(--fg-comment)' }] },
  { tokens: [{ text: ' */', color: 'var(--fg-comment)' }] },
  { tokens: [{ text: 'public final class', color: 'var(--fg-keyword)' }, { text: ' ' }, { text: 'PartitionLeaseCoordinator', color: 'var(--fg-type)' }, { text: ' {' }] },
  { tokens: [{ text: '    private final', color: 'var(--fg-keyword)' }, { text: ' ConcurrentHashMap<String, LeaseState> activeLeases = ' }, { text: 'new', color: 'var(--fg-keyword)' }, { text: ' ConcurrentHashMap<>();' }] },
  { tokens: [{ text: '    private final', color: 'var(--fg-keyword)' }, { text: ' AtomicLong fencingToken = ' }, { text: 'new', color: 'var(--fg-keyword)' }, { text: ' AtomicLong(1024L);' }] },
  { tokens: [{ text: '    private final', color: 'var(--fg-keyword)' }, { text: ' Duration defaultLeaseTtl;' }] },
  { tokens: [] },
  { tokens: [{ text: '    public', color: 'var(--fg-keyword)' }, { text: ' ' }, { text: 'PartitionLeaseCoordinator', color: 'var(--fg-function)' }, { text: '(Duration defaultLeaseTtl) {' }] },
  { tokens: [{ text: '        this.defaultLeaseTtl = defaultLeaseTtl;' }] },
  { tokens: [{ text: '    }' }] },
  { tokens: [] },
  { tokens: [{ text: '    public', color: 'var(--fg-keyword)' }, { text: ' LeaseGrant ' }, { text: 'tryAcquire', color: 'var(--fg-function)' }, { text: '(String partitionKey, String ownerId) {' }] },
  { tokens: [{ text: '        long', color: 'var(--fg-keyword)' }, { text: ' now = System.currentTimeMillis();' }] },
  { tokens: [{ text: '        long', color: 'var(--fg-keyword)' }, { text: ' deadline = now + defaultLeaseTtl.toMillis();' }] },
  { tokens: [{ text: '        LeaseState next = activeLeases.compute(partitionKey, (key, cur) -> {' }] },
  { tokens: [{ text: '            if', color: 'var(--fg-keyword)' }, { text: ' (cur == null || cur.expiresAt() < now || cur.ownerId().equals(ownerId)) {' }] },
  { tokens: [{ text: '                return new', color: 'var(--fg-keyword)' }, { text: ' LeaseState(ownerId, fencingToken.incrementAndGet(), deadline);' }] },
  { tokens: [{ text: '            }' }] },
  { tokens: [{ text: '            return', color: 'var(--fg-keyword)' }, { text: ' cur;' }] },
  { tokens: [{ text: '        });' }] },
  { tokens: [{ text: '        return', color: 'var(--fg-keyword)' }, { text: ' LeaseGrant.of(partitionKey, next, next.ownerId().equals(ownerId));' }] },
  { tokens: [{ text: '    }' }] },
  { tokens: [{ text: '}' }] },
];

export const PanicCodeScreen: React.FC = () => {
  const { settings, togglePanicMode } = useReaderStore();
  const theme = getThemeById(settings.themeId);
  const lines = theme.family === 'idea' ? JAVA_LINES : TS_LINES;
  const startLn = Math.max(1, settings.lineNumberOffset);

  return (
    <div
      className="flex-1 overflow-y-auto py-4 px-2 font-mono ide-selectable"
      style={{
        backgroundColor: 'var(--bg-editor)',
        fontFamily: settings.fontFamily,
        fontSize: `${settings.fontSize}px`,
        lineHeight: 1.65,
      }}
      onDoubleClick={() => togglePanicMode(false)}
      title="双击或按 Ctrl+Shift+X / Esc 恢复阅读"
    >
      <div className="max-w-5xl">
        {lines.map((line, i) => (
          <div
            key={i}
            className="flex hover:bg-[var(--bg-line-highlight)] px-2 rounded-xs"
          >
            <span
              className="w-12 pr-4 text-right shrink-0 select-none text-[12px]"
              style={{ color: 'var(--fg-line-number)' }}
            >
              {startLn + i}
            </span>
            <pre className="m-0 whitespace-pre-wrap break-all" style={{ fontFamily: 'inherit', color: 'var(--fg-primary)' }}>
              {line.tokens.length === 0
                ? ' '
                : line.tokens.map((tok, j) => (
                    <span key={j} style={{ color: tok.color }}>
                      {tok.text}
                    </span>
                  ))}
            </pre>
          </div>
        ))}
      </div>
    </div>
  );
};

import React, { useEffect, useRef, useState } from 'react';
import { Check, Loader2, Trash2, Upload } from 'lucide-react';
import { api, isTauriRuntime } from '../../services/api';
import { useReaderStore } from '../../store/useReaderStore';
import type { CustomFontMeta } from '../../types/reader';
import {
  MOBILE_FONT_PRESETS,
  MOBILE_FONT_WEIGHT_OPTIONS,
  ensureCustomFontLoaded,
  evictCustomFontCache,
  extractCustomFontId,
  resolveMobileFontCss,
  resolveMobileFontWeight,
  toCustomFontSetting,
} from '../mobileFonts';

export interface MobileFontPickerProps {
  accentColor: string;
  surfaceBg: string;
  subtleCardBg: string;
  subtleBtnBg: string;
  borderColor: string;
  textColor: string;
  secondaryColor: string;
  /** Optional callback after selecting a font (e.g. for custom font list refresh) */
  onCustomFontsChange?: (fonts: CustomFontMeta[]) => void;
}

function formatFontSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export const MobileFontPicker: React.FC<MobileFontPickerProps> = ({
  accentColor,
  surfaceBg,
  subtleCardBg,
  subtleBtnBg,
  borderColor,
  textColor,
  secondaryColor,
  onCustomFontsChange,
}) => {
  const settings = useReaderStore((s) => s.settings);
  const updateSettings = useReaderStore((s) => s.updateSettings);
  const notify = useReaderStore((s) => s.notify);

  const [customFonts, setCustomFonts] = useState<CustomFontMeta[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [importing, setImporting] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const mountedRef = useRef(true);

  const currentFont = settings.mobileFontFamily || 'serif';
  const currentWeight = resolveMobileFontWeight(settings.mobileFontWeight);
  const tauriRuntime = isTauriRuntime();

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!tauriRuntime) return;
    setLoadingList(true);
    void api
      .listCustomFonts()
      .then((list) => {
        if (!mountedRef.current) return;
        setCustomFonts(list);
        onCustomFontsChange?.(list);
        // Preload listed fonts so their preview lines render authentically
        for (const f of list) {
          void ensureCustomFontLoaded(toCustomFontSetting(f.id));
        }
      })
      .catch(() => {
        // ignore list load error
      })
      .finally(() => {
        if (mountedRef.current) setLoadingList(false);
      });
  }, [tauriRuntime, onCustomFontsChange]);

  const handleSelectFont = async (fontSetting: string) => {
    const prevFont = currentFont;
    await updateSettings({ mobileFontFamily: fontSetting });
    if (extractCustomFontId(fontSetting)) {
      const ok = await ensureCustomFontLoaded(fontSetting);
      if (!ok) {
        if (useReaderStore.getState().settings.mobileFontFamily === fontSetting) {
          await updateSettings({ mobileFontFamily: prevFont });
        }
        notify('自定义字体加载失败，已回退原字体', 'error');
      }
    }
  };

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || importing) return;
    if (!tauriRuntime) {
      notify('浏览器预览模式不支持导入本地字体，请在客户端使用', 'info');
      return;
    }
    if (file.size <= 0) {
      notify('所选字体文件为空', 'error');
      return;
    }
    if (file.size > 32 * 1024 * 1024) {
      notify('字体文件超过 32 MB 上限', 'error');
      return;
    }
    setImporting(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const meta = await api.importCustomFontBytes(file.name, bytes);
      if (!mountedRef.current) return;
      const nextList = [meta, ...customFonts.filter((f) => f.id !== meta.id)];
      setCustomFonts(nextList);
      onCustomFontsChange?.(nextList);
      const settingKey = toCustomFontSetting(meta.id);
      const ok = await ensureCustomFontLoaded(settingKey);
      if (!ok) {
        evictCustomFontCache(meta.id);
        await api.deleteCustomFont(meta.id).catch(() => undefined);
        const revertedList = nextList.filter((f) => f.id !== meta.id);
        if (mountedRef.current) {
          setCustomFonts(revertedList);
          onCustomFontsChange?.(revertedList);
        }
        notify('字体文件损坏或格式无法解析，导入失败', 'error');
        return;
      }
      if (!mountedRef.current) return;
      await updateSettings({ mobileFontFamily: settingKey });
      notify(`已导入并启用字体「${meta.name}」`, 'success');
    } catch (err) {
      if (mountedRef.current) {
        notify(`导入字体失败: ${err instanceof Error ? err.message : String(err)}`, 'error');
      }
    } finally {
      if (mountedRef.current) setImporting(false);
    }
  };

  const handleDeleteCustomFont = async (font: CustomFontMeta) => {
    if (deletingId) return;
    setDeletingId(font.id);
    try {
      await api.deleteCustomFont(font.id);
      if (!mountedRef.current) return;
      evictCustomFontCache(font.id);
      const nextList = customFonts.filter((f) => f.id !== font.id);
      setCustomFonts(nextList);
      onCustomFontsChange?.(nextList);
      if (extractCustomFontId(currentFont) === font.id) {
        await updateSettings({ mobileFontFamily: 'serif' });
      }
      notify(`已移除字体「${font.name}」`, 'info');
    } catch (err) {
      if (mountedRef.current) {
        notify(`删除字体失败: ${err instanceof Error ? err.message : String(err)}`, 'error');
      }
    } finally {
      if (mountedRef.current) setDeletingId(null);
    }
  };

  return (
    <div className="space-y-4">
      <input
        ref={fileInputRef}
        type="file"
        accept=".ttf,.otf,.woff2,.woff,font/ttf,font/otf,font/woff2,application/x-font-ttf,application/x-font-opentype"
        className="hidden"
        onChange={handleFileSelected}
      />

      {/* Live Preview Box */}
      <div
        className="rounded-2xl p-3.5 border space-y-1"
        style={{
          backgroundColor: subtleCardBg,
          borderColor,
          fontFamily: resolveMobileFontCss(currentFont),
          fontWeight: currentWeight,
        }}
      >
        <div className="text-[11px]" style={{ color: secondaryColor, fontFamily: 'sans-serif' }}>
          实时效果预览
        </div>
        <p className="text-[15px] leading-relaxed m-0" style={{ color: textColor }}>
          落霞与孤鹜齐飞，秋水共长天一色。Reader 2026
        </p>
      </div>

      {/* Font Weight 3-way Selector */}
      <div className="flex items-center gap-3">
        <span className="text-xs w-10 shrink-0" style={{ color: secondaryColor }}>
          字重
        </span>
        <div className="flex-1 grid grid-cols-3 gap-2 min-w-0">
          {MOBILE_FONT_WEIGHT_OPTIONS.map((opt) => {
            const active = currentWeight === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                aria-pressed={active}
                onClick={() => void updateSettings({ mobileFontWeight: opt.value })}
                className="min-h-[40px] rounded-xl text-xs border transition-colors active:opacity-80"
                style={{
                  backgroundColor: active ? accentColor : subtleBtnBg,
                  borderColor: active ? accentColor : 'transparent',
                  color: active ? '#FFFFFF' : textColor,
                  fontWeight: opt.value,
                }}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Built-in Presets */}
      <div className="space-y-2">
        <div className="text-xs" style={{ color: secondaryColor }}>
          内置阅读字体
        </div>
        <div className="space-y-1.5">
          {MOBILE_FONT_PRESETS.map((preset) => {
            const active = currentFont === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                aria-pressed={active}
                onClick={() => void handleSelectFont(preset.id)}
                className="w-full min-h-[52px] px-3.5 py-2.5 rounded-xl border text-left flex items-center justify-between gap-3 active:opacity-80 transition-colors"
                style={{
                  backgroundColor: active ? surfaceBg : subtleCardBg,
                  borderColor: active ? accentColor : borderColor,
                }}
              >
                <div className="min-w-0 flex-1">
                  <div
                    className="text-[14px] leading-snug truncate"
                    style={{
                      color: active ? accentColor : textColor,
                      fontFamily: preset.cssFamily,
                      fontWeight: currentWeight,
                    }}
                  >
                    {preset.label} · 浮生若梦
                  </div>
                  <div className="text-[11px] mt-0.5 truncate" style={{ color: secondaryColor }}>
                    {preset.desc}
                  </div>
                </div>
                {active && <Check className="w-4 h-4 shrink-0" style={{ color: accentColor }} />}
              </button>
            );
          })}
        </div>
      </div>

      {/* Custom Local Fonts */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs" style={{ color: secondaryColor }}>
            本地导入字体（.ttf / .otf / .woff2）
          </span>
          <button
            type="button"
            disabled={importing}
            onClick={() => fileInputRef.current?.click()}
            className="min-h-[36px] px-3 rounded-xl text-xs font-semibold text-white inline-flex items-center gap-1.5 active:opacity-85 disabled:opacity-50 transition-opacity"
            style={{ backgroundColor: accentColor }}
          >
            {importing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
            ) : (
              <Upload className="w-3.5 h-3.5 shrink-0" />
            )}
            <span>{importing ? '导入中…' : '导入字体'}</span>
          </button>
        </div>

        {loadingList ? (
          <div className="py-4 flex items-center justify-center gap-2 text-xs" style={{ color: secondaryColor }}>
            <Loader2 className="w-4 h-4 animate-spin" style={{ color: accentColor }} />
            <span>正在加载自定义字体…</span>
          </div>
        ) : customFonts.length === 0 ? (
          <div
            className="rounded-xl border px-3 py-3 text-[11px] leading-relaxed"
            style={{ backgroundColor: subtleCardBg, borderColor, color: secondaryColor }}
          >
            暂未导入本地字体。安卓设备可导入喜欢的「霞鹜文楷 / 思源宋体 / 方正书宋」等 `.ttf` 或 `.otf` 文件获得原生纸书体验。
          </div>
        ) : (
          <div className="space-y-1.5">
            {customFonts.map((font) => {
              const settingKey = toCustomFontSetting(font.id);
              const active = currentFont === settingKey;
              const isDeleting = deletingId === font.id;
              return (
                <div
                  key={font.id}
                  className="rounded-xl border flex items-center gap-2 overflow-hidden"
                  style={{
                    backgroundColor: active ? surfaceBg : subtleCardBg,
                    borderColor: active ? accentColor : borderColor,
                  }}
                >
                  <button
                    type="button"
                    onClick={() => void handleSelectFont(settingKey)}
                    className="flex-1 min-w-0 min-h-[52px] px-3.5 py-2 text-left active:opacity-80 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0 flex-1">
                      <div
                        className="text-[14px] leading-snug truncate"
                        style={{
                          color: active ? accentColor : textColor,
                          fontFamily: resolveMobileFontCss(settingKey),
                          fontWeight: currentWeight,
                        }}
                      >
                        {font.name}
                      </div>
                      <div className="text-[10px] mt-0.5 tabular-nums" style={{ color: secondaryColor }}>
                        {formatFontSize(font.sizeBytes)}
                      </div>
                    </div>
                    {active && <Check className="w-4 h-4 shrink-0" style={{ color: accentColor }} />}
                  </button>
                  <button
                    type="button"
                    disabled={isDeleting}
                    aria-label={`删除字体 ${font.name}`}
                    onClick={() => void handleDeleteCustomFont(font)}
                    className="min-w-[44px] min-h-[44px] flex items-center justify-center shrink-0 opacity-70 active:opacity-100 disabled:opacity-35"
                    style={{ color: secondaryColor }}
                  >
                    {isDeleting ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Trash2 className="w-4 h-4" />
                    )}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

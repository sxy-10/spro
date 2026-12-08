/**
 * S1 / 组员1 · 导出弹层（ExportModal）
 *
 * 三个动作都是真动作，不是占位按钮：
 *   1. 复制长文：写剪贴板（不可用时降级到 textarea + execCommand）；
 *   2. 下载 .md：Blob + ObjectURL 下载，文件名取方案标题；
 *   3. 打印版：有 planId 时先向后端要 PRINT 版文本（与落库 content 一致），
 *      再打开打印窗口调用 window.print；无 planId 时直接用当前文本。
 *
 * recordId 有值时说明 exports_record 已落库，弹层里给出可核对编号。
 */
import React, { useState } from 'react';
import { Icon } from './Icon';
import { exportItinerary } from '../api';

interface ExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  exportContent: string;
  planId?: string;
  planTitle?: string;
  recordId?: string;
}

const escapeHtml = (text: string): string =>
  text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const safeFileName = (title: string): string =>
  `${(title || '行程方案').replace(/[\\/:*?"<>|]/g, '_').slice(0, 40)}.md`;

/** 复制降级：clipoard API 在非 https / 旧浏览器不可用 */
const fallbackCopy = (text: string): boolean => {
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
};

export const ExportModal: React.FC<ExportModalProps> = ({
  isOpen,
  onClose,
  exportContent,
  planId,
  planTitle,
  recordId
}) => {
  const [toast, setToast] = useState('');
  const [busy, setBusy] = useState<'copy' | 'download' | 'print' | null>(null);

  if (!isOpen) return null;

  const flash = (text: string) => {
    setToast(text);
    window.setTimeout(() => setToast(''), 2200);
  };

  const handleCopy = async () => {
    setBusy('copy');
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(exportContent);
      } else if (!fallbackCopy(exportContent)) {
        throw new Error('当前浏览器不允许访问剪贴板');
      }
      flash('已复制微信长文排版');
    } catch (error) {
      flash(error instanceof Error ? error.message : '复制失败');
    } finally {
      setBusy(null);
    }
  };

  const handleDownload = () => {
    setBusy('download');
    try {
      const blob = new Blob([exportContent], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = safeFileName(planTitle ?? '行程方案');
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      flash('已下载 Markdown 文件');
    } catch (error) {
      flash(error instanceof Error ? error.message : '下载失败');
    } finally {
      setBusy(null);
    }
  };

  const handlePrint = async () => {
    setBusy('print');
    let printable = exportContent;
    try {
      if (planId) {
        const exported = await exportItinerary(planId, 'PRINT');
        printable = exported.formatted_content;
      }
      const win = window.open('', '_blank', 'width=820,height=920');
      if (!win) throw new Error('打印窗口被浏览器拦截，请允许弹窗后重试');
      win.document.write(
        `<!doctype html><html><head><meta charset="utf-8" /><title>${escapeHtml(planTitle ?? '行程方案')}</title>` +
        '<style>body{font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;padding:28px 32px;color:#1f2937;}' +
        'pre{white-space:pre-wrap;word-break:break-word;font-size:13px;line-height:1.8;margin:0;}</style></head>' +
        `<body><pre>${escapeHtml(printable)}</pre></body></html>`
      );
      win.document.close();
      win.focus();
      window.setTimeout(() => win.print(), 300);
      flash('已打开打印窗口');
    } catch (error) {
      flash(error instanceof Error ? error.message : '打印版生成失败');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="export-modal-backdrop" onClick={onClose}>
      {toast && <div className="profile-floating-toast">{toast}</div>}
      <div className="export-modal-container" onClick={(e) => e.stopPropagation()}>
        <div className="export-modal-header">
          <div className="export-modal-title-box">
            <h3 className="export-modal-title">导出出行方案</h3>
            {planTitle && <p className="export-modal-subtitle">{planTitle}</p>}
          </div>
          <button type="button" className="btn-close-modal" onClick={onClose} aria-label="关闭导出窗口">
            <Icon name="close" size={16} />
          </button>
        </div>

        {(recordId || planId) && (
          <div className="export-record-badge">
            {recordId ? `已写入 export_record #${recordId}` : '方案尚未落库：当前为本地排版预览'}
          </div>
        )}

        <div className="export-modal-body">
          <pre className="export-markdown-content">{exportContent}</pre>
        </div>

        <div className="export-modal-footer">
          <button type="button" className="btn-modal-cancel" onClick={onClose}>关闭</button>
          <button type="button" className="btn-modal-copy" onClick={() => void handleCopy()} disabled={busy !== null}>
            <Icon name="copy" size={15} /> {busy === 'copy' ? '复制中…' : '复制长文'}
          </button>
          <button type="button" className="btn-modal-copy ghost" onClick={handleDownload} disabled={busy !== null}>
            <Icon name="download" size={15} /> {busy === 'download' ? '下载中…' : '下载 .md'}
          </button>
          <button type="button" className="btn-modal-copy ghost" onClick={() => void handlePrint()} disabled={busy !== null}>
            <Icon name="external" size={15} /> {busy === 'print' ? '生成中…' : '打印版'}
          </button>
        </div>
      </div>
    </div>
  );
};

import React from 'react';
import { Image as ImageIcon, FileCode } from 'lucide-react';
import Button from './Button';
import type { Translation } from '../i18n';

interface ExportButtonsProps {
  t: Translation;
  className: string;
  // Plain 16-colour mode offers both 1:1 and pre-doubled 2:1 BMPs.
  offerBothBmpRatios: boolean;
  isProcessing: boolean;
  disableBinWhileProcessing?: boolean;
  onDownloadBmp: (ratio: number) => void;
  onDownloadBin: () => void;
  onDownloadZx7: () => void;
  logoCrop: { x: boolean; y: boolean };
  onLogoCropChange: (axis: 'x' | 'y', value: boolean) => void;
  logoCropSize: string | null; // resulting size when a crop is on
}

const ExportButtons: React.FC<ExportButtonsProps> = ({
  t, className, offerBothBmpRatios, isProcessing, disableBinWhileProcessing = false,
  onDownloadBmp, onDownloadBin, onDownloadZx7, logoCrop, onLogoCropChange, logoCropSize,
}) => (
  <div className={className}>
    <div className="rounded-lg border border-slate-800 bg-slate-900/60 px-2.5 py-1.5 text-[11px] text-slate-300" title={t.ttLogoCrop} data-testid="logo-crop">
      <div className="flex items-center justify-between gap-2">
        <span className="font-bold uppercase tracking-wide text-slate-200">{t.logoCrop}</span>
        {logoCropSize && <span className="mono text-emerald-400">{logoCropSize}</span>}
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-1 mt-1">
        <label className="flex items-center gap-1.5 cursor-pointer">
          <input type="checkbox" checked={logoCrop.x} onChange={(e) => onLogoCropChange('x', e.target.checked)} className="accent-blue-500" data-axis="x" />
          {t.logoCropX}
        </label>
        <label className="flex items-center gap-1.5 cursor-pointer">
          <input type="checkbox" checked={logoCrop.y} onChange={(e) => onLogoCropChange('y', e.target.checked)} className="accent-blue-500" data-axis="y" />
          {t.logoCropY}
        </label>
      </div>
    </div>
    {offerBothBmpRatios ? (
      <>
        <Button onClick={() => onDownloadBmp(1)} icon={<ImageIcon size={14} />} className="w-full py-1 text-xs" isLoading={isProcessing} title={t.ttDownloadBmp11 || t.ttDownloadBmp}>
          {t.downloadBmp} (1:1)
        </Button>
        <Button onClick={() => onDownloadBmp(2)} icon={<ImageIcon size={14} />} className="w-full py-1 text-xs" isLoading={isProcessing} title={t.ttDownloadBmp21 || t.ttDownloadBmp}>
          {t.downloadBmp} (2:1)
        </Button>
      </>
    ) : (
      <Button onClick={() => onDownloadBmp(1)} icon={<ImageIcon size={14} />} className="w-full py-1 text-xs" isLoading={isProcessing} title={t.ttDownloadBmp}>
        {t.downloadBmp}
      </Button>
    )}
    <Button onClick={onDownloadBin} icon={<FileCode size={14} />} className="w-full py-1 text-xs" disabled={disableBinWhileProcessing && isProcessing} title={t.ttDownloadBin}>
      {t.downloadBin}
    </Button>
    <Button onClick={onDownloadZx7} icon={<FileCode size={14} />} className="w-full py-1 text-xs" disabled={disableBinWhileProcessing && isProcessing} title={t.ttDownloadBinZX7}>
      {t.downloadBinZX7}
    </Button>
  </div>
);

export default ExportButtons;

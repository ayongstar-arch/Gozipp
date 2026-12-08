'use client';

import React, { useMemo } from 'react';
import { generateQrMatrix } from '@/lib/qrEncoder';

interface LocalQrCodeProps {
  value: string;
  size?: number;
  className?: string;
}

/**
 * Generates an ISO-18004 QR Code locally inside the browser as inline SVG.
 * Never sends TOTP secrets or otpauth:// URLs over the network to third-party services.
 */
export default function LocalQrCode({ value, size = 160, className = '' }: LocalQrCodeProps) {
  const { matrixSize, pathData } = useMemo(() => {
    const { size: n, modules } = generateQrMatrix(value);
    const paths: string[] = [];
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (modules[r][c]) {
          paths.push(`M${c},${r}h1v1h-1z`);
        }
      }
    }
    return { matrixSize: n, pathData: paths.join('') };
  }, [value]);

  const quietZone = 2;
  const viewSize = matrixSize + quietZone * 2;

  return (
    <svg
      width={size}
      height={size}
      viewBox={`-${quietZone} -${quietZone} ${viewSize} ${viewSize}`}
      role="img"
      aria-label="2FA QR Code"
      className={className}
      shapeRendering="crispEdges"
    >
      <rect x={-quietZone} y={-quietZone} width={viewSize} height={viewSize} fill="#ffffff" />
      <path d={pathData} fill="#000000" />
    </svg>
  );
}

"use client";

import { qrSvgPath } from "@/lib/qr";

/** Renders a QR code locally from text. No network requests or external QR services are used. */
export function QrCode({ text, label = "QR code", pixelSize = 156 }: { text: string; label?: string; pixelSize?: number }) {
  let data: { size: number; path: string };
  try {
    data = qrSvgPath(text);
  } catch (error) {
    return <p className="field-hint" role="note">{error instanceof Error ? error.message : "QR code could not be generated."}</p>;
  }
  const quiet = 4;
  const view = data.size + quiet * 2;
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={pixelSize}
      height={pixelSize}
      viewBox={`0 0 ${view} ${view}`}
      role="img"
      aria-label={label}
      style={{ background: "#ffffff", borderRadius: 6, flexShrink: 0 }}
    >
      <rect width={view} height={view} fill="#ffffff" />
      <path d={data.path} transform={`translate(${quiet} ${quiet})`} fill="#000000" shapeRendering="crispEdges" />
    </svg>
  );
}

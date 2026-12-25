"use client";

import { useState, type ReactNode } from "react";
import { copyToClipboard } from "@/lib/client/console";

/** Monospace block with an optional copy button and dismissible secret warning. */
export function CopyBlock({
  value,
  label = "Copy",
  warning,
  secret = false,
  maxHeight = 420,
  children,
}: {
  value: string;
  label?: string;
  warning?: ReactNode;
  secret?: boolean;
  maxHeight?: number;
  children?: ReactNode;
}) {
  const [copied, setCopied] = useState<"idle" | "ok" | "failed">("idle");
  const copy = async () => {
    const ok = await copyToClipboard(value);
    setCopied(ok ? "ok" : "failed");
    window.setTimeout(() => setCopied("idle"), 2500);
  };
  return (
    <div className="stack" style={{ gap: 8 }}>
      {secret && warning ? <div className="banner banner-warning" role="note">{warning}</div> : null}
      {!secret && warning}
      <div className="row" style={{ justifyContent: "space-between" }}>
        {children}
        <button type="button" className="btn btn-sm" onClick={() => void copy()}>
          {copied === "ok" ? "Copied" : copied === "failed" ? "Copy failed" : label}
        </button>
      </div>
      <pre className="code-block" style={{ maxHeight, overflow: "auto", whiteSpace: "pre-wrap", wordBreak: "break-all" }}>{value}</pre>
    </div>
  );
}

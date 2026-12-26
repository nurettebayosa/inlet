"use client";
import { useState } from "react";
import { Copy, Check } from "./icons";

/**
 * A W address printed like an account number: groups of four, monospace so
 * 0 and O differ. The last group carries the invoice number and is marked.
 */
export function Address({ value, label = "Copy address" }: { value: string; label?: string }) {
  const groups = value.match(/.{1,4}/g) ?? [];
  return (
    <div className="addr-wrap">
      <p className="addr" aria-label={value}>
        {groups.map((g, i) => (
          <span key={i} className={i >= groups.length - 4 ? "id-part" : undefined}>
            {g}
          </span>
        ))}
      </p>
      <CopyButton text={value} label={label} />
    </div>
  );
}

export function CopyButton({ text, label, className = "btn quiet small" }: { text: string; label: string; className?: string }) {
  const [done, setDone] = useState(false);
  const [blocked, setBlocked] = useState(false);
  return (
    <button
      type="button"
      className={className}
      style={blocked ? { userSelect: "text", whiteSpace: "normal", overflowWrap: "anywhere", textAlign: "left" } : undefined}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
        } catch {
          setBlocked(true); // the browser refused: show the text, so it can be copied by hand
          return;
        }
        setBlocked(false);
        setDone(true);
        setTimeout(() => setDone(false), 1600);
      }}
    >
      {done ? <Check /> : <Copy />}
      <span aria-live="polite">{done ? "Copied" : blocked ? `Copying is blocked here. Select it: ${text}` : label}</span>
    </button>
  );
}

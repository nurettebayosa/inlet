"use client";
import { useEffect, useState } from "react";
import QRCode from "qrcode";

export function Qr({ value, label }: { value: string; label: string }) {
  const [svg, setSvg] = useState<string | null>(null);
  useEffect(() => {
    QRCode.toString(value, { type: "svg", margin: 0, errorCorrectionLevel: "M", color: { dark: "#1d2433", light: "#ffffff" } })
      .then(setSvg)
      .catch(() => setSvg(null));
  }, [value]);
  return (
    <div className="qr" role="img" aria-label={label}>
      {svg ? <div dangerouslySetInnerHTML={{ __html: svg }} style={{ width: "100%", height: "100%" }} /> : <div className="skeleton" style={{ width: "100%", height: "100%" }} />}
    </div>
  );
}

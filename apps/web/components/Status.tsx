import type { InvoiceStatus } from "@inlet/core";
import { Check, Clock, Ring, Dot } from "./icons";

export type ViewStatus = InvoiceStatus | "Received";

const MAP: Record<ViewStatus, { cls: string; text: string; icon: React.ReactNode }> = {
  Open: { cls: "open", text: "Open", icon: <Ring /> },
  Received: { cls: "received", text: "Received, recording", icon: <Clock /> },
  Paid: { cls: "paid", text: "Paid", icon: <Check /> },
  PaidExternal: { cls: "paid", text: "Paid", icon: <Check /> },
  Cancelled: { cls: "closed", text: "Cancelled", icon: <Dot /> },
  Refunded: { cls: "closed", text: "Refunded", icon: <Dot /> },
};

export function StatusMark({ status }: { status: ViewStatus }) {
  const m = MAP[status];
  return (
    <span className={`status ${m.cls}`}>
      {m.icon}
      {m.text}
    </span>
  );
}

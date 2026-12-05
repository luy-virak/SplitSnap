import { useEffect, useRef } from "react";
import { buildBillWsUrl } from "../lib/api";
import type { BillDetail } from "../types/api";

export function useBillWebSocket(
  billId: string | null,
  onBillUpdate: (bill: BillDetail) => void,
): void {
  const callbackRef = useRef(onBillUpdate);
  callbackRef.current = onBillUpdate;

  useEffect(() => {
    if (!billId) return;

    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let pingTimer: number | null = null;
    let closedByCleanup = false;

    const connect = () => {
      if (closedByCleanup) return;
      try {
        ws = new WebSocket(buildBillWsUrl(billId));
      } catch {
        return;
      }

      ws.onopen = () => {
        pingTimer = window.setInterval(() => {
          if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send("ping");
          }
        }, 25000);
      };

      ws.onmessage = (evt) => {
        try {
          const data = JSON.parse(evt.data);
          if ((data.event === "bill_update" || data.event === "presence") && data.bill) {
            callbackRef.current(data.bill as BillDetail);
          }
        } catch {
          // ignore non-json frames
        }
      };

      ws.onclose = (evt) => {
        if (pingTimer !== null) {
          window.clearInterval(pingTimer);
          pingTimer = null;
        }
        // Do not infinitely retry on permanent auth or not-found close codes
        if (evt.code === 4401 || evt.code === 4404) {
          return;
        }
        if (!closedByCleanup) {
          reconnectTimer = window.setTimeout(connect, 2500);
        }
      };
    };

    connect();

    return () => {
      closedByCleanup = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (pingTimer !== null) window.clearInterval(pingTimer);
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        ws.close();
      }
    };
  }, [billId]);
}

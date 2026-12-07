import { useEffect, useRef } from "react";
import { buildBillWsUrl } from "../lib/api";
import type { BillDetail } from "../types/api";

const BACKOFF_STEPS_MS = [2000, 4000, 8000, 15000] as const;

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
    let permanentlyClosed = false;
    let attempt = 0;

    const clearTimers = () => {
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (pingTimer !== null) {
        window.clearInterval(pingTimer);
        pingTimer = null;
      }
    };

    const connect = () => {
      if (closedByCleanup || permanentlyClosed) return;
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        return;
      }

      const url = buildBillWsUrl(billId);
      if (!url) return;

      try {
        ws = new WebSocket(url);
      } catch {
        return;
      }

      ws.onopen = () => {
        attempt = 0;
        if (pingTimer !== null) window.clearInterval(pingTimer);
        pingTimer = window.setInterval(() => {
          if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send("ping");
          }
        }, 25000);
      };

      ws.onmessage = (evt) => {
        try {
          const data = JSON.parse(evt.data);
          if (
            (data.event === "bill_snapshot" ||
              data.event === "bill_update" ||
              data.event === "presence") &&
            data.bill
          ) {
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
        ws = null;
        // Do not infinitely retry on permanent auth or not-found close codes
        if (evt.code === 4401 || evt.code === 4404) {
          permanentlyClosed = true;
          return;
        }
        if (!closedByCleanup) {
          const delay = BACKOFF_STEPS_MS[Math.min(attempt, BACKOFF_STEPS_MS.length - 1)];
          attempt += 1;
          reconnectTimer = window.setTimeout(connect, delay);
        }
      };
    };

    const reconnectImmediately = () => {
      if (closedByCleanup || permanentlyClosed) return;
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        return;
      }
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      attempt = 0;
      connect();
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        reconnectImmediately();
      }
    };

    const onOnline = () => {
      reconnectImmediately();
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("online", onOnline);
    connect();

    return () => {
      closedByCleanup = true;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("online", onOnline);
      clearTimers();
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        ws.close();
      }
    };
  }, [billId]);
}

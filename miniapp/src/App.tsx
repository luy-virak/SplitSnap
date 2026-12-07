import { useCallback, useEffect, useState } from "react";
import { ArrowLeft, Moon, ReceiptText, Send, Sun, Wrench } from "lucide-react";
import { PostSummarySheet } from "./components/PostSummarySheet";
import { ScanningOverlay } from "./components/ScanningOverlay";
import { ShareBillSheet } from "./components/ShareBillSheet";
import { Toast, type ToastMessage } from "./components/Toast";
import { useBillWebSocket } from "./hooks/useBillWebSocket";
import { ApiError, api, getDevUserId, isBrowserDevMode } from "./lib/api";
import {
  closeMiniApp,
  getStartParam,
  initTelegramWebApp,
  isInsideTelegram,
  triggerHaptic,
  triggerNotificationHaptic,
  useTelegramBackButton,
} from "./lib/telegram";
import type { AppRoute, BillDetail, BillSummary, UserPublic } from "./types/api";
import { ClaimItemsView } from "./views/ClaimItemsView";
import { FinalBreakdownView } from "./views/FinalBreakdownView";
import { HomeView } from "./views/HomeView";
import { ReviewReceiptView } from "./views/ReviewReceiptView";

export function App() {
  const [route, setRoute] = useState<AppRoute>({ view: "home" });
  const [user, setUser] = useState<UserPublic | null>(null);
  const [bills, setBills] = useState<BillSummary[]>([]);
  const [activeBill, setActiveBill] = useState<BillDetail | null>(null);

  const [loadingBills, setLoadingBills] = useState(true);
  const [homeLoadError, setHomeLoadError] = useState(false);
  const [loadingBillDetail, setLoadingBillDetail] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [uploadingQr, setUploadingQr] = useState(false);
  const [savingBill, setSavingBill] = useState(false);
  const [postingSummary, setPostingSummary] = useState(false);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [devDark, setDevDark] = useState(false);
  const [shareSheetOpen, setShareSheetOpen] = useState(false);
  const [summarySheetOpen, setSummarySheetOpen] = useState(false);

  const showToast = useCallback(
    (text: string, tone: ToastMessage["tone"] = "default") => {
      const id = Date.now();
      setToast({ id, text, tone });
      window.setTimeout(
        () => {
          setToast((prev) => (prev?.id === id ? null : prev));
        },
        tone === "error" ? 4500 : 2800,
      );
    },
    [],
  );

  const formatFriendlyError = useCallback((raw: string, fallback: string): string => {
    const clean = raw.trim();
    if (!clean) return fallback;
    const lower = clean.toLowerCase();
    if (
      lower.includes("all configured ocr providers failed") ||
      lower.includes("high demand") ||
      lower.includes("temporarily overloaded") ||
      lower.includes("http 503") ||
      lower.includes("http 429") ||
      lower.includes("timeouterror")
    ) {
      return "AI scanners are temporarily busy right now. Please wait a few seconds and try again.";
    }
    if (lower.includes("load failed") || lower.includes("failed to fetch")) {
      return "Connection interrupted. Please check your internet and try again.";
    }
    if (clean.includes("{") && clean.includes("}")) {
      return fallback;
    }
    return clean.length > 160 ? `${clean.slice(0, 157)}...` : clean;
  }, []);

  const handleError = useCallback(
    (err: unknown, fallback = "Something went wrong") => {
      const raw = err instanceof ApiError || err instanceof Error ? err.message : fallback;
      const msg = formatFriendlyError(raw, fallback);
      triggerNotificationHaptic("error");
      showToast(msg, "error");
    },
    [formatFriendlyError, showToast],
  );

  const refreshHome = useCallback(async () => {
    setLoadingBills(true);
    setHomeLoadError(false);
    try {
      const [me, list] = await Promise.all([api.getMe(), api.listBills()]);
      setUser(me);
      setBills(list);
    } catch (err) {
      setHomeLoadError(true);
      handleError(err, "Could not connect to JekLuy backend");
    } finally {
      setLoadingBills(false);
    }
  }, [handleError]);

  const openBillById = useCallback(
    async (billId: string, preferredView?: "review" | "claim" | "breakdown", meOverride?: UserPublic | null) => {
      setLoadingBillDetail(true);
      try {
        const detail = await api.getBill(billId);
        setActiveBill(detail);
        const me = meOverride ?? user;
        if (preferredView) {
          setRoute({ view: preferredView, billId: detail.id });
        } else if (detail.status === "settled") {
          setRoute({ view: "breakdown", billId: detail.id });
        } else if (detail.status === "draft" && me && me.telegram_id === detail.host_telegram_id) {
          setRoute({ view: "review", billId: detail.id });
        } else {
          setRoute({ view: "claim", billId: detail.id });
        }
      } catch (err) {
        handleError(err, "Failed to load bill");
        setRoute({ view: "home" });
        void refreshHome();
      } finally {
        setLoadingBillDetail(false);
      }
    },
    [handleError, refreshHome, user],
  );

  const isBlockedOutsideTelegram = !import.meta.env.DEV && !isInsideTelegram();

  // Initialize Telegram WebApp SDK & handle deep links (`start_param`)
  useEffect(() => {
    const cleanupTg = initTelegramWebApp();
    if (isBlockedOutsideTelegram) {
      setLoadingBills(false);
      return cleanupTg;
    }

    const bootstrap = async () => {
      const startParam = getStartParam();
      let me: UserPublic | null = null;
      try {
        me = await api.getMe();
        setUser(me);
      } catch {
        // Backend may be offline in pure UI preview
      }

      if (startParam === "demo") {
        try {
          const demo = await api.createDemoBill();
          setActiveBill(demo);
          setRoute({ view: "claim", billId: demo.id });
        } catch (err) {
          handleError(err, "Could not create demo bill");
          await refreshHome();
        }
      } else if (startParam && startParam.startsWith("bill_")) {
        const billId = startParam.slice("bill_".length);
        await openBillById(billId, undefined, me);
      } else {
        await refreshHome();
      }
    };

    void bootstrap();
    return cleanupTg;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Real-time WebSocket updates for the currently open bill
  const activeBillId = route.view === "home" ? null : route.billId;
  useBillWebSocket(
    activeBillId,
    useCallback((updated: BillDetail) => {
      setActiveBill(updated);
    }, []),
  );

  // Back navigation handler
  const handleBack = useCallback(() => {
    triggerHaptic("light");
    if (route.view === "breakdown" && activeBill) {
      setRoute({ view: "claim", billId: activeBill.id });
    } else if (route.view === "claim" || route.view === "review") {
      setActiveBill(null);
      setRoute({ view: "home" });
      void refreshHome();
    }
  }, [route.view, activeBill, refreshHome]);

  useTelegramBackButton(route.view !== "home", handleBack);

  const toggleDevTheme = () => {
    const next = !devDark;
    setDevDark(next);
    document.documentElement.setAttribute("data-theme", next ? "dark" : "light");
    const root = document.documentElement.style;
    if (next) {
      root.setProperty("--tg-theme-secondary-bg-color", "#1A1C1D");
      root.setProperty("--tg-theme-bg-color", "#2F3132");
      root.setProperty("--tg-theme-button-color", "#61B0FE");
      root.setProperty("--tg-theme-button-text-color", "#001D35");
      root.setProperty("--tg-theme-text-color", "#F0F1F2");
      root.setProperty("--tg-theme-hint-color", "#C6C6C7");
    } else {
      root.removeProperty("--tg-theme-secondary-bg-color");
      root.removeProperty("--tg-theme-bg-color");
      root.removeProperty("--tg-theme-button-color");
      root.removeProperty("--tg-theme-button-text-color");
      root.removeProperty("--tg-theme-text-color");
      root.removeProperty("--tg-theme-hint-color");
    }
  };

  // Actions
  const handleScanFile = async (file: File) => {
    setScanning(true);
    try {
      const detail = await api.scanReceipt(file);
      setActiveBill(detail);
      setRoute({ view: "review", billId: detail.id });
      triggerNotificationHaptic("success");
      showToast(
        detail.ocr_from_cache ? "Loaded cached receipt ($0 AI cost)" : "Receipt scanned!",
        "success",
      );
      void api
        .getMe()
        .then(setUser)
        .catch(() => {
          setUser((prev) => (prev ? { ...prev, ai_status: "ready" } : prev));
        });
    } catch (err) {
      const msg = err instanceof ApiError || err instanceof Error ? err.message.toLowerCase() : "";
      if (
        msg.includes("busy") ||
        msg.includes("high demand") ||
        msg.includes("overloaded") ||
        msg.includes("503") ||
        msg.includes("timeout")
      ) {
        setUser((prev) => (prev ? { ...prev, ai_status: "high_load" } : prev));
      }
      handleError(err, "Receipt scan failed");
    } finally {
      setScanning(false);
    }
  };

  const handleUploadQr = async (file: File) => {
    setUploadingQr(true);
    try {
      const updated = await api.uploadPaymentQr(file);
      setUser(updated);
      triggerNotificationHaptic("success");
      showToast("Payment QR saved!", "success");
    } catch (err) {
      handleError(err, "Failed to upload payment QR");
    } finally {
      setUploadingQr(false);
    }
  };

  const handleUpdateBill = async (
    payload: Parameters<typeof api.updateBill>[1],
  ) => {
    if (!activeBill) return;
    setSavingBill(true);
    try {
      const updated = await api.updateBill(activeBill.id, payload);
      setActiveBill(updated);
    } catch (err) {
      handleError(err, "Failed to update bill");
    } finally {
      setSavingBill(false);
    }
  };

  const handleShareToGroup = async () => {
    if (!activeBill) return;
    setSavingBill(true);
    try {
      const updated =
        activeBill.status === "draft"
          ? await api.updateBill(activeBill.id, { status: "claiming" })
          : activeBill;
      setActiveBill(updated);
      setRoute({ view: "claim", billId: updated.id });
      setShareSheetOpen(true);
    } catch (err) {
      handleError(err, "Failed to share bill");
    } finally {
      setSavingBill(false);
    }
  };

  const showDevBanner = isBrowserDevMode();

  if (isBlockedOutsideTelegram) {
    return (
      <div className="min-h-screen bg-canvas text-tg-text flex items-center justify-center p-6">
        <div className="w-full max-w-[360px] bg-card rounded-card border border-divider p-6 text-center space-y-4">
          <div className="w-12 h-12 rounded-full bg-primary text-primary-fg inline-flex items-center justify-center mx-auto">
            <ReceiptText className="w-6 h-6" />
          </div>
          <div className="space-y-1">
            <h1 className="text-[20px] font-bold tracking-[-0.3px] text-tg-text">
              Open JekLuy in Telegram
            </h1>
            <p className="text-[13px] text-tg-hint">
              JekLuy is a Telegram Mini App. Launch it inside Telegram to snap receipts and split bills with your group.
            </p>
          </div>
          <a
            href="https://t.me/Jekluy_bot/Jekluy"
            target="_blank"
            rel="noopener noreferrer"
            className="w-full inline-flex items-center justify-center gap-2 py-3 px-4 rounded-btn bg-primary text-primary-fg text-[15px] font-semibold active:opacity-85"
          >
            <Send className="w-4 h-4" />
            <span>Open in Telegram</span>
          </a>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-canvas text-tg-text flex justify-center">
      <div className="w-full max-w-[430px] min-h-screen flex flex-col relative">
        <Toast toast={toast} onDismiss={() => setToast(null)} />
        <ScanningOverlay visible={scanning} />
        <ShareBillSheet
          open={shareSheetOpen}
          bill={activeBill}
          onClose={() => setShareSheetOpen(false)}
          onToast={showToast}
        />
        <PostSummarySheet
          open={summarySheetOpen}
          bill={activeBill}
          sendingDm={postingSummary}
          onClose={() => setSummarySheetOpen(false)}
          onSendBotDm={async () => {
            if (!activeBill) return;
            setPostingSummary(true);
            try {
              await api.postSummary(activeBill.id);
              triggerNotificationHaptic("success");
              showToast("Saved breakdown to your @Jekluy_bot chat!", "success");
            } catch (err) {
              handleError(err, "Could not send breakdown to bot chat");
            } finally {
              setPostingSummary(false);
            }
          }}
          onToast={showToast}
        />

        {/* Browser Local Dev Banner */}
        {showDevBanner && (
          <div className="bg-primary-tint text-primary-text px-3.5 py-2 flex items-center justify-between text-[11px] font-medium border-b border-divider">
            <span className="inline-flex items-center gap-1.5">
              <Wrench className="w-3.5 h-3.5" />
              Browser Dev Mode · User #{getDevUserId()}
            </span>
            <button
              type="button"
              onClick={toggleDevTheme}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-card text-tg-text border border-divider font-semibold"
            >
              {devDark ? <Sun className="w-3 h-3" /> : <Moon className="w-3 h-3" />}
              <span>{devDark ? "Light" : "Dark"}</span>
            </button>
          </div>
        )}

        {/* Non-Telegram Fallback Top Back Bar */}
        {!isInsideTelegram() && route.view !== "home" && (
          <div className="sticky top-0 z-20 bg-canvas/90 backdrop-blur-md px-4 pt-2.5 pb-1 flex items-center justify-between">
            <button
              type="button"
              onClick={handleBack}
              className="inline-flex items-center gap-1 text-[14px] font-semibold text-primary active:opacity-75"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>{route.view === "breakdown" ? "Back to Claiming" : "All Bills"}</span>
            </button>
            <span className="text-[12px] text-tg-hint font-medium">
              {route.view === "review"
                ? "Step 1 of 3"
                : route.view === "claim"
                  ? "Step 2 of 3"
                  : "Step 3 of 3"}
            </span>
          </div>
        )}

        {/* Main Content */}
        <main className="flex-1">
          {loadingBillDetail ? (
            <div className="px-4 py-12 text-center text-[14px] text-tg-hint">
              Loading bill...
            </div>
          ) : route.view === "home" ? (
            <HomeView
              user={user}
              bills={bills}
              loadingBills={loadingBills}
              loadError={homeLoadError}
              onRetryLoad={() => void refreshHome()}
              uploadingQr={uploadingQr}
              onScanFile={handleScanFile}
              onUploadQr={handleUploadQr}
              onOpenBill={(summary) => void openBillById(summary.id)}
              onDeleteBill={async (summary) => {
                try {
                  const res = await api.deleteBill(summary.id);
                  setBills((prev) => prev.filter((b) => b.id !== summary.id));
                  if (activeBill?.id === summary.id) {
                    setActiveBill(null);
                  }
                  showToast(
                    res.action === "left" ? "Removed from your recent bills" : "Bill deleted",
                    "default",
                  );
                } catch (err) {
                  handleError(err, "Failed to delete bill");
                }
              }}
            />
          ) : route.view === "review" && activeBill ? (
            <ReviewReceiptView
              bill={activeBill}
              saving={savingBill}
              onUpdateBill={handleUpdateBill}
              onAddItem={async (payload) => {
                setSavingBill(true);
                try {
                  setActiveBill(await api.addItem(activeBill.id, payload));
                  showToast("Item added", "success");
                } catch (err) {
                  handleError(err, "Failed to add item");
                } finally {
                  setSavingBill(false);
                }
              }}
              onUpdateItem={async (itemId, payload) => {
                setSavingBill(true);
                try {
                  setActiveBill(await api.updateItem(activeBill.id, itemId, payload));
                  showToast("Item updated", "success");
                } catch (err) {
                  handleError(err, "Failed to update item");
                } finally {
                  setSavingBill(false);
                }
              }}
              onDeleteItem={async (itemId) => {
                setSavingBill(true);
                try {
                  setActiveBill(await api.deleteItem(activeBill.id, itemId));
                  showToast("Item deleted", "default");
                } catch (err) {
                  handleError(err, "Failed to delete item");
                } finally {
                  setSavingBill(false);
                }
              }}
              onShareToGroup={() => void handleShareToGroup()}
            />
          ) : route.view === "claim" && activeBill ? (
            <ClaimItemsView
              bill={activeBill}
              currentUser={user}
              onClaimItem={async (itemId, shareWeight) => {
                try {
                  setActiveBill(await api.claimItem(activeBill.id, itemId, shareWeight));
                } catch (err) {
                  handleError(err, "Could not update claim");
                }
              }}
              onGoToBreakdown={() => {
                triggerHaptic("light");
                if (user && user.telegram_id !== activeBill.host_telegram_id) {
                  void api
                    .lockShare(activeBill.id)
                    .then((res) => {
                      if (res.notified_host) {
                        showToast("Share locked in! Host notified on Telegram.", "success");
                      }
                    })
                    .catch(() => {
                      // Non-blocking notification
                    });
                }
                setRoute({ view: "breakdown", billId: activeBill.id });
              }}
              onShareBill={() => setShareSheetOpen(true)}
              onEditReceipt={() => setRoute({ view: "review", billId: activeBill.id })}
            />
          ) : route.view === "breakdown" && activeBill ? (
            <FinalBreakdownView
              bill={activeBill}
              currentUser={user}
              postingSummary={postingSummary}
              onMarkPaid={async (uid, isPaid) => {
                try {
                  setActiveBill(
                    await api.markPaid(activeBill.id, {
                      user_telegram_id: uid,
                      is_paid: isPaid,
                    }),
                  );
                  showToast(isPaid ? "Marked as paid!" : "Marked as pending", "success");
                } catch (err) {
                  handleError(err, "Failed to update payment status");
                }
              }}
              onPostSummary={async () => {
                // If bill was shared via inline bot card, update that live group message directly
                if (activeBill.inline_message_id) {
                  setPostingSummary(true);
                  try {
                    await api.postSummary(activeBill.id);
                    triggerNotificationHaptic("success");
                    showToast("Updated live breakdown card in your group chat!", "success");
                  } catch (err) {
                    handleError(err, "Could not update group message");
                  } finally {
                    setPostingSummary(false);
                  }
                  return;
                }
                // Otherwise let the user pick the exact Telegram group chat to send to
                setSummarySheetOpen(true);
              }}
              onCompleteAndExit={async () => {
                const isHost = user?.telegram_id === activeBill.host_telegram_id;
                const allPaid =
                  activeBill.participants.length > 0 &&
                  activeBill.participants.every((p) => p.is_paid);

                if (isHost && allPaid && activeBill.status !== "settled") {
                  try {
                    const settled = await api.updateBill(activeBill.id, { status: "settled" });
                    setActiveBill(settled);
                  } catch {
                    // Continue closing even if status update fails
                  }
                }

                const closed = closeMiniApp();
                if (!closed) {
                  setActiveBill(null);
                  setRoute({ view: "home" });
                  void refreshHome();
                  showToast("Bill complete! Returned to Home.", "success");
                }
              }}
              onToast={showToast}
            />
          ) : null}
        </main>
      </div>
    </div>
  );
}

export default App;

import WebApp from "@twa-dev/sdk";
import { useEffect, useRef } from "react";

export function isInsideTelegram(): boolean {
  return Boolean(WebApp.initData && WebApp.initData.length > 0);
}

export function getTelegramInitData(): string {
  return WebApp.initData || "";
}

export function getStartParam(): string | null {
  const fromSdk = WebApp.initDataUnsafe?.start_param;
  if (fromSdk) return fromSdk;

  const params = new URLSearchParams(window.location.search);
  return params.get("startapp") || params.get("tgWebAppStartParam");
}

export function triggerHaptic(style: "light" | "medium" | "heavy" = "light"): void {
  try {
    if (isInsideTelegram()) {
      WebApp.HapticFeedback.impactOccurred(style);
    }
  } catch {
    // Ignore outside Telegram
  }
}

export function triggerNotificationHaptic(type: "success" | "warning" | "error"): void {
  try {
    if (isInsideTelegram()) {
      WebApp.HapticFeedback.notificationOccurred(type);
    }
  } catch {
    // Ignore outside Telegram
  }
}

export function syncTelegramThemeToDom(): void {
  const scheme = WebApp.colorScheme === "dark" ? "dark" : "light";
  document.documentElement.setAttribute("data-theme", scheme);

  const tp = WebApp.themeParams;
  const root = document.documentElement.style;
  if (tp?.secondary_bg_color) root.setProperty("--tg-theme-secondary-bg-color", tp.secondary_bg_color);
  if (tp?.bg_color) root.setProperty("--tg-theme-bg-color", tp.bg_color);
  if (tp?.button_color) root.setProperty("--tg-theme-button-color", tp.button_color);
  if (tp?.button_text_color) root.setProperty("--tg-theme-button-text-color", tp.button_text_color);
  if (tp?.text_color) root.setProperty("--tg-theme-text-color", tp.text_color);
  if (tp?.hint_color) root.setProperty("--tg-theme-hint-color", tp.hint_color);
  if (tp?.section_separator_color) {
    root.setProperty("--tg-theme-section-separator-color", tp.section_separator_color);
  }
}

export function initTelegramWebApp(): () => void {
  try {
    WebApp.ready();
    WebApp.expand();
  } catch {
    // Running in plain desktop browser
  }
  syncTelegramThemeToDom();

  const onThemeChanged = () => syncTelegramThemeToDom();
  try {
    WebApp.onEvent("themeChanged", onThemeChanged);
  } catch {
    // Ignore outside Telegram
  }

  return () => {
    try {
      WebApp.offEvent("themeChanged", onThemeChanged);
    } catch {
      // Ignore outside Telegram
    }
  };
}

export function shareBillInline(billId: string): boolean {
  try {
    if (isInsideTelegram() && typeof WebApp.switchInlineQuery === "function") {
      WebApp.switchInlineQuery(`bill_${billId}`, ["groups", "users"]);
      return true;
    }
  } catch {
    // Fallback handled by caller
  }
  return false;
}

export function shareBillViaTelegramPicker(shareUrl: string, text: string): boolean {
  const tgShareLink = `https://t.me/share/url?url=${encodeURIComponent(
    shareUrl,
  )}&text=${encodeURIComponent(text)}`;
  try {
    if (isInsideTelegram() && typeof WebApp.openTelegramLink === "function") {
      WebApp.openTelegramLink(tgShareLink);
      return true;
    }
    window.open(tgShareLink, "_blank", "noopener,noreferrer");
    return true;
  } catch {
    return false;
  }
}

export function closeMiniApp(): boolean {
  try {
    if (isInsideTelegram() && typeof WebApp.close === "function") {
      WebApp.close();
      return true;
    }
  } catch {
    // Fallback handled by caller in desktop browser
  }
  return false;
}

export function useTelegramBackButton(visible: boolean, onBack: () => void): void {
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;

  useEffect(() => {
    if (!isInsideTelegram()) return;

    const handler = () => onBackRef.current();

    if (visible) {
      WebApp.BackButton.show();
      WebApp.BackButton.onClick(handler);
    } else {
      WebApp.BackButton.hide();
    }

    return () => {
      try {
        WebApp.BackButton.offClick(handler);
      } catch {
        // Ignore
      }
    };
  }, [visible]);
}

export function useTelegramMainButton(options: {
  text: string;
  visible: boolean;
  disabled?: boolean;
  loading?: boolean;
  onClick: () => void;
}): void {
  const { text, visible, disabled = false, loading = false, onClick } = options;
  const onClickRef = useRef(onClick);
  onClickRef.current = onClick;

  useEffect(() => {
    if (!isInsideTelegram()) return;

    const mb = WebApp.MainButton;
    if (!visible) {
      mb.hide();
      return;
    }

    const handler = () => onClickRef.current();
    mb.show();
    mb.onClick(handler);

    return () => {
      try {
        mb.offClick(handler);
        mb.hideProgress();
        mb.hide();
      } catch {
        // Ignore
      }
    };
  }, [visible]);

  useEffect(() => {
    if (!isInsideTelegram() || !visible) return;

    const mb = WebApp.MainButton;
    mb.setText(text);
    if (disabled || loading) {
      mb.disable();
    } else {
      mb.enable();
    }
    if (loading) {
      mb.showProgress(false);
    } else {
      mb.hideProgress();
    }
  }, [text, visible, disabled, loading]);
}

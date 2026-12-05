import type { Config } from "tailwindcss";

export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: [
          "Inter",
          "-apple-system",
          "BlinkMacSystemFont",
          "SF Pro Text",
          "Segoe UI",
          "Roboto",
          "sans-serif",
        ],
      },
      colors: {
        canvas: "var(--ss-canvas)",
        card: "var(--ss-card)",
        divider: "var(--ss-divider)",
        primary: "var(--ss-primary)",
        "primary-fg": "var(--ss-primary-fg)",
        "primary-tint": "var(--ss-primary-tint)",
        "primary-text": "var(--ss-primary-text)",
        "selected-tint": "var(--ss-selected-tint)",
        "tg-text": "var(--ss-text)",
        "tg-hint": "var(--ss-hint)",
        "neutral-tint": "var(--ss-neutral-tint)",
        "success-tint": "var(--ss-success-tint)",
        "success-text": "var(--ss-success-text)",
        "success-accent": "#16A34A",
        "amber-tint": "var(--ss-amber-tint)",
        "amber-text": "var(--ss-amber-text)",
        "amber-accent": "#D97706",
      },
      borderRadius: {
        card: "14px",
        btn: "12px",
        chip: "10px",
      },
    },
  },
  plugins: [],
} satisfies Config;

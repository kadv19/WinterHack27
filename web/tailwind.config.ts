import type { Config } from "tailwindcss";

export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        brand: {
          50: "#eef6fb",
          100: "#d9ebf6",
          200: "#b8d8ec",
          300: "#8abedd",
          400: "#569ec9",
          500: "#2f7fb0",
          600: "#1f5f8b",
          700: "#1b4f72",
          800: "#1a425f",
          900: "#18384f",
        },
        warm: {
          50: "#fff8f1",
          100: "#feecd8",
          200: "#fcd5af",
          300: "#f9b87c",
          400: "#f59147",
          500: "#f27424",
          600: "#e35a19",
          700: "#bc4317",
          800: "#96371a",
          900: "#792f18",
        },
        sand: {
          50: "#faf8f5",
          100: "#f4f0ea",
          200: "#e8e1d7",
        },
      },
      fontFamily: {
        sans: ["DM Sans", "ui-sans-serif", "system-ui", "sans-serif"],
      },
      boxShadow: {
        card: "0 1px 2px rgba(24, 56, 79, 0.04), 0 6px 16px rgba(24, 56, 79, 0.04)",
      },
    },
  },
  plugins: [],
} satisfies Config;

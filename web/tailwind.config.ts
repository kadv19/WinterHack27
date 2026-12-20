import type { Config } from "tailwindcss";

export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        brand: {
          50: "#eef5f8",
          100: "#d9e8ef",
          200: "#b5d1de",
          300: "#86b1c6",
          400: "#548ba6",
          500: "#356f8a",
          600: "#265870",
          700: "#14364d",
          800: "#112c3e",
          900: "#0d2332",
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
        sans: ["Inter", "ui-sans-serif", "system-ui", "sans-serif"],
        display: ["Plus Jakarta Sans", "Inter", "ui-sans-serif", "system-ui", "sans-serif"],
      },
      boxShadow: {
        card: "0 1px 2px rgba(20, 54, 77, 0.05), 0 8px 24px -12px rgba(20, 54, 77, 0.18)",
        lift: "0 2px 4px rgba(20, 54, 77, 0.06), 0 18px 36px -18px rgba(20, 54, 77, 0.32)",
      },
    },
  },
  plugins: [],
} satisfies Config;

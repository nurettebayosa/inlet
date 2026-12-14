import type { Metadata, Viewport } from "next";
import "./globals.css";
import { ToastProvider } from "@/components/Toasts";

export const metadata: Metadata = {
  title: "Inlet: a pay-in address for every invoice",
  description:
    "Invoices paid in USDC on Stellar. Each invoice gets its own address, so a payment is matched without a memo and the invoice marks itself paid.",
};

export const viewport: Viewport = { themeColor: "#e7e9ec", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        {/* Pages opened inside the try-out split screen drop their top bar. */}
        <script
          dangerouslySetInnerHTML={{
            __html: `if (new URLSearchParams(location.search).has("embed")) document.documentElement.classList.add("embed")`,
          }}
        />
      </head>
      <body>
        <ToastProvider>{children}</ToastProvider>
      </body>
    </html>
  );
}

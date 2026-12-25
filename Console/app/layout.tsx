import type { Metadata } from "next";
import type { ReactNode } from "react";
import { ConsoleProvider } from "@/components/Providers";
import "./globals.css";

export const metadata: Metadata = {
  title: "AppProvisionKit Console",
  description: "Local administration console for AppProvisionKit provisioning.",
};

const themeScript = `(function(){try{var t=localStorage.getItem('apk.theme');if(t!=='dark'&&t!=='light'){t=window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';}document.documentElement.dataset.theme=t;}catch(e){}})();`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body>
        <ConsoleProvider>{children}</ConsoleProvider>
      </body>
    </html>
  );
}

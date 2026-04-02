import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Azure OpenAI Chatbot",
  description: "Next.js + Go + Azure OpenAI",
  icons: {
    icon: "/favicon.svg"
  }
};

export default function RootLayout({
  children
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body>{children}</body>
    </html>
  );
}


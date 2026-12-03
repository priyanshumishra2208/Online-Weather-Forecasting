import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "atmos. | A clearer view of the day",
  description: "Local weather conditions, hourly changes, and a five-day outlook.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}

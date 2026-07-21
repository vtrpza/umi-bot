import type { Metadata } from "next";
import { UmiExperience } from "../page";

export const metadata: Metadata = {
  title: "Painel",
  robots: { index: false, follow: false },
};

export default function AppPage() {
  return <UmiExperience initialView="dashboard" />;
}

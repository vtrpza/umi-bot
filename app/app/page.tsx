import type { Metadata } from "next";
import { UmiExperience } from "../_components/umi-experience";

export const metadata: Metadata = {
  title: "Painel",
  robots: { index: false, follow: false },
};

export default function AppPage() {
  return <UmiExperience initialView="dashboard" />;
}

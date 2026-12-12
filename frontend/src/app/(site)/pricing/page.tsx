import type { Metadata } from "next";
import { PrecisePricing } from "@/components/site/precise-pricing";
export const metadata: Metadata = { title: "Pricing — ScaleCAD", description: "Compare single-part allowances, catalog access and pilot scope before sharing files.", alternates: { canonical: "/pricing" } };
export default function PricingPage() { return <PrecisePricing />; }

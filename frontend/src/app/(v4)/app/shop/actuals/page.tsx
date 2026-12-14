import { ActualsScreen } from "@/components/v4/shop/actuals-screen";
import { SupplierRepliesScreen } from "@/components/v4/shop/supplier-replies";

export default async function Page({ searchParams }: { searchParams: Promise<{ view?: string | string[] }> }) {
  return (await searchParams).view === "replies" ? <SupplierRepliesScreen /> : <ActualsScreen />;
}

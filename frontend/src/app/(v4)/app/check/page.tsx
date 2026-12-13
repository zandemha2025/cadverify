import { CheckPage } from "@/components/v4/part/check-page";

export default async function Page({ searchParams }: { searchParams: Promise<{ held?: string | string[] }> }) {
  return <CheckPage recoverHeld={(await searchParams).held === "1"} />;
}

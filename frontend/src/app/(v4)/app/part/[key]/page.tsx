import { PartPage } from "@/components/v4/part/part-page";

export default async function Page({ params, searchParams }: {
  params: Promise<{ key: string }>;
  searchParams: Promise<{ record?: string | string[] }>;
}) {
  const [{ key }, { record }] = await Promise.all([params, searchParams]);
  // An ambiguous link must never silently select the latest price.
  const requested = Array.isArray(record) ? "" : record ?? null;
  return <PartPage key={JSON.stringify([key, requested])} partKey={decodeURIComponent(key)} initialRecordId={requested} />;
}

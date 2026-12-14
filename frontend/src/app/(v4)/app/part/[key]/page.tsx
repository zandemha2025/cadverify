import { PartPage } from "@/components/v4/part/part-page";

export default async function Page({ params, searchParams }: {
  params: Promise<{ key: string }>;
  searchParams: Promise<{ record?: string | string[] }>;
}) {
  const [{ key }, { record }] = await Promise.all([params, searchParams]);
  return <PartPage key={JSON.stringify([key, record])} partKey={decodeURIComponent(key)} />;
}

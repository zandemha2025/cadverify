import Link from "next/link";
import { SiteMark } from "@/components/site/site-shell";

export default function NotFound() {
  return (
    <main className="grid min-h-dvh place-items-center bg-[#f4f5f2] px-6 py-16 text-center text-[#0d0f0e]">
      <div className="max-w-lg">
        <div className="flex items-center justify-center gap-2 text-xl font-semibold">
          <SiteMark />ScaleCAD
        </div>
        <h1 className="my-6 text-4xl font-semibold tracking-tight sm:text-5xl">We can’t find this page.</h1>
        <p className="mb-7 text-lg leading-relaxed text-[#39403c]">
          Check the address or start again from the homepage.
          If someone shared this link with you, ask them for a new one.
        </p>
        <Link
          href="/"
          className="inline-flex min-h-12 items-center rounded-full bg-[#ff5b1f] px-6 font-semibold hover:bg-[#ff6d36] focus-visible:outline-2 focus-visible:outline-offset-4"
        >
          Back to ScaleCAD
        </Link>
      </div>
    </main>
  );
}

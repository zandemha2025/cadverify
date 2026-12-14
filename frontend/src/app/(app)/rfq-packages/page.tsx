import { CheckWorkspace } from "@/components/ui/check-workspace";
import { RfqPackagesClient } from "./rfq-packages-client";

export default function RfqPackagesPage() {
  return <CheckWorkspace><RfqPackagesClient /></CheckWorkspace>;
}

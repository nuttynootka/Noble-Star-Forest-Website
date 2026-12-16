import type { Metadata } from "next";
import { RealisticDoorDemo } from "./RealisticDoorDemo";

export const metadata: Metadata = { title: "Front Door" };

export default function RealisticDoorPage() {
  return <RealisticDoorDemo />;
}

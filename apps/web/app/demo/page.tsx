import type { Metadata } from "next";
import CollaborativeEditor from "@/components/collaborative-editor-loader";

export const metadata: Metadata = { title: "Demo · PairCode" };

export default function DemoPage() {
  return <CollaborativeEditor />;
}

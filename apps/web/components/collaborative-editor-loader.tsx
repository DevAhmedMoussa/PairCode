"use client";

import dynamic from "next/dynamic";

// Monaco touches `window` and `document` at import time, so it only ever loads in the browser.
const CollaborativeEditor = dynamic(() => import("./collaborative-editor"), {
  ssr: false,
  loading: () => <div className="h-screen bg-[#1e1e1e]" />,
});

export default CollaborativeEditor;

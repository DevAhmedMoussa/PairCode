"use client";

import { signOutAction } from "@/app/actions";

/** Removes the locally cached documents (IndexedDB) before signing out: code shouldn't
 *  stay behind on a shared computer. */
async function clearLocalDocuments(): Promise<void> {
  if (!("databases" in indexedDB)) return;
  const dbs = await indexedDB.databases();
  await Promise.all(
    dbs
      .flatMap((d) => (d.name?.startsWith("paircode:") ? [d.name] : []))
      .map(
        (name) =>
          new Promise<void>((resolve) => {
            const req = indexedDB.deleteDatabase(name);
            req.onsuccess = req.onerror = req.onblocked = () => resolve();
          }),
      ),
  );
}

export function SignOutButton() {
  return (
    <button
      className="text-sm opacity-70 hover:underline hover:opacity-100"
      onClick={async () => {
        await clearLocalDocuments();
        await signOutAction();
      }}
    >
      Sign out
    </button>
  );
}

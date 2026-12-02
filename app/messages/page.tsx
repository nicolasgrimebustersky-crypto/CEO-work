import { Suspense } from "react";

import { MessagesScreen } from "@/components/messages/MessagesScreen";

export default function MessagesPage() {
  return (
    <Suspense>
      <MessagesScreen />
    </Suspense>
  );
}

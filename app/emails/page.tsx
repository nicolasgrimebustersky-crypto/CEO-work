import { Suspense } from "react";
import { EmailScreen } from "@/components/email/EmailScreen";

export default function EmailsPage() {
  return (
    <Suspense>
      <EmailScreen />
    </Suspense>
  );
}

"use client";

import { useParams } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { ErrorState } from "@/components/ui/State";

// Error boundaries are client components, so the two strings live here rather than in the server dictionary.
const copy = {
  ar: { title: "تعذّر عرض هذا الجزء", text: "حدث خطأ غير متوقع أثناء العرض. يمكنك المحاولة مرة أخرى.", retry: "إعادة المحاولة" },
  en: { title: "This part couldn't be shown", text: "Something unexpected happened while rendering. You can try again.", retry: "Try again" },
};

export default function Error({ retry }: { error: unknown; retry: () => void }) {
  const { lang } = useParams<{ lang: string }>();
  const t = lang === "en" ? copy.en : copy.ar;
  return (
    <div className="page container">
      <ErrorState
        title={t.title}
        text={t.text}
        action={
          <Button variant="line" onClick={() => retry()}>
            {t.retry}
          </Button>
        }
      />
    </div>
  );
}

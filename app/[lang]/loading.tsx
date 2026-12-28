import { LoadingState } from "@/components/ui/State";
import { BrainMark } from "@/components/world/BrainMark";
import { getDictionary } from "@/lib/i18n/get-dictionary";

export default async function Loading() {
  const t = await getDictionary();
  return (
    <div className="page container">
      <BrainMark className="loading-mark" />
      <LoadingState label={t.states.loading} />
    </div>
  );
}

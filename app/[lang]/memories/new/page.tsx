import Link from "next/link";
import { PageHeader } from "@/components/ui/PageHeader";
import { CreateMemoryForm } from "@/components/memory/CreateMemoryForm";
import { getDictionary, getLocale } from "@/lib/i18n/get-dictionary";
import "@/app/styles/evolution.css";

export async function generateMetadata() {
  return { title: (await getDictionary()).memory.new.title };
}

// No user data is read here: the form's server action verifies the session (requireUser).
export default async function NewMemoryPage() {
  const [t, locale] = await Promise.all([getDictionary(), getLocale()]);
  const M = t.memory;
  return (
    <div className="page container mem mem-narrow">
      <p className="mem-back">
        <Link href={`/${locale}/evolution`} className="mem-link">
          {M.backToEvolution}
        </Link>
      </p>
      <PageHeader term={t.terms.newMemory} title={M.new.title} />
      <CreateMemoryForm locale={locale} L={M} E={t.evolution} />
    </div>
  );
}

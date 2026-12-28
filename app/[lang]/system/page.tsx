import { PageHeader } from "@/components/ui/PageHeader";
import { Button, ButtonRow, IconButton } from "@/components/ui/Button";
import { TextArea, TextField } from "@/components/ui/Field";
import { EmptyState, ErrorState, EvidenceMark, LoadingState, SectionHead, type EvidenceKind } from "@/components/ui/State";
import { getDictionary } from "@/lib/i18n/get-dictionary";

export async function generateMetadata() {
  return { title: (await getDictionary()).system.eyebrow, robots: { index: false } };
}

/** Living specimen of the design system — used for visual review and verification. */
export default async function SystemPage() {
  const t = await getDictionary();
  const s = t.system;
  return (
    <div className="page container system">
      <PageHeader eyebrow={s.eyebrow} title={s.title} />

      <section aria-labelledby="sys-type" className="system-block">
        <SectionHead id="sys-type" index="01" label={s.type} />
        <p className="display display-lg">{s.sample}</p>
        <p className="display display-sm">{s.sample}</p>
        <p className="lede">{s.sample}</p>
        <p className="label">{s.sample}</p>
      </section>

      <section aria-labelledby="sys-btn" className="system-block">
        <SectionHead id="sys-btn" index="02" label={s.buttons} />
        <ButtonRow>
          <Button variant="solid">{s.primary}</Button>
          <Button variant="line">{s.secondary}</Button>
          <Button variant="quiet">{s.quiet}</Button>
          <Button variant="line" disabled>
            {s.disabled}
          </Button>
          <IconButton icon="close" label={t.shell.close} />
        </ButtonRow>
        <div className="paper system-paper">
          <ButtonRow>
            <Button variant="solid">{s.primary}</Button>
            <Button variant="line">{s.secondary}</Button>
            <Button variant="quiet">{s.quiet}</Button>
          </ButtonRow>
        </div>
      </section>

      <section aria-labelledby="sys-fields" className="system-block system-grid">
        <SectionHead id="sys-fields" index="03" label={s.fields} />
        <TextField id="sys-input" label={s.inputLabel} placeholder={s.inputPlaceholder} hint={s.hint} />
        <TextArea id="sys-area" label={s.textareaLabel} placeholder={s.inputPlaceholder} rows={3} />
        <TextField id="sys-err" label={s.inputLabel} defaultValue="—" error={t.states.errorTitle} />
      </section>

      <section aria-labelledby="sys-states" className="system-block system-grid">
        <SectionHead id="sys-states" index="04" label={s.states} />
        <EmptyState title={s.emptyTitle} text={s.emptyText} />
        <ErrorState title={t.states.errorTitle} text={t.states.errorText} action={<Button variant="line">{t.states.retry}</Button>} />
        <LoadingState label={t.states.loading} lines={5} />
      </section>

      <section aria-labelledby="sys-ev" className="system-block">
        <SectionHead id="sys-ev" index="05" label={s.evidence} />
        <ul className="system-ev">
          {(Object.keys(t.evidence) as EvidenceKind[]).map((k) => (
            <li key={k}>
              <EvidenceMark kind={k}>{t.evidence[k]}</EvidenceMark>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

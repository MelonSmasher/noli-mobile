import type { TextTone } from "../../ui/AppText";
import { ListRow } from "../../ui/ListRow";
import { ListSection } from "../../ui/ListSection";
import type { HealthSection, HealthTone } from "./health";

const TONE: Record<HealthTone, TextTone> = { ok: "ok", warn: "warn", bad: "bad", muted: "muted" };

/** Machine health as the server reports it; nothing is invented. */
export function MachineHealth({ sections }: { readonly sections: readonly HealthSection[] }) {
  return (
    <>
      {sections.map((section) => (
        <ListSection
          key={section.title}
          title={section.title}
          testID={`metrics.health.${section.title}`}
        >
          {section.rows.map((row) => (
            <ListRow
              key={row.label}
              label={row.label}
              detail={row.value}
              detailMono={row.mono}
              labelTone={row.tone ? TONE[row.tone] : undefined}
            />
          ))}
        </ListSection>
      ))}
    </>
  );
}

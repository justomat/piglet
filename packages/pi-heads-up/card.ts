import { truncateToWidth, visibleWidth } from '@earendil-works/pi-tui';

export interface CardSpec {
  /** Pre-styled label placed in the top-left border. */
  title: string;
  /** Pre-styled label placed in the top-right border (dropped if narrow). */
  right?: string;
  /** Pre-styled body lines wrapped to innerWidth(width). Sections are separated by a horizontal rule. */
  sections: string[][];
  /** Pre-styled label placed in the bottom border (dropped if narrow). */
  bottom?: string;
}

/** Content columns inside the card: border + one space of padding on each side. */
export const innerWidth = (width: number): number => Math.max(1, width - 4);

/**
 * Render a rounded terminal card with border labels and horizontal section dividers.
 */
export function renderCard(width: number, paint: (s: string) => string, spec: CardSpec): string[] {
  const inner = innerWidth(width);
  if (width < 12) return spec.sections.flat().map((line) => truncateToWidth(line, width));

  const top = (): string => {
    const left = `${paint('╭─ ')}${spec.title} `;
    const withRight = spec.right ? ` ${spec.right}${paint(' ─╮')}` : '';
    const plain = paint('─╮');
    for (const right of [withRight, plain]) {
      if (!right) continue;
      const dashes = width - visibleWidth(left) - visibleWidth(right);
      if (dashes >= 1) return left + paint('─'.repeat(dashes)) + right;
    }
    const title = truncateToWidth(spec.title, Math.max(1, width - 6), '…');
    const head = `${paint('╭─ ')}${title} `;
    return head + paint(`${'─'.repeat(Math.max(0, width - visibleWidth(head) - 1))}╮`);
  };

  const bottom = (): string => {
    if (spec.bottom) {
      const left = `${paint('╰─ ')}${spec.bottom} `;
      const dashes = width - visibleWidth(left) - 1;
      if (dashes >= 1) return left + paint(`${'─'.repeat(dashes)}╯`);
    }
    return paint(`╰${'─'.repeat(width - 2)}╯`);
  };

  const row = (line: string): string => {
    const text = truncateToWidth(line, inner, '…');
    return `${paint('│')} ${text}${' '.repeat(Math.max(0, inner - visibleWidth(text)))} ${paint('│')}`;
  };

  const rule = paint(`├${'─'.repeat(width - 2)}┤`);
  const body = spec.sections.flatMap((section, idx) => [...(idx > 0 ? [rule] : []), ...section.map(row)]);
  return [top(), ...body, bottom()];
}

/**
 * Pack key-hint chips into lines so a key badge never wraps apart from its label.
 */
export function renderChips(
  pairs: readonly (readonly [key: string, label: string])[],
  width: number,
  formatKey: (key: string) => string,
  formatLabel: (label: string) => string,
): string[] {
  const rows: string[] = [];
  let row = '';
  for (const [key, label] of pairs) {
    const chip = `${formatKey(` ${key} `)} ${formatLabel(label)}`;
    const joined = row ? `${row}   ${chip}` : chip;
    if (row && visibleWidth(joined) > width) {
      rows.push(row);
      row = chip;
    } else {
      row = joined;
    }
  }
  if (row) rows.push(row);
  return rows;
}

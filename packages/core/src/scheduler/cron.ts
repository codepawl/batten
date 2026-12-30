interface ParsedCronField {
  values: Set<number>;
}

const MAX_CRON_SEARCH_MINUTES = 366 * 24 * 60;

function parseCronField(rawField: string, min: number, max: number): ParsedCronField {
  const values = new Set<number>();
  const parts = rawField.split(",").map((part) => part.trim()).filter((part) => part.length > 0);
  if (parts.length === 0) {
    throw new Error(`Invalid empty cron field: '${rawField}'`);
  }

  for (const part of parts) {
    const stepSplit = part.split("/");
    if (stepSplit.length > 2) {
      throw new Error(`Invalid cron step syntax: '${part}'`);
    }
    const base = stepSplit[0]!;
    const step = stepSplit[1] !== undefined ? Number(stepSplit[1]) : 1;
    if (!Number.isInteger(step) || step <= 0) {
      throw new Error(`Invalid cron step value: '${part}'`);
    }

    let rangeStart = min;
    let rangeEnd = max;
    if (base !== "*") {
      const rangeParts = base.split("-");
      if (rangeParts.length === 1) {
        const single = Number(rangeParts[0]);
        if (!Number.isInteger(single) || single < min || single > max) {
          throw new Error(`Cron value out of range (${min}-${max}): '${base}'`);
        }
        rangeStart = single;
        rangeEnd = stepSplit[1] !== undefined ? max : single;
      } else if (rangeParts.length === 2) {
        const startVal = Number(rangeParts[0]);
        const endVal = Number(rangeParts[1]);
        if (
          !Number.isInteger(startVal) ||
          !Number.isInteger(endVal) ||
          startVal < min ||
          endVal > max ||
          startVal > endVal
        ) {
          throw new Error(`Cron range out of bounds (${min}-${max}): '${base}'`);
        }
        rangeStart = startVal;
        rangeEnd = endVal;
      } else {
        throw new Error(`Invalid cron range: '${part}'`);
      }
    }

    for (let current = rangeStart; current <= rangeEnd; current += step) {
      values.add(current);
    }
  }

  if (values.size === 0) {
    throw new Error(`Cron field matched no values: '${rawField}'`);
  }
  return { values };
}

export function computeNextCronTime(
  expression: string,
  afterMs: number,
  options?: { exactTiming?: boolean; jitterMs?: number },
): Date {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) {
    throw new Error(`Expected 5-field cron expression, received '${expression}'.`);
  }
  const minuteField = parseCronField(fields[0]!, 0, 59);
  const hourField = parseCronField(fields[1]!, 0, 23);
  const domField = parseCronField(fields[2]!, 1, 31);
  const monthField = parseCronField(fields[3]!, 1, 12);
  const dowField = parseCronField(fields[4]!, 0, 6);

  const cursor = new Date(afterMs);
  cursor.setSeconds(0, 0);
  cursor.setMinutes(cursor.getMinutes() + 1);

  for (let offset = 0; offset < MAX_CRON_SEARCH_MINUTES; offset += 1) {
    if (
      monthField.values.has(cursor.getMonth() + 1) &&
      domField.values.has(cursor.getDate()) &&
      dowField.values.has(cursor.getDay()) &&
      hourField.values.has(cursor.getHours()) &&
      minuteField.values.has(cursor.getMinutes())
    ) {
      const jitterOffset =
        options?.exactTiming === true
          ? 0
          : typeof options?.jitterMs === "number"
            ? Math.max(0, options.jitterMs)
            : Math.floor(Math.random() * 15_000);
      return new Date(cursor.getTime() + jitterOffset);
    }
    cursor.setMinutes(cursor.getMinutes() + 1);
  }
  throw new Error(`No upcoming cron time found within 366 days for '${expression}'.`);
}

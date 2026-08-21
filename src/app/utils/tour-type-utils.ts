export function normalizeTourTypeIds(value: unknown): string[] {
  const result: string[] = [];

  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === 'string') {
        const parts = item
          .split(',')
          .map((entry) => entry.trim())
          .filter(Boolean);

        for (const part of parts) {
          if (part && !result.includes(part)) {
            result.push(part);
          }
        }
        continue;
      }

      if (item != null && item !== '') {
        const normalized = String(item).trim();
        if (normalized && !result.includes(normalized)) {
          result.push(normalized);
        }
      }
    }

    return result;
  }

  if (typeof value === 'string') {
    const parts = value
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean);

    for (const part of parts) {
      if (part && !result.includes(part)) {
        result.push(part);
      }
    }
  }

  return result;
}

export function getPrimaryTourTypeId(value: unknown): string {
  return normalizeTourTypeIds(value)[0] ?? '';
}

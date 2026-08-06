import { getAddress, parseUnits } from 'ethers';

const HEX40 = /^0x[0-9a-fA-F]{40}$/;

function splitCsvLine(line) {
  const fields = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(field);
      field = '';
    } else {
      field += ch;
    }
  }

  fields.push(field);
  return fields;
}

function normalizeAddress(raw) {
  if (!HEX40.test(raw)) return null;
  try {
    return getAddress(raw);
  } catch {
    return getAddress(raw.toLowerCase());
  }
}

function parseAmount(value, decimals) {
  const normalized = value.replace(/_/g, '').replace(/\s/g, '').replace(',', '.');
  return parseUnits(normalized, decimals);
}

export function parseRecipients(text, decimals) {
  const rows = [];
  const errors = [];
  let total = 0n;
  let ignored = 0;

  const lines = text.split(/\r?\n/);

  lines.forEach((rawLine, rawIndex) => {
    const line = rawLine.trim();
    if (!line) return;

    const cols = splitCsvLine(line).map((col) => String(col ?? '').trim());

    if (cols.length !== 2) {
      errors.push(`Line ${rawIndex + 1}: expected address,amount`);
      return;
    }

    const rawAddress = cols[0];
    const rawAmount = cols[1];

    const address = normalizeAddress(rawAddress);
    if (!address) {
      errors.push(`Line ${rawIndex + 1}: invalid recipient address`);
      return;
    }

    if (!rawAmount) {
      errors.push(`Line ${rawIndex + 1}: missing token amount`);
      return;
    }

    let amountRaw;
    try {
      amountRaw = parseAmount(rawAmount, decimals);
    } catch {
      errors.push(`Line ${rawIndex + 1}: invalid token amount`);
      return;
    }

    if (amountRaw <= 0n) {
      errors.push(`Line ${rawIndex + 1}: amount must be greater than zero`);
      return;
    }

    rows.push({ address, amountRaw, amountText: rawAmount });
    total += amountRaw;
  });

  const counts = new Map();
  for (const row of rows) counts.set(row.address, (counts.get(row.address) ?? 0) + 1);
  const duplicates = [...counts.entries()]
    .filter(([, count]) => count > 1)
    .map(([address, count]) => ({ address, count }));

  return { rows, errors, total, ignored, duplicates };
}

export function dedupeRows(rows) {
  const seen = new Set();
  const out = [];
  for (const row of rows) {
    if (seen.has(row.address)) continue;
    seen.add(row.address);
    out.push(row);
  }
  return out;
}

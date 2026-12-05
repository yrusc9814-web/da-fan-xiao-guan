import type { QuantityUnit } from '../../../shared/types/domain.js';

const unitGroups: Record<string, Record<string, number>> = {
  MASS: {
    GRAM: 1,
    KILOGRAM: 1000
  },
  VOLUME: {
    MILLILITER: 1,
    LITER: 1000
  }
};

function groupForUnit(unit: QuantityUnit): Record<string, number> | null {
  return Object.values(unitGroups).find((group) => unit in group) ?? null;
}

export function convertQuantity(quantity: number, from: QuantityUnit, to: QuantityUnit): number | null {
  if (!Number.isFinite(quantity)) {
    throw new Error('数量必须为有限数值');
  }
  if (quantity < 0) {
    throw new Error('数量不能为负数');
  }

  if (from === to) {
    return quantity;
  }

  const fromGroup = groupForUnit(from);
  const toGroup = groupForUnit(to);

  if (!fromGroup || !toGroup || fromGroup !== toGroup) {
    return null;
  }

  const converted = quantity * (fromGroup[from] / toGroup[to]);
  if (!Number.isFinite(converted)) {
    throw new Error('换算结果超出有限数值范围');
  }
  return converted;
}

export function canConvertUnit(from: QuantityUnit, to: QuantityUnit): boolean {
  return convertQuantity(1, from, to) !== null;
}

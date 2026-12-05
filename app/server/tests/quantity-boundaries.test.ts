import { describe, expect, it } from 'vitest';

import { canConvertUnit, convertQuantity } from '../src/database/units.js';
import type { QuantityUnit } from '../../shared/types/domain.js';

const scale = {
  GRAM: ['mass', 1],
  KILOGRAM: ['mass', 1000],
  MILLILITER: ['volume', 1],
  LITER: ['volume', 1000],
  PIECE: ['PIECE', 1],
  BOX: ['BOX', 1],
  BAG: ['BAG', 1],
  BOTTLE: ['BOTTLE', 1],
  CAN: ['CAN', 1],
  PACK: ['PACK', 1],
  PORTION: ['PORTION', 1],
  OTHER: ['OTHER', 1]
} as const satisfies Record<QuantityUnit, readonly [string, number]>;

const units = Object.keys(scale) as QuantityUnit[];

describe('inventory quantity boundaries', () => {
  it('preserves finite fractions and refuses to guess between incompatible units', () => {
    for (const from of units) {
      for (const to of units) {
        const compatible = scale[from][0] === scale[to][0];
        expect(canConvertUnit(from, to)).toBe(compatible);
        for (const amount of [0, 0.125, 1.25]) {
          expect(convertQuantity(amount, from, to)).toBe(compatible ? amount * (scale[from][1] / scale[to][1]) : null);
        }
      }
    }
  });

  it('rejects invalid amounts before identity and compatibility shortcuts', () => {
    for (const amount of [NaN, Infinity, -Infinity, -0.125]) {
      for (const to of ['GRAM', 'KILOGRAM', 'BAG'] as const) {
        expect(() => convertQuantity(amount, 'GRAM', to)).toThrow();
      }
    }
  });

  it('rejects overflowing results without discarding valid large quantities', () => {
    for (const [from, to] of [
      ['KILOGRAM', 'GRAM'],
      ['LITER', 'MILLILITER']
    ] as const) {
      expect(() => convertQuantity(Number.MAX_VALUE, from, to)).toThrow();
      expect(convertQuantity(Number.MAX_VALUE / 2000, from, to)).toBe((Number.MAX_VALUE / 2000) * 1000);
      expect(convertQuantity(Number.MAX_VALUE, from, from)).toBe(Number.MAX_VALUE);
    }
  });
});

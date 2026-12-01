import { Prisma } from '../../generated/prisma/client.js';

// Pure billing computation. It never captures money or changes physical session state.
// Call with immutable, previously approved tariff snapshot components only.
export type BillableComponent =
  | { type: 'ENERGY'; unit: 'KWH'; stepSizeWh: number; pricePerUnit: string;
      taxRateFraction: string; taxInclusive: boolean }
  | { type: 'TIME'; unit: 'MINUTE'; stepSizeSeconds: number; pricePerUnit: string;
      taxRateFraction: string; taxInclusive: boolean }
  | { type: 'FLAT'; unit: 'SESSION'; pricePerUnit: string;
      taxRateFraction: string; taxInclusive: boolean };

export interface ChargingInvoiceLine {
  type: BillableComponent['type'];
  unit: string;
  quantity: string;
  pricePerUnit: string;
  subtotal: string;
  tax: string;
  total: string;
}

export interface ChargingInvoiceQuote {
  currency: string;
  lines: ChargingInvoiceLine[];
  subtotal: string;
  taxTotal: string;
  grandTotal: string;
}

export class ChargingBillingError extends Error {}

const Decimal = Prisma.Decimal;
const ZERO = new Decimal(0);
function monetary(amount: Prisma.Decimal): Prisma.Decimal {
  return amount.toDecimalPlaces(6, Decimal.ROUND_HALF_UP);
}
function price(value: string): Prisma.Decimal {
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/.test(value)) {
    throw new ChargingBillingError('Invalid nonnegative tariff price');
  }
  return new Decimal(value);
}
function rate(value: string): Prisma.Decimal {
  const parsed = new Decimal(value);
  if (!parsed.isFinite() || parsed.isNegative() || parsed.gt(1)) {
    throw new ChargingBillingError('Tax fraction must be in the range 0-1');
  }
  return parsed;
}
function roundedQuantity(quantity: bigint, stepSize: number): bigint {
  if (!Number.isSafeInteger(stepSize) || stepSize < 1) {
    throw new ChargingBillingError('Invalid tariff step size');
  }
  const step = BigInt(stepSize);
  return ((quantity + step - 1n) / step) * step;
}
function boundedQuantity(quantity: bigint, name: string): void {
  if (quantity < 0n) throw new ChargingBillingError(`Negative ${name}`);
}

export function quoteChargingSession(input: {
  currency: string;
  energyWh: bigint | Prisma.Decimal;
  durationSeconds: bigint;
  components: BillableComponent[];
}): ChargingInvoiceQuote {
  if (!/^[A-Z]{3}$/.test(input.currency)) throw new ChargingBillingError('Invalid currency');
  const energyWh=new Decimal(input.energyWh.toString());
  if (!energyWh.isFinite() || energyWh.lt(0) || energyWh.decimalPlaces()>3 ||
      energyWh.gte('100000000000000')) {
    throw new ChargingBillingError('Energy exceeds exact billing precision');
  }
  boundedQuantity(input.durationSeconds, 'duration');
  if (!input.components.length || input.components.length > 20) {
    throw new ChargingBillingError('Tariff needs 1-20 supported components');
  }
  let subtotal = ZERO, taxTotal = ZERO, grandTotal = ZERO;
  const lines: ChargingInvoiceLine[] = [];
  for (const component of input.components) {
    const unitPrice = price(component.pricePerUnit);
    const taxRate = rate(component.taxRateFraction);
    let quantity: Prisma.Decimal;
    let unit: string;
    if (component.type === 'ENERGY') {
      unit = component.unit;
      if (!Number.isSafeInteger(component.stepSizeWh) || component.stepSizeWh<1)
        throw new ChargingBillingError('Invalid tariff step size');
      quantity = energyWh.div(component.stepSizeWh).ceil().mul(component.stepSizeWh).div(1000);
    } else if (component.type === 'TIME') {
      unit = component.unit;
      quantity = new Decimal(roundedQuantity(input.durationSeconds, component.stepSizeSeconds).toString()).div(60);
    } else if (component.type === 'FLAT') {
      unit = component.unit;
      quantity = new Decimal(1);
    } else {
      throw new ChargingBillingError('Unknown tariff component');
    }
    const beforeTaxOrInclusive = monetary(quantity.mul(unitPrice));
    let base: Prisma.Decimal, tax: Prisma.Decimal, gross: Prisma.Decimal;
    if (component.taxInclusive) {
      gross = beforeTaxOrInclusive;
      base = monetary(gross.div(new Decimal(1).add(taxRate)));
      tax = monetary(gross.sub(base));
    } else {
      base = beforeTaxOrInclusive;
      tax = monetary(base.mul(taxRate));
      gross = monetary(base.add(tax));
    }
    subtotal = monetary(subtotal.add(base));
    taxTotal = monetary(taxTotal.add(tax));
    grandTotal = monetary(grandTotal.add(gross));
    lines.push({
      type: component.type, unit, quantity: quantity.toString(),
      pricePerUnit: unitPrice.toFixed(6),
      subtotal: base.toFixed(6), tax: tax.toFixed(6), total: gross.toFixed(6),
    });
  }
  return {
    currency: input.currency, lines,
    subtotal: subtotal.toFixed(6), taxTotal: taxTotal.toFixed(6),
    grandTotal: grandTotal.toFixed(6),
  };
}

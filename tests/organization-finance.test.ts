import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { currencyMinorDigits } from '../src/common/iso-currency.js';
import { Prisma } from '../src/generated/prisma/client.js';
import { transferableAmount } from '../src/modules/organization-finance/organization-finance.queries.js';
import { statementCsv, type ExportEntry } from '../src/modules/organization-finance/statement-csv.js';

test('bank transfers use ISO 4217 minor units', () => {
  for (const [currency, digits] of [['INR', 2], ['PKR', 2], ['USD', 2], ['JPY', 0], ['KWD', 3]] as const)
    assert.equal(currencyMinorDigits(currency), digits, currency);
  for (const [amount, currency, expected] of [['6.669999', 'INR', '6.660000'], ['0.009999', 'PKR', '0.000000'],
    ['1500.9', 'JPY', '1500.000000'], ['1.23456', 'KWD', '1.234000'], ['-5.5', 'INR', '0.000000'],
    ['99999999999999.999999', 'INR', '99999999999999.990000']] as const)
    assert.equal(transferableAmount(new Prisma.Decimal(amount), currency).toFixed(6), expected);
});

test('CSV text cannot start a formula or break a row', () => {
  const at = new Date('2026-01-31T18:30:00.000Z');
  const entry: ExportEntry = { posted_at: at, id: 'entry', entry_type: 'PAYOUT', station_name: null,
    invoice_number: null, commission_rate_percent: null, gross_amount: '0.000000', tax_amount: '0.000000',
    commission_amount: '0.000000', payable_amount: '-90.000000', statement_id: 'statement', bank_reference: '+UTR123',
    bank_event_at: at, reversal_type: null, reverses_entry_id: null, reason: '@SUM(1),"x"\r\nsecond line' };
  const text = statementCsv({ id: 'statement', organizationId: 'organization', currency: 'INR', statementMonth: '2026-01',
    timezone: 'Asia/Kolkata', periodStart: at, periodEnd: at, openingBalance: '-5.000000', grossCollected: '0', grossRefunded: '0',
    netCollected: '0', taxCollected: '0', taxRefunded: '0', netTax: '0', commissionEarned: '0', commissionReversed: '0',
    netCommission: '0', organizationEarnings: '0', payoutsTotal: '0', payoutsReversed: '0', closingBalance: '0',
    finalizedAt: at }, [entry]);
  assert.ok(text.includes('\r\nopeningBalance,-5.000000\r\n'), 'amounts stay numeric');
  assert.ok(text.endsWith(",-90.000000,statement,'+UTR123,2026-01-31T18:30:00.000Z,,,\"'@SUM(1),\"\"x\"\"\r\nsecond line\"\r\n"));
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Prisma } from '../src/generated/prisma/client.js';
import { quoteChargingSession, ChargingBillingError } from '../src/modules/charging/charging-billing.js';

test('billing quotes exact Wh with explicit step units and never floats billing money', () => {
  const quote = quoteChargingSession({currency:'INR',energyWh:1250n,durationSeconds:125n,
    components:[
      {type:'ENERGY',unit:'KWH',stepSizeWh:1,pricePerUnit:'7.123456',
        taxRateFraction:'0',taxInclusive:false},
      {type:'TIME',unit:'MINUTE',stepSizeSeconds:60,pricePerUnit:'1',
        taxRateFraction:'0',taxInclusive:false},
    ]});
  assert.equal(quote.lines[0]!.quantity,'1.25');
  assert.equal(quote.lines[1]!.quantity,'3');
  assert.equal(quote.lines[0]!.subtotal,'8.904320');
  assert.equal(quote.grandTotal,'11.904320');
});

test('inclusive/exclusive taxes maintain exact six-decimal line totals', () => {
  const quote = quoteChargingSession({currency:'USD',energyWh:0n,durationSeconds:0n,
    components:[
      {type:'FLAT',unit:'SESSION',pricePerUnit:'118',taxRateFraction:'0.18',taxInclusive:true},
      {type:'FLAT',unit:'SESSION',pricePerUnit:'100',taxRateFraction:'0.18',taxInclusive:false},
    ]});
  assert.equal(quote.lines[0]!.subtotal,'100.000000');
  assert.equal(quote.lines[0]!.tax,'18.000000');
  assert.equal(quote.lines[1]!.total,'118.000000');
  assert.equal(quote.grandTotal,'236.000000');
});

test('billing rejects ambiguous, negative or unsupported pricing inputs', () => {
  const quote = (energyWh:bigint, stepSizeWh:number, amount:string) =>
    quoteChargingSession({currency:'INR',energyWh,durationSeconds:0n,
      components:[{type:'ENERGY',unit:'KWH',stepSizeWh,pricePerUnit:amount,
        taxRateFraction:'0',taxInclusive:false}]});
  assert.throws(()=>quote(-1n,1,'1'),ChargingBillingError);
  assert.throws(()=>quote(1n,0,'1'),ChargingBillingError);
  assert.throws(()=>quote(1n,1,'-1'),ChargingBillingError);
  assert.throws(()=>quote(1n,1,'1.0000001'),ChargingBillingError);
});

test('fractional registers bill their exact difference with original Wh step rounding',()=>{
  const component={type:'ENERGY' as const,unit:'KWH' as const,stepSizeWh:10,
    pricePerUnit:'8',taxRateFraction:'0',taxInclusive:false};
  const bill=(start:string,end:string)=>quoteChargingSession({currency:'INR',
    energyWh:new Prisma.Decimal(end).minus(start),durationSeconds:0n,
    components:[component]});
  assert.equal(bill('1000.5','6000.5').lines[0]!.quantity,'5');
  assert.equal(bill('1000.5','6000.5').grandTotal,'40.000000');
  assert.equal(bill('1000.25','1000.75').lines[0]!.quantity,'0.01');
  assert.equal(bill('1000.5','1000.5').grandTotal,'0.000000');
  assert.throws(()=>bill('1000.5','1000.499'),ChargingBillingError);
  assert.throws(()=>quoteChargingSession({currency:'INR',
    energyWh:new Prisma.Decimal('0.0001'),durationSeconds:0n,components:[component]}),
  ChargingBillingError);
});
